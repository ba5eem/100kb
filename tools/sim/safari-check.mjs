// Opens the scanner page in Safari on an iPhone of the iOS Simulator and has it receive files: from a camera (a
// canvas that plays the codes, for the Simulator has no camera) and from recordings like those of the Camera app.
// What happens in the page is in safari-probe.js. Needs macOS with Xcode.
//
//   node tools/sim/safari-check.mjs [--ios 26] [--shot DIR] [RECORDING.mov…]     each a film of the 100 KiB sample
//
// It takes the newest iOS that is installed, or the newest of the version asked for.
// The page is served from this machine under http://127.0.0.1, which Safari treats like https.

import { build } from 'esbuild';
import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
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
const LIMIT_MS = 9 * 60 * 1000; // for everything the page does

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
const html = readFileSync(join(root, 'scanner', 'dist', 'agqr-scanner.html'), 'utf8').replace('<body>', () => `<body><script>${outputFiles[0].text}</script>`);

const phone = await findPhone();
console.log(`${phone.name} with iOS ${phone.major}.${phone.minor}`);
let opened = false;
let end;
const over = new Promise((resolve) => (end = resolve));

const server = createServer(async (request, response) => {
  if (request.method === 'POST') {
    let body = '';
    for await (const chunk of request) body += chunk;
    const { what, ...facts } = JSON.parse(body);
    if (what === 'shot') {
      if (shots) await simctl(30, 'io', phone.udid, 'screenshot', join(shots, `${facts.name}.png`)).catch((error) => console.log(`no screenshot: ${error.message}`));
    } else if (what === 'check') {
      console.log(`${facts.ok ? 'ok  ' : 'FAIL'} ${facts.name}  ${JSON.stringify(facts.details)}`);
    } else {
      console.log(`${what}: ${JSON.stringify(facts)}`);
    }
    response.end();
    if (what === 'end') end(facts.failures);
  } else if (request.url === '/') {
    opened = true;
    response.setHeader('content-type', 'text/html; charset=utf-8').end(html);
  } else if (request.url === '/clips') {
    response.setHeader('content-type', 'application/json').end(JSON.stringify([...clips.keys()]));
  } else if (clips.has(decodeURI(request.url))) {
    response.setHeader('content-type', 'video/quicktime').end(readFileSync(clips.get(decodeURI(request.url))));
  } else {
    response.writeHead(404).end();
  }
}).listen(0, '127.0.0.1');
await new Promise((ready) => server.once('listening', ready));
const url = `http://127.0.0.1:${server.address().port}/`;

let failures = 1;
try {
  for (let attempt = 1; ; attempt++) {
    // a Simulator that hangs while it starts is started again
    await simctl(60, 'boot', phone.udid).catch(() => {});
    if (await simctl(300, 'bootstatus', phone.udid, '-b').then(() => true, () => false)) break;
    if (attempt === 3) throw new Error('the Simulator does not start');
    await simctl(60, 'shutdown', phone.udid).catch(() => {});
  }
  // The first call can fail while a new device is still settling in.
  for (let attempt = 1; !opened; attempt++) {
    if (attempt > 8) throw new Error('Safari does not open the page');
    await simctl(45, 'openurl', phone.udid, url).catch((error) => console.log(`openurl: ${String(error.stderr || error.message).trim()}`));
    for (let i = 0; i < 40 && !opened; i++) await pause(500);
  }
  failures = await Promise.race([over, pause(LIMIT_MS).then(() => 'late')]);
  if (failures === 'late') throw new Error(`the page has not finished after ${LIMIT_MS / 60000} minutes`);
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
