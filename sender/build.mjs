// Builds the sender into ONE self-contained HTML file: script, styles and fonts inline, nothing fetched.
//
//   node sender/build.mjs           writes sender/dist/agqr-sender.html
//   node sender/build.mjs --check   fails if the committed file is not what the sources build to

import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FONT_NOTICE, MIT_LICENSE, bundleScript, bundleStyle, deliver, fillPage } from '../tools/one-file-page.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

const NOTICES = `<!--
Third-party work inside this file

QR symbol encoder: "qrcode" ${require('qrcode/package.json').version} (https://github.com/soldair/node-qrcode), with "dijkstrajs".
  The MIT License (MIT). Copyright (c) 2012 Ryan Day. dijkstrajs: Copyright (C) 2008 Wyatt Baldwin, MIT license.
  ${MIT_LICENSE}

${FONT_NOTICE}
-->`;

const html = fillPage(join(here, 'src', 'index.html'), {
  notices: NOTICES,
  style: await bundleStyle(join(here, 'src', 'styles.css')),
  // old locked-down browsers on air-gapped machines: no BigInt, no optional chaining
  script: await bundleScript(join(here, 'src', 'app.js'), { target: ['es2017'] }),
});
deliver(join(here, 'dist', 'agqr-sender.html'), html);
