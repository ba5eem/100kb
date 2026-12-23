// Builds the sender of still pictures into ONE self-contained HTML file: script, styles and fonts inline, nothing fetched.
//
//   node still/sender/build.mjs           writes still/sender/dist/lux-sender.html
//   node still/sender/build.mjs --check   fails if the committed file is not what the sources build to

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FONT_NOTICE, bundleScript, bundleStyle, deliver, fillPage } from '../../tools/one-file-page.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const template = join(here, 'src', 'index.html');

const NOTICES = `<!--
Third-party work inside this file

${FONT_NOTICE}
-->`;

const style = await bundleStyle(join(here, 'src', 'styles.css'));
// old locked-down browsers on air-gapped machines: no BigInt, no optional chaining
const script = await bundleScript(join(here, 'src', 'app.js'), { target: ['es2017'] });
const html = fillPage(template, {
  notices: NOTICES,
  style,
  script,
  // tells this page from an older one, under Details
  __BUILD__: createHash('sha256').update([readFileSync(template, 'utf8'), NOTICES, style, script].join('\0')).digest('hex').slice(0, 8),
});
deliver(join(here, 'dist', 'lux-sender.html'), html, 'node still/sender/build.mjs');
