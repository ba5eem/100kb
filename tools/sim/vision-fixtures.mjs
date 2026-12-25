// Prepares the pictures for the test that runs Apple's own QR reader (Vision) on AGQR codes:
// ios/AGQRKit/Tests/AGQRKitTests/VisionReaderTests.swift, which only runs on macOS.
//
//   node tools/sim/vision-fixtures.mjs --out DIR [--quick]
//   AGQR_VISION_FIXTURES=DIR swift test --package-path ios/AGQRKit --filter VisionReaderTests
//
// Three kinds of pictures, all described in DIR/plan.json:
//   screens    codes exactly as the sender draws them, sharp, for every preset
//   transfers  what a phone camera would film while the page plays (tools/sim/camera.py): whole 1920x1080
//              frames, blurred, tilted, some caught between two codes
//   sweep      single sharp-in-time camera frames at several sizes and amounts of blur, to find the limits
//
// Needs Python with numpy and opencv (AGQR_PYTHON, default python3). With zxing-cpp installed as well, the plan
// also says what that reader made of every camera frame, to compare.

import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lcgBytes, renderScreens } from './render-frames.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const option = (name) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : null);
const out = option('out');
if (!out) throw new Error('--out DIR is required');
const quick = argv.includes('--quick');
const python = process.env.AGQR_PYTHON || 'python3';

// The page's built-in sample: 102,400 bytes, SHA-256 a1a68779…3816.
const sample = { content: lcgBytes(2026, 102400), name: 'sample-100KiB.bin' };
const small = { content: lcgBytes(7, 60), name: 'easy.bin' };

// What the sender's presets draw (QR version, screen pixels per module, codes per second).
const PRESETS = {
  steady: { version: 17, scale: 4, rate: 10 },
  balanced: { version: 25, scale: 3, rate: 12 },
  fast: { version: 25, scale: 3, rate: 20 },
  dense: { version: 40, scale: 2, rate: 12 },
};

const SENSOR = [1920, 1080];

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'inherit', 'inherit'] });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${command} ${args.join(' ')} exited with ${code}`))));
  });
}

async function pool(jobs, width) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(width, jobs.length) }, async () => {
    while (next < jobs.length) await jobs[next++]();
  }));
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const plan = { sensor: SENSOR, screens: [], transfers: [], sweep: [] };

// ---- screens: sharp codes, as drawn
const screenSets = [
  // a code any reader must manage: if this fails, the reader does not work on this machine at all
  { name: 'easy', source: small, version: 2, scale: 10, scales: [1], required: [1] },
  { name: 'steady', source: sample, ...PRESETS.steady, scales: [1, 2], required: [2] },
  { name: 'balanced', source: sample, ...PRESETS.balanced, scales: [1, 2], required: [2] },
  { name: 'dense', source: sample, ...PRESETS.dense, scales: [1, 2, 3], required: [] },
];
for (const set of screenSets) {
  const directory = join('screens', set.name);
  const count = quick ? 4 : 12;
  const manifest = renderScreens({ out: join(out, directory), ...set.source, version: set.version, scale: set.scale, margin: 0, count, pgm: true, png: false });
  plan.screens.push({
    name: set.name,
    version: set.version,
    modules: manifest.modules,
    pxPerModule: set.scale,
    scales: set.scales,
    required: set.required,
    codes: Object.entries(manifest.digits).map(([seq, digits]) => ({ file: join(directory, `screen-${String(seq).padStart(8, '0')}.pgm`), digits })),
  });
}

// ---- camera: one set of rendered screens per preset, filmed in several ways
const sources = {};
function screensFor(preset, file = sample) {
  const key = `${preset}-${file.name}`;
  if (!sources[key]) {
    const directory = join(out, 'source', key);
    sources[key] = { directory, manifest: renderScreens({ out: directory, ...file, ...PRESETS[preset], count: null }) };
  }
  return sources[key];
}

const transfers = [
  { name: 'balanced', preset: 'balanced', required: true, camera: { fps: 30, 'px-per-module': 6.5, blur: 0.9 } },
  { name: 'fast', preset: 'fast', required: false, camera: { fps: 30, 'px-per-module': 6.5, blur: 0.9 } },
  // the largest modules take the longest: a smaller file keeps this one short
  { name: 'steady', preset: 'steady', file: { content: lcgBytes(5, 30000), name: 'steady-30kB.bin' }, required: false, camera: { fps: 30, 'px-per-module': 8, blur: 0.9 }, seconds: 7 },
  { name: 'dense', preset: 'dense', required: false, camera: { fps: 30, 'px-per-module': 5, blur: 0.8 } },
  { name: 'far and soft', preset: 'balanced', required: false, camera: { fps: 30, 'px-per-module': 4.5, blur: 1.2, tilt: 10 } },
];
const sweep = [];
for (const [preset, sizes] of [['steady', [3.5, 4.5, 6, 8]], ['balanced', [3.5, 4.5, 5.5, 6.5, 7.5]], ['dense', [3, 4, 5]]]) {
  for (const size of sizes) for (const blur of [0.7, 1.2]) sweep.push({ preset, size, blur });
}

const jobs = [];
for (const transfer of quick ? transfers.slice(0, 1) : transfers) {
  const source = screensFor(transfer.preset, transfer.file);
  const directory = join('camera', transfer.name.replace(/[^a-z0-9]+/gi, '-'));
  const seconds = quick ? 3 : transfer.seconds ?? 10;
  const args = [join(here, 'camera.py'), source.directory, '--record', join(out, directory), '--sensor', SENSOR.join('x'), '--late-ms', '700', '--limit-seconds', String(seconds), '--seed', '11'];
  for (const [key, value] of Object.entries(transfer.camera)) args.push(`--${key}`, String(value));
  jobs.push(async () => {
    await run(python, args);
    const record = JSON.parse(readFileSync(join(out, directory, 'record.json'), 'utf8'));
    const seen = new Set(record.frames.flatMap((frame) => frame.codes));
    plan.transfers.push({
      ...record,
      name: transfer.name,
      preset: transfer.preset,
      required: transfer.required,
      directory,
      digits: Object.fromEntries([...seen].sort((a, b) => a - b).map((seq) => [seq, source.manifest.digits[seq]])),
    });
  });
}
for (const cell of quick ? sweep.filter((c) => c.preset === 'balanced' && c.size === 6.5) : sweep) {
  const source = screensFor(cell.preset);
  const name = `${cell.preset} ${cell.size} px blur ${cell.blur}`;
  const directory = join('sweep', name.replace(/[^a-z0-9.]+/gi, '-'));
  const args = [
    join(here, 'camera.py'), source.directory, '--record', join(out, directory), '--sensor', SENSOR.join('x'), '--still', '--frames', quick ? '3' : '8',
    '--px-per-module', String(cell.size), '--blur', String(cell.blur), '--seed', String(100 + sweep.indexOf(cell)),
  ];
  jobs.push(async () => {
    await run(python, args);
    const record = JSON.parse(readFileSync(join(out, directory, 'record.json'), 'utf8'));
    plan.sweep.push({
      ...record,
      name,
      preset: cell.preset,
      directory,
      digits: Object.fromEntries(record.frames.flatMap((frame) => frame.codes).map((seq) => [seq, source.manifest.digits[seq]])),
    });
  });
}

await pool(jobs, Math.max(1, Math.min(4, availableParallelism())));
const order = (list, names) => list.sort((a, b) => names.indexOf(a.name) - names.indexOf(b.name));
order(plan.transfers, transfers.map((t) => t.name));
order(plan.sweep, sweep.map((c) => `${c.preset} ${c.size} px blur ${c.blur}`));
writeFileSync(join(out, 'plan.json'), JSON.stringify(plan));
const frames = plan.transfers.reduce((n, t) => n + t.frames.length, 0) + plan.sweep.reduce((n, s) => n + s.frames.length, 0);
console.log(`wrote ${out}: ${plan.screens.reduce((n, s) => n + s.codes.length, 0)} screen codes, ${plan.transfers.length} filmed transfers and ${plan.sweep.length} sweep cells (${frames} camera frames)`);
