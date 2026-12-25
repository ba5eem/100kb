import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crc32 } from '../../sender/src/core/bytes.js';
import { zipOf } from '../src/zip.js';

/** Reads the one entry of the zip from its end, the way unzip programs do. */
function readZip(zip) {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const end = zip.length - 22;
  assert.equal(view.getUint32(end, true), 0x06054b50, 'end of central directory');
  assert.equal(view.getUint16(end + 10, true), 1, 'one entry');
  const directory = view.getUint32(end + 16, true);
  assert.equal(directory + view.getUint32(end + 12, true), end, 'the directory ends where the end record starts');
  assert.equal(view.getUint32(directory, true), 0x02014b50, 'central directory entry');
  const nameLength = view.getUint16(directory + 28, true);
  assert.equal(46 + nameLength, view.getUint32(end + 12, true));
  const local = view.getUint32(directory + 42, true);
  assert.equal(view.getUint32(local, true), 0x04034b50, 'local file header');
  // version, flags, method, time, date, CRC and sizes say the same in both places
  assert.deepEqual(zip.slice(local + 4, local + 30), zip.slice(directory + 6, directory + 32));
  const size = view.getUint32(directory + 24, true);
  const start = local + 30 + nameLength;
  const content = zip.slice(start, start + size);
  assert.equal(start + size, directory);
  assert.equal(view.getUint32(directory + 16, true), crc32(content), 'checksum');
  assert.equal(view.getUint16(directory + 8, true) & 0x0800, 0x0800, 'the name is marked as UTF-8');
  return { name: new TextDecoder().decode(zip.slice(directory + 46, directory + 46 + nameLength)), content };
}

test('the file inside keeps its name and its bytes', () => {
  const content = Uint8Array.from({ length: 5000 }, (_, i) => (i * 31) & 255);
  assert.deepEqual(readZip(zipOf('ключ – 鍵 🔑.bin', content)), { name: 'ключ – 鍵 🔑.bin', content });
  assert.deepEqual(readZip(zipOf('empty', new Uint8Array(0))), { name: 'empty', content: new Uint8Array(0) });
});

test('dates before 1980, which zip files cannot hold, do not break it', () => {
  assert.equal(readZip(zipOf('a', Uint8Array.of(1), new Date(0))).name, 'a');
});
