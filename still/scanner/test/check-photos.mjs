// The scanner page in Chromium, with photos and screenshots from the library:
//
//   - screenshots of the sender page as phones and desktops make them, up to the largest screens;
//   - the picture at 1, 2 and 3 pixels for each of its pixels, anywhere in the screenshot, and at a size in between;
//   - photos as large as iPhones take them, with the picture at an angle;
//   - files that are no photos or did not arrive whole, screenshots without the picture, with one that is too small or not sharp, or
//     with another one, and the right one among them;
//   - a picture that is clear in every pixel, and that this page cannot read all the same.
//
//   node still/scanner/test/check-photos.mjs [--only NAME[,NAME…]] [--shot DIR] [--work DIR]
//
// Needs both built pages.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SIDE, drawPicture } from '../../js/lux.js';
import { testBytes, testPayload } from '../../test/pictures.mjs';
import { finished, run, work } from './browser.mjs';
import { pictureOf } from './phone.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');

const NOTE = Buffer.from('Grüße – ключ, 鍵, 🔑.\nThis is what was in the picture.\n');
const FULL = Buffer.from(testBytes(102400, 7));

/**
 * A picture as the sender of another version of the format makes it: the same marks and reference colours, every pixel clear, and no
 * code word of this reader. Here the left half of one full picture stands beside the right half of another.
 */
function foreignPicture() {
  const picture = drawPicture(0, testPayload(0));
  const other = drawPicture(0, testPayload(0).reverse());
  for (let y = 0; y < SIDE; y++) picture.set(other.subarray(4 * (y * SIDE + SIDE / 2), 4 * (y + 1) * SIDE), 4 * (y * SIDE + SIDE / 2));
  return Buffer.from(picture).toString('base64');
}

const pictures = { note: pictureOf(NOTE, 'note ключ.txt', 'text/plain'), full: pictureOf(FULL, 'full.bin'), foreign: foreignPicture() };

/**
 * Screenshots of a page that shows a picture. `size`: pixels of the screenshot for each pixel of the picture; `at`: where its corner
 * is in the screenshot; `turn`: by how many degrees it is then turned around its middle; `isSmooth`: as after a messenger or a browser zoom
 * that is not a whole number.
 */
const browser = await chromium.launch();
async function screenshot(name, { picture = 'note', width, height, size, at: [x, y], turn = 0, background = '#fff', type = 'png', isSmooth = false }) {
  const file = join(work, `${name}.${type}`);
  const page = await browser.newPage();
  const base64 = await page.evaluate(
    async ({ pixels, ...o }) => {
      const small = Object.assign(document.createElement('canvas'), { width: 380, height: 380 });
      const data = Uint8ClampedArray.from(atob(pixels), (c) => c.charCodeAt(0));
      small.getContext('2d').putImageData(new ImageData(data, 380, 380), 0, 0);
      const canvas = Object.assign(document.createElement('canvas'), { width: o.width, height: o.height });
      const context = canvas.getContext('2d');
      context.fillStyle = o.background;
      context.fillRect(0, 0, o.width, o.height);
      context.fillStyle = '#123';
      context.font = `${Math.round(o.height / 40)}px sans-serif`;
      for (let line = 1; line < 40; line += 2) context.fillText('Some text that is on the page, above and below the picture. '.repeat(3), 10, (line * o.height) / 40);
      context.imageSmoothingEnabled = o.isSmooth;
      context.imageSmoothingQuality = 'high';
      const half = 190 * o.size;
      context.translate(o.x + half, o.y + half);
      context.rotate((o.turn * Math.PI) / 180);
      context.drawImage(small, -half, -half, 2 * half, 2 * half);
      return canvas.toDataURL(`image/${o.type}`, 0.92).split(',')[1];
    },
    { pixels: pictures[picture], width, height, size, x, y, turn, background, type, isSmooth },
  );
  await page.close();
  writeFileSync(file, Buffer.from(base64, 'base64'));
  return file;
}

const sender = fileURLToPath(new URL('../../sender/dist/lux-sender.html', import.meta.url));

/** What the camera roll of a phone, or the desktop of a computer, holds after a screenshot of the sender page. */
async function senderPage(name, context) {
  const file = join(work, `${name}.png`);
  const opened = await browser.newContext(context);
  const page = await opened.newPage();
  await page.goto(pathToFileURL(sender).href);
  await page.waitForSelector('#stage img');
  await page.waitForTimeout(300);
  await page.screenshot({ path: file });
  const hash = (await page.textContent('#hash')).replace(/\s/g, '');
  await opened.close();
  return { file, hash };
}

// ---------- scenarios ----------

if (existsSync(sender)) {
  await run('sender', {
    async steps({ choose, check, frame, shot }) {
      const remarks = [];
      for (const [name, context] of [
        ['iphone', { viewport: { width: 393, height: 660 }, deviceScaleFactor: 3 }],
        ['laptop', { viewport: { width: 1440, height: 800 }, deviceScaleFactor: 2 }],
        ['monitor', { viewport: { width: 2560, height: 1300 }, deviceScaleFactor: 1 }],
      ]) {
        const { file, hash } = await senderPage(name, context);
        const since = Date.now();
        await choose(file);
        const arrived = await frame.waitForSelector('#result:not([hidden])', { timeout: 20000 }).then(() => true, () => false);
        if (!check(arrived, `${name}: no file, the page says "${await frame.textContent('#title')}"`)) continue;
        check((await frame.textContent('#r-hash')).replace(/\s/g, '') === hash, `${name}: the sender shows another hash`);
        remarks.push(`${name} ${((Date.now() - since) / 1000).toFixed(1)} s`);
        if (name === 'iphone') await shot('result');
        await frame.click('#again');
        await frame.click('#again');
      }
      return remarks.join(', ');
    },
  });
} else console.log('left out: the sender page has not been built');

/** Reads one screenshot after the other on the same page. */
async function readAll({ choose, receives, frame, report }, list, content = NOTE, name = 'note ключ.txt') {
  const remarks = [];
  for (const file of list) {
    const since = Date.now();
    await choose(file);
    if (!(await receives(content, name, 20))) return remarks.join(', ');
    const { photo } = await report();
    remarks.push(`${photo.size.width} × ${photo.size.height} in ${((Date.now() - since) / 1000).toFixed(1)} s`);
    await frame.click('#again');
    await frame.click('#again');
  }
  return remarks.join(', ');
}

await run('sizes', {
  steps: async (tools) =>
    readAll(tools, [
      await screenshot('one', { width: 1366, height: 768, size: 1, at: [817, 101] }),
      await screenshot('two', { width: 2560, height: 1440, size: 2, at: [3, 641], background: '#000' }),
      await screenshot('zoomed', { width: 2000, height: 1500, size: 2.63, at: [500.4, 300.7], isSmooth: true }),
    ]),
});

await run('large', {
  steps: async (tools) =>
    readAll(tools, [
      await screenshot('wide', { width: 3440, height: 1440, size: 1, at: [2977, 1013] }),
      await screenshot('five', { width: 5120, height: 2880, size: 2, at: [2301, 1207], background: '#b5b5b5' }),
      await screenshot('scrolled', { width: 1290, height: 7000, size: 3, at: [75, 5113] }),
      await screenshot('narrow', { width: 390, height: 9000, size: 1, at: [5, 5113] }),
    ]),
});

await run('full', {
  steps: async (tools) =>
    readAll(
      tools,
      [
        await screenshot('full-one', { picture: 'full', width: 1920, height: 1080, size: 1, at: [771, 333] }),
        await screenshot('full-48', { picture: 'full', width: 8064, height: 6048, size: 14, at: [1301, 377], type: 'jpeg', isSmooth: true }),
      ],
      FULL,
      'full.bin',
    ),
});

// Small in a large photo, and at an angle: the reader finds it all the same, in a view of the whole photo that is much smaller. If it did not,
// the picture would lie whole in one of the parts that come next; photo.test.mjs checks that.
await run('turned', {
  steps: async (tools) =>
    readAll(tools, [
      await screenshot('turned-24', { width: 5712, height: 4284, size: 3.4, at: [3710, 2017], turn: 137, type: 'jpeg', isSmooth: true }),
      await screenshot('turned-48', { width: 8064, height: 6048, size: 4.42, at: [827, 2456], turn: 43, type: 'jpeg', isSmooth: true }),
    ]),
});

await run('files', {
  async steps({ choose, check, title, settled, receives, shot, frame }) {
    const picture = await screenshot('picture', { width: 1000, height: 900, size: 2, at: [100, 100] });
    const nothing = await screenshot('nothing', { width: 1200, height: 900, size: 0.01, at: [5, 5] });
    const wall = await screenshot('wall', { width: 1200, height: 900, size: 0.01, at: [5, 5], type: 'jpeg' });
    const cut = await screenshot('cut', { width: 1170, height: 2532, size: 3, at: [15, 1600] }); // the page was not scrolled far enough
    const small = await screenshot('small', { picture: 'full', width: 1200, height: 900, size: 0.9, at: [300, 200], isSmooth: true });
    const zoomed = await screenshot('zoomed-full', { picture: 'full', width: 1200, height: 900, size: 1.1, at: [300, 200], isSmooth: true });
    const other = await screenshot('other', { width: 1200, height: 900, size: 2, at: [100, 100], type: 'jpeg' });
    const files = { pdf: `%PDF-1.7${' and so on'.repeat(200)}`, broken: readFileSync(picture).subarray(0, 135), empty: '' };
    const paths = Object.fromEntries(
      Object.entries(files).map(([name, content]) => {
        const path = join(work, `${name}.png`);
        writeFileSync(path, content);
        return [name, path];
      }),
    );
    for (const [chosen, expected] of [
      [[paths.pdf], 'That photo cannot be opened'],
      [[paths.broken], 'That photo did not arrive'],
      [[paths.empty], 'That photo did not arrive'],
      [[wall], 'No picture was found in that photo'],
      [[nothing], 'No picture was found in that screenshot'],
      [[cut], 'No picture was found in that screenshot'],
      [[small], 'The picture is too small in the screenshot'],
      [[zoomed], 'The screenshot is not sharp enough'],
      [[nothing, paths.broken], 'No picture was found in these screenshots'],
    ]) {
      await choose(...chosen);
      await settled();
      check((await title()) === expected, `${chosen}: the page says "${await title()}"`);
      check(await frame.isVisible('#photos-label'), 'there is no way to choose another one');
    }
    await shot('nothing');
    // What was read before belongs to another picture, and does not get in the way of this one.
    await choose(zoomed);
    await settled();
    await choose(other);
    await receives(NOTE, 'note ключ.txt');
    await frame.click('#again');
    await frame.click('#again');
    await choose(paths.pdf, nothing, picture, nothing);
    await receives(NOTE, 'note ключ.txt');
    await shot('result');
    check((await frame.textContent('#r-text')).startsWith('Grüße – ключ, 鍵, 🔑.'), 'the text is not shown');
    await frame.click('#copy');
    check((await frame.evaluate(() => navigator.clipboard.readText())) === NOTE.toString(), 'another text was copied');
    check((await frame.textContent('#copy')) === 'Copied', 'nothing says that the text was copied');
    await frame.click('#again');
    check(await frame.isVisible('#camera'), 'a copied text needs no second tap');
  },
});

await run('foreign', {
  async steps({ choose, check, title, detail, report, settled, receives, frame }) {
    // Sharpness is not what it lacks, and another screenshot of it would end the same way: the page says so, and keeps nothing of it.
    await choose(await screenshot('foreign', { picture: 'foreign', width: 1366, height: 768, size: 1, at: [493, 194] }));
    await settled(60);
    check((await title()) === 'This picture cannot be read by this page', `the page says "${await title()}"`);
    check(/^The picture is clear.*Make it again with the Lux sender that belongs to this page\.$/.test(await detail()), `it goes on with "${await detail()}"`);
    check(!(await frame.isVisible('#signal')), 'something of that picture is kept');
    check(await frame.isVisible('#photos-label'), 'there is no way to choose another one');
    const { error } = await report();
    check(/^picture: clear, and no file \(9\.00 of 9 bits\)$/.test(error), `the details say "${error}"`);
    await choose(await screenshot('ours', { picture: 'full', width: 1366, height: 768, size: 1, at: [493, 194] }));
    await receives(FULL, 'full.bin');
  },
});

await browser.close();
finished();
