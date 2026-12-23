// What the browser checks of the scanner page have in common: a server for the built page, a browser of its own for each scenario,
// and tools for the steps in it. Nothing may be fetched, and no script error may occur, whatever the scenario is about.

import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { crc32 } from '../../../sender/src/core/bytes.js';

const { chromium } = createRequire(import.meta.url)('playwright');

const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const option = (name) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : null);
const only = option('only') ? option('only').split(',') : null;
const shots = option('shot');
if (shots) mkdirSync(shots, { recursive: true });

/** Where films and other files of a check go: --work DIR keeps them for the next time. */
export const work = option('work') || mkdtempSync(join(tmpdir(), 'lux-scanner-'));
mkdirSync(work, { recursive: true });

export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
export const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/** Writes RGBA pixels into a PNG file, and returns its path. */
export function pngFile(name, { data, width, height }) {
  const chunk = (type, content) => {
    const out = Buffer.alloc(12 + content.length);
    out.writeUInt32BE(content.length, 0);
    out.write(type, 4, 'latin1');
    out.set(content, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + content.length)), 8 + content.length);
    return out;
  };
  const size = Buffer.alloc(13);
  size.writeUInt32BE(width, 0);
  size.writeUInt32BE(height, 4);
  size.set([8, 6], 8); // eight bits each of red, green, blue and alpha
  const rows = Buffer.alloc(height * (1 + 4 * width));
  for (let y = 0; y < height; y++) rows.set(data.subarray(4 * width * y, 4 * width * (y + 1)), y * (1 + 4 * width) + 1);
  const path = join(work, `${name}.png`);
  writeFileSync(path, Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', size), chunk('IDAT', deflateSync(rows, { level: 1 })), chunk('IEND', Buffer.alloc(0))]));
  return path;
}

/** Unpacks a zip file whose files are not compressed into a folder of its own, and returns the folder. */
export function unzipped(name, bytes) {
  const folder = join(work, name);
  mkdirSync(folder, { recursive: true });
  const end = bytes.length - 22;
  for (let n = bytes.readUInt16LE(end + 10), at = bytes.readUInt32LE(end + 16); n > 0; n--) {
    const length = bytes.readUInt32LE(at + 24);
    const nameLength = bytes.readUInt16LE(at + 28);
    const start = bytes.readUInt32LE(at + 42) + 30 + nameLength;
    writeFileSync(join(folder, bytes.toString('utf8', at + 46, at + 46 + nameLength)), bytes.subarray(start, start + length));
    at += 46 + nameLength;
  }
  return folder;
}

/** --page FILE checks another build of the page. */
const html = readFileSync(option('page') || join(here, '..', 'dist', 'lux-scanner.html'));

/** What Safari leaves of the screen of an iPhone SE with larger text, an SE, a 14, a Pro Max, and an SE on its side. */
const PHONES = [[320, 454], [375, 548], [390, 664], [430, 739], [667, 331]];

let failures = 0;
const started = Date.now();

const server = createServer((request, response) => {
  response.setHeader('content-type', 'text/html; charset=utf-8');
  // as claude.ai shows it: in a frame that has no address of its own
  response.end(request.url === '/frame' ? '<iframe src="/" sandbox="allow-scripts" allow="camera" style="border:0;width:100%;height:98vh"></iframe>' : html);
}).listen(0, '127.0.0.1');
await new Promise((ready) => server.once('listening', ready));
export const url = `http://127.0.0.1:${server.address().port}/`;

/**
 * Runs a scenario.
 * @param {string} name
 * @param {object} scenario
 * @param {string[]} [scenario.args]     for the browser
 * @param {object} [scenario.context]    options of the browser's context
 * @param {string} [scenario.path]       'frame' for the page in a frame without an address of its own
 * @param {Array<[Function, any]>} [scenario.before]  run in the page before its own script, each with its argument
 * @param {boolean} [scenario.hasClock]  the page's clock can be set forward
 * @param {(tools: object) => Promise<string | void>} scenario.steps  returns a remark for the report
 */
export async function run(name, { args = [], context = {}, path = '', before = [], hasClock = false, steps }) {
  if (only && !only.includes(name)) return;
  const problems = [];
  const check = (ok, message) => {
    if (!ok) problems.push(message);
    return !!ok;
  };
  const begun = Date.now();
  let remark = '';
  const browser = await chromium.launch({ args });
  try {
    const opened = await browser.newContext({ viewport: { width: 390, height: 664 }, deviceScaleFactor: 2, permissions: ['clipboard-read', 'clipboard-write'], ...context });
    const page = await opened.newPage();
    page.on('pageerror', (error) => problems.push(`script error: ${error.stack}`));
    page.on('console', (message) => message.type() === 'error' && problems.push(`console: ${message.text()}`));
    page.on('request', (request) => !request.url().startsWith(url) && !/^(blob|data):/.test(request.url()) && problems.push(`the page asked for ${request.url()}`));
    if (hasClock) await page.clock.install();
    for (const [script, value] of before) await page.addInitScript(script, value);
    await page.goto(url + path);
    const frame = path ? page.frames()[1] : page; // where the scanner is
    await frame.waitForFunction(() => window.luxScanner);
    const title = () => frame.textContent('#title');
    const tools = {
      page,
      frame,
      check,
      title,
      detail: () => frame.textContent('#detail'),
      report: () => frame.evaluate(() => window.luxScanner.report()),
      loaded: () => frame.evaluate(() => window.luxScanner.loaded),
      /** Waits until the page says `text` in its title, or fails. */
      async says(text, seconds = 15) {
        const arrived = await frame.waitForFunction((wanted) => document.getElementById('title').textContent === wanted, text, { timeout: seconds * 1000 }).then(() => true, () => false);
        check(arrived, `expected "${text}", but the page says "${await title()}"`);
        return arrived;
      },
      /** What the page says during the next seconds, one after the other. */
      listen: (seconds) =>
        frame.evaluate(async (until) => {
          const said = [];
          for (const end = performance.now() + until * 1000; performance.now() < end; await new Promise((done) => setTimeout(done, 50))) {
            const text = document.getElementById('title').textContent;
            if (text !== said[said.length - 1]) said.push(text);
          }
          return said;
        }, seconds),
      /** Waits for the file and compares it with what was sent. */
      async receives(content, fileName, seconds = 30) {
        const arrived = await frame.waitForSelector('#result:not([hidden])', { timeout: seconds * 1000 }).then(() => true, () => false);
        if (!check(arrived, `no file within ${seconds} s, the page says "${await title()}": ${JSON.stringify(await tools.report())}`)) return null;
        const file = await frame.evaluate(() => {
          const { bytes, name: called, sha256: hash, photos, seconds: took } = window.luxScanner.file();
          const binary = Array.from(new Uint8Array(bytes), (byte) => String.fromCharCode(byte)).join('');
          return { base64: btoa(binary), name: called, hash, photos, took };
        });
        const is = sha256(Buffer.from(file.base64, 'base64'));
        check(is === sha256(content), `the file is not the one that was sent: SHA-256 ${is}`);
        check((await frame.textContent('#r-hash')).replace(/\s/g, '') === is && file.hash === is, 'the page shows another hash');
        check((await frame.textContent('#r-name')) === fileName, `the file is called ${file.name}`);
        return file;
      },
      /** Chooses photos. Resolves when the page has begun to read them. */
      async choose(...files) {
        const isNoticed = frame.evaluate(() => new Promise((done) => document.getElementById('photos').addEventListener('change', () => setTimeout(done), { once: true })));
        await frame.setInputFiles('#photos', files);
        await isNoticed;
      },
      /** Waits until the page has done with the photos that were chosen. */
      settled: (seconds = 20) => frame.waitForFunction(() => document.getElementById('stop').hidden, null, { timeout: seconds * 1000 }),
      /** Taps something that saves a file, and returns its name and its bytes. */
      async saved(selector) {
        const [download] = await Promise.all([page.waitForEvent('download'), frame.click(selector)]);
        return { name: download.suggestedFilename(), bytes: readFileSync(await download.path()) };
      },
      /** Nothing may need sideways scrolling, and while the person aims, what to do and the signal have to be in view. */
      async fits(what, { mayScroll = false } = {}) {
        for (const [width, height] of PHONES) {
          await page.setViewportSize({ width, height });
          const { tooWide, bottom } = await frame.evaluate(() => {
            const ends = ['title', 'detail', 'tips', 'progress'].map((id) => document.getElementById(id).getBoundingClientRect().bottom);
            return { tooWide: document.documentElement.scrollWidth - innerWidth, bottom: Math.max(...ends) };
          });
          check(tooWide <= 0, `${what}: ${tooWide} px too wide at ${width} px`);
          check(mayScroll || width < 375 || bottom <= height, `${what}: it goes on until ${Math.round(bottom)} of ${height} px, at a width of ${width}`);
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
  console.log(`${problems.length ? 'FAIL' : 'ok  '} ${name} (${((Date.now() - begun) / 1000).toFixed(1)} s)${remark ? `: ${remark}` : ''}`);
  for (const problem of problems) console.log(`       ${problem}`);
  if (problems.length) failures++;
}

/** Call at the end. */
export function finished() {
  server.close();
  if (!option('work')) rmSync(work, { recursive: true, force: true });
  console.log(`${failures ? `${failures} failed` : 'all is well'}, after ${Math.round((Date.now() - started) / 1000)} s`);
  process.exitCode = failures ? 1 : 0;
}
