// Photographs the codes the built sender page really draws: opens the page in Chromium, steps through the
// codes and saves a screenshot of the code (with some of the page around it) for each.
//
//   node tools/sim/capture-page.mjs --out DIR [--page sender/dist/agqr-sender.html]
//        [--file PATH] [--version 25] [--rate 12] [--start 0] [--count N] [--margin 24] [--scale 1]
//
// Writes screen-<seq>.png and manifest.json (what is being sent, and how fast the page shows it).

import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

export async function capturePage(options) {
  const { chromium } = require('playwright');
  const {
    out,
    page: pagePath = join(root, 'sender', 'dist', 'agqr-sender.html'),
    file = null,
    version = 25,
    rate = 12,
    start = 0,
    count = null,
    margin = 24,
    scale = 1,
  } = options;
  mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({ args: [`--force-device-scale-factor=${scale}`, '--window-size=1280,900'] });
  try {
    const context = await browser.newContext({ viewport: null });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    await page.goto(pathToFileURL(resolve(pagePath)).href);
    await page.evaluate(() => window.agqrSender.ready);
    await page.evaluate(() => window.agqrSender.pause());
    if (file) {
      // The page's own file input: the same path a person's file takes, compression included. The bytes are
      // handed over directly; headless Chromium cannot open a non-ASCII path when the system locale is "C".
      const name = basename(file);
      const mimeType = /\.(txt|log|md|csv)$/i.test(name) ? 'text/plain' : '';
      await page.setInputFiles('#file', { name, mimeType, buffer: readFileSync(resolve(file)) });
      await page.waitForFunction((expected) => window.agqrSender.info().name === expected, name);
    }
    await page.evaluate(([v, r]) => window.agqrSender.tune(v, r), [version, rate]);
    await page.evaluate(() => document.getElementById('code').scrollIntoView({ block: 'center' }));
    // let the page measure the display's refresh rate before asking how long it holds a code
    await page.evaluate(() => new Promise((done) => setTimeout(done, 1200)));
    const info = await page.evaluate(() => window.agqrSender.info());
    if (info.error) throw new Error(`the page reports: ${info.error}`);
    const total = count ?? info.blockCount + 60;
    const place = await page.evaluate(() => {
      const rect = document.getElementById('code').getBoundingClientRect();
      return { x: Math.round(rect.left * devicePixelRatio), y: Math.round(rect.top * devicePixelRatio) };
    });
    const clipCss = {
      x: (place.x + info.codeOriginPx[0]) / scale - margin,
      y: (place.y + info.codeOriginPx[1]) / scale - margin,
      width: info.codePx / scale + 2 * margin,
      height: info.codePx / scale + 2 * margin,
    };
    for (let seq = start; seq < start + total; seq++) {
      await page.evaluate((n) => {
        window.agqrSender.show(n);
        return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      }, seq);
      writeFileSync(join(out, `screen-${String(seq).padStart(8, '0')}.png`), await page.screenshot({ clip: clipCss }));
    }
    if (errors.length) throw new Error(`script errors on the page: ${errors.join(' | ')}`);
    const manifest = {
      name: info.name,
      contentLength: info.length,
      contentSha256: info.sha256,
      compressed: info.compressed,
      blobLength: info.blobLength,
      blockSize: info.blockSize,
      blockCount: info.blockCount,
      version,
      rate,
      refreshHz: info.refreshHz,
      holdRefreshes: info.hold,
      codesPerSecond: info.actualRate,
      modules: Math.round(info.codePx / info.pxPerModule),
      screenPxPerModule: info.pxPerModule,
      marginScreenPx: Math.round(margin * scale),
      start,
      count: total,
    };
    writeFileSync(join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    return manifest;
  } finally {
    await browser.close();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = {};
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i += 2) args[argv[i].replace(/^--/, '')] = argv[i + 1];
  for (const key of ['version', 'rate', 'start', 'count', 'margin', 'scale']) if (args[key] !== undefined) args[key] = Number(args[key]);
  if (!args.out) throw new Error('--out DIR is required');
  console.log(JSON.stringify(await capturePage(args)));
}
