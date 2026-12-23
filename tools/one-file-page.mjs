// What the sender page and the scanner page have in common when they are built: each becomes ONE self-contained
// HTML file, with script, styles and fonts inline and nothing fetched.

import { build } from 'esbuild';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const FONTS = [
  { family: 'B612', weight: 400, file: '@fontsource/b612/files/b612-latin-400-normal.woff2' },
  { family: 'B612', weight: 700, file: '@fontsource/b612/files/b612-latin-700-normal.woff2' },
  { family: 'B612 Mono', weight: 400, file: '@fontsource/b612-mono/files/b612-mono-latin-400-normal.woff2' },
];

/** The notices every page carries for the work of others that is in it. */
export const MIT_LICENSE = `Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
  documentation files (the "Software"), to deal in the Software without restriction, including without limitation
  the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and
  to permit persons to whom the Software is furnished to do so, subject to the following conditions: The above
  copyright notice and this permission notice shall be included in all copies or substantial portions of the
  Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT
  LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT
  SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
  OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
  DEALINGS IN THE SOFTWARE.`;

export const FONT_NOTICE = `Typefaces: B612 and B612 Mono. Copyright 2012 The B612 Project Authors (https://github.com/polarsys/b612).
  Licensed under the SIL Open Font License, Version 1.1: https://openfontlicense.org`;

/** Bundles a script and everything it imports. `options` go to esbuild. */
export async function bundleScript(entry, options) {
  const { outputFiles } = await build({
    entryPoints: [entry],
    bundle: true,
    format: 'iife',
    minify: true,
    legalComments: 'none',
    charset: 'ascii', // the script sits inside HTML; keep it independent of the page encoding
    write: false,
    ...options,
  });
  return outputFiles[0].text.trim();
}

/** Minifies a style sheet and puts the fonts in front of it. */
export async function bundleStyle(file) {
  const faces = FONTS.map(({ family, weight, file: font }) => {
    const data = readFileSync(require.resolve(font)).toString('base64');
    return `@font-face{font-family:"${family}";font-style:normal;font-weight:${weight};font-display:swap;src:url(data:font/woff2;base64,${data}) format("woff2")}`;
  }).join('\n');
  const css = await build({
    stdin: { contents: readFileSync(file, 'utf8').replace('/*__FONTS__*/', ''), loader: 'css' },
    minify: true,
    write: false,
  });
  return `${faces}\n${css.outputFiles[0].text.trim()}`;
}

/** Puts each part in the place its marker holds in the template. */
export function fillPage(templateFile, { notices, style, script, ...others }) {
  if (/<\/script/i.test(script)) throw new Error('the bundle contains "</script" and cannot be inlined');
  if (/<\/style/i.test(style)) throw new Error('the styles contain "</style" and cannot be inlined');
  const parts = { '<!--__NOTICES__-->': notices, '/*__APP_CSS__*/': style, '/*__APP_JS__*/': script, ...others };
  let html = readFileSync(templateFile, 'utf8');
  for (const [marker, text] of Object.entries(parts)) {
    if (!html.includes(marker)) throw new Error(`the page has no place for ${marker}`);
    html = html.replace(marker, () => text);
  }
  const left = html.match(/__[A-Z]+(?:_[A-Z]+)*__/);
  if (left) throw new Error(`placeholder ${left[0]} was not filled in`);
  if (/(?:src|href)\s*=\s*["']?(?:https?:)?\/\//i.test(html)) throw new Error('the page refers to an external resource');
  return html;
}

/** Writes the page, or with --check on the command line fails unless the file already is what the sources build to. */
export function deliver(outFile, html, howToBuild = 'npm run build') {
  const name = relative(root, outFile);
  if (process.argv.includes('--check')) {
    if (!existsSync(outFile) || readFileSync(outFile, 'utf8') !== html) {
      console.error(`${name} is out of date: run "${howToBuild}" and commit the result`);
      process.exitCode = 1;
      return;
    }
    console.log(`${name} is up to date`);
  } else {
    mkdirSync(dirname(outFile), { recursive: true });
    writeFileSync(outFile, html);
    console.log(`wrote ${name} (${html.length.toLocaleString('en-US')} bytes)`);
  }
}
