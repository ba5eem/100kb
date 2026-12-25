// The PNG file, read back by zlib and by a decoder that knows nothing of how it was written.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { crc32, inflateSync } from 'node:zlib';
import { PNG } from 'pngjs';
import { CLASSES, SIDE, drawPicture } from '../../js/lux.js';
import { testPayload } from '../../test/pictures.mjs';
import { encodePng, zlibStored } from '../src/png.js';

/** The parts of a PNG file, each held to its length and check sum. */
function chunks(png) {
  const file = Buffer.from(png);
  assert.deepEqual([...file.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  const out = [];
  let at = 8;
  while (at < file.length) {
    const end = at + 8 + file.readUInt32BE(at);
    assert.equal(file.readUInt32BE(end), crc32(file.subarray(at + 4, end)), 'check sum');
    out.push({ type: file.toString('latin1', at + 4, at + 8), data: file.subarray(at + 8, end) });
    at = end + 4;
  }
  assert.equal(at, file.length, 'nothing after the last part');
  return out;
}

const colours = (rgba) => rgba.filter((value, i) => i % 4 < 3);

test('every class of picture comes back from the file, pixel for pixel', () => {
  for (const { index } of CLASSES) {
    const picture = drawPicture(index, testPayload(index));
    const read = PNG.sync.read(Buffer.from(encodePng(picture, SIDE, SIDE)), { checkCRC: true });
    assert.deepEqual([read.width, read.height], [380, 380]);
    assert.ok(Buffer.from(picture).equals(read.data), `class ${index}`);
  }
});

test('the file is 380 x 380 with 8 bits for each of red, green and blue, and says nothing about colours', () => {
  const picture = drawPicture(0, testPayload(0));
  const parts = chunks(encodePng(picture, SIDE, SIDE));
  assert.deepEqual(parts.map(({ type }) => type), ['IHDR', 'IDAT', 'IEND']); // no gAMA, cHRM, sRGB, iCCP, cICP
  const header = parts[0].data;
  assert.deepEqual([header.readUInt32BE(0), header.readUInt32BE(4), ...header.subarray(8)], [380, 380, 8, 2, 0, 0, 0]);
  const rows = inflateSync(parts[1].data); // holds it to the check sum of zlib, too
  assert.equal(rows.length, 380 * (1 + 3 * 380));
  assert.ok(rows.filter((value, i) => i % 1141 === 0).every((filter) => filter === 0));
  assert.deepEqual(new Uint8Array(rows.filter((value, i) => i % 1141)), new Uint8Array(colours(picture)));
});

test('the opacity of the pixels is left out', () => {
  assert.deepEqual(encodePng(Uint8Array.of(1, 2, 3, 0, 4, 5, 6, 9), 2, 1), encodePng(Uint8Array.of(1, 2, 3, 255, 4, 5, 6, 255), 2, 1));
});

test('pixels that do not fit the size are refused', () => {
  assert.throws(() => encodePng(new Uint8Array(4 * 380 * 379), 380, 380), RangeError);
});

test('zlib takes what is stored, whatever its length', () => {
  for (const length of [0, 1, 65534, 65535, 65536, 131070, 131071, 433580]) {
    const bytes = new Uint8Array(length).fill(255); // the check sum grows fastest with these
    assert.ok(inflateSync(zlibStored(bytes)).equals(Buffer.from(bytes)), `${length} bytes`);
  }
});
