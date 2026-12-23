// Opens the built sender page in Chromium and checks what is really on screen:
//
//   - the code, quiet zone included, is never wider than 380 px, at several pixel ratios and window widths;
//   - every module is the same whole number of device pixels, pure black or pure white, and the picture is
//     exactly the QR code of the frame it claims to be (read back from a screenshot, not from the canvas);
//   - while playing, every code stays up for the same whole number of display refreshes, the right one;
//   - the keyboard focus ring is drawn on the control that has the focus;
//   - what is sent is what was chosen last, and messages go away when they no longer apply;
//   - on a phone, the controls are large enough for a thumb, and the code is in view again after a choice.
//
//   node tools/sim/check-sender.mjs [--page sender/dist/agqr-sender.html] [--shot DIR] [--lenient-timing]
//
// --lenient-timing reports uneven holds without failing: on a busy shared machine (CI) the browser itself
// skips refreshes, which says nothing about the page. The codes still have to change, in order.

import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildEnvelope, Transmission, QUIET_ZONE_MODULES, frameGeometry } from '../../sender/src/core/index.js';
import { numericQR } from '../../sender/src/qr.js';
import { withSafariLock } from './safari-lock.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { PNG } = require('pngjs');

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const args = process.argv.slice(2);
const option = (name, fallback) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback);
const pageUrl = pathToFileURL(resolve(option('page', join(root, 'sender', 'dist', 'agqr-sender.html')))).href;
const shotDir = option('shot', null);
const lenientTiming = args.includes('--lenient-timing');

let failures = 0;
function check(ok, message) {
  if (!ok) {
    failures++;
    console.log(`  FAIL ${message}`);
  }
  return ok;
}

function sampleBytes() {
  const out = new Uint8Array(102400);
  let x = 2026;
  for (let i = 0; i < out.length; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    out[i] = x >>> 24;
  }
  return out;
}

/**
 * Compares what the browser painted with the module matrix the frame must have.
 * @param png     screenshot of the viewport, in device pixels
 * @param place   device-pixel position of the canvas in that screenshot
 * @param verify  called with a condition and what it means when it does not hold
 */
function verifyPicture(png, place, info, expected, verify) {
  const { codePx, pxPerModule } = info;
  const [canvasW, canvasH] = info.canvasPx;
  const [left, top] = info.codeOriginPx;
  const total = expected.size + 2 * QUIET_ZONE_MODULES;
  if (!verify(place.x >= 0 && place.y >= 0 && place.x + canvasW <= png.width && place.y + canvasH <= png.height, 'the canvas is not fully inside the screenshot')) return;
  let wrong = 0;
  let grey = 0;
  for (let y = 0; y < canvasH; y++) {
    for (let x = 0; x < canvasW; x++) {
      const p = ((place.y + y) * png.width + place.x + x) * 4;
      const value = png.data[p];
      if ((value !== 0 && value !== 255) || png.data[p + 1] !== value || png.data[p + 2] !== value) grey++;
      const row = Math.floor((y - top) / pxPerModule) - QUIET_ZONE_MODULES;
      const col = Math.floor((x - left) / pxPerModule) - QUIET_ZONE_MODULES;
      const inside = row >= 0 && col >= 0 && row < expected.size && col < expected.size;
      const dark = inside && expected.modules[row * expected.size + col] === 1;
      if ((value < 128) !== dark) wrong++;
    }
  }
  verify(grey === 0, `${grey} screen pixels are not pure black or white (the browser resampled the code)`);
  verify(wrong === 0, `${wrong} screen pixels differ from the expected QR code`);
  verify(codePx === total * pxPerModule, `code is ${codePx} device px, expected ${total} modules x ${pxPerModule}`);
}

const sample = sampleBytes();
const blob = buildEnvelope({ content: sample, name: 'sample-100KiB.bin', mime: 'application/octet-stream' }).blob;
const settle = (page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));

// A real device scale factor, not an emulated one: under emulation Chromium lays out and snaps in CSS
// pixels, which is not what a high-density display does.
console.log('Width and pixel accuracy');
async function checkWindow(dpr, width) {
  const scaled = await chromium.launch({ args: [`--force-device-scale-factor=${dpr}`, `--window-size=${width},900`] });
  const context = await scaled.newContext({ viewport: null });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
  await page.goto(pageUrl);
  await page.evaluate(() => window.agqrSender.ready);
  await page.evaluate(() => window.agqrSender.pause());
  const ratio = await page.evaluate(() => devicePixelRatio);
  check(Math.abs(ratio - dpr) < 1e-6, `asked for pixel ratio ${dpr}, the page sees ${ratio}`);
  const summary = [];
  for (const [version, devicePixels] of [[25, false], [17, false], [40, false], [25, true]]) {
    await page.evaluate(
      ([v, dp]) => {
        const box = document.getElementById('device-pixels');
        if (box.checked !== dp) box.click();
        window.agqrSender.tune(v, 12);
        window.agqrSender.show(v + 100);
        document.getElementById('code').scrollIntoView({ block: 'center' });
      },
      [version, devicePixels],
    );
    await settle(page);
    const info = await page.evaluate(() => window.agqrSender.info());
    const label = `dpr ${dpr}, window ${width}, version ${version}${devicePixels ? ', device-pixel limit' : ''}`;
    let clean = true;
    const verify = (ok, message) => {
      if (!check(ok, `${label}: ${message}`)) clean = false;
      return ok;
    };
    const modules = frameGeometry(version).modules;
    const limitDevicePx = devicePixels ? 380 : 380 * dpr;
    const smaller = Math.min(...info.canvasPx);
    verify(!info.error, `page shows an error: ${info.error}`);
    verify(Number.isInteger(info.pxPerModule) && info.pxPerModule >= 1, `${info.pxPerModule} device px per module`);
    verify(info.codePx <= limitDevicePx + 1e-6, `code is ${info.codePx} device px wide, limit ${limitDevicePx}`);
    verify(info.cssWidth <= 380 + 1e-9, `code is ${info.cssWidth} CSS px wide`);
    // the element's measured width carries the browser's 1/64-pixel layout rounding; the code's own width (above) is exact
    verify(info.canvasCssWidth <= 380 + 1 / 64, `canvas element is ${info.canvasCssWidth} CSS px wide`);
    verify(info.codePx <= smaller, `code ${info.codePx} does not fit the canvas ${info.canvasPx}`);
    const best = Math.floor(Math.min(limitDevicePx, smaller) / modules);
    verify(info.pxPerModule === best, `${info.pxPerModule} px per module, the largest that fits is ${best}`);
    verify(!info.quickMask && info.shown === version + 100, `unexpected state (code ${info.shown}, quick mask ${info.quickMask})`);
    const place = await page.evaluate(() => {
      const rect = document.getElementById('code').getBoundingClientRect();
      return {
        x: Math.round(rect.left * devicePixelRatio),
        y: Math.round(rect.top * devicePixelRatio),
        width: Math.round(rect.right * devicePixelRatio) - Math.round(rect.left * devicePixelRatio),
        height: Math.round(rect.bottom * devicePixelRatio) - Math.round(rect.top * devicePixelRatio),
      };
    });
    verify(place.width === info.canvasPx[0] && place.height === info.canvasPx[1], `canvas backing store ${info.canvasPx}, painted on ${place.width}x${place.height} device px`);
    const expected = numericQR(new Transmission(blob, version).frameDigits(version + 100), version);
    verifyPicture(PNG.sync.read(await page.screenshot()), place, info, expected, verify);
    const scrolls = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    verify(!scrolls, `the page scrolls sideways`);
    if (clean) summary.push(`v${version}${devicePixels ? ' (device px)' : ''} ${info.pxPerModule}x${modules}=${info.codePx}`);
    else console.log(`  FAILED ${label}`);
  }
  check(errors.length === 0, `dpr ${dpr}, window ${width}: script errors: ${errors.join(' | ')}`);
  console.log(`  dpr ${dpr}, window ${width}: ${summary.join(', ')} device px`);
  await scaled.close();
}

const windows = [];
for (const dpr of [1, 1.25, 1.5, 1.75, 2, 2.625, 3]) {
  for (const width of [1280, 1037, 700, 393, 360, 320]) windows.push([dpr, width]);
}
// Side by side, but not more browsers than the machine can serve.
await Promise.all(
  Array.from({ length: Math.max(1, Math.min(4, availableParallelism() - 1)) }, async () => {
    while (windows.length > 0) await checkWindow(...windows.shift());
  }),
);

const browser = await chromium.launch();
console.log('Keyboard focus');
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  await page.goto(pageUrl);
  await page.evaluate(() => window.agqrSender.ready);
  const seen = [];
  for (let presses = 0; presses < 40; presses++) {
    await page.keyboard.press('Tab');
    const state = await page.evaluate(() => {
      const active = document.activeElement;
      if (!active || active === document.body) return null;
      const visible = (e) => e.offsetWidth * e.offsetHeight > 4 && getComputedStyle(e).opacity !== '0';
      const outlined = [...document.querySelectorAll('*')].filter((e) => getComputedStyle(e).outlineStyle === 'solid' && visible(e));
      const name = (e) => e.id || e.textContent.trim().slice(0, 30) || e.tagName;
      // A visually hidden input shows its focus on its label, or on what stands for it inside the label.
      const own = (e) => e === active || [...(active.labels || [])].some((label) => label === e || label.contains(e));
      return { active: name(active), ringed: outlined.map(name), right: outlined.length === 1 && own(outlined[0]) };
    });
    if (!state || seen.includes(state.active)) break;
    seen.push(state.active);
    check(state.right, `focus is on "${state.active}", but the ring is on ${JSON.stringify(state.ringed)}`);
  }
  check(seen.length >= 6, `the Tab key only reaches ${seen.length} controls`);
  console.log(`  Tab goes through: ${seen.join(', ')}`);
  await context.close();
}

console.log('Choices and messages');
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  await page.goto(pageUrl);
  await page.evaluate(() => window.agqrSender.ready);
  const info = () => page.evaluate(() => window.agqrSender.info());
  const until = (name) => page.waitForFunction((n) => window.agqrSender.info().name === n, name, { timeout: 5000 }).catch(() => {});

  // Files called slow… take a second to read, as from a network share; slow-broken fails at the end of it.
  await page.evaluate(() => {
    const read = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = async function () {
      if (this instanceof File && this.name.startsWith('slow')) {
        await new Promise((done) => setTimeout(done, 1000));
        window.slowReads = (window.slowReads || 0) + 1;
        if (this.name.startsWith('slow-broken')) throw new Error('unreadable');
      }
      return read.call(this);
    };
    document.getElementById('text-toggle').click();
  });
  for (const [index, slow] of ['slow.bin', 'slow-broken.bin'].entries()) {
    await page.setInputFiles('#file', { name: slow, mimeType: 'application/octet-stream', buffer: Buffer.alloc(500, 1) });
    await page.fill('#text', `newer than ${slow}`);
    await page.click('#text-send');
    await until('message.txt');
    await page.waitForFunction((n) => window.slowReads === n, index + 1);
    await page.waitForTimeout(150);
    const now = await info();
    check(now.name === 'message.txt', `${slow}, chosen before the text, replaced it when it had been read`);
    check(now.error === '', `${slow} was replaced by a newer choice, but its message is shown: ${now.error}`);
  }
  await page.setInputFiles('#file', { name: 'slow.bin', mimeType: 'application/octet-stream', buffer: Buffer.alloc(500, 1) });
  await until('slow.bin');
  check((await info()).name === 'slow.bin', 'a slow file that is the latest choice was not sent');

  // The message about a narrow window goes when the window is wide enough, and hides no other one for good.
  const resize = async (width) => {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(150);
  };
  await page.evaluate(() => window.agqrSender.tune(40, 12));
  await resize(120);
  check(/too narrow/.test((await info()).error), 'no message in a window that is too narrow for the code');
  check((await page.textContent('#width-px')) === '—', 'a width is shown for a code that is not drawn');
  await resize(1280);
  check((await info()).error === '', 'the message about a narrow window stays in a wide one');
  await page.evaluate(() => {
    const bytes = new Uint8Array(28 * 65536); // random: it must not compress
    for (let at = 0; at < bytes.length; at += 65536) crypto.getRandomValues(bytes.subarray(at, at + 65536));
    return window.agqrSender.load(bytes, 'large.bin');
  });
  await page.evaluate(() => window.agqrSender.tune(10, 12));
  check(/limit/.test((await info()).error), 'no message for a file that is too large at this code size');
  await page.evaluate(() => document.getElementById('device-pixels').click());
  check(/limit/.test((await info()).error), 'changing the pixel unit hides that the file is too large');
  await page.evaluate(() => document.getElementById('device-pixels').click());

  // Text can be dragged into the text box; a link dropped elsewhere must not open in place of the page.
  const dropped = await page.evaluate(() => {
    const drag = (target, type) => {
      const dataTransfer = new DataTransfer();
      dataTransfer.setData('text/plain', 'dragged words');
      return !target.dispatchEvent(new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true }));
    };
    const box = document.getElementById('text');
    return { box: ['dragenter', 'dragover', 'drop'].map((t) => drag(box, t)), page: ['dragover', 'drop'].map((t) => drag(document.body, t)) };
  });
  check(dropped.box.every((prevented) => !prevented), 'text dragged into the text box is swallowed');
  check(dropped.page.every((prevented) => prevented), 'text or a link dropped on the page is left to the browser');

  const spoken = await page.evaluate(() => !!document.getElementById('seq').closest('output, [aria-live], [role=status]'));
  check(!spoken, 'screen readers are told to read out the counter at every code');
  await context.close();
}

console.log('On a phone');
{
  const context = await browser.newContext({ viewport: { width: 390, height: 664 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
  const page = await context.newPage();
  await page.goto(pageUrl);
  await page.evaluate(() => window.agqrSender.ready);
  const status = await page.textContent('#status');
  check(/press Play/.test(status), `where less motion is wanted the code stands still, but the page only says "${status.trim()}"`);
  await page.tap('#text-toggle');
  const size = await page.evaluate(() => parseFloat(getComputedStyle(document.getElementById('text')).fontSize));
  check(size >= 16, `the text box has ${size} px type: below 16 px an iPhone zooms in, and the code is cut off`);
  const low = await page.evaluate(() => [...document.querySelectorAll('.button')].filter((e) => e.offsetHeight > 0 && e.offsetHeight < 44).map((e) => `${e.textContent} (${e.offsetHeight} px)`));
  check(low.length === 0, `too low for a thumb: ${low.join(', ')}`);
  for (const [what, choose] of [
    ['a text', async () => { await page.fill('#text', 'from a phone'); await page.tap('#text-send'); }],
    ['the sample', () => page.tap('#sample')],
    ['a file', () => page.setInputFiles('#file', { name: 'chosen.bin', mimeType: 'application/octet-stream', buffer: Buffer.alloc(500, 1) })],
  ]) {
    await page.evaluate(() => document.getElementById('sample').scrollIntoView({ block: 'center' }));
    await choose();
    await page.waitForTimeout(300);
    const { top, bottom, height } = await page.evaluate(() => {
      const box = document.getElementById('code').getBoundingClientRect();
      return { top: box.top, bottom: box.bottom, height: innerHeight };
    });
    check(top >= 0 && bottom <= height, `after choosing ${what}, the code is out of view: ${Math.round(top)} to ${Math.round(bottom)} of ${height} px`);
  }
  if (shotDir) await page.screenshot({ path: join(shotDir, 'sender-phone.png'), fullPage: true });
  await context.close();
}

console.log('Screen lock');
{
  const page = await browser.newPage();
  await page.addInitScript(withSafariLock);
  await page.goto(pageUrl);
  await page.evaluate(() => window.agqrSender.ready);
  const holds = async (count, when) => {
    const isSo = await page.waitForFunction((wanted) => window.locks === wanted, count, { timeout: 2000 }).then(() => true, () => false);
    check(isSo, `${when}, ${await page.evaluate(() => window.locks)} locks keep the screen on, not ${count}`);
  };
  await holds(0, 'before the first tap');
  await page.click('#sample');
  await holds(1, 'after a tap');
  await page.click('#toggle');
  await holds(0, 'paused');
  await page.waitForTimeout(1200); // longer than a tap counts
  await page.evaluate(() => window.agqrSender.play());
  await holds(1, 'playing again');
  await page.close();
}

console.log('Cadence');
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  await page.goto(pageUrl);
  await page.evaluate(() => window.agqrSender.ready);
  for (const [version, rate] of [[25, 12], [25, 20], [17, 10], [40, 12], [25, 30]]) {
    const result = await page.evaluate(
      ([v, r]) =>
        new Promise((done) => {
          window.agqrSender.tune(v, r);
          window.agqrSender.play();
          const holds = [];
          let last = -1;
          let run = 0;
          let backwards = 0;
          let frames = 0;
          const started = performance.now();
          const watch = () => {
            const shown = window.agqrSender.info().shown;
            frames++;
            if (shown !== last) {
              if (shown < last) backwards++;
              if (last >= 0 && holds.length < 400) holds.push(run);
              last = shown;
              run = 0;
            }
            run++;
            if (performance.now() - started < 4000) requestAnimationFrame(watch);
            else done({ holds: holds.slice(3), backwards, frames, info: window.agqrSender.info(), seconds: (performance.now() - started) / 1000 });
          };
          requestAnimationFrame(watch);
        }),
      [version, rate],
    );
    const counts = {};
    for (const hold of result.holds) counts[hold] = (counts[hold] || 0) + 1;
    const expectedHold = result.info.hold;
    const good = (counts[expectedHold] || 0) / Math.max(1, result.holds.length);
    const label = `version ${version} at ${rate}/s`;
    // The page says how long it holds a code; that has to be the whole number of refreshes nearest to the rate.
    const nearest = Math.max(2, Math.round(result.info.refreshHz / rate));
    check(expectedHold === nearest, `${label}: a code is held for ${expectedHold} refreshes where ${nearest} would come closest`);
    const uneven = `${label}: only ${Math.round(good * 100)}% of codes were up for exactly ${expectedHold} refreshes: ${JSON.stringify(counts)}`;
    if (lenientTiming && good < 0.9) console.log(`  note (not a failure here): ${uneven}`);
    else check(good >= 0.9, uneven);
    if (!lenientTiming) check(Math.min(...result.holds) >= 2, `${label}: a code was up for a single refresh`);
    // However slow the machine is, the codes have to change, and in order.
    const perSecond = result.holds.length / result.seconds;
    check(perSecond <= 1.3 * rate, `${label}: ${perSecond.toFixed(1)} codes per second were shown, too fast for a camera`);
    check(perSecond >= rate / 5, `${label}: only ${perSecond.toFixed(1)} codes per second were shown`);
    check(result.backwards === 0, `${label}: the code numbers went backwards ${result.backwards} times`);
    console.log(
      `  ${label}: display ${result.info.refreshHz.toFixed(1)} Hz, ${expectedHold} refreshes per code = ${result.info.actualRate.toFixed(2)}/s; ` +
        `holds ${JSON.stringify(counts)}; build ${result.info.buildMs.toFixed(1)} ms per code${result.info.quickMask ? ', fixed mask rotation' : ''}`,
    );
  }
  if (shotDir) {
    mkdirSync(shotDir, { recursive: true });
    await page.evaluate(() => {
      window.agqrSender.tune(25, 12);
      window.agqrSender.pause();
    });
    writeFileSync(join(shotDir, 'sender-desktop.png'), await page.screenshot({ fullPage: true }));
  }
  await context.close();
}

if (shotDir) {
  const context = await browser.newContext({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 3 });
  const page = await context.newPage();
  await page.goto(pageUrl);
  await page.evaluate(() => window.agqrSender.ready);
  await page.evaluate(() => window.agqrSender.pause());
  writeFileSync(join(shotDir, 'sender-phone.png'), await page.screenshot({ fullPage: true }));
  await context.close();
}

await browser.close();
if (failures) {
  console.log(`${failures} check(s) failed`);
  process.exit(1);
}
console.log('all sender checks passed');
