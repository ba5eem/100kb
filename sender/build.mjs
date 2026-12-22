// Builds the sender into ONE self-contained HTML file: script, styles and fonts inline, nothing fetched.
//
//   node sender/build.mjs           writes sender/dist/agqr-sender.html
//   node sender/build.mjs --check   fails if the committed file is not what the sources build to

import { build } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const require = createRequire(import.meta.url);
const outFile = join(here, 'dist', 'agqr-sender.html');

const FONTS = [
  { family: 'B612', weight: 400, file: '@fontsource/b612/files/b612-latin-400-normal.woff2' },
  { family: 'B612', weight: 700, file: '@fontsource/b612/files/b612-latin-700-normal.woff2' },
  { family: 'B612 Mono', weight: 400, file: '@fontsource/b612-mono/files/b612-mono-latin-400-normal.woff2' },
];

const NOTICES = `<!--
Third-party work inside this file

QR symbol encoder: "qrcode" ${require('qrcode/package.json').version} (https://github.com/soldair/node-qrcode), with "dijkstrajs".
  The MIT License (MIT). Copyright (c) 2012 Ryan Day. dijkstrajs: Copyright (C) 2008 Wyatt Baldwin, MIT license.
  Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
  documentation files (the "Software"), to deal in the Software without restriction, including without limitation
  the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and
  to permit persons to whom the Software is furnished to do so, subject to the following conditions: The above
  copyright notice and this permission notice shall be included in all copies or substantial portions of the
  Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT
  LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT
  SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
  OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
  DEALINGS IN THE SOFTWARE.

Typefaces: B612 and B612 Mono. Copyright 2012 The B612 Project Authors (https://github.com/polarsys/b612).
  Licensed under the SIL Open Font License, Version 1.1: https://openfontlicense.org
-->`;

function fontFaces() {
  return FONTS.map(({ family, weight, file }) => {
    const data = readFileSync(require.resolve(file)).toString('base64');
    return `@font-face{font-family:"${family}";font-style:normal;font-weight:${weight};font-display:swap;src:url(data:font/woff2;base64,${data}) format("woff2")}`;
  }).join('\n');
}

async function bundle() {
  const js = await build({
    entryPoints: [join(here, 'src', 'app.js')],
    bundle: true,
    format: 'iife',
    target: ['es2017'], // old locked-down browsers on air-gapped machines: no BigInt, no optional chaining
    minify: true,
    legalComments: 'none',
    charset: 'ascii', // the script sits inside HTML; keep it independent of the page encoding
    write: false,
  });
  const css = await build({
    stdin: { contents: readFileSync(join(here, 'src', 'styles.css'), 'utf8').replace('/*__FONTS__*/', ''), loader: 'css' },
    minify: true,
    write: false,
  });
  const script = js.outputFiles[0].text.trim();
  if (/<\/script/i.test(script)) throw new Error('the bundle contains "</script" and cannot be inlined');
  const style = `${fontFaces()}\n${css.outputFiles[0].text.trim()}`;
  if (/<\/style/i.test(style)) throw new Error('the styles contain "</style" and cannot be inlined');
  const template = readFileSync(join(here, 'src', 'index.html'), 'utf8');
  const html = template
    .replace('<!--__NOTICES__-->', () => NOTICES)
    .replace('/*__APP_CSS__*/', () => style)
    .replace('/*__APP_JS__*/', () => script);
  for (const marker of ['__NOTICES__', '__APP_CSS__', '__APP_JS__', '__FONTS__']) {
    if (html.includes(marker)) throw new Error(`placeholder ${marker} was not filled in`);
  }
  if (/(?:src|href)\s*=\s*["']?(?:https?:)?\/\//i.test(html)) throw new Error('the page refers to an external resource');
  return html;
}

const html = await bundle();
if (process.argv.includes('--check')) {
  if (!existsSync(outFile) || readFileSync(outFile, 'utf8') !== html) {
    console.error('sender/dist/agqr-sender.html is out of date: run "npm run build" and commit the result');
    process.exit(1);
  }
  console.log('sender/dist/agqr-sender.html is up to date');
} else {
  mkdirSync(dirname(outFile), { recursive: true });
  writeFileSync(outFile, html);
  console.log(`wrote ${outFile.replace(root + '/', '')} (${html.length.toLocaleString('en-US')} bytes)`);
}
