// Builds the scanner into ONE self-contained HTML file: the QR reader's WebAssembly, the worker's script, styles
// and fonts are all inline, and nothing is fetched.
//
//   node scanner/build.mjs           writes scanner/dist/agqr-scanner.html
//   node scanner/build.mjs --check   fails if the committed file is not what the sources build to

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ZXING_CPP_COMMIT, ZXING_WASM_VERSION } from 'zxing-wasm/reader';
import { FONT_NOTICE, MIT_LICENSE, bundleScript, bundleStyle, deliver, fillPage } from '../tools/one-file-page.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

/** iPhones from iOS 16.4: the first Safari with everything the page uses. */
const TARGET = { target: ['safari16.4', 'chrome111', 'firefox115'] };

const NOTICES = `<!--
Third-party work inside this file

QR reader: "zxing-wasm" ${ZXING_WASM_VERSION} (https://github.com/Sec-ant/zxing-wasm).
  The MIT License (MIT). Copyright (c) 2023 Ze-Zheng Wu
  ${MIT_LICENSE}

  It is ZXing-C++ (https://github.com/zxing-cpp/zxing-cpp, commit ${ZXING_CPP_COMMIT.slice(0, 12)}) compiled to WebAssembly.
  Licensed under the Apache License, Version 2.0, whose full text is at the end of this comment.

${FONT_NOTICE}

${readFileSync(join(here, 'licenses', 'apache-2.0.txt'), 'utf8').trimEnd()}
-->`;

/** The library would fetch the reader from a web address when it is not handed over. This page has no use for one. */
const withoutDownload = {
  name: 'without-download',
  setup({ onLoad }) {
    onLoad({ filter: /zxing-wasm[\\/]dist[\\/]es[\\/]share\.js$/ }, ({ path }) => ({
      contents: readFileSync(path, 'utf8').replace(/`https:\/\/[a-z.]*jsdelivr\.net[^`]*`/, '""'),
      loader: 'js',
    }));
  },
};

const worker = await bundleScript(join(here, 'src', 'worker.js'), { ...TARGET, plugins: [withoutDownload] });
if (/https?:\/\//.test(worker)) throw new Error('the worker refers to a web address');
const template = join(here, 'src', 'index.html');
const style = await bundleStyle(join(here, 'src', 'styles.css'));
const script = await bundleScript(join(here, 'src', 'app.js'), {
  ...TARGET,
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
const html = fillPage(template, {
  notices: NOTICES,
  style,
  script,
  '/*__READER_WASM__*/': readFileSync(require.resolve('zxing-wasm/reader/zxing_reader.wasm')).toString('base64'),
  // tells this page from an older one, in the details that a person can copy
  __BUILD__: createHash('sha256').update([readFileSync(template, 'utf8'), NOTICES, style, script].join('\0')).digest('hex').slice(0, 8),
});
deliver(join(here, 'dist', 'agqr-scanner.html'), html);
