// The scanner page in Chromium, on a pretended phone (phone.mjs) whose camera looks at a picture on a screen: how a person scans with it.
//
//   node still/scanner/test/check-page.mjs [--only NAME[,NAME…]] [--shot DIR]
//
// Needs the built page. See check-advice.mjs for what the page says meanwhile, check-trouble.mjs for what can go wrong, and
// check-camera.mjs for photos as a real camera takes them.

import { readFileSync } from 'node:fs';
import { packPayload } from '../../js/payload.js';
import { photo, testBytes } from '../../test/pictures.mjs';
import { finished, pause, pngFile, run } from './browser.mjs';
import { endlessPicture, pictureOf, withPhone } from './phone.mjs';

const NOTE = Buffer.from('Grüße – ключ, 鍵, 🔑.\nThis is what was in the picture.\n');
const IMAGE = readFileSync(pngFile('image', { data: testBytes(4 * 50 * 50, 8).map((v, i) => (i % 4 === 3 ? 255 : v)), width: 50, height: 50 }));
const pictures = { note: pictureOf(NOTE, 'note ключ.txt', 'text/plain'), image: pictureOf(IMAGE, 'image.png', 'image/png'), endless: endlessPicture() };

const READING = 'Hold still';

/** The corners of the outline in the finder, and where they should be: the scene is centred and not turned. */
const outline = (frame) =>
  frame.evaluate(() => {
    const drawn = document.querySelector('#found .outline').getAttribute('points').split(' ').map((point) => point.split(',').map(Number));
    const { size, x, y, side } = window.scene;
    const zoom = window.asked.zooms.length ? window.asked.zooms.at(-1).zoom.ideal : 1;
    const at = (sx, sy) => [50 + (100 * (x * zoom + sx * 190 * size * zoom)) / side, 50 + (100 * (y * zoom + sy * 190 * size * zoom)) / side];
    return { drawn, expected: [at(-1, -1), at(1, -1), at(1, 1), at(-1, 1)], isShown: document.getElementById('found').classList.contains('in-view') };
  });

/** Whether every corner that is expected has one that is drawn: the reader is free to begin with any of them. */
const isAround = ({ drawn, expected, isShown }) => isShown && expected.every(([x, y]) => drawn.some(([a, b]) => Math.hypot(a - x, b - y) < 1));

/** Loads the page anew, with a picture that can be read, and scans it. */
async function scanAnew(page, scene = {}) {
  await page.reload();
  await page.waitForFunction(() => window.luxScanner);
  await page.evaluate((changes) => Object.assign(window.scene, changes), { picture: 'note', ...scene });
  await page.click('#camera');
}

await run('upright', {
  before: [withPhone(pictures)],
  async steps({ page, frame, check, says, receives, report, fits, shot }) {
    await fits('start', { mayScroll: true });
    await frame.evaluate(() => Object.assign(window.scene, { picture: 'endless', x: 40, y: -30 }));
    await frame.click('#camera');
    await says(READING);
    await frame.waitForFunction(() => document.getElementById('found').classList.contains('in-view'));
    const found = await outline(frame);
    check(isAround(found), `the outline is not around the picture: ${JSON.stringify(found)}`);
    await fits('reading');
    await shot('reading');
    const { cameras, zooms, locks } = await frame.evaluate(() => window.asked);
    const { facingMode, width, height, frameRate } = cameras[0].video;
    check(facingMode.ideal === 'environment' && width.ideal === 4032 && height.ideal === 3024 && frameRate.ideal === 30, `it asks for ${JSON.stringify(cameras[0])}`);
    check(cameras.length === 2 && cameras[1].video.deviceId.exact === 'main' && cameras[1].video.width.ideal === 4032, `it does not go on with the main lens: ${JSON.stringify(cameras)}`);
    check(zooms.length === 1 && zooms[0].zoom.ideal === 2 && zooms[0].width.ideal === 4032, `it zooms with ${JSON.stringify(zooms)}`);
    check(locks === 1, `${locks} locks keep the screen on`);
    await scanAnew(page, { x: 40, y: -30 });
    const file = await receives(NOTE, 'note ключ.txt');
    if (!file) return '';
    await fits('result', { mayScroll: true });
    await shot('result');
    const left = await frame.evaluate(() => ({ on: window.asked.tracks.filter(({ readyState }) => readyState === 'live').length, frames: window.asked.openFrames, locks: window.asked.locks }));
    check(left.on === 0 && left.frames === 0 && left.locks === 0, `left behind: ${JSON.stringify(left)}`);
    const { pixels, camera } = await report();
    check(pixels.way === 'planes' && pixels.turn === 90, `read as ${JSON.stringify(pixels)}`);
    check(camera.label === 'Rückkamera' && camera.nearest === 0.15, `the details say ${JSON.stringify(camera)}`);
    return `${file.photos} photos, ${file.took.toFixed(1)} s`;
  },
});

for (const turn of [0, 180, 270]) {
  await run(`turned-${turn}`, {
    before: [withPhone(pictures, { turn, size: 2.1 })],
    async steps({ frame, check, says, report }) {
      await frame.evaluate(() => Object.assign(window.scene, { picture: 'endless', x: 40, y: -30 }));
      await frame.click('#camera');
      await says(READING);
      await frame.waitForFunction(() => window.luxScanner.report().pixels.turn !== null);
      await frame.waitForFunction(() => document.getElementById('found').classList.contains('in-view'));
      const found = await outline(frame);
      check(isAround(found), `the outline is not around the picture: ${JSON.stringify(found)}`);
      check((await report()).pixels.turn === turn, `it takes the turn for ${(await report()).pixels.turn}`);
    },
  });
}

await run('canvas', {
  before: [withPhone(pictures, { turn: null }), [() => (window.cannotZoom = true)]],
  async steps({ page, frame, check, receives, report }) {
    await frame.evaluate(() => Object.assign(window.scene, { picture: 'endless', size: 4.2 }));
    await frame.click('#camera');
    await frame.waitForFunction(() => document.getElementById('found').classList.contains('in-view'));
    const found = await outline(frame);
    check(isAround(found), `the outline is not around the picture: ${JSON.stringify(found)}`);
    check(!(await frame.isVisible('#zoom')), 'there is a choice of zooms that this camera has not');
    await scanAnew(page, { size: 4.2 });
    await receives(NOTE, 'note ключ.txt');
    check((await report()).pixels.way === 'canvas', 'it was not read through a canvas');
  },
});

await run('next', {
  before: [withPhone(pictures)],
  async steps({ frame, check, says, receives, detail, report, saved, shot }) {
    const signal = () => frame.evaluate(() => (document.getElementById('signal').hidden ? '' : document.getElementById('progress').getAttribute('aria-valuetext')));
    await frame.evaluate(() => (window.scene.picture = 'endless'));
    await frame.click('#camera');
    await frame.waitForFunction(() => window.luxScanner.report().count >= 2, null, { timeout: 15000 });
    await frame.click('#stop');
    await says('Stopped');
    check(/is kept/.test(await detail()) && /^[1-9]\d %, [2-9] photos added$/.test(await signal()), `after Stop: "${await detail()}", "${await signal()}"`);
    await shot('stopped');

    // the first picture is given up for another one
    await frame.click('#forget');
    check((await signal()) === '', `after Start over it still says "${await signal()}"`);
    await frame.evaluate(() => (window.scene.picture = 'note'));
    await frame.click('#camera');
    if (!(await receives(NOTE, 'note ключ.txt'))) return;
    await frame.click('#again');
    check(/^Not saved yet/.test(await frame.textContent('#again')), 'a file that has not been saved is forgotten without a warning');
    await frame.click('#again');
    await says('Scan the next picture');
    await frame.evaluate(() => (window.scene.picture = 'image'));
    await frame.click('#camera');
    if (!(await receives(IMAGE, 'image.png'))) return;
    await frame.waitForFunction(() => document.getElementById('r-image').naturalWidth === 50, null, { timeout: 5000 }).catch(() => check(false, 'the received image is not shown'));
    const file = await saved('#save');
    check(file.name === 'image.png' && file.bytes.equals(IMAGE), 'the saved file is not the one that was sent');
    await frame.evaluate(() => (document.getElementById('details').open = true));
    await frame.click('#report');
    const text = await frame.evaluate(() => navigator.clipboard.readText());
    check(/^Lux scanner\nCamera: Rückkamera, 4032 × 3024/.test(text) && JSON.parse(text.split('\n').at(-1)).cameras.length === 4, `copied: ${text}`);
    check((await report()).error === '', `an error is left: ${(await report()).error}`);
  },
});

await run('frame', {
  path: 'frame',
  before: [withPhone(pictures)],
  async steps({ frame, check, receives, choose }) {
    check((await frame.evaluate(() => self.origin)) === 'null', 'the frame has an address');
    await frame.click('#camera');
    await receives(NOTE, 'note ключ.txt');
    const facts = () => frame.textContent('#r-facts');
    check(/ B · text\/plain · \d+ photos?/.test((await facts()).replaceAll('\u00a0', ' ')), `about the file it says ${await facts()}`);
    await frame.click('#again');
    await frame.click('#again');
    const { classIndex, payload } = packPayload({ content: NOTE, name: 'photo.txt', mime: 'application/octet-stream' });
    await choose(pngFile('photo', photo(classIndex, { payload, scale: 2, margin: 200 })));
    await receives(NOTE, 'photo.txt');
    check(/ B · 1 photo/.test((await facts()).replaceAll('\u00a0', ' ')), `about a file of no known type it says ${await facts()}`);
  },
});

finished();
