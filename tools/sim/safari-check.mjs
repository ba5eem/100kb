// Opens the scanner page in Safari on an iPhone of the iOS Simulator and has it receive files: from a camera (a
// canvas that plays the codes, for the Simulator has no camera), from recordings like those of the Camera app, and
// from what the phone has recorded of its own screen while it showed the sender page.
// What happens in the page is in safari-probe.js. Needs macOS with Xcode.
//
//   node tools/sim/safari-check.mjs [--ios 26] [--shot DIR] [RECORDING.mov…]     each a film of the 100 KiB sample
//
// It takes the newest iOS that is installed, or the newest of the version asked for.
// The page is served from this machine under http://127.0.0.1, which Safari treats like https.

import { build } from 'esbuild';
import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const argv = process.argv.slice(2);
const option = (name) => (argv.includes(`--${name}`) ? argv.splice(argv.indexOf(`--${name}`), 2)[1] : null);
const shots = option('shot');
const iosWanted = option('ios');
if (shots) mkdirSync(shots, { recursive: true });
const clips = new Map(argv.map((path) => [`/${basename(path)}`, path]));
const LIMIT_SECONDS = 9 * 60; // for everything the scanner page does
const RECORD_SECONDS = 15; // of the sender page: twice what the sample takes

const run = promisify(execFile);
const simctl = (seconds, ...args) => run('xcrun', ['simctl', ...args], { timeout: seconds * 1000, maxBuffer: 1 << 26 });
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/** The first iPhone of the newest iOS. */
async function findPhone() {
  const { devices } = JSON.parse((await simctl(60, 'list', 'devices', 'available', '-j')).stdout);
  const phones = Object.entries(devices).flatMap(([runtime, list]) => {
    const version = /iOS-(\d+)-(\d+)/.exec(runtime);
    return version ? list.filter(({ name }) => name.startsWith('iPhone')).map(({ udid, name }) => ({ udid, name, major: +version[1], minor: +version[2] })) : [];
  });
  const fitting = phones.filter(({ major }) => !iosWanted || major === Number(iosWanted));
  if (!fitting.length) throw new Error(`no iPhone with iOS ${iosWanted || ''} is installed, only ${phones.map(({ name, major, minor }) => `${name} (${major}.${minor})`).join(', ') || 'none at all'}`);
  return fitting.reduce((best, phone) => ((phone.major - best.major || phone.minor - best.minor) > 0 ? phone : best));
}

const { outputFiles } = await build({ entryPoints: [join(root, 'tools', 'sim', 'safari-probe.js')], bundle: true, format: 'iife', write: false, target: 'safari16.4' });
const withScript = (page, script) => readFileSync(join(root, page, 'dist', `agqr-${page}.html`), 'utf8').replace('<body>', () => `<body><script>${script}</script>`);
const pages = new Map([
  ['/', withScript('scanner', outputFiles[0].text)],
  ['/sender', withScript('sender', `setTimeout(() => fetch('/tell', { method: 'POST', body: JSON.stringify({ what: 'sender', ...agqrSender.info() }) }), 5000);`)],
]);
const asked = new Set(); // which of them Safari has asked for

const phone = await findPhone();
console.log(`${phone.name} with iOS ${phone.major}.${phone.minor}`);

const told = new Map(); // what the pages have said, by its kind

const server = createServer(async (request, response) => {
  if (request.method === 'POST') {
    let body = '';
    for await (const chunk of request) body += chunk;
    const { what, ...facts } = JSON.parse(body);
    if (what === 'shot') {
      if (shots) await simctl(30, 'io', phone.udid, 'screenshot', join(shots, `${facts.name}.png`)).catch((error) => console.log(`no screenshot: ${error.message}`));
    } else if (what === 'diary') {
      for (const line of facts.lines) console.log(`       ${line}`);
    } else if (what === 'check') {
      console.log(`${facts.ok ? 'ok  ' : 'FAIL'} ${facts.name}  ${JSON.stringify(facts.details)}`);
    } else {
      console.log(`${what}: ${JSON.stringify(facts)}`);
    }
    response.end();
    told.set(what, facts);
  } else if (pages.has(request.url)) {
    asked.add(request.url);
    response.setHeader('content-type', 'text/html; charset=utf-8').end(pages.get(request.url));
  } else if (request.url === '/clips') {
    response.setHeader('content-type', 'application/json').end(JSON.stringify([...clips.keys()]));
  } else if (clips.has(decodeURI(request.url))) {
    response.setHeader('content-type', 'video/quicktime').end(readFileSync(clips.get(decodeURI(request.url))));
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

/** Opens a page in Safari. The first call can fail while a new device is still settling in. */
async function open(path) {
  for (let attempt = 1; !asked.has(path); attempt++) {
    if (attempt > 8) throw new Error(`Safari does not open ${path}`);
    await simctl(45, 'openurl', phone.udid, url + path).catch((error) => console.log(`openurl: ${String(error.stderr || error.message).trim()}`));
    for (let i = 0; i < 40 && !asked.has(path); i++) await pause(500);
  }
}

/** Records the screen of the phone. Soon after its start, the Simulator may not be able to yet. */
async function recordScreen(clip) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const recorder = spawn('xcrun', ['simctl', 'io', phone.udid, 'recordVideo', '--codec=h264', '--force', clip]);
    const ended = new Promise((resolve) => recorder.on('close', resolve).on('error', resolve));
    let said = '';
    const started = new Promise((resolve) => {
      for (const stream of [recorder.stdout, recorder.stderr]) {
        stream.on('data', (text) => {
          process.stdout.write(text);
          said += text;
          if (said.includes('Recording started')) resolve(true); // with the first picture
        });
      }
    });
    const isRecording = await Promise.race([started, ended.then(() => false), pause(60000).then(() => false)]);
    if (isRecording) await pause(RECORD_SECONDS * 1000);
    recorder.kill('SIGINT'); // the way to end it
    await Promise.race([ended, pause(30000)]);
    if (isRecording && existsSync(clip)) return;
    recorder.kill('SIGKILL');
    console.log(`the Simulator has not recorded its screen, attempt ${attempt}`);
  }
  throw new Error('the Simulator cannot record its screen');
}

/** The phone shows the sender page and records its own screen: what a person can do who has no second one. */
async function recordItself() {
  await open('/sender');
  await wait('sender', 60);
  if (shots) await simctl(30, 'io', phone.udid, 'screenshot', join(shots, 'sender.png')).catch(() => {});
  const clip = join(mkdtempSync(join(tmpdir(), 'agqr-safari-')), 'screen.mov');
  await recordScreen(clip);
  clips.set('/screen.mov', clip);
}

let failures = 1;
try {
  for (let attempt = 1; ; attempt++) {
    // a Simulator that hangs while it starts is started again
    await simctl(60, 'boot', phone.udid).catch(() => {});
    if (await simctl(300, 'bootstatus', phone.udid, '-b').then(() => true, () => false)) break;
    if (attempt === 3) throw new Error('the Simulator does not start');
    await simctl(60, 'shutdown', phone.udid).catch(() => {});
  }
  await recordItself();
  await open('/');
  ({ failures } = await wait('end', LIMIT_SECONDS));
} catch (error) {
  console.log(`FAILED: ${error.message}`);
  if (shots) await simctl(30, 'io', phone.udid, 'screenshot', join(shots, 'failed.png')).catch(() => {});
  failures = 1;
} finally {
  await simctl(60, 'shutdown', phone.udid).catch(() => {});
  server.close();
}
console.log(failures ? 'the scanner page fails in Safari' : 'the scanner page works in Safari');
process.exit(failures ? 1 : 0);
