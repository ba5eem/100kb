// Writes the picture as a PNG file. By hand, because browsers that guard privacy add noise to what comes out of a canvas,
// and one wrong level in many pixels is what the picture cannot take. The file says nothing about colours ("untagged"):
// every browser then shows it as plain sRGB.

import { crc32, writeU32 } from '../../../sender/src/core/bytes.js';

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const EIGHT_BITS = 8;
const RED_GREEN_BLUE = 2;
/** What one block of DEFLATE can hold as it is. The file is not compressed: 434 KB are few enough, and so there is less to go wrong. */
const STORED_BLOCK = 65535;

function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  writeU32(out, 0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  writeU32(out, 8 + data.length, crc32(out, 4, 8 + data.length));
  return out;
}

function adler32(bytes) {
  let a = 1;
  let b = 0;
  for (let i = 0; i < bytes.length; ) {
    const end = Math.min(i + 3800, bytes.length); // so many additions stay within 32 bits
    for (; i < end; i++) {
      a += bytes[i];
      b += a;
    }
    a %= 65521;
    b %= 65521;
  }
  return ((b << 16) | a) >>> 0;
}

/** A zlib stream that holds `bytes` uncompressed. */
export function zlibStored(bytes) {
  const blocks = Math.max(1, Math.ceil(bytes.length / STORED_BLOCK));
  const out = new Uint8Array(2 + 5 * blocks + bytes.length + 4);
  out[0] = 0x78;
  out[1] = 0x01;
  let o = 2;
  for (let block = 0; block < blocks; block++) {
    const part = bytes.subarray(block * STORED_BLOCK, (block + 1) * STORED_BLOCK);
    out[o++] = block === blocks - 1 ? 1 : 0;
    out[o++] = part.length & 255;
    out[o++] = part.length >> 8;
    out[o++] = ~part.length & 255;
    out[o++] = (~part.length >> 8) & 255;
    out.set(part, o);
    o += part.length;
  }
  writeU32(out, o, adler32(bytes));
  return out;
}

/**
 * @param {Uint8Array | Uint8ClampedArray} rgba  4 bytes for each pixel, row by row; the fourth is left out
 * @param {(bytes: Uint8Array) => Uint8Array} [zlib]  makes a zlib stream of what it is given
 * @returns {Uint8Array} a PNG file with 8 bits for each of red, green and blue
 */
export function encodePng(rgba, width, height, zlib = zlibStored) {
  if (rgba.length !== width * height * 4) throw new RangeError('the pixels do not fit the size');
  const rows = new Uint8Array(height * (1 + width * 3)); // each row begins with a 0: "not filtered"
  let o = 0;
  for (let y = 0, p = 0; y < height; y++) {
    o++;
    for (let x = 0; x < width; x++, p += 4) {
      rows[o++] = rgba[p];
      rows[o++] = rgba[p + 1];
      rows[o++] = rgba[p + 2];
    }
  }
  const header = new Uint8Array(13);
  writeU32(header, 0, width);
  writeU32(header, 4, height);
  header[8] = EIGHT_BITS;
  header[9] = RED_GREEN_BLUE;
  const parts = [Uint8Array.from(SIGNATURE), chunk('IHDR', header), chunk('IDAT', zlib(rows)), chunk('IEND', new Uint8Array(0))];
  const file = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    file.set(part, at);
    at += part.length;
  }
  return file;
}
