// Gives photos of the reader's tests to a build of the core that ends as soon as an index leaves its table. The tests themselves run in
// WebAssembly, which does not see that: it stops only when an address leaves the reader's whole memory, and whether a stray index gets
// that far is luck.
//
//   node still/test/native/check.mjs
//
// Needs clang. It checks the bounds of tables and nothing else, and stops without a message: that much is in the compiler itself. The
// checks that see more, a byte read beyond a photo or a sum that overflows, need a library that not every clang comes with.
// Exits with 1 unless every photo goes through and is read. Writes into a temporary folder only.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { darkFrames, fifthHidden, muchNoise } from '../frames.mjs';
import { testPayload } from '../pictures.mjs';

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const photos = [...darkFrames.map((dark) => ({ ...dark, name: `a dark thing in front of the picture: ${dark.name}` })), fifthHidden, muchNoise];

/** The first line of a photo for drive.c: the numbers that lux_add or lux_add_planes take, as reader.js works them out. */
function description({ width, height, frame }) {
  if (!frame) return `rgba ${width} ${height} ${4 * width}`;
  const [y, cb, cr] = frame.layout;
  const inTurns = frame.format === 'NV12';
  const flags = (frame.bt601 ? 1 : 0) | (frame.limited ? 2 : 0); // LUX_BT601, LUX_LIMITED
  const colours = `${cb.offset} ${inTurns ? cb.offset + 1 : cr.offset} ${cb.stride} ${inTurns ? 2 : 1}`;
  return `planes ${frame.width} ${frame.height} ${y.offset} ${y.stride} ${colours} ${flags}`;
}

const folder = mkdtempSync(join(tmpdir(), 'lux-native-'));
let failed = 0;
try {
  const [drive, photo, content] = ['drive', 'photo', 'content'].map((name) => join(folder, name));
  // Version 18 is the compiler of the WebAssembly file, see ../../core/build-wasm.sh: where that one is found, this one is too. The
  // reader passes its vectors of 8 numbers inside one file only, so the warning that other settings would pass them differently says nothing.
  const compiler = spawnSync('clang-18', ['--version']).status === 0 ? 'clang-18' : 'clang';
  const flags = ['-O2', '-fsanitize=bounds', '-fsanitize-trap=bounds', '-Wno-psabi', '-I', here('../../core/include')];
  const built = spawnSync(compiler, [...flags, '-o', drive, here('drive.c'), here('../../core/lux.c'), '-lm'], { stdio: 'inherit' });
  if (built.status !== 0) throw new Error(`${compiler} did not build the reader${built.error ? `: ${built.error.message}` : ''}`);
  for (const { name, classIndex, make } of photos) {
    const shot = make();
    const bytes = Buffer.from(shot.data.buffer, shot.data.byteOffset, shot.data.byteLength);
    writeFileSync(photo, Buffer.concat([Buffer.from(`${description(shot)}\n`), bytes]));
    writeFileSync(content, testPayload(classIndex));
    const started = performance.now();
    const { status, signal, stdout } = spawnSync(drive, [photo, content], { encoding: 'utf8' });
    const said = stdout.trim().replaceAll('\n', ', ');
    // the stop for an index outside its table is an instruction that no processor carries out: SIGILL, on some machines SIGTRAP
    const end = signal ? `stopped by ${signal}: an index has left its table, or the reader has crashed` : `ended with ${status}`;
    const seconds = ((performance.now() - started) / 1000).toFixed(1);
    if (status !== 0) failed++;
    console.log(`${status === 0 ? 'ok' : 'FAILED'}: ${name}: ${[said, end].filter(Boolean).join(', ')}, ${seconds} s`);
  }
} finally {
  rmSync(folder, { recursive: true });
}
if (failed) console.log(`${failed} of ${photos.length} photos did not go through the reader as they should`);
process.exit(failed ? 1 : 0);
