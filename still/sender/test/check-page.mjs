// Opens the built sender page in Chromium and checks what is really on the screen, and what the page does with what it is given.
//
//   node still/sender/test/check-page.mjs [SECTION ...] [--page FILE] [--shots DIR]
//
// The sections are the functions at the end of this file; without one, all of them run, which takes about two minutes. Needs Playwright
// with its Chromium. --page takes another file than the one in dist/, --shots writes pictures of the page at several sizes into DIR.

import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inflateRaw } from '../../../sender/src/core/inflate.js';
import { withSafariLock } from '../../../tools/sim/safari-lock.mjs';
import { SIDE, drawPicture } from '../../js/lux.js';
import { packPayload, unpackPayload } from '../../js/payload.js';
import { ADDED } from '../../js/reader.js';
import { newReader, sha256, testBytes as noise } from '../../test/pictures.mjs';
import { EASY_FILE_NAME, EASY_FILE_SIZE, TEST_FILE_NAME, testBytes } from '../src/test-file.js';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');
const { PNG } = require('pngjs');

const FIELD = 255; // red, green and blue of what surrounds the picture
const PLAIN = 'application/octet-stream';
const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args.splice(args.indexOf(name), 2)[1] : null);
const shotDir = option('--shots');
const pagePath = option('--page');
const ADDRESS = (pagePath ? pathToFileURL(resolve(pagePath)) : new URL('../dist/lux-sender.html', import.meta.url)).href;
const scratch = mkdtempSync(join(tmpdir(), 'lux-sender-'));

const pictureOf = (item) => {
  const { classIndex, payload } = packPayload(item);
  return drawPicture(classIndex, payload);
};
const TEST_PICTURE = pictureOf({ content: testBytes(), name: TEST_FILE_NAME, mime: PLAIN });

let checks = 0;
let failures = 0;
function check(isFine, message) {
  checks++;
  if (!isFine) {
    failures++;
    console.log(`  FAIL ${message}`);
  }
}
const same = (is, should, message) => check(is === should, `${message}: ${JSON.stringify(is)} instead of ${JSON.stringify(should)}`);
const like = (text, pattern, message) => check(pattern.test(text), `${message}: ${JSON.stringify(text)} is not like ${pattern}`);

// ---------- the browser ----------

const sessions = new WeakMap();
async function sessionOf(page) {
  if (!sessions.has(page)) sessions.set(page, await page.context().newCDPSession(page));
  return sessions.get(page);
}

/** What the window shows, in screen pixels. The screenshots of Playwright are cut off when the browser is zoomed in. */
async function screenshotOf(page) {
  const { data } = await (await sessionOf(page)).send('Page.captureScreenshot', { format: 'png' });
  return PNG.sync.read(Buffer.from(data, 'base64'));
}

const settle = (page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
const infoOf = (page) => page.evaluate(() => window.luxSender.info());

/** Whatever the page complains about, or asks of the network, is a failure. */
function watch(page) {
  page.on('pageerror', (error) => check(false, `error in the page: ${error}`));
  page.on('console', (message) => check(/screen-wake-lock is not allowed/.test(message.text()), `the page says: ${message.text()}`));
  page.on('request', (request) => check(/^(file|data|blob|about):/.test(request.url()), `the page asks for ${request.url()}`));
}

async function load(page) {
  watch(page);
  await page.goto(ADDRESS);
  await page.evaluate(() => window.luxSender.ready);
}

/** A window with real screen pixels: under emulation, Chromium puts everything onto whole CSS pixels, which no screen does. */
async function open({ ratio = 1, width = 1280, height = 800, prepare, launch = {}, ...options } = {}) {
  const browser = await chromium.launch({ args: [`--force-device-scale-factor=${ratio}`, `--window-size=${width},${height}`], ...launch });
  const context = await browser.newContext({ viewport: null, ...options });
  if (prepare) await context.addInitScript(prepare);
  const page = await context.newPage();
  await load(page);
  const cdp = await sessionOf(page);
  const { windowId } = await cdp.send('Browser.getWindowForTarget');
  const moveWindow = async (bounds) => {
    await cdp.send('Browser.setWindowBounds', { windowId, bounds });
    const { width: w, height: h } = bounds;
    if (w) await page.waitForFunction((size) => Math.abs(innerWidth - size[0]) <= 1 && Math.abs(innerHeight - size[1]) <= 1, [w, h]);
    await settle(page);
  };
  return { browser, page, cdp, moveWindow };
}

/** A phone or tablet as Chromium emulates it, or a computer. */
async function openDevice(browser, [width, height, ratio], isPhone = true) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: ratio, isMobile: isPhone, hasTouch: isPhone });
  const page = await context.newPage();
  await load(page);
  await settle(page);
  return page;
}

/**
 * Compares each screen pixel that the picture covers with what it has to be. With `isAlone`, all others have to be white.
 * `isWhole`: whether all of the picture has to be in view; null when that does not matter.
 */
async function checkPicture(page, label, { picture = TEST_PICTURE, isAlone = false, isWhole = true, offset = [0, 0], within = page } = {}) {
  await settle(page);
  const info = await infoOf(within);
  const room = await within.evaluate(() => Math.min(innerWidth, innerHeight));
  const png = await screenshotOf(page);
  const { ratio, pixels: k, width } = info;
  const side = SIDE * k;
  const possible = Math.floor(Math.min(ratio, (room * ratio) / SIDE) + 0.001);
  same(k, Math.max(1, possible), `${label}: screen pixels for each pixel of the picture`);
  check(Math.abs(width * ratio - side) < 0.01, `${label}: it is ${width} CSS pixels wide`);
  if (ratio >= 1) check(width <= 380.001, `${label}: it is wider than 380 pixels`);
  const x0 = Math.round(info.left * ratio + offset[0]);
  const y0 = Math.round(info.top * ratio + offset[1]);
  const white = [FIELD, FIELD, FIELD];
  const differs = (at, colours, from) => [0, 1, 2].some((c) => png.data[at + c] !== colours[from + c]);
  let seen = 0;
  let wrong = 0;
  let others = 0;
  for (let y = 0; y < png.height; y++) {
    for (let x = 0; x < png.width; x++) {
      const at = 4 * (y * png.width + x);
      if (x >= x0 && y >= y0 && x < x0 + side && y < y0 + side) {
        seen++;
        if (differs(at, picture, 4 * (Math.floor((y - y0) / k) * SIDE + Math.floor((x - x0) / k)))) wrong++;
      } else if (isAlone && differs(at, white, 0)) {
        others++;
      }
    }
  }
  same(wrong, 0, `${label}: wrong screen pixels`);
  same(others, 0, `${label}: screen pixels beside the picture that are not white`);
  if (isWhole !== null) same(seen === side * side, isWhole, `${label}: whether all of the picture is in view`);
  return { png, info };
}

/** What the scanner makes of a screenshot. */
let reader;
async function scan({ data, width, height }, label) {
  reader = reader || (await newReader());
  reader.reset();
  const isRead = reader.addRgba(data, width, height) === ADDED && reader.solve();
  check(isRead, `${label}: the reader does not read the screenshot`);
  return isRead ? unpackPayload(reader.payload(), inflateRaw) : null;
}

/** Drops files onto the page as the system does it. */
async function drop(cdp, paths, at = { x: 200, y: 120 }) {
  const data = { items: [], files: paths, dragOperationsMask: 1 };
  for (const type of ['dragEnter', 'dragOver', 'drop']) await cdp.send('Input.dispatchDragEvent', { type, ...at, data });
}

function fileWith(name, content) {
  const path = join(scratch, name);
  writeFileSync(path, content);
  return path;
}

// ---------- the sections ----------

/** The picture covers whole screen pixels, in windows of every shape, after scrolling, and alone. */
async function drawing() {
  for (const ratio of [1, 1.25, 1.5, 1.75, 2, 2.625, 3]) {
    const { browser, page, moveWindow } = await open({ ratio });
    for (const [width, height] of [[1280, 800], [1037, 701], [393, 760], [760, 393], [320, 640]]) {
      await moveWindow({ width, height });
      const label = `ratio ${ratio}, window ${width} x ${height}`;
      const isWhole = width * ratio >= SIDE;
      const atFirst = height < 500 ? null : isWhole; // in a low window, one has to scroll to the picture
      const { info } = await checkPicture(page, label, { isWhole: atFirst });
      const isSmall = info.pixels < Math.floor(ratio);
      like(info.note, isWhole ? (isSmall ? /smaller and harder to read/ : /^$/) : /cannot be read/, `${label}: the note`);
      for (const y of [7.3, 41.9]) {
        await page.evaluate((to) => window.scrollTo(0, to), y);
        await checkPicture(page, `${label}, scrolled to ${y}`, { isWhole: atFirst });
      }
      await page.click('#only');
      await checkPicture(page, `${label}, picture only`, { isWhole, isAlone: true });
      await page.keyboard.press('Escape');
      await page.evaluate(() => document.getElementById('picture').scrollIntoView({ block: 'center' }));
      await checkPicture(page, `${label}, after picture only`, { isWhole });
      await page.evaluate(() => window.scrollTo(0, 0));
    }
    // something above the picture changes its height, or there is another picture
    await moveWindow({ width: 700, height: 900 });
    await page.evaluate(() => (document.querySelector('.lede').style.fontSize = '17.3px'));
    await checkPicture(page, `ratio ${ratio}, after the text above it has moved`);
    const content = noise(300, 7);
    await page.evaluate((bytes) => window.luxSender.load(bytes, 'small.bin'), [...content]);
    await checkPicture(page, `ratio ${ratio}, another picture`, { picture: pictureOf({ content, name: 'small.bin', mime: PLAIN }) });
    await browser.close();
  }
}

/** The zoom of the browser, set by a small extension, because no key does it here. Below 100 %, the picture can lose half of its width. */
async function zooming() {
  const extension = join(scratch, 'zoom');
  mkdirSync(extension);
  const manifest = { manifest_version: 3, name: 'zoom', version: '1', background: { service_worker: 'worker.js' } };
  writeFileSync(join(extension, 'manifest.json'), JSON.stringify(manifest));
  writeFileSync(join(extension, 'worker.js'), '');
  const parts = [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`];
  for (const screen of [1.25, 2]) {
    const context = await chromium.launchPersistentContext(join(scratch, `profile-${screen}`), {
      channel: 'chromium', // only the complete browser has extensions
      viewport: null,
      args: [...parts, `--force-device-scale-factor=${screen}`, '--window-size=1300,900'],
    });
    const worker = context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker'));
    const page = context.pages()[0];
    await load(page);
    for (const zoom of [1.1, 1.25, 1.5, 0.9, 0.8, 0.5, 1]) {
      await worker.evaluate(async (to) => {
        const [tab] = await chrome.tabs.query({ active: true });
        await chrome.tabs.setZoom(tab.id, to);
      }, zoom);
      await page.waitForFunction((ratio) => Math.abs(devicePixelRatio - ratio) < 0.01, screen * zoom);
      const label = `ratio ${screen}, zoom ${zoom}`;
      const { info } = await checkPicture(page, label);
      like(info.note, zoom < 1 ? /^The browser zoom is not at 100\s%/ : /^$/, `${label}: the note`);
    }
    await context.close();
  }
}

/** The window moves to screens with other pixels. */
async function screens() {
  const sizes = ['0,0 1600x1200 devicePixelRatio=1', '1600,0 2600x2000 devicePixelRatio=2.625', '0,1200 1600x1200 devicePixelRatio=1.5'];
  const layout = sizes.map((screen) => `{${screen}}`).join('');
  const launch = { channel: 'chromium', args: [`--screen-info=${layout}`, '--window-size=900,800'] };
  const { browser, page, cdp, moveWindow } = await open({ launch });
  for (const [left, top, ratio] of [[1700, 50, 2.625], [100, 1250, 1.5], [100, 50, 1], [1700, 60, 2.625]]) {
    await moveWindow({ left, top });
    await page.waitForFunction((expected) => Math.abs(devicePixelRatio - expected) < 0.01, ratio);
    await checkPicture(page, `on the screen with ratio ${ratio}`);
  }
  // some browsers say nothing when the ratio changes, and neither does this emulation of it
  const [width, height] = await page.evaluate(() => [innerWidth, innerHeight]);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1.5, mobile: false });
  await page.waitForTimeout(1200);
  const { ratio, pixels, width: size } = await infoOf(page);
  same([ratio.toFixed(2), pixels, size.toFixed(2)].join(), '1.50,1,253.33', 'another ratio that nobody has announced');
  await browser.close();
}

/** In a frame that has no address, may do nothing, and begins between two pixels. */
async function framed() {
  const quoted = readFileSync(new URL(ADDRESS), 'utf8').replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  const host = fileWith('host.html', `<!DOCTYPE html><meta charset="utf-8">
    <style>body { margin: 0 } iframe { position: absolute; left: 10.3px; top: 7.77px; width: 901.4px; height: 700.6px; border: 0 }</style>
    <iframe sandbox="allow-scripts" srcdoc="${quoted}"></iframe>`);
  for (const ratio of [1, 1.5, 2.625]) {
    const { browser, page } = await open({ ratio });
    await page.goto(`file://${host}`);
    const within = page.frames()[1];
    await within.waitForFunction(() => window.luxSender);
    await within.evaluate(() => window.luxSender.ready);
    same(await within.evaluate(() => self.origin), 'null', 'the frame has an address');
    const offset = [10.3, 7.77].map((at) => Math.round(at * ratio));
    await checkPicture(page, `in a frame, ratio ${ratio}`, { within, offset });
    await within.click('#only');
    await checkPicture(page, `in a frame, ratio ${ratio}, picture only`, { within, offset });
    await within.click('#stage', { position: { x: 5, y: 5 }, delay: 600 });
    same((await infoOf(within)).isAlone, false, 'a click in the frame brings the page back');
    await within.click('#save');
    await within.waitForFunction(() => document.getElementById('save-note').textContent);
    like(await within.textContent('#save-note'), /If it is not there, touch and hold/, 'the way out when nothing can be saved');
    await browser.close();
  }
}

/** What is chosen, typed or dropped gets into the picture, or the page says why not and keeps the last one. */
async function choosing() {
  const { browser, page, cdp } = await open();
  const text = (selector) => page.textContent(selector);
  /** Waits until something is as it should be. When that takes too long, the checks after it say what is there instead. */
  const until = (isSo, given) => page.waitForFunction(isSo, given, { timeout: 8000 }).catch(() => {});
  const shows = async (name, size, grade) => {
    await until((expected) => document.getElementById('name').textContent === expected, name);
    same(await text('#name'), name, 'the name of what is shown');
    same(await text('#size'), size, `${name}: its size`);
    like(await text('#demand'), new RegExp(`^${grade}\\. [A-Z]`), `${name}: how demanding it is`);
    same(await text('#error'), '', `${name}: an old message`);
  };
  const refuses = async (pattern, kept) => {
    await until(() => document.getElementById('error').textContent);
    const said = await text('#error');
    like(said, pattern, 'why it is refused');
    check(said.endsWith(` The picture still shows ${kept}.`), `what is left is not said: ${said}`);
    same(await text('#name'), kept, 'the last picture is kept');
  };

  await shows(TEST_FILE_NAME, '102,400 bytes', 'Full');
  same(await text('#hash'), sha256(testBytes()), 'the SHA-256 of the test file');
  const [kind, base64] = (await page.getAttribute('#picture', 'src')).split(',');
  const file = Buffer.from(base64, 'base64');
  same(kind, 'data:image/png;base64', 'the source of the picture');
  same(await page.evaluate(() => [picture.naturalWidth, picture.naturalHeight].join()), '380,380', 'its size');
  check(PNG.sync.read(file).data.equals(Buffer.from(TEST_PICTURE)), 'the PNG file holds another picture');

  // a file that compression makes small
  const list = Buffer.from('{"id": 1234, "name": "a line that repeats"}\n'.repeat(5000));
  await page.setInputFiles('#file', fileWith('list.json', list));
  await shows('list.json', '220,000 bytes', 'Sturdy');
  same(await text('#hash'), sha256(list), 'the SHA-256 of the list');
  const read = await scan(await screenshotOf(page), 'list.json');
  if (read) {
    check(Buffer.from(read.content).equals(list) && read.compressed, 'the list does not come back');
    same([read.safeName, read.mime].join(), 'list.json,application/json', 'its name and type');
  }

  // too large, in each of the three ways
  const random = Buffer.from(noise(400000, 5));
  await page.setInputFiles('#file', fileWith('photo.jpg', random.subarray(0, 150000)));
  await refuses(/^Too large: photo\.jpg has 150,000 bytes, and compression does not make it smaller\. At most 102,400 fit/, 'list.json');
  await page.setInputFiles('#file', fileWith('numbers.txt', random.toString('hex').slice(0, 400000)));
  await refuses(/^Too large: numbers\.txt has 400,000 bytes, and 2\d\d,\d{3} after compression\. At most 102,400 fit/, 'list.json');
  const film = fileWith('film.mov', '');
  truncateSync(film, 70e6);
  await page.setInputFiles('#file', film);
  await refuses(/^Too large: film\.mov has 70,000,000 bytes\. At most 102,400 fit into one picture, after compression\./, 'list.json');

  // the most that always fits, however long the name is
  const longName = `${'Ü'.repeat(110)}.pdf`;
  await page.setInputFiles('#file', { name: longName, mimeType: 'application/pdf', buffer: random.subarray(0, 102400) });
  await shows(`${'Ü'.repeat(56)}….pdf`, '102,400 bytes', 'Full');
  await page.setInputFiles('#file', fileWith('nothing.txt', ''));
  await shows('nothing.txt', '0 bytes', 'Sturdy');

  // text
  await page.click('#text-toggle');
  same(await page.evaluate(() => document.activeElement.id), 'text', 'where one types');
  await page.click('#text-show');
  await refuses(/^Type or paste some text first\./, 'nothing.txt');
  await page.fill('#text', 'Grüße aus Zürich 📦\nzweite Zeile');
  await page.click('#text-show');
  await shows('message.txt', '37 bytes', 'Sturdy');
  const message = await scan(await screenshotOf(page), 'message.txt');
  if (message) {
    same(new TextDecoder().decode(message.content), 'Grüße aus Zürich 📦\nzweite Zeile', 'the text');
    same(message.mime, 'text/plain;charset=utf-8', 'its type');
  }

  // dropped
  const report = fileWith('report.pdf', random.subarray(0, 60000));
  await drop(cdp, [report]);
  await shows('report.pdf', '60,000 bytes', 'Fairly full');
  await drop(cdp, [report, film]);
  await refuses(/^One picture holds one file\. Put several into one ZIP file first\./, 'report.pdf');
  mkdirSync(join(scratch, 'folder'));
  await drop(cdp, [join(scratch, 'folder')]);
  await refuses(/^A folder does not fit into a picture\. Make a ZIP file of it first\./, 'report.pdf');
  await page.evaluate(() => {
    const dataTransfer = { types: ['Files'], items: [], files: [] };
    document.body.dispatchEvent(Object.assign(new Event('drop', { bubbles: true, cancelable: true }), { dataTransfer }));
  });
  await refuses(/^That was not a file\./, 'report.pdf');
  await page.click('#only');
  await drop(cdp, [film]);
  await refuses(/^Too large: film\.mov/, 'report.pdf');
  same((await infoOf(page)).isAlone, false, 'a message is seen in spite of picture only');
  const hovering = { x: 9, y: 9, data: { items: [], files: [report], dragOperationsMask: 1 } };
  const frame = () => page.evaluate(() => getComputedStyle(document.documentElement, '::after').borderTopStyle);
  for (const type of ['dragEnter', 'dragOver']) await cdp.send('Input.dispatchDragEvent', { type, ...hovering });
  same(await frame(), 'dashed', 'the frame while a file is over the page');
  await cdp.send('Input.dispatchDragEvent', { type: 'dragCancel', ...hovering });
  await page.waitForTimeout(700);
  same(await frame(), 'none', 'the frame after the file has gone');

  // the latest choice wins, also when it is refused, and however far an older one has come
  await page.evaluate(holdWork);
  const older = [fileWith('fits.bin', noise(2000, 9)), fileWith('too-large.bin', noise(110000, 9))];
  const newer = fileWith('newer.bin', '123');
  for (const stage of ['reading', 'compressing', 'loading']) {
    for (const file of stage === 'loading' ? older.slice(0, 1) : older) {
      for (const isRefused of [false, true]) {
        await page.evaluate((at) => (window.holdAt = at), stage);
        await drop(cdp, [file]);
        await page.waitForFunction(() => window.letGo);
        if (isRefused) await page.waitForFunction(() => /^Working on /.test(document.getElementById('busy').textContent));
        await drop(cdp, isRefused ? [newer, newer] : [newer]);
        for (const isLetGo of [false, true]) {
          if (isRefused) await refuses(/^One picture holds one file/, 'newer.bin');
          else await shows('newer.bin', '3 bytes', 'Sturdy');
          same((await infoOf(page)).busy, '', `${stage}: what the page is working on`);
          if (isLetGo) break;
          await page.waitForTimeout(350); // "Working on" comes after 300
          await page.evaluate(() => window.letGo());
          await page.waitForTimeout(150);
        }
        await page.evaluate(() => (window.letGo = null));
      }
    }
  }

  await page.click('#easy-file');
  await shows(EASY_FILE_NAME, '32,768 bytes', 'Light');
  await checkPicture(page, 'the easy test file', { picture: pictureOf({ content: testBytes(EASY_FILE_SIZE), name: EASY_FILE_NAME, mime: PLAIN }) });

  // back to the full one, and out of the page
  await page.click('#test-file');
  await shows(TEST_FILE_NAME, '102,400 bytes', 'Full');
  await checkPicture(page, 'the test file again');
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#save')]);
  same(download.suggestedFilename(), 'test-100KiB.bin.lux.png', 'the name of the saved picture');
  check(readFileSync(await download.path()).equals(file), 'the saved file is not the one that is shown');
  like(await text('#save-note'), /^Look for test-100KiB\.bin\.lux\.png in your downloads\.$/, 'where it is');
  await browser.close();
}

/** Runs in the page: its work stops once at the stage that is in window.holdAt, until somebody calls window.letGo(). */
function holdWork() {
  const reached = (stage) => {
    if (window.holdAt !== stage) return Promise.resolve();
    window.holdAt = null;
    return new Promise((resolve) => (window.letGo = resolve));
  };
  for (const [{ prototype }, stage] of [[Blob, 'reading'], [Response, 'compressing']]) {
    const { arrayBuffer } = prototype;
    prototype.arrayBuffer = function () {
      return reached(stage).then(() => arrayBuffer.call(this));
    };
  }
  const { get, set } = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
  const setLater = function (url) {
    reached('loading').then(() => set.call(this, url));
  };
  Object.defineProperty(HTMLImageElement.prototype, 'src', { get, set: setLater });
}

/** "Save picture" on an iPhone, and in the frame of a site that saves files for its pages. The check plays both. */
async function saving() {
  const played = (play, failure) => ({ prepare: { content: `(${play})(${JSON.stringify(failure)})` } });
  const save = async (options, label, pattern) => {
    const { browser, page } = await open(options);
    await page.click('#save');
    await page.waitForFunction(() => window.given);
    await settle(page);
    like(await page.textContent('#save-note'), pattern, `${label}: the note`);
    same(await page.evaluate(() => window.given.name), 'test-100KiB.bin.lux.png', `${label}: the name`);
    const png = await page.evaluate(async () => [...new Uint8Array(await window.given.data.arrayBuffer())]);
    check(PNG.sync.read(Buffer.from(png)).data.equals(Buffer.from(TEST_PICTURE)), `${label}: another picture`);
    await browser.close();
  };

  const onIPhone = (failure) => {
    Object.defineProperty(Navigator.prototype, 'standalone', { value: false });
    Object.defineProperty(Navigator.prototype, 'maxTouchPoints', { value: 5 });
    navigator.canShare = ({ files }) => files.length === 1 && files[0].type === 'image/png';
    navigator.share = async ({ files: [data] }) => {
      window.given = { name: data.name, data };
      if (failure) throw new DOMException('', failure);
    };
  };
  await save(played(onIPhone, ''), 'iPhone', /^If you chose Save Image, the picture is in Photos now/);
  await save(played(onIPhone, 'AbortError'), 'iPhone, closed again', /^$/);
  await save(played(onIPhone, 'DataError'), 'iPhone, does not work', /^Look for .* in your downloads\. If it is not there, touch and hold/);

  const inFrame = (failure) => {
    const files = {
      async save({ filename: name, data }) {
        window.given = { name, data };
        if (failure) throw Object.assign(new Error(), { code: failure });
      },
    };
    window.claude = { use: async () => files };
  };
  await save(played(inFrame, ''), 'frame', /^Saved as test-100KiB\.bin\.lux\.png\.$/);
  await save(played(inFrame, 'declined'), 'frame, refused', /^The picture was not saved\. You can also touch and hold/);
}

/** Nothing may change the colours of the picture and the field, whatever the system or the browser does to other pages. */
async function colours() {
  const colorScheme = 'dark';
  const cases = {
    'high contrast': { forcedColors: 'active' },
    dark: { colorScheme },
    'dark by force': { colorScheme, launch: { args: ['--blink-settings=forceDarkModeEnabled=true'] } },
  };
  for (const [name, options] of Object.entries(cases)) {
    const { browser, page } = await open(options);
    const { png } = await checkPicture(page, name);
    same([...png.data.subarray(0, 3)].join(), `${FIELD},${FIELD},${FIELD}`, `${name}: the field`);
    await page.click('#only');
    await checkPicture(page, `${name}, picture only`, { isAlone: true });
    await browser.close();
  }
}

/** With the keyboard alone, and with a screen that wants to go dark. */
async function using() {
  const { browser, page } = await open({ prepare: withSafariLock });
  like(await page.innerText('main'), /A tap or Esc brings the page back[^]*Or drop a file/, 'the hints for keyboard and mouse');
  same(await page.isVisible('#on-mac'), false, 'the hint for a Mac, on another computer');
  same(await page.isVisible('#on-samsung'), false, 'the hint for a phone, on a computer');
  same(await page.isVisible('#on-television'), true, 'the hint for a television, on a computer');
  const focused = () => page.evaluate(() => {
    const element = document.activeElement;
    const drawn = element.id === 'file' ? element.nextElementSibling : element;
    const { outlineStyle, outlineWidth } = getComputedStyle(drawn);
    return { id: element.id || element.tagName, ring: outlineStyle === 'solid' ? parseFloat(outlineWidth) : 0 };
  });
  const order = [];
  for (let i = 0; i < 7; i++) {
    await page.keyboard.press('Tab');
    const { id, ring } = await focused();
    order.push(id);
    check(ring >= 2, `${id} has no focus ring`);
  }
  same(order.join(' '), 'only file text-toggle test-file easy-file save SUMMARY', 'the order of the controls');
  await page.focus('#only');
  await page.evaluate(() => window.scrollTo(0, 60));
  await page.keyboard.press('Enter');
  same((await infoOf(page)).isAlone, true, 'Enter shows the picture only');
  same((await focused()).id, 'back', 'the focus is on the way back');
  await page.keyboard.press('Escape');
  same((await infoOf(page)).isAlone, false, 'Escape brings the page back');
  same((await focused()).id, 'only', 'the focus is where it was');
  same(await page.evaluate(() => window.pageYOffset), 60, 'the page is where it was');
  await page.dblclick('#only');
  same((await infoOf(page)).isAlone, true, 'the second click of a double-click does not bring the page back');
  await page.waitForTimeout(550);
  await page.mouse.click(30, 30);
  same((await infoOf(page)).isAlone, false, 'a click brings the page back');
  same(await page.evaluate(() => window.locks), 1, 'locks that keep the screen on, after a click');
  const states = new Set();
  for (let i = 0; i < 20; i++) { // Enter is held down for a second
    await page.keyboard.down('Enter');
    states.add((await infoOf(page)).isAlone);
    await page.waitForTimeout(50);
  }
  await page.keyboard.up('Enter');
  same([...states].join(), 'true', 'picture only, while Enter is held down');

  // what is selected gets another colour, and the picture must not
  await page.keyboard.press('Control+A');
  await checkPicture(page, 'picture only, everything selected', { isAlone: true });
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+A');
  await checkPicture(page, 'everything selected');
  await page.mouse.click(5, 5);
  const [from, to] = await page.evaluate(() => {
    return ['.lede', '.demand'].map((of) => document.querySelector(of).getBoundingClientRect().toJSON());
  });
  await page.mouse.move(from.left + 2, from.top + 2);
  await page.mouse.down();
  await page.mouse.move(to.right - 2, to.bottom - 2, { steps: 5 });
  await page.mouse.up();
  like(await page.evaluate(() => getSelection().toString()), /without any network[^]*test-100KiB/, 'what the mouse selects');
  await checkPicture(page, 'the mouse was drawn across the page');

  const unknown = await page.evaluate(() => {
    const places = [...document.querySelectorAll('[role=status], [role=alert]')];
    return places.filter((place) => !place.getClientRects().length).map((place) => place.id).join(' ');
  });
  same(unknown, '', 'empty places for messages that a screen reader does not know in time');
  await browser.close();

  for (const [touches, isMac] of [[0, true], [5, false]]) { // an iPad says that it is a Mac
    const other = await open({
      prepare: { content: `for (const [name, value] of [['platform', 'MacIntel'], ['maxTouchPoints', ${touches}]]) {
        Object.defineProperty(Navigator.prototype, name, { value });
      }` },
    });
    same(await other.page.isVisible('#on-mac'), isMac, `the hint for a Mac, with ${touches} touches`);
    await other.browser.close();
  }
}

/** What only some phones need to know. */
async function hints() {
  const browser = await chromium.launch();
  for (const [name, isAndroid] of [['Galaxy S9+', true], ['iPhone 13', false]]) {
    const { defaultBrowserType, ...phone } = devices[name];
    const page = await (await browser.newContext(phone)).newPage();
    await load(page);
    same(await page.isVisible('#on-samsung'), isAndroid, `the hint about the resolution, on ${name}`);
    same(await page.isVisible('#on-television'), false, `the hint for a television, on ${name}`);
  }
  await browser.close();
}

/** Phones and tablets: what is on the first screen, whether it can be tapped and read, and what large text does. */
async function phones() {
  const sizes = [
    [320, 568, 2], [360, 660, 3], [375, 553, 2], [390, 664, 3], [412, 780, 2.625], [750, 331, 3], [820, 1106, 2], [1180, 746, 2],
  ];
  const browser = await chromium.launch();
  for (const [width, height, ratio] of sizes) {
    const label = `${width} x ${height}`;
    const page = await openDevice(browser, [width, height, ratio]);
    const box = (id) => page.evaluate((of) => document.getElementById(of).getBoundingClientRect().toJSON(), id);
    same(await page.evaluate(outside), '', `${label}: what sticks out at the side`);
    check(!/Esc|drop/.test(await page.innerText('main')), `${label}: a hint that is for keyboard or mouse`);
    check((await box('picture')).bottom <= height, `${label}: the picture ends below the first screen`);
    check((await box('field')).bottom >= height - 0.5, `${label}: the white ends within the first screen`);
    if (height > width) {
      check((await box('only')).bottom <= height, `${label}: "Picture only" is below the first screen`);
      like(await page.textContent('#note'), width < 380 ? /^This screen is too narrow/ : /^$/, `${label}: the note`);
    }
    await page.tap('#only');
    await page.waitForTimeout(550);
    same((await infoOf(page)).isAlone, true, `${label}: picture only`);
    await page.touchscreen.tap(width / 2, height / 2);
    same((await infoOf(page)).isAlone, false, `${label}: picture only after a tap`);

    // open everything that can be open, and read it
    await page.tap('#text-toggle');
    await page.evaluate(fill);
    same(await page.evaluate(tooSmall), '', `${label}: too small for a thumb`);
    same(await page.evaluate(faint), '', `${label}: text with too little contrast`);
    same(await page.evaluate(() => getComputedStyle(document.getElementById('text')).fontSize), '16px', `${label}: the size of typed text`);
    await checkText(page, label);

    // whoever has chosen something sees it, although the controls are below the picture
    await page.tap('#test-file');
    await page.waitForFunction(() => document.getElementById('name').textContent.startsWith('test-'));
    await settle(page);
    const { top, bottom } = await box('picture');
    check(top >= 0 && bottom <= height, `${label}: the new picture is out of view, from ${top} to ${bottom}`);
    if (await page.isVisible('#pick')) {
      await Promise.all([page.waitForEvent('filechooser'), page.tap('#pick')]);
      await page.tap('#more');
      const steps = (await box('scan-title')).top;
      check(steps > -1 && steps < height / 2, `${label}: the steps are at ${steps} after a tap on their link`);
    }

    // two fingers can zoom the page, and the ratio does not show it
    for (const [pinch, note] of [[1.5, /^The page is zoomed/], [1, /^$|^This (screen|window) is too/]]) {
      await (await sessionOf(page)).send('Emulation.setPageScaleFactor', { pageScaleFactor: pinch });
      await page.waitForTimeout(200);
      like(await page.textContent('#note'), note, `${label}: the note when the page is zoomed by ${pinch}`);
    }
    await page.context().close();
  }
  await browser.close();
}

/** Windows of computers, down to half of a small screen, with text of the usual size and larger. */
async function windows() {
  const browser = await chromium.launch();
  for (const width of [480, 560, 640, 859, 860, 1000, 1100, 1366]) {
    const page = await openDevice(browser, [width, 800, 1.5], false);
    await page.click('#text-toggle');
    await page.evaluate(fill);
    await checkText(page, `${width} wide`);
    await page.context().close();
  }
  await browser.close();
}

/** Opens and says all that the page can, about a file whose name is one long word. */
async function fill() {
  const name = `${'0123456789abcdef'.repeat(4)}.pdf`;
  document.querySelector('details').open = true;
  document.getElementById('text').value = 'some text';
  await window.luxSender.load(new Uint8Array(50), name);
  for (const id of ['error', 'save-note', 'busy']) document.getElementById(id).textContent = `This is about ${name}.`;
}

/** However large the text is, all of it can be read. */
async function checkText(page, label) {
  for (const size of [100, 150, 200]) {
    await page.evaluate((percent) => (document.documentElement.style.fontSize = `${percent}%`), size);
    await settle(page);
    same(await page.evaluate(outside), '', `${label}, text at ${size} %: what sticks out at the side`);
    same(await page.evaluate(crossing), '', `${label}, text at ${size} %: texts that lie over each other`);
  }
  await page.evaluate(() => (document.documentElement.style.fontSize = ''));
}

// These four run in the page and name what is not as it should be.

/** Lines of different texts that share some room. Those above each other may do so by a few pixels, where no letter reaches. */
function crossing() {
  const texts = document.createTreeWalker(document.querySelector('main'), NodeFilter.SHOW_TEXT);
  const lines = [];
  while (texts.nextNode()) {
    const { currentNode: text } = texts;
    const range = document.createRange();
    range.selectNodeContents(text);
    if (text.data.trim()) for (const box of range.getClientRects()) lines.push({ text, box });
  }
  const shared = (a, b, start, end) => Math.min(a[end], b[end]) - Math.max(a[start], b[start]);
  const isOver = (a, b) => a.text !== b.text && shared(a.box, b.box, 'left', 'right') > 2 && shared(a.box, b.box, 'top', 'bottom') > 8;
  const pairs = lines.flatMap((a, i) => lines.slice(i + 1).filter((b) => isOver(a, b)).map((b) => `${a.text.data} / ${b.text.data}`));
  return [...new Set(pairs)].join(', ');
}

function outside() {
  const elements = [...document.querySelectorAll('main *')].filter((element) => {
    const { left, right, width } = element.getBoundingClientRect();
    return width > 1 && (left < -1 || right > document.documentElement.clientWidth + 1);
  });
  return elements.map((element) => element.id || element.className || element.tagName).join(' ');
}

function tooSmall() {
  const controls = [...document.querySelectorAll('button, .button, a, summary, textarea')].filter((element) => element.offsetWidth > 1);
  const small = controls.filter((element) => Math.min(element.offsetHeight, element.offsetWidth) < 43.5);
  return small.map((element) => element.textContent).join(', ');
}

/** Text whose contrast with what is behind it is below 4.5 : 1. */
function faint() {
  const channels = (colour) => (colour.match(/[\d.]+/g) || []).map(Number);
  const linear = (value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  const light = ([r, g, b]) => 0.2126 * linear(r / 255) + 0.7152 * linear(g / 255) + 0.0722 * linear(b / 255);
  const behind = (element) => {
    for (let at = element; at; at = at.parentElement) {
      const colour = channels(getComputedStyle(at).backgroundColor);
      if (colour.length === 3 || colour[3] > 0.99) return colour;
    }
    return [255, 255, 255];
  };
  const texts = [...document.querySelectorAll('body *')].filter((element) => {
    return element.offsetWidth && [...element.childNodes].some((node) => node.nodeType === 3 && node.data.trim());
  });
  return texts.filter((element) => {
    const [more, less] = [light(channels(getComputedStyle(element).color)), light(behind(element))].sort((a, b) => b - a);
    return (more + 0.05) / (less + 0.05) < 4.5;
  }).map((element) => element.id || element.textContent.slice(0, 20)).join(', ');
}

/** Without everything that browsers have learnt since 2017. */
async function oldBrowsers() {
  const { browser, page } = await open({
    prepare: () => {
      const missing = [
        [window, 'CompressionStream', 'TextEncoder', 'ResizeObserver', 'visualViewport', 'structuredClone'],
        [Navigator.prototype, 'wakeLock', 'canShare', 'share'],
        [Blob.prototype, 'arrayBuffer', 'stream', 'text'],
        [Document.prototype, 'fonts'],
        [Element.prototype, 'replaceChildren'],
        [Array.prototype, 'at', 'flat', 'flatMap'],
        [Uint8Array.prototype.__proto__, 'at'],
        [Object, 'fromEntries', 'hasOwn'],
        [Promise.prototype, 'finally'],
        [String.prototype, 'at', 'matchAll', 'replaceAll', 'trimStart', 'trimEnd'],
      ];
      for (const [owner, ...names] of missing) for (const name of names) delete owner[name];
    },
  });
  await checkPicture(page, 'old browser');
  const list = Buffer.from('{"id": 1234, "name": "Größe"}\n'.repeat(3000));
  await page.setInputFiles('#file', fileWith('old.json', list));
  await page.waitForFunction(() => document.getElementById('name').textContent === 'old.json');
  same((await infoOf(page)).classIndex, 5, 'old browser: the class of a file that compresses');
  const read = await scan(await screenshotOf(page), 'old browser');
  if (read) check(Buffer.from(read.content).equals(list) && read.compressed, 'old browser: the file does not come back');
  await page.click('#only');
  await page.keyboard.press('Escape');
  await page.click('#text-toggle');
  await page.fill('#text', 'Größe 📦');
  await page.click('#text-show');
  await page.waitForFunction(() => document.getElementById('size').textContent === '12 bytes');
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#save')]);
  same(download.suggestedFilename(), 'message.txt.lux.png', 'old browser: the saved picture');
  await browser.close();
}

/** With only one phone: the scanner reads a screenshot of the page, at each number of screen pixels. */
async function screenshots() {
  for (const [ratio, width, height] of [[1, 1280, 800], [1.5, 1280, 720], [2, 375, 553], [3, 375, 635], [3, 390, 664]]) {
    const { browser, page } = await open({ ratio, width, height });
    const label = `a screenshot at ratio ${ratio}, ${width} x ${height}`;
    const { png } = await checkPicture(page, label);
    const read = await scan(png, label);
    if (read) check(Buffer.from(read.content).equals(Buffer.from(testBytes())), `${label}: the test file does not come back`);
    await browser.close();
  }
}

/** Pictures of the page, for people to look at. */
async function shots() {
  if (!shotDir) return;
  mkdirSync(shotDir, { recursive: true });
  const browser = await chromium.launch();
  const handheld = { phone: [390, 664, 3], small: [320, 568, 2], sideways: [750, 331, 3], tablet: [820, 1106, 2] };
  const computers = { laptop: [1366, 657, 1], desktop: [1280, 800, 1], wide: [1920, 1080, 1] };
  for (const [name, size] of Object.entries({ ...handheld, ...computers })) {
    const page = await openDevice(browser, size, name in handheld);
    await page.screenshot({ path: join(shotDir, `${name}.png`) });
    await page.screenshot({ path: join(shotDir, `${name}-whole.png`), fullPage: true });
    await page.context().close();
  }
  await browser.close();
}

const sections = {
  drawing, zooming, screens, framed, colours, choosing, saving, using, hints, phones, windows, oldBrowsers, screenshots, shots,
};
for (const name of args) if (!sections[name]) throw new Error(`there is no section ${name}, only ${Object.keys(sections).join(', ')}`);
try {
  for (const [name, section] of Object.entries(sections)) {
    if (args.length && !args.includes(name)) continue;
    const [since, before] = [Date.now(), checks];
    await section().catch((error) => check(false, `${name} did not get to its end: ${error.stack}`));
    console.log(`${name}: ${checks - before} checks, ${((Date.now() - since) / 1000).toFixed(1)} s`);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
console.log(failures ? `${failures} of ${checks} checks failed` : `all ${checks} checks passed`);
process.exit(failures ? 1 : 0);
