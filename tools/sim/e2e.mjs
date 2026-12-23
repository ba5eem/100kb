// End-to-end proof without a phone: the built sender page plays in Chromium, a simulated camera films it
// (tools/sim/camera.py), an independent QR reader (zxing-cpp) reads the camera frames, and the Swift core
// that the iOS app is built on (the `agqr` command) rebuilds the file. A scenario passes when the rebuilt
// file is byte-for-byte the file that was sent.
//
//   node tools/sim/e2e.mjs [--only NAME[,NAME…]] [--work DIR] [--keep]
//
// Needs: the built page (npm run build), Python with tools/sim/requirements.txt (AGQR_PYTHON, default
// python3), and the Swift toolchain (or AGQR_DECODER pointing at a built `agqr`).

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { capturePage } from './capture-page.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const argv = process.argv.slice(2);
const option = (name) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : null);
const only = option('only') ? option('only').split(',') : null;
const work = option('work') || mkdtempSync(join(tmpdir(), 'agqr-e2e-'));
const python = process.env.AGQR_PYTHON || 'python3';

function decoderPath() {
  if (process.env.AGQR_DECODER) return process.env.AGQR_DECODER;
  // Always, so that the decoder under test is the one in the sources; it takes a second when nothing has changed.
  console.log('building the Swift decoder…');
  const built = spawnSync('swift', ['build', '-c', 'release', '--product', 'agqr'], { cwd: join(root, 'ios', 'AGQRKit'), stdio: 'inherit' });
  if (built.status !== 0) throw new Error('swift build failed');
  return join(root, 'ios', 'AGQRKit', '.build', 'release', 'agqr');
}

/** Deterministic test files, written into the work directory. */
function makeFile(kind) {
  const path = join(work, 'files', kind.name);
  mkdirSync(dirname(path), { recursive: true });
  let bytes;
  if (kind.type === 'text') {
    // a log file: compresses well, so it takes the page's CompressionStream path
    const lines = [];
    let x = 7;
    for (let i = 0; lines.join('\n').length < kind.length; i++) {
      x = (Math.imul(x, 1103515245) + 12345) >>> 0;
      lines.push(`2026-12-22T10:${String(i % 60).padStart(2, '0')}:${String((x >>> 8) % 60).padStart(2, '0')}Z sensor=${x % 17} reading=${(x % 100000) / 100} status=${['ok', 'ok', 'ok', 'warn', 'ok'][x % 5]} ключ=värde`);
    }
    bytes = Buffer.from(lines.join('\n').slice(0, kind.length), 'utf8');
  } else {
    bytes = Buffer.alloc(kind.length);
    let x = kind.seed >>> 0;
    for (let i = 0; i < bytes.length; i++) {
      x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
      bytes[i] = x >>> 24;
    }
  }
  writeFileSync(path, bytes);
  return path;
}

const scenarios = [
  { name: 'balanced', about: '100 KiB sample, default speed (117 modules, 12 codes/s), 30 fps camera', page: { version: 25, rate: 12 }, camera: { fps: 30, 'px-per-module': 6.5 } },
  { name: 'fast', about: '100 KiB sample, Fast (117 modules, 20 codes/s), 30 fps camera', page: { version: 25, rate: 20 }, camera: { fps: 30, 'px-per-module': 6.5 } },
  { name: 'fast-60fps', about: '100 KiB sample, Fast, 60 fps camera', page: { version: 25, rate: 20 }, camera: { fps: 60, 'px-per-module': 6.5, 'exposure-ms': 6, 'readout-ms': 10 } },
  { name: 'steady', about: '100 KiB sample, Steady (85 modules, 10 codes/s), 30 fps camera', page: { version: 17, rate: 10 }, camera: { fps: 30, 'px-per-module': 8.7 } },
  { name: 'dense', about: '100 KiB sample, Dense (177 modules, 12 codes/s), 30 fps camera', page: { version: 40, rate: 12 }, camera: { fps: 30, 'px-per-module': 4.7, blur: 0.8 } },
  { name: 'far-and-shaky', about: '100 KiB sample, default speed, phone too far, tilted, out of focus', page: { version: 25, rate: 12 }, camera: { fps: 30, 'px-per-module': 4.3, blur: 1.15, tilt: 14, rotate: 10, noise: 5, shake: 2.5 } },
  { name: 'compressed-text', about: '300 kB log file, compressed by the page, default speed', file: { name: 'sensor-log.txt', type: 'text', length: 300000 }, expectCompressed: true, page: { version: 25, rate: 12 }, camera: { fps: 30, 'px-per-module': 6.5 } },
  { name: 'unicode-name', about: '5 kB file with a non-ASCII name', file: { name: 'ключ – 鍵 🔑.bin', type: 'random', length: 5000, seed: 3 }, page: { version: 25, rate: 12 }, camera: { fps: 30, 'px-per-module': 6.5 } },
  { name: 'empty-file', about: 'an empty file', file: { name: 'empty.dat', type: 'random', length: 0, seed: 1 }, page: { version: 25, rate: 12 }, camera: { fps: 30, 'px-per-module': 6.5 } },
];

function runPipeline(decoderBinary, frames, cameraOptions, outDir, statsFile) {
  return new Promise((resolve, reject) => {
    const cameraArgs = [join(root, 'tools', 'sim', 'camera.py'), frames, '--stats', statsFile];
    for (const [key, value] of Object.entries(cameraOptions)) cameraArgs.push(`--${key}`, String(value));
    const camera = spawn(python, cameraArgs, { stdio: ['ignore', 'pipe', 'inherit'] });
    const decoder = spawn(decoderBinary, ['decode', '--out', outDir], { stdio: ['pipe', 'pipe', 'inherit'] });
    camera.stdout.pipe(decoder.stdin);
    decoder.stdin.on('error', () => {}); // the decoder stops reading as soon as the file is complete
    let output = '';
    decoder.stdout.on('data', (chunk) => (output += chunk));
    let cameraCode = null;
    let decoderCode = null;
    const done = () => {
      if (cameraCode === null || decoderCode === null) return;
      try {
        resolve({ result: JSON.parse(output.trim().split('\n').pop()), stats: JSON.parse(readFileSync(statsFile, 'utf8')), cameraCode, decoderCode });
      } catch (error) {
        reject(new Error(`no result from the pipeline (camera exit ${cameraCode}, decoder exit ${decoderCode}): ${output}`));
      }
    };
    camera.on('error', reject);
    decoder.on('error', reject);
    camera.on('close', (code) => {
      cameraCode = code ?? -1;
      done();
    });
    decoder.on('close', (code) => {
      decoderCode = code ?? -1;
      // nobody reads the camera any more: close our end so that it sees a broken pipe and stops
      camera.stdout.unpipe();
      camera.stdout.destroy();
      done();
    });
  });
}

const unknown = (only || []).filter((name) => !scenarios.some((scenario) => scenario.name === name));
if (unknown.length) throw new Error(`no scenario is called ${unknown.join(', ')}; there are ${scenarios.map((s) => s.name).join(', ')}`);

const decoderBinary = decoderPath();
let failed = 0;
const rows = [];
for (const scenario of scenarios) {
  if (only && !only.includes(scenario.name)) continue;
  const dir = join(work, scenario.name);
  rmSync(dir, { recursive: true, force: true });
  const file = scenario.file ? makeFile(scenario.file) : null;
  const manifest = await capturePage({ out: join(dir, 'screen'), file, ...scenario.page });
  const sent = file ? readFileSync(file) : null;
  const sentHash = sent ? createHash('sha256').update(sent).digest('hex') : manifest.contentSha256;
  const { result, stats } = await runPipeline(decoderBinary, join(dir, 'screen'), { seed: 11, ...scenario.camera }, join(dir, 'received'), join(dir, 'camera.json'));

  const problems = [];
  if (result.status !== 'complete') problems.push(`decoder says "${result.status}"${stats.ranOut ? ' (the camera ran out of recorded codes)' : ''}`);
  if (manifest.contentSha256 !== sentHash) problems.push('the page computed a different SHA-256 than the file has');
  if (result.status === 'complete') {
    const received = readFileSync(result.path);
    if (result.sha256 !== sentHash) problems.push(`SHA-256 ${result.sha256} differs from the sent file's ${sentHash}`);
    if (createHash('sha256').update(received).digest('hex') !== sentHash) problems.push('the file on disk is not the file that was sent');
    if (sent && !received.equals(sent)) problems.push('bytes differ');
    if (result.bytes !== manifest.contentLength) problems.push(`length ${result.bytes}, sent ${manifest.contentLength}`);
    if (result.name !== manifest.name) problems.push(`name ${JSON.stringify(result.name)}, sent ${JSON.stringify(manifest.name)}`);
    if (scenario.expectCompressed && !(manifest.compressed && result.compressed)) problems.push('expected a compressed transfer');
  }
  const seconds = result.status === 'complete' ? stats.emitTimes[result.linesRead - 1] : null;
  const ideal = manifest.blockCount / manifest.codesPerSecond;
  const readShare = (read, all) => (all ? `${Math.round((100 * read) / all)}%` : '–');
  rows.push({
    scenario: scenario.name,
    result: problems.length ? 'FAIL' : 'ok',
    bytes: manifest.contentLength,
    'on the wire': manifest.blobLength,
    codes: manifest.blockCount,
    'codes/s': Math.round(manifest.codesPerSecond * 10) / 10,
    'frames used': result.framesUsed ?? '–',
    'seconds': seconds ?? '–',
    'vs ideal': seconds ? `${Math.round((seconds / ideal) * 100)}%` : '–',
    'clean frames read': readShare(stats.cleanRead, stats.clean),
    'mixed frames read': readShare(stats.mixedRead, stats.mixed),
    'not a frame': result.ignored ?? '–',
  });
  console.log(`${problems.length ? 'FAIL' : 'ok  '} ${scenario.name}: ${scenario.about}`);
  for (const problem of problems) console.log(`       ${problem}`);
  if (problems.length) failed++;
}

console.table(rows);
if (!argv.includes('--keep') && !option('work')) rmSync(work, { recursive: true, force: true });
else console.log(`work directory: ${work}`);
if (failed) {
  console.log(`${failed} scenario(s) failed`);
  process.exit(1);
}
console.log('every scenario rebuilt the exact file');
