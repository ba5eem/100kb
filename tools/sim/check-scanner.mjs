// The scanner page, tested without a phone. The built sender page plays in Chromium, a simulated camera films it
// (tools/sim/camera.py), and a second Chromium with the built scanner page is given that film as its camera, or as
// a recording to read. The page has to hand back the exact file:
//
//   - live from the camera, with the default codes and with the densest, and save it unchanged;
//   - from a recording, also when the first one was cut short, when it stands still although the browser says that
//     it plays, and when the phone is too slow to read all of it in one go;
//   - from an iPhone's recording of its own screen, on which the sender page plays;
//   - without taking the file that has just arrived for a new one;
//   - also when the browser does not announce the pictures of the video, as Safari sometimes does not;
//   - and it says what is wrong when there is no code, no camera, no permission, no WebAssembly, or the QR reader
//     has gone.
//
// Nothing may be fetched, no script error may occur, and nothing may stick out of the smallest phone's screen.
//
//   node tools/sim/check-scanner.mjs [--only NAME[,NAME…]] [--work DIR] [--keep] [--shot DIR]
//
// With --work DIR the films stay there, and are used again the next time.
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
};

async function command(program, ...args) {
  const code = await new Promise((resolve, reject) => spawn(program, args, { stdio: 'inherit' }).on('error', reject).on('close', resolve));
  if (code !== 0) throw new Error(`${program} failed: ${args.join(' ')}`);
}

/** Films a transfer, or takes the film that is there already. Resolves with its path. */
async function shoot(name) {
  const { file = null, page, camera } = films[name];
  const film = join(work, `${name}.mjpeg`);
  if (existsSync(film)) return film;
  const dir = join(work, name);
  await capturePage({ out: dir, file, ...page });
  const options = { sensor: '1920x1080', aim: 25, fps: 30, 'late-ms': 40, seed: 11, film: `${film}.part`, ...camera };
  await command(python, join(root, 'tools', 'sim', 'camera.py'), dir, '--no-read', ...Object.entries(options).flatMap(([key, value]) => [`--${key}`, String(value)]));
  renameSync(`${film}.part`, film);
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
 * @param {() => void} [scenario.before]  runs in the page before its own script
 * @param {(tools: object) => Promise<string>} scenario.steps  returns a remark for the report
 */
async function run(name, { film, before, steps }) {
  const problems = [];
  const check = (ok, message) => ok || problems.push(message);
  const camera = film ? ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${await shoot(film)}`] : [];
  const browser = await chromium.launch({ args: camera });
  let remark = '';
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 664 }, permissions: ['clipboard-read', 'clipboard-write'] });
    const page = await context.newPage();
    page.on('pageerror', (error) => problems.push(`script error: ${error}`));
    page.on('console', (message) => message.type() === 'error' && problems.push(`console: ${message.text()}`));
    page.on('request', (request) => request.url() !== url && !/^(blob|data):/.test(request.url()) && problems.push(`the page asked for ${request.url()}`));
    if (before) await page.addInitScript(before);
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
      /** Waits for the file and compares it with what was sent. */
      async receives(sent, name, seconds) {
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
      /** At every width from the smallest phone up, and on its side, nothing may need sideways scrolling. */
      async fits(what) {
        for (const [width, height] of [[320, 568], [390, 664], [430, 740], [740, 390]]) {
          await page.setViewportSize({ width, height });
          const tooWide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
          check(tooWide <= 0, `${what}: ${tooWide} px too wide at ${width} px`);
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
  console.log(`${problems.length ? 'FAIL' : 'ok  '} ${name}${remark ? `: ${remark}` : ''}`);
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
  const input = ['-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(rate), '-i', film, '-frames:v', String(pictures)];
  const output = ['-c:v', 'vp8', '-b:v', '12M', '-deadline', 'realtime', '-cpu-used', '8', out];
  await command(findFfmpeg(), '-loglevel', 'error', '-y', ...input, ...change, ...output);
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

async function live({ page, check, says, receives, fits, shot, report }) {
  await fits('start');
  await shot('start');
  await page.click('#camera');
  await says('Receiving', 8);
  await fits('receiving');
  await pause(1500);
  await shot('receiving');
  const file = await receives(sample, 'sample-100KiB.bin', 20);
  if (!file) return '';
  await fits('result');
  await shot('result');
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#save')]);
  check(download.suggestedFilename() === 'sample-100KiB.bin', `saved as ${download.suggestedFilename()}`);
  check(readFileSync(await download.path()).equals(sample), 'the saved file has other bytes');
  const { pictures, readMs, pixelsPerModule } = await report();
  // the sender goes on showing the same file
  await page.click('#again');
  await says('This file has already arrived', 8);
  await page.click('#stop');
  check(await page.isVisible('#camera'), 'there is no way to start again after Stop');
  return `${file.seconds.toFixed(1)} s, ${pictures.piece} pictures read, ${pictures.unreadable} not, ${readMs} ms each, ${pixelsPerModule} pixels per module`;
}

async function dense({ page, receives }) {
  await page.click('#camera');
  const file = await receives(sample, 'sample-100KiB.bin', 15);
  return file ? `${file.seconds.toFixed(1)} s` : '';
}

async function recordings({ page, check, says, detail, receives, shot, report }) {
  const film = await shoot('dense');
  const [complete, cutShort, small, nothing] = await Promise.all([
    wholeRecording(),
    recordingOf(film, 'cut-short', { pictures: 45 }), // a second and a half
    recordingOf(film, 'small', { pictures: 30, change: ['-vf', 'scale=480:-2'] }), // as Take Video in the file chooser makes them
    recordingOf(film, 'nothing', { pictures: 30, change: ['-vf', 'crop=600:1080:0:0,scale=1080:-2'] }), // the table beside the screen
  ]);
  const choose = (file) => page.setInputFiles('#recording', file);
  await choose(nothing);
  await says('No code was found in the recording', 10);
  await choose(small);
  await says('This recording is too small', 10);
  await choose(cutShort);
  await says('The recording ended too early', 15);
  check(/^\d+ pieces are missing/.test(await detail()), `it says "${await detail()}"`);
  await shot('cut-short');
  const { rank, blockCount } = (await report()).progress;
  check(rank > 0 && rank < blockCount, `${rank} of ${blockCount} pieces after a second and a half`);
  await choose(complete);
  if (!(await receives(sample, 'sample-100KiB.bin', 25))) return '';
  // the same recording again is a wish, not an accident
  await page.click('#again');
  await choose(complete);
  await receives(sample, 'sample-100KiB.bin', 25);
  return `${rank} of ${blockCount} pieces from the first second and a half, the rest from the next one`;
}

async function screen({ page, receives, report }) {
  const recording = await screenRecording(90);
  const chosen = Date.now();
  await page.setInputFiles('#recording', recording);
  if (!(await receives(sample, 'sample-100KiB.bin', 40))) return '';
  const { width, height, seconds } = (await report()).recording;
  return `${width} × ${height}, ${seconds} s long, read in ${((Date.now() - chosen) / 1000).toFixed(1)} s`;
}

async function silent({ page, check, receives, report }) {
  await page.click('#camera');
  await page.waitForFunction(() => window.agqrScanner.report().polling, null, { timeout: 5000 });
  if (!(await receives(sample, 'sample-100KiB.bin', 15))) return '';
  await page.click('#again');
  await page.click('#stop');
  await page.setInputFiles('#recording', await wholeRecording());
  if (!(await receives(sample, 'sample-100KiB.bin', 25))) return '';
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
  const file = await receives(sample, 'sample-100KiB.bin', 25);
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

async function slow({ page, check, receives, report }) {
  await page.setInputFiles('#recording', await wholeRecording());
  if (!(await receives(sample, 'sample-100KiB.bin', 50))) return '';
  const { pictures, recording } = await report();
  const read = Object.values(pictures).reduce((sum, count) => sum + count, 0);
  const passes = read / (recording.seconds * 6);
  check(passes > 1, `the ${read} pictures that were read fit into one pass, so this shows nothing`);
  return `${read} pictures read, about ${passes.toFixed(1)} passes`;
}

/** A phone that needs a sixth of a second for a picture. */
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

async function text({ page, check, receives, shot }) {
  await page.click('#camera');
  if (!(await receives(note, 'note ключ.txt', 10))) return '';
  await shot('result');
  const shown = await page.textContent('#r-text');
  check(shown.startsWith('Grüße – ключ, 鍵, 🔑.\nAny line'), `the preview begins with ${JSON.stringify(shown.slice(0, 40))}`);
  check(await page.isVisible('#r-partial'), 'the page does not say that the preview is not all');
  await page.click('#copy');
  await page.waitForFunction(() => document.getElementById('copy').textContent === 'Copied');
  check((await page.evaluate(() => navigator.clipboard.readText())) === note.toString('utf8'), 'the copied text is not the whole text');
  await page.click('#save');
  await page.waitForFunction(() => window.shared);
  const shared = await page.evaluate(async () => ({ keys: Object.keys(window.shared), name: window.shared.files[0].name, type: window.shared.files[0].type, text: await window.shared.files[0].text() }));
  check(shared.name === 'note ключ.txt' && shared.type === 'application/octet-stream', `shared as ${shared.name}, ${shared.type}`);
  check(shared.keys.join() === 'files', `shared with ${shared.keys}: with anything but files, Save to Files makes a second file`);
  check(shared.text === note.toString('utf8'), 'the shared file has other bytes');
  return `${note.length} bytes, copied and shared`;
}

/** What the share sheet of an iPhone gets. */
function withShareSheet() {
  navigator.canShare = () => true;
  navigator.share = async (data) => {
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
  { live: { film: 'balanced', steps: live }, text: { film: 'text', before: withShareSheet, steps: text } },
  {
    dense: { film: 'dense', steps: dense },
    refused: { before: withRefusal, steps: refused },
    'no-camera': { steps: noCamera },
    lockdown: { before: withLockdown, steps: lockdown },
    gone: { film: 'dense', before: withDeadReader, steps: gone },
  },
  { silent: { film: 'dense', before: withoutAnnouncements, steps: silent }, slow: { before: withSlowReader, steps: slow } },
  { recordings: { film: 'dense', steps: recordings } },
  { screen: { steps: screen }, standstill: { before: withStandstill, steps: standstill } },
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
