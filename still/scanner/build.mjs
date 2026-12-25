// Builds the scanner of still pictures into ONE self-contained HTML file: the reader's WebAssembly, the worker's script, styles
// and fonts are all inline, and nothing is fetched.
//
//   node still/scanner/build.mjs           writes still/scanner/dist/lux-scanner.html
//   node still/scanner/build.mjs --check   fails if the committed file is not what the sources build to

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FONT_NOTICE, bundleScript, bundleStyle, deliver, fillPage } from '../../tools/one-file-page.mjs';

const here = dirname(fileURLToPath(import.meta.url));

/** The reader needs iOS 16.4. On older iPhones the page itself has to run all the same, to say so. */
const READER_TARGET = { target: ['safari16.4', 'chrome111', 'firefox115'] };
const PAGE_TARGET = { target: ['es2020'] };

const NOTICES = `<!--
Third-party work inside this file

${FONT_NOTICE}
-->`;

const worker = await bundleScript(join(here, 'src', 'worker.js'), READER_TARGET);
const template = join(here, 'src', 'index.html');
const style = await bundleStyle(join(here, 'src', 'styles.css'));
const script = await bundleScript(join(here, 'src', 'app.js'), {
  ...PAGE_TARGET,
  // `import source from 'worker-source'` gives the page its worker as text, to start from a blob: address
  plugins: [
    {
      name: 'worker-source',
      setup({ onResolve, onLoad }) {
        onResolve({ filter: /^worker-source$/ }, ({ path }) => ({ path, namespace: 'worker-source' }));
        onLoad({ filter: /.*/, namespace: 'worker-source' }, () => ({ contents: worker, loader: 'text' }));
      },
    },
  ],
});
const wasm = readFileSync(join(here, '..', 'core', 'lux.wasm')).toString('base64');

const html = fillPage(template, {
  notices: NOTICES,
  style,
  script,
  '/*__READER_WASM__*/': wasm,
  // tells this page from an older one, in the details that people send
  __BUILD__: createHash('sha256').update([readFileSync(template, 'utf8'), NOTICES, style, script, wasm].join('\0')).digest('hex').slice(0, 8),
});
deliver(join(here, 'dist', 'lux-scanner.html'), html, 'node still/scanner/build.mjs');
