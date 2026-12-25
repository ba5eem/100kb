// Draws AGQR codes to image files the way the sender page draws them (black modules on white, a 4-module
// quiet zone, a whole number of pixels per module), without a browser. capture-page.mjs photographs the real
// page instead; this is the quick route for machines that have no Chromium, and both write the same layout,
// which camera.py reads.
//
//   node tools/sim/render-frames.mjs --out DIR [--file PATH | --random BYTES] [--seed N] [--compress]
//        [--name FILENAME] [--version 25] [--scale 3] [--rate 12] [--refresh 60] [--margin 24] [--start 0] [--count N] [--pgm]
//
// Writes screen-<seq>.png (and .pgm with --pgm) for each code, manifest.json and digits.txt ("<seq> <digits>").

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import zlib from 'node:zlib';
import { buildEnvelope, Transmission, sha256, toHex, QUIET_ZONE_MODULES } from '../../sender/src/core/index.js';
import { numericQR } from '../../sender/src/qr.js';

/** The deterministic filler of the test vectors: a 32-bit LCG, one output byte per step. */
export function lcgBytes(seed, length) {
  const out = new Uint8Array(length);
  let x = seed >>> 0;
  for (let i = 0; i < length; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    out[i] = x >>> 24;
  }
  return out;
}

function pngChunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(zlib.crc32(body), body.length + 4);
  return out;
}

/** 8-bit grayscale PNG. */
export function encodePng(width, height, pixels) {
  const raw = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y++) Buffer.from(pixels.buffer, pixels.byteOffset + y * width, width).copy(raw, y * (width + 1) + 1);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 0; // grayscale
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Binary PGM: a three-line text header, then one byte per pixel. Trivial to read anywhere. */
export function encodePgm(width, height, pixels) {
  return Buffer.concat([Buffer.from(`P5\n${width} ${height}\n255\n`, 'ascii'), Buffer.from(pixels.buffer, pixels.byteOffset, pixels.length)]);
}

/** Module matrix -> grayscale pixels: quiet zone included, `scale` pixels per module, `margin` white pixels around. */
export function rasterize({ size, modules }, scale, margin = 0) {
  const side = (size + 2 * QUIET_ZONE_MODULES) * scale + 2 * margin;
  const pixels = new Uint8Array(side * side).fill(255);
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      if (!modules[row * size + col]) continue;
      const y0 = margin + (row + QUIET_ZONE_MODULES) * scale;
      const x0 = margin + (col + QUIET_ZONE_MODULES) * scale;
      for (let dy = 0; dy < scale; dy++) pixels.fill(0, (y0 + dy) * side + x0, (y0 + dy) * side + x0 + scale);
    }
  }
  return { side, pixels };
}

/**
 * Renders `count` codes of one transfer into `out`. Returns the manifest, with the digits of every code
 * drawn under `digits` (seq -> string).
 */
export function renderScreens({
  out,
  content,
  name = 'file.bin',
  mime = 'application/octet-stream',
  compress = false,
  version = 25,
  scale = 3,
  rate = 12,
  refresh = 60,
  margin = 24,
  start = 0,
  count = null,
  pgm = false,
  png = true,
}) {
  const deflated = compress ? new Uint8Array(zlib.deflateRawSync(content, { level: 9 })) : null;
  const { blob, compressed } = buildEnvelope({ content, name, mime, deflated });
  const tx = new Transmission(blob, version);
  const total = count ?? tx.blockCount + 60;
  const hold = Math.max(2, Math.round(refresh / rate)); // the page holds every code for a whole number of refreshes
  mkdirSync(out, { recursive: true });
  const digits = {};
  let side = 0;
  for (let seq = start; seq < start + total; seq++) {
    digits[seq] = tx.frameDigits(seq);
    const image = rasterize(numericQR(digits[seq], version), scale, margin);
    side = image.side;
    const stem = join(out, `screen-${String(seq).padStart(8, '0')}`);
    if (png) writeFileSync(`${stem}.png`, encodePng(side, side, image.pixels));
    if (pgm) writeFileSync(`${stem}.pgm`, encodePgm(side, side, image.pixels));
  }
  const modules = (side - 2 * margin) / scale;
  const manifest = {
    name,
    contentLength: content.length,
    contentSha256: toHex(sha256(content)),
    compressed,
    blobLength: blob.length,
    blockSize: tx.blockSize,
    blockCount: tx.blockCount,
    version,
    rate,
    refreshHz: refresh,
    holdRefreshes: hold,
    codesPerSecond: refresh / hold,
    modules,
    screenPxPerModule: scale,
    marginScreenPx: margin,
    widthPx: modules * scale,
    start,
    count: total,
  };
  writeFileSync(join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  writeFileSync(join(out, 'digits.txt'), Object.entries(digits).map(([seq, text]) => `${seq} ${text}\n`).join(''));
  return { ...manifest, digits };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = {};
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i].replace(/^--/, '');
    if (key === 'compress' || key === 'pgm') args[key] = true;
    else args[key] = argv[++i];
  }
  for (const key of ['version', 'scale', 'rate', 'refresh', 'margin', 'start', 'count', 'random', 'seed']) {
    if (args[key] !== undefined) args[key] = Number(args[key]);
  }
  if (!args.out) throw new Error('--out DIR is required');
  const content = args.file ? new Uint8Array(readFileSync(args.file)) : lcgBytes(args.seed ?? 2026, args.random ?? 102400);
  const name = args.name ?? (args.file ? basename(args.file) : `random-${content.length}.bin`);
  const { digits, ...manifest } = renderScreens({ ...args, content, name });
  console.log(JSON.stringify(manifest));
}
