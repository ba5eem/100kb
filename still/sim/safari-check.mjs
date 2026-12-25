// Both pages in Safari on an iPhone of the iOS Simulator. The phone opens the sender page and takes a screenshot of its own screen, as a
// person does who has only one phone, and the scanner page has to get the file of 100 KiB out of it; then out of simulated photos, and
// out of a stand-in for the camera, which the Simulator does not have. What happens in the scanner page is in safari-probe.js.
//
//   node still/sim/safari-check.mjs [--ios 26] [--shots DIR] PHOTO.jpg…
//
// The photos are those of the picture that `draw.mjs --test-file` draws. Needs macOS with Xcode; takes the newest iOS that is installed,
// or the newest of the version asked for. The pages are served from this machine under http://127.0.0.1, which Safari treats like https.

import { build } from 'esbuild';
import { PNG } from 'pngjs';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { ADDED } from '../js/reader.js';
import { newReader } from '../test/pictures.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const option = (name) => (argv.includes(`--${name}`) ? argv.splice(argv.indexOf(`--${name}`), 2)[1] : null);
const iosWanted = option('ios');
const shots = option('shots') || mkdtempSync(join(tmpdir(), 'lux-safari-'));
mkdirSync(shots, { recursive: true });
const photos = new Map(argv.map((path) => [`/photos/${basename(path)}`, path]));
const LIMIT_SECONDS = 9 * 60; // for everything the scanner page does
const START_SECONDS = 7 * 60; // until the phone has started: iOS 27 has taken more than 4 minutes
const PATIENCE_SECONDS = 7 * 60; // until Safari opens the first page: iOS 26 has taken 6 minutes on a machine with macOS 15
const LOAD_SECONDS = 5 * 60; // from then until it is loaded and runs: a minute was not enough for iOS 27, which overloads its machine for some time
const PAINT_SECONDS = 2 * 60; // from then until it is to be seen on the screen

const run = promisify(execFile);
const simctl = (seconds, ...args) => run('xcrun', ['simctl', ...args], { timeout: seconds * 1000, maxBuffer: 1 << 26 });
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/**
 * The simulated devices, by the names of their systems. A Mac that has just started tells them after ten seconds, sometimes after half a minute. But
 * the Simulator of Xcode 26.3 can also hang ("simdiskimaged jetsam-looping" in Apple's notes on 26.4, which does not run on macOS 15). Then its two
 * services are ended, which makes macOS start them again, and it gets more time to answer.
 */
async function listDevices() {
  for (let attempt = 1; ; attempt++) {
    try {
      return JSON.parse((await simctl(60 * attempt, 'list', 'devices', 'available', '-j')).stdout).devices;
    } catch (error) {
      if (attempt === 4 || error.code === 'ENOENT') throw error;
      const { stdout } = await run('ps', ['-Awwo', 'etime,rss,comm']).catch(() => ({ stdout: '' }));
      const services = stdout.split('\n').filter((line) => /CoreSimulatorService|simdiskimaged/.test(line));
      console.log(['the Simulator does not answer, so its services are started again:', error.stderr, ...services].filter(Boolean).join('\n'));
      await run('sudo', ['-n', 'killall', '-9', 'simdiskimaged']).catch(() => {}); // it belongs to the system
      await run('killall', ['-9', 'com.apple.CoreSimulator.CoreSimulatorService']).catch(() => {});
    }
  }
}

/** The first iPhone of the newest iOS. */
async function findPhone() {
  const devices = await listDevices();
  const phones = Object.entries(devices).flatMap(([runtime, list]) => {
    const version = /iOS-(\d+)-(\d+)/.exec(runtime);
    return version ? list.filter(({ name }) => name.startsWith('iPhone')).map(({ udid, name }) => ({ udid, name, major: +version[1], minor: +version[2] })) : [];
  });
  const fitting = phones.filter(({ major }) => !iosWanted || major === Number(iosWanted));
  if (!fitting.length) throw new Error(`no iPhone with iOS ${iosWanted || ''} is installed, only ${phones.map(({ name, major, minor }) => `${name} (${major}.${minor})`).join(', ') || 'none at all'}`);
  return fitting.reduce((best, phone) => ((phone.major - best.major || phone.minor - best.minor) > 0 ? phone : best));
}

const { outputFiles } = await build({ entryPoints: [join(here, 'safari-probe.js')], bundle: true, format: 'iife', write: false, target: 'safari16.4' });
const withScript = (page, script) => readFileSync(join(here, '..', page, 'dist', `lux-${page}.html`), 'utf8').replace('<body>', () => `<body><script>${script}</script>`);
const TELL_SENDER = `addEventListener('load', async () => {
  await luxSender.ready;
  setTimeout(() => fetch('/tell', { method: 'POST', body: JSON.stringify({ what: 'sender', height: innerHeight, ...luxSender.info() }) }), 2000);
});`;
const pages = new Map([
  ['/', withScript('scanner', outputFiles[0].text)],
  ['/sender', withScript('sender', TELL_SENDER)],
]);
/** The page's code around the place of an error. The scripts are packed into a few long lines, where the number of a line says little. */
function codeAt({ at, stack }) {
  const [, path, line, column] = /:\/\/[^/]+(\/[^:\s]*):(\d+):(\d+)/.exec(`${at}\n${stack}`) || [];
  const code = (pages.get(path) || '').split('\n')[line - 1] || '';
  return `${code.slice(Math.max(0, column - 200), column)} <<< here >>> ${code.slice(column, Number(column) + 100)}`;
}
const asked = new Set(); // which of them Safari has asked for
const told = new Map(); // what the pages have said, by its kind
let failures = 0; // counted here: a page that Safari loads anew, as it does after a crash, starts from the beginning
let loads = 0; // of the scanner page

const phone = await findPhone();
console.log(`${phone.name} with iOS ${phone.major}.${phone.minor}`);
/** The first one can take longer than all the rest together, or get stuck, while a new device is still settling in. */
async function screenshot(name) {
  const take = () => simctl(90, 'io', phone.udid, 'screenshot', join(shots, `${name}.png`));
  await take().catch(take);
}

const server = createServer(async (request, response) => {
  if (request.method === 'POST') {
    let body = '';
    for await (const chunk of request) body += chunk;
    const { what, ...facts } = JSON.parse(body);
    if (what === 'facts') loads++;
    if (what === 'error' || facts.ok === false) failures++;
    if (what === 'shot') await screenshot(facts.name).catch((error) => console.log(`no screenshot: ${error.message}`));
    else if (what === 'check') console.log(`${facts.ok ? 'ok  ' : 'FAIL'} ${facts.name}  ${JSON.stringify(facts.details)}`);
    else console.log(`${what}: ${JSON.stringify(facts)}${what === 'error' ? `\n  at ${codeAt(facts)}` : ''}`);
    response.end();
    told.set(what, facts);
  } else if (pages.has(request.url)) {
    asked.add(request.url);
    response.setHeader('content-type', 'text/html; charset=utf-8').end(pages.get(request.url));
  } else if (request.url === '/photos') {
    response.setHeader('content-type', 'application/json').end(JSON.stringify([...photos.keys()]));
  } else if (photos.has(decodeURI(request.url))) {
    response.setHeader('content-type', /\.png$/.test(request.url) ? 'image/png' : 'image/jpeg').end(readFileSync(photos.get(decodeURI(request.url))));
  } else {
    response.writeHead(404).end();
  }
}).listen(0, '127.0.0.1');
await new Promise((ready) => server.once('listening', ready));
const url = `http://127.0.0.1:${server.address().port}`;

/** Resolves with what a page tells, or fails. */
async function wait(what, seconds) {
  for (let i = 0; i < seconds * 4 && !told.has(what); i++) await pause(250);
  if (!told.has(what)) throw new Error(`the page has not told "${what}" after ${seconds} s`);
  return told.get(what);
}

const stop = () => simctl(60, 'shutdown', phone.udid).catch(() => {});

/** Starts the phone. One that hangs while it starts is started again. */
async function start() {
  for (let attempt = 1; ; attempt++) {
    await simctl(60, 'boot', phone.udid).catch(() => {});
    if (await simctl(START_SECONDS, 'bootstatus', phone.udid, '-b').then(() => true, () => false)) return;
    if (attempt === 3) throw new Error('the Simulator does not start');
    await stop();
  }
}

/**
 * Opens a page in Safari. A new phone can be busy with itself for some minutes, and opens nothing until then; or hangs for good. Resolves with how
 * many tries it took: a late one can still open the page once more.
 */
async function open(path) {
  let since = Date.now();
  let isSecondTry = false;
  let tries = 0;
  while (!asked.has(path)) {
    if (Date.now() - since > PATIENCE_SECONDS * 1000) {
      if (isSecondTry) throw new Error(`Safari does not open ${path}`);
      console.log('nothing opens: the phone is started again');
      await stop();
      await start();
      asked.delete(path);
      since = Date.now();
      isSecondTry = true;
    }
    tries++;
    await simctl(45, 'openurl', phone.udid, url + path).catch((error) => console.log(`openurl: ${String(error.stderr || error.message).trim().split('\n').slice(0, 3).join(' ')}`));
    for (let i = 0; i < 40 && !asked.has(path); i++) await pause(500);
  }
  return tries;
}

async function showsPicture(path) {
  const { width, height, data } = PNG.sync.read(readFileSync(path));
  return (await newReader()).addRgba(data, width, height) === ADDED;
}

/** The phone shows the sender page and takes a screenshot of it. */
async function shootSender() {
  await open('/sender');
  const { ratio, pixels, left, top, width, height } = await wait('sender', LOAD_SECONDS);
  if (left < 0 || top < 0 || top + width > height) throw new Error('the first screen of the sender page does not show all of the picture');
  if (!Number.isInteger(ratio) || pixels !== ratio) throw new Error(`a pixel of the picture takes ${pixels} pixels of a screen with ratio ${ratio}`);
  const path = join(shots, 'sender.png');
  const since = Date.now();
  // A person looks at the screen first. On a new phone with much else to do, the page is ready long before Safari has painted it.
  for (await screenshot('sender'); !(await showsPicture(path)); await screenshot('sender')) {
    if (Date.now() - since > PAINT_SECONDS * 1000) throw new Error('the screen does not show the picture of the sender page');
    console.log('the picture is not on the screen yet');
    await pause(3000);
  }
  photos.set('/photos/sender.png', path);
}

try {
  await start();
  await shootSender();
  const tries = await open('/');
  await wait('end', LIMIT_SECONDS);
  if (loads > tries) throw new Error('Safari has loaded the scanner page again by itself, as it does after a crash');
} catch (error) {
  failures++;
  console.log(`FAILED: ${error.message}`);
  await screenshot('failed').catch(() => {});
} finally {
  await stop();
  server.close();
}
console.log(failures ? 'the check has failed' : 'the pages work in Safari');
process.exit(failures ? 1 : 0);
