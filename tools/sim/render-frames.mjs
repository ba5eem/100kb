// Renders AGQR frames to PNG files exactly as the sender page draws them: black modules on white,
// a 4-module quiet zone, an integer number of pixels per module.
//
//   node tools/sim/render-frames.mjs --out DIR [--file PATH | --random BYTES] [--seed N]
//        [--version 25] [--scale 3] [--start 0] [--count N] [--compress]
//
// Writes frame-<seq>.png for each frame and manifest.json describing the transfer.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import zlib from 'node:zlib';
import { buildEnvelope, Transmission, sha256, toHex, QUIET_ZONE_MODULES } from '../../sender/src/core/index.js';
import { numericQR } from '../../sender/src/qr.js';

function parseArgs(argv) {
  const args = { version: 25, scale: 3, start: 0, seed: 2026 };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i].replace(/^--/, '');
    if (key === 'compress') args.compress = true;
    else args[key] = argv[++i];
  }
  for (const k of ['version', 'scale', 'start', 'count', 'random', 'seed']) if (args[k] !== undefined) args[k] = Number(args[k]);
  return args;
}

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

/** Module matrix -> grayscale pixels with quiet zone, `scale` pixels per module. */
export function rasterize({ size, modules }, scale) {
  const total = size + 2 * QUIET_ZONE_MODULES;
  const side = total * scale;
  const pixels = new Uint8Array(side * side).fill(255);
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      if (!modules[row * size + col]) continue;
      const y0 = (row + QUIET_ZONE_MODULES) * scale;
      const x0 = (col + QUIET_ZONE_MODULES) * scale;
      for (let dy = 0; dy < scale; dy++) pixels.fill(0, (y0 + dy) * side + x0, (y0 + dy) * side + x0 + scale);
    }
  }
  return { side, pixels };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.out) throw new Error('--out DIR is required');
  let content;
  let name;
  if (args.file) {
    content = new Uint8Array(readFileSync(args.file));
    name = basename(args.file);
  } else {
    content = lcgBytes(args.seed, args.random ?? 102400);
    name = `random-${content.length}.bin`;
  }
  const deflated = args.compress ? new Uint8Array(zlib.deflateRawSync(content, { level: 9 })) : null;
  const { blob, compressed } = buildEnvelope({ content, name, mime: 'application/octet-stream', deflated });
  const tx = new Transmission(blob, args.version);
  const count = args.count ?? tx.blockCount + 12;
  mkdirSync(args.out, { recursive: true });
  let side = 0;
  for (let seq = args.start; seq < args.start + count; seq++) {
    const image = rasterize(numericQR(tx.frameDigits(seq), args.version), args.scale);
    side = image.side;
    writeFileSync(join(args.out, `frame-${String(seq).padStart(10, '0')}.png`), encodePng(image.side, image.side, image.pixels));
  }
  const manifest = {
    name,
    contentLength: content.length,
    contentSha256: toHex(sha256(content)),
    compressed,
    version: args.version,
    scale: args.scale,
    widthPx: side,
    blobLength: blob.length,
    blockSize: tx.blockSize,
    blockCount: tx.blockCount,
    start: args.start,
    count,
  };
  writeFileSync(join(args.out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.log(JSON.stringify(manifest));
}

if (import.meta.url === `file://${process.argv[1]}`) main();
