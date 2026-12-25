// The scanner page, tested without a phone. The built sender page plays in Chromium, a simulated camera films it
// (tools/sim/camera.py), and a second Chromium with the built scanner page is given that film as its camera, or as
// a recording to read. The page has to hand back the exact file:
//
//   - live from the camera, with the default codes and with the densest, and save it unchanged. It asks for the back
//     camera, zooms in, keeps the screen on, and turns the camera off afterwards;
//   - from a code that is larger than the square, because the phone is held close, and after it was held too close;
//   - from a recording, also when the first one was cut short, when it plays only after a tap, when it stands still
//     although the browser says that it plays, and when not all of it is read in one go;
//   - from an iPhone's recording of its own screen, on which the sender page plays;
//   - without taking the file that has just arrived for a new one;
//   - beside another QR code, which cannot be read;
//   - also when the browser does not announce the pictures of the video, as Safari sometimes does not;
//   - and it says what is wrong when there is no code, when it stands still, is not sharp or too far away, when
//     there is no camera, no permission, no picture or no WebAssembly, when the picture freezes or the camera is
//     taken away, and when the QR reader has gone.
//
// Nothing may be fetched, no script error may occur, and nothing may stick out of the smallest phone's screen.
//
//   node tools/sim/check-scanner.mjs [--only NAME[,NAME…]] [--work DIR] [--keep] [--shot DIR]
//
// With --work DIR the films stay there, and are used again the next time. Several runs may share it.
//
// Needs both built pages (npm run build) and Python with tools/sim/requirements.txt (AGQR_PYTHON, default python3).

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { capturePage } from './capture-page.mjs';
import { withSafariLock } from './safari-lock.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const argv = process.argv.slice(2);
const option = (name) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : null);
const work = option('work') || mkdtempSync(join(tmpdir(), 'agqr-scanner-'));
const shots = option('shot');
const only = option('only') ? option('only').split(',') : null;
const python = process.env.AGQR_PYTHON || 'python3';
for (const dir of [work, shots]) if (dir) mkdirSync(dir, { recursive: true });

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/** The 100 KiB that the sender page shows when it opens. */
const sample = Buffer.alloc(102400);
for (let i = 0, x = 2026; i < sample.length; i++) {
  x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
  sample[i] = x >>> 24;
}
const note = Buffer.from(`Grüße – ключ, 鍵, 🔑.\n${'Any line of this text may be the one that matters. '.repeat(30)}\nEnd 👨‍👩‍👧‍👦`, 'utf8');
writeFileSync(join(work, 'note ключ.txt'), note);

/**
 * What the phone sees of a code 6 cm wide from 25 cm away, at the zoom the scanner asks for: 600 pixels of a
 * 1080p picture, so 4.8 for each module of the default code and 3.4 for the densest.
 */
const films = {
  balanced: { page: { version: 25, rate: 12, count: 126 }, camera: { 'px-per-module': 4.8, frames: 300 } },
  dense: { page: { version: 40, rate: 12, count: 60 }, camera: { 'px-per-module': 3.4, blur: 0.8, frames: 135 } },
  text: { file: join(work, 'note ключ.txt'), page: { version: 25, rate: 12, count: 40 }, camera: { 'px-per-module': 4.8, frames: 75 } },
  far: { page: { version: 25, rate: 12, count: 40 }, camera: { 'px-per-module': 2.4, frames: 75 } }, // from half a metre
  close: { page: { version: 25, rate: 12, count: 100 }, camera: { 'px-per-module': 6.6, frames: 240 } }, // or from closer by
  soft: { page: { version: 25, rate: 12, count: 40 }, camera: { 'px-per-module': 3.2, blur: 1.4, frames: 75 } }, // and from 37 cm, not quite sharp
  paused: { isPaused: true, page: { version: 25, rate: 12, count: 1 }, camera: { 'px-per-module': 4.8, frames: 90 } },
};

async function command(program, ...args) {
  const code = await new Promise((resolve, reject) => spawn(program, args, { stdio: 'inherit' }).on('error', reject).on('close', resolve));
  if (code !== 0) throw new Error(`${program} failed: ${args.join(' ')}`);
}

/** Films a transfer, or takes the film that is there already. Resolves with its path. */
async function shoot(name) {
  const { file = null, page, camera, isPaused } = films[name];
  const film = join(work, `${name}.mjpeg`);
  if (existsSync(film)) return film;
  const dir = join(work, `${name}-${process.pid}`);
  const manifest = await capturePage({ out: dir, file, ...page });
  if (isPaused) writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ ...manifest, holdRefreshes: 10 * manifest.refreshHz }));
  const options = { sensor: '1920x1080', aim: 25, fps: 30, 'late-ms': 40, seed: 11, film: `${dir}.part`, ...camera };
  await command(python, join(root, 'tools', 'sim', 'camera.py'), dir, '--no-read', ...Object.entries(options).flatMap(([key, value]) => [`--${key}`, String(value)]));
  renameSync(`${dir}.part`, film);
  rmSync(dir, { recursive: true, force: true });
  return film;
}

// ---------- a browser with the page ----------

const html = readFileSync(join(root, 'scanner', 'dist', 'agqr-scanner.html'));
const server = createServer((request, response) => response.setHeader('content-type', 'text/html').end(html)).listen(0, '127.0.0.1');
await new Promise((ready) => server.once('listening', ready));
const url = `http://127.0.0.1:${server.address().port}/`;

let failures = 0;

/**
 * Runs a scenario on the page in a browser of its own.
 * @param {object} scenario
 * @param {string} [scenario.film]  what its camera shows: one of `films`; none, and there is no camera
 * @param {(() => void) | Array<() => void>} [scenario.before]  runs in the page before its own script
 * @param {(tools: object) => Promise<string>} scenario.steps  returns a remark for the report
 */
async function run(name, { film, before = [], steps }) {
  const problems = [];
  const check = (ok, message) => {
    if (!ok) problems.push(message);
    return !!ok;
  };
  const camera = film ? ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${await shoot(film)}`] : [];
  const browser = await chromium.launch({ args: camera });
  const started = Date.now();
  let remark = '';
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 664 }, permissions: ['clipboard-read', 'clipboard-write'] });
    const page = await context.newPage();
    page.on('pageerror', (error) => problems.push(`script error: ${error}`));
    page.on('console', (message) => message.type() === 'error' && problems.push(`console: ${message.text()}`));
    page.on('request', (request) => request.url() !== url && !/^(blob|data):/.test(request.url()) && problems.push(`the page asked for ${request.url()}`));
    for (const script of [before].flat()) await page.addInitScript(script);
    await page.goto(url);
    const tools = {
      page,
      check,
      report: () => page.evaluate(() => window.agqrScanner.report()),
      title: () => page.textContent('#title'),
      detail: () => page.textContent('#detail'),
      /** Waits until the page says `title`, or fails. */
      async says(title, seconds = 5) {
        const arrived = await page.waitForFunction((text) => document.getElementById('title').textContent === text, title, { timeout: seconds * 1000 }).then(() => true, () => false);
        check(arrived, `expected "${title}", but the page says "${await tools.title()}"`);
        return arrived;
      },
      /** The page may not say one thing and then another while the person does what it says. */
      async sticksToIt(seconds = 3) {
        const said = await page.evaluate(async (until) => {
          const texts = new Set();
          for (const end = performance.now() + until * 1000; performance.now() < end; await new Promise((done) => setTimeout(done, 50))) {
            texts.add(`${document.getElementById('title').textContent}. ${document.getElementById('detail').textContent}`);
          }
          return [...texts];
        }, seconds);
        check(said.length === 1, `what it says changes back and forth: ${said.join(' / ')}`);
      },
      /**
       * Waits for the file and compares it with what was sent. A film has few more codes than the file needs, and starts again after 5 to
       * 10 seconds: a slow machine misses some of them and has to see it twice or more.
       */
      async receives(sent, name, seconds = 60) {
        const arrived = await page.waitForSelector('#result:not([hidden])', { timeout: seconds * 1000 }).then(() => true, () => false);
        const file = await page.evaluate(async () => {
          const received = window.agqrScanner.file();
          if (!received) return null;
          const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', received.bytes));
          return { name: received.name, type: received.type, seconds: received.seconds, says: received.sha256, is: Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('') };
        });
        if (!check(arrived && file, `the file did not arrive within ${seconds} s: ${JSON.stringify(await tools.report())}`)) return null;
        check(file.is === sha256(sent) && file.says === file.is, `the file is not the one that was sent: SHA-256 ${file.is}, and the page says ${file.says}`);
        check(file.name === name, `the file is called ${file.name}`);
        check((await page.textContent('#r-hash')).replaceAll(' ', '') === file.is, 'the hash on the page is another one');
        return file;
      },
      /** On to the next transfer, although the file has not been saved: that takes two taps, and not a double tap. */
      async another() {
        await page.click('#again');
        check(/^Not saved yet/.test(await page.textContent('#again')), 'a file that has not been saved is forgotten without a warning');
        await page.click('#again'); // waits until it can be tapped again
        check(!(await page.isVisible('#result')), 'the second tap does not go on to the next transfer');
        check(!(await page.isVisible('#progress')), 'the pieces of the last file are still on show');
      },
      /**
       * What Safari leaves of the screen of an iPhone SE with larger text, an SE, a 14, a Pro Max, and an SE on its
       * side: nothing may need sideways scrolling, and Stop has to be in view while the person aims.
       */
      async fits(what) {
        for (const [width, height] of [[320, 454], [375, 548], [390, 664], [430, 739], [667, 331]]) {
          await page.setViewportSize({ width, height });
          const { tooWide, stop } = await page.evaluate(() => ({
            tooWide: document.documentElement.scrollWidth - innerWidth,
            stop: document.getElementById('stop').getBoundingClientRect().bottom, // 0 when it is not shown
          }));
          check(tooWide <= 0, `${what}: ${tooWide} px too wide at ${width} px`);
          check(stop <= height || width < 375, `${what}: Stop ends at ${Math.round(stop)} of ${height} px`);
        }
        await page.setViewportSize({ width: 390, height: 664 });
      },
      shot: (label) => (shots ? page.screenshot({ path: join(shots, `${name}-${label}.png`), fullPage: true }) : null),
    };
    remark = (await steps(tools)) || '';
  } catch (error) {
    problems.push(String(error.stack || error));
  } finally {
    await browser.close();
  }
  const took = Math.round((Date.now() - started) / 1000);
  console.log(`${problems.length ? 'FAIL' : 'ok  '} ${name} (${took} s)${remark ? `: ${remark}` : ''}`);
  for (const problem of problems) console.log(`       ${problem}`);
  if (problems.length) failures++;
}

/** The small ffmpeg that Playwright installs along with Chromium. It reads JPEG pictures and writes VP8. */
function findFfmpeg() {
  for (let dir = dirname(chromium.executablePath()); dir !== dirname(dir); dir = dirname(dir)) {
    const folder = readdirSync(dir).find((name) => /^ffmpeg-\d+$/.test(name));
    if (folder) return join(dir, folder, readdirSync(join(dir, folder)).find((name) => name.startsWith('ffmpeg-')));
  }
  throw new Error('Playwright has come without its ffmpeg: npx playwright install ffmpeg');
}

/** Makes a video file out of a film, at about the data rate of the Camera app. Resolves with its path. */
async function recordingOf(film, name, { rate = 30, pictures = 9999, change = [] } = {}) {
  const out = join(work, `${name}.webm`);
  const part = `${out}.${process.pid}.part`;
  const input = ['-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(rate), '-i', film, '-frames:v', String(pictures)];
  const output = ['-c:v', 'vp8', '-b:v', '12M', '-deadline', 'realtime', '-cpu-used', '8', '-f', 'webm', part];
  await command(findFfmpeg(), '-loglevel', 'error', '-y', ...input, ...change, ...output);
  renameSync(part, out);
  return out;
}

/** A recording of the whole transfer, made when it is first needed. */
let whole = null;
const wholeRecording = () => (whole ??= shoot('dense').then((film) => recordingOf(film, 'whole')));

/**
 * What the screen recorder of an iPhone makes of the sender page. It writes a picture when something on the screen
 * changes, so every code is there only once.
 */
async function screenRecording(codes) {
  const film = join(work, 'screen.mjpeg');
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 3 });
    await page.goto(pathToFileURL(join(root, 'sender', 'dist', 'agqr-sender.html')).href);
    await page.evaluate(async () => {
      await window.agqrSender.ready;
      window.agqrSender.pause();
    });
    const pictures = [];
    for (let seq = 0; seq < codes; seq++) {
      await page.evaluate((code) => window.agqrSender.show(code), seq);
      pictures.push(await page.screenshot({ type: 'jpeg', quality: 92 }));
    }
    writeFileSync(film, Buffer.concat(pictures));
  } finally {
    await browser.close();
  }
  return recordingOf(film, 'screen', { rate: 12 });
}

// ---------- what a person does ----------

async function live({ page, check, says, sticksToIt, receives, fits, shot, report }) {
  await fits('start');
  await shot('start');
  await page.click('#camera');
  await says('Receiving', 8);
  await fits('receiving');
  await pause(1500);
  await shot('receiving');
  const { camera, zoom } = await page.evaluate(() => window.asked);
  const { facingMode, width, height, frameRate } = camera.video;
  check(facingMode.ideal === 'environment' && width.ideal === 1920 && height.ideal === 1080 && frameRate.ideal === 30, `it asks for the camera ${JSON.stringify(camera)}`);
  check(zoom && zoom.zoom.ideal === 1.9 && zoom.width.ideal === 1920, `it zooms with ${JSON.stringify(zoom)}`);
  check((await page.evaluate(() => window.locks)) === 1, 'the screen may go dark while it scans');
  const file = await receives(sample, 'sample-100KiB.bin');
  if (!file) return '';
  await fits('result');
  const left = await page.evaluate(() => ({ on: window.asked.tracks.filter((track) => track.readyState === 'live').length, locks: window.locks }));
  check(left.on === 0 && left.locks === 0, `with the file there, ${left.on} cameras are on and ${left.locks} locks keep the screen on`);
  await shot('result');
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#save')]);
  check(download.suggestedFilename() === 'sample-100KiB.bin', `saved as ${download.suggestedFilename()}`);
  check(readFileSync(await download.path()).equals(sample), 'the saved file has other bytes');
  const { pictures, readMs, pixelsPerModule } = await report();
  // the sender goes on showing the same file
  await page.click('#again');
  await says('This file has already arrived', 8);
  await sticksToIt();
  await page.click('#stop');
  check(await page.isVisible('#camera'), 'there is no way to start again after Stop');
  return `${file.seconds.toFixed(1)} s, ${pictures.piece} pictures read, ${pictures.unreadable} not, ${readMs} ms each, ${pixelsPerModule} pixels per module`;
}

/** A phone that notes what the page wants from it. */
function withWitness() {
  window.asked = { camera: null, zoom: null, tracks: [] };
  const { getUserMedia } = MediaDevices.prototype;
  MediaDevices.prototype.getUserMedia = async function (wishes) {
    window.asked.camera = wishes;
    const stream = await getUserMedia.call(this, wishes);
    const [track] = stream.getVideoTracks();
    track.getCapabilities = () => ({ zoom: { min: 1, max: 10 } });
    track.applyConstraints = async (changes) => (window.asked.zoom = changes);
    window.asked.tracks.push(track);
    return stream;
  };
}

async function sticker({ page, receives, shot }) {
  await page.click('#camera');
  await pause(1500);
  await shot('camera');
  const file = await receives(sample, 'sample-100KiB.bin');
  return file ? `${file.seconds.toFixed(1)} s` : '';
}

/** A camera whose pictures are painted by `window.paint(context, video)`. */
function withPainter() {
  const { getUserMedia } = MediaDevices.prototype;
  MediaDevices.prototype.getUserMedia = async function (...rest) {
    const video = Object.assign(document.createElement('video'), { srcObject: await getUserMedia.apply(this, rest), muted: true });
    await video.play();
    const canvas = Object.assign(document.createElement('canvas'), { width: 1920, height: 1080 });
    const context = canvas.getContext('2d');
    const next = () => {
      window.paint(context, video);
      video.requestVideoFrameCallback(next);
    };
    next();
    return canvas.captureStream();
  };
}

/** The code a little smaller, and next to it another one that is damaged. */
function withSticker() {
  // The three corners of a QR code with 29 modules, and noise where the rest should be.
  const isDark = (x, y) => {
    const [u, v] = [Math.min(x, 28 - x), Math.min(y, 28 - y)];
    if (u > 7 || v > 7 || (x > 20 && y > 20)) return Math.random() < 0.5;
    const ring = Math.max(Math.abs(u - 3), Math.abs(v - 3));
    return ring < 2 || ring === 3;
  };
  const modules = Array.from({ length: 29 }, (_, y) => Array.from({ length: 29 }, (_, x) => isDark(x, y)));
  window.paint = (context, video) => {
    context.fillStyle = '#dddddd';
    context.fillRect(0, 0, 1920, 1080);
    context.drawImage(video, 140, 135, 1440, 810);
    context.fillStyle = '#ffffff';
    context.fillRect(1124, 464, 152, 152);
    context.fillStyle = '#111111';
    modules.forEach((row, y) => row.forEach((dark, x) => dark && context.fillRect(1142 + 4 * x, 482 + 4 * y, 4, 4)));
  };
}

/** Out of focus while `window.blur` is set, as when the phone is held too close. */
function withBlur() {
  window.paint = (context, video) => {
    context.filter = window.blur ? `blur(${window.blur}px)` : 'none';
    context.drawImage(video, 0, 0);
  };
}

/** Closer and closer: the page has to say what would help, although some pieces have arrived. */
async function blurred({ page, check, says, sticksToIt, detail, receives, fits, shot }) {
  await page.click('#camera');
  await page.waitForFunction(() => window.agqrScanner.report().progress?.rank > 10, null, { timeout: 8000 });
  await page.evaluate(() => (window.blur = 2.2)); // the reader sees that there is a code
  await says('The code is not sharp enough', 5);
  check(/Move back.*inside the square/.test(await detail()), `it says "${await detail()}"`);
  await sticksToIt();
  await fits('blurred');
  await page.evaluate(() => (window.blur = 6)); // and now it does not
  await says('Lost sight of the code', 5);
  check(/25 cm.*are kept/.test(await detail()), `it says "${await detail()}"`);
  await fits('lost');
  await shot('camera');
  await page.evaluate(() => (window.blur = 0));
  const file = await receives(sample, 'sample-100KiB.bin');
  return file ? `${file.seconds.toFixed(1)} s` : '';
}

/** Too far away, the advice must not be to move back. */
async function far({ page, check, says, sticksToIt, detail, shot, report }) {
  await page.click('#camera');
  await says('The code is too small in the picture', 8);
  check(/Move closer/.test(await detail()), `it says "${await detail()}"`);
  await sticksToIt(5);
  await shot('camera');
  return `${(await report()).pixelsPerModule} pixels per module`;
}

async function scan({ page, receives }) {
  await page.click('#camera');
  const file = await receives(sample, 'sample-100KiB.bin');
  return file ? `${file.seconds.toFixed(1)} s` : '';
}

async function recordings({ page, check, says, detail, receives, another, shot, report }) {
  const film = await shoot('dense');
  const [complete, cutShort, small, blurred, nothing] = await Promise.all([
    wholeRecording(),
    recordingOf(film, 'cut-short', { pictures: 45 }), // a second and a half
    recordingOf(film, 'small', { pictures: 30, change: ['-vf', 'scale=480:-2'] }), // as Take Video in the file chooser makes them
    recordingOf(film, 'blurred', { pictures: 30, change: ['-vf', 'scale=720:-2,scale=1920:-2'] }),
    recordingOf(film, 'nothing', { pictures: 30, change: ['-vf', 'crop=600:1080:0:0,scale=1080:-2'] }), // the table beside the screen
  ]);
  const choose = (file) => page.setInputFiles('#recording', file);
  await choose(nothing);
  await says('No code was found in the recording', 10);
  await choose(small);
  await says('This recording is too small', 10);
  await choose(blurred);
  await says('The code is not sharp enough in this recording', 10);
  await choose(cutShort);
  await says('The recording ended too early', 15);
  check(/ \d+ pieces are missing/.test(await detail()), `it says "${await detail()}"`);
  await shot('cut-short');
  const { rank, blockCount } = (await report()).progress;
  check(rank > 0 && rank < blockCount, `${rank} of ${blockCount} pieces after a second and a half`);
  await choose(complete);
  if (!(await receives(sample, 'sample-100KiB.bin'))) return '';
  // the same recording again is a wish, not an accident
  await another();
  await choose(complete);
  await receives(sample, 'sample-100KiB.bin');
  return `${rank} of ${blockCount} pieces from the first second and a half, the rest from the next one`;
}

async function screen({ page, check, receives, report }) {
  const recording = await screenRecording(90);
  const [library] = await Promise.all([page.waitForEvent('filechooser'), page.click('#recording-label')]);
  await pause(1500); // finding it takes longer than a tap counts
  const chosen = Date.now();
  await library.setFiles(recording);
  const isKeptOn = await page.waitForFunction(() => window.locks === 1, null, { timeout: 3000 }).then(() => true, () => false);
  check(isKeptOn, 'the screen may go dark while it reads the recording');
  if (!(await receives(sample, 'sample-100KiB.bin'))) return '';
  const { width, height, seconds } = (await report()).recording;
  return `${width} × ${height}, ${seconds} s long, read in ${((Date.now() - chosen) / 1000).toFixed(1)} s`;
}

/** The sender page opens paused where less motion is wanted. */
async function paused({ page, check, says, detail, shot, report }) {
  await page.click('#camera');
  await says('The code stands still', 10);
  check(/Tap Play/.test(await detail()), `it says "${await detail()}"`);
  await shot('camera');
  await page.click('#stop');
  await page.setInputFiles('#recording', await recordingOf(await shoot('paused'), 'paused'));
  await says('The code stands still in this recording', 10);
  const { passes } = await report();
  check(passes === 1, `the recording was played ${passes} times`);
}

async function silent({ page, check, says, receives, another, report }) {
  await page.click('#camera');
  await page.waitForFunction(() => window.agqrScanner.report().polling, null, { timeout: 5000 });
  if (!(await receives(sample, 'sample-100KiB.bin'))) return '';
  await another();
  await says('This file has already arrived', 8);
  await page.click('#stop');
  await page.setInputFiles('#recording', await wholeRecording()); // and here it is wanted again
  if (!(await receives(sample, 'sample-100KiB.bin'))) return '';
  const { pictures, recording } = await report();
  const read = Object.values(pictures).reduce((sum, count) => sum + count, 0);
  check(read <= recording.seconds * 30 + 5, `${read} pictures were read, but the recording has only ${Math.round(recording.seconds * 30)}`);
  return 'from the camera and from a recording';
}

function withoutAnnouncements() {
  HTMLVideoElement.prototype.requestVideoFrameCallback = () => 1;
}

async function standstill({ page, receives }) {
  await page.setInputFiles('#recording', await wholeRecording());
  const file = await receives(sample, 'sample-100KiB.bin');
  return file ? 'started anew twice' : '';
}

/** A Safari that says it plays a recording, and does so only the third time. */
function withStandstill() {
  const { play } = HTMLMediaElement.prototype;
  let times = 0;
  HTMLMediaElement.prototype.play = async function () {
    if (++times > 2) await play.call(this);
  };
}

async function lowPower({ page, says, receives }) {
  await page.setInputFiles('#recording', await wholeRecording());
  await says('Ready to read the recording', 10);
  await page.click('#play');
  const file = await receives(sample, 'sample-100KiB.bin');
  return file ? 'after a tap' : '';
}

/** In Low Power Mode, an iPhone plays a video only once it has been tapped. */
function withLowPower() {
  const { play } = HTMLMediaElement.prototype;
  let isTapped = false;
  document.addEventListener('click', () => (isTapped = true), true);
  HTMLMediaElement.prototype.play = function () {
    return isTapped ? play.call(this) : Promise.reject(new DOMException('a tap is needed', 'NotAllowedError'));
  };
}

/** Not every picture of a recording is read the first time, so the page plays it again. */
async function replayed({ page, check, receives, report }) {
  // Pieces of another transfer, more than the recording has. They must not make it look as if it brought nothing.
  await page.click('#camera');
  await page.waitForFunction(() => (window.agqrScanner.report().progress || { rank: 0 }).rank > 36, null, { timeout: 20000 });
  await page.click('#stop');
  await page.setInputFiles('#recording', await wholeRecording());
  if (!(await receives(sample, 'sample-100KiB.bin'))) return '';
  const { pictures, passes } = await report();
  check(passes > 1, 'one pass was enough, so this shows nothing');
  return `${pictures.piece + pictures.unreadable} pictures read in ${passes} passes`;
}

/** A Safari that announces only every third picture of a video. */
function withFewAnnouncements() {
  const { requestVideoFrameCallback } = HTMLVideoElement.prototype;
  HTMLVideoElement.prototype.requestVideoFrameCallback = function (callback) {
    const pass = (left) => requestVideoFrameCallback.call(this, (...facts) => (left ? pass(left - 1) : callback(...facts)));
    return pass(2);
  };
}

/** A phone that needs a sixth of a second for a picture, each time the same: it would skip the same ones every time. */
function withSlowReader() {
  const { postMessage } = Worker.prototype;
  let turn = Promise.resolve();
  Worker.prototype.postMessage = function (message, ...rest) {
    if (message.type !== 'picture') return postMessage.call(this, message, ...rest);
    turn = turn.then(() => new Promise((done) => setTimeout(done, 1000 / 6))).then(() => postMessage.call(this, message, ...rest));
  };
}

async function gone({ page, check, says }) {
  await page.click('#camera');
  await says('The QR reader does not work', 15);
  check(!(await page.isVisible('#stop')), 'the page goes on scanning without a reader');
}

/** A reader that starts, and never answers. */
function withDeadReader() {
  const { postMessage } = Worker.prototype;
  Worker.prototype.postMessage = function (message, ...rest) {
    if (message.type !== 'picture') postMessage.call(this, message, ...rest);
  };
}

/** Allowed, but no picture ever comes. That happens on some iPhones. */
async function noPicture({ page, check, says, title }) {
  const isOn = () => page.evaluate(() => window.stream.active);
  await page.click('#camera');
  await pause(3000);
  check((await title()) === 'Starting the camera', `after 3 seconds without a picture it says "${await title()}"`);
  await page.click('#stop');
  check(!(await isOn()), 'the camera stays on after Stop');
  await page.click('#camera');
  await says('The camera shows no picture', 16);
  check(!(await isOn()), 'the camera stays on after it was given up');
}

function withoutPicture() {
  navigator.mediaDevices.getUserMedia = async () => {
    const canvas = document.createElement('canvas');
    canvas.getContext('2d');
    window.stream = canvas.captureStream(0); // has a picture when it is told to, and nobody tells it
    return window.stream;
  };
}

/** The phone looks at the wall. Then the picture freezes, and the next time the system takes the camera away. */
async function nothing({ page, check, says, fits, shot }) {
  await page.click('#camera');
  await says('Point the camera at the code');
  await fits('point');
  await says('No code found yet', 8);
  check((await page.locator('#tips li').count()) === 4, 'there are no tips');
  await fits('tips');
  await shot('tips');
  await page.evaluate(() => clearInterval(window.painter));
  await says('The camera shows nothing new', 12);
  await page.click('#camera');
  await says('Point the camera at the code');
  await page.evaluate(() => document.getElementById('video').srcObject.getVideoTracks()[0].dispatchEvent(new Event('ended')));
  await says('The camera has stopped');
  check(await page.isVisible('#camera'), 'there is no way to start it again');
}

function withWall() {
  navigator.mediaDevices.getUserMedia = async () => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 1920, height: 1080 });
    const context = canvas.getContext('2d');
    window.painter = setInterval(() => {
      context.fillStyle = `rgb(${120 + Math.random() * 40} 130 120)`;
      context.fillRect(0, 0, 1920, 1080);
    }, 33);
    return canvas.captureStream();
  };
}

async function text({ page, check, receives, fits, shot }) {
  await page.click('#camera');
  if (!(await receives(note, 'note ключ.txt'))) return '';
  await shot('result');
  const shown = await page.textContent('#r-text');
  check(shown.startsWith('Grüße – ключ, 鍵, 🔑.\nAny line'), `the preview begins with ${JSON.stringify(shown.slice(0, 40))}`);
  check(await page.isVisible('#r-partial'), 'the page does not say that the preview is not all');
  await page.click('#copy');
  await page.waitForFunction(() => document.getElementById('copy').textContent === 'Copied');
  check((await page.evaluate(() => navigator.clipboard.readText())) === note.toString('utf8'), 'the copied text is not the whole text');
  await page.click('#save');
  await page.click('#save'); // the sheet takes a moment, and people tap again
  const meanwhile = await page.textContent('#r-note');
  check(/Save to Files/.test(meanwhile) && !/did not open/.test(meanwhile), `after a second tap it says "${meanwhile}"`);
  await page.waitForFunction(() => /^Done/.test(document.getElementById('r-note').textContent));
  const shared = await page.evaluate(async () => ({ keys: Object.keys(window.shared), name: window.shared.files[0].name, type: window.shared.files[0].type, text: await window.shared.files[0].text() }));
  check(shared.name === 'note ключ.txt' && shared.type === 'application/octet-stream', `shared as ${shared.name}, ${shared.type}`);
  check(shared.keys.join() === 'files', `shared with ${shared.keys}: with anything but files, Save to Files makes a second file`);
  check(shared.text === note.toString('utf8'), 'the shared file has other bytes');
  await page.evaluate(() => {
    document.getElementById('r-name').textContent = `Quarterly_report_${'final_'.repeat(12)}.docx`;
    document.getElementById('r-facts').textContent = '1.56 KiB · application/vnd.openxmlformats-officedocument.wordprocessingml.document · 7.2 s';
  });
  await fits('an Office file');
  return `${note.length} bytes, copied and shared`;
}

/** What the share sheet of an iPhone gets. It takes a moment to open, and refuses to be opened twice. */
function withShareSheet() {
  let isOpening = false;
  navigator.canShare = () => true;
  navigator.share = async (data) => {
    if (isOpening) throw new DOMException('share() is already in progress', 'InvalidStateError');
    isOpening = true;
    await new Promise((done) => setTimeout(done, 600));
    isOpening = false;
    window.shared = data;
  };
}

async function refused({ page, check, says, detail }) {
  await page.click('#camera');
  await says('The camera was not allowed');
  check(await page.isVisible('#camera'), 'there is no way to try again');
  check(/recording/.test(await detail()), 'the page does not offer the other way');
}

function withRefusal() {
  navigator.mediaDevices.getUserMedia = () => new Promise((_, reject) => setTimeout(() => reject(new DOMException('no', 'NotAllowedError')), 400));
}

async function noCamera({ page, says }) {
  await page.click('#camera');
  await says('No camera was found');
}

async function lockdown({ page, says }) {
  await says('Lockdown Mode blocks this page');
  await page.click('#camera');
  await says('Lockdown Mode blocks this page');
}

function withLockdown() {
  delete window.WebAssembly;
  window.Worker = class {
    constructor() {
      throw new Error('no worker');
    }
  };
}

// ---------- the run ----------

/** What runs at the same time stands in one group: a phone has nothing else to do while it scans. */
const groups = [
  { live: { film: 'balanced', before: [withWitness, withSafariLock], steps: live }, text: { film: 'text', before: withShareSheet, steps: text } },
  {
    dense: { film: 'dense', steps: scan },
    refused: { before: withRefusal, steps: refused },
    'no-camera': { steps: noCamera },
    lockdown: { before: withLockdown, steps: lockdown },
    gone: { film: 'dense', before: withDeadReader, steps: gone },
    paused: { film: 'paused', steps: paused },
  },
  {
    sticker: { film: 'balanced', before: [withPainter, withSticker], steps: sticker },
    far: { film: 'far', steps: far },
    soft: { film: 'soft', steps: far },
    nothing: { before: withWall, steps: nothing },
    'no-picture': { before: withoutPicture, steps: noPicture },
  },
  { silent: { film: 'dense', before: withoutAnnouncements, steps: silent }, slow: { film: 'balanced', before: withSlowReader, steps: replayed } },
  { recordings: { film: 'dense', steps: recordings }, few: { film: 'balanced', before: withFewAnnouncements, steps: replayed } },
  {
    close: { film: 'close', steps: scan },
    blurred: { film: 'balanced', before: [withPainter, withBlur], steps: blurred },
    'low-power': { before: withLowPower, steps: lowPower },
    standstill: { before: withStandstill, steps: standstill },
  },
  { screen: { before: withSafariLock, steps: screen } },
];
const names = groups.flatMap((group) => Object.keys(group));
const unknown = (only || []).filter((name) => !names.includes(name));
if (unknown.length) throw new Error(`no scenario is called ${unknown.join(', ')}; there are ${names.join(', ')}`);
const wanted = groups.map((group) => Object.entries(group).filter(([name]) => !only || only.includes(name)));

const started = Date.now();
const seconds = () => Math.round((Date.now() - started) / 1000);
await Promise.all([...new Set(wanted.flat().map(([, { film }]) => film).filter(Boolean))].map(shoot));
console.log(`filmed in ${seconds()} s`);
for (const group of wanted) await Promise.all(group.map(([name, scenario]) => run(name, scenario)));
server.close();
if (!argv.includes('--keep') && !option('work')) rmSync(work, { recursive: true, force: true });
else console.log(`work directory: ${work}`);
console.log(`${seconds()} s in all`);
if (failures) {
  console.log(`${failures} scenario(s) failed`);
  process.exit(1);
}
console.log('the scanner page does what it should');
