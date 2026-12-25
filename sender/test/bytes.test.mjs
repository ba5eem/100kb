import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import zlib from 'node:zlib';
import { crc32, sha256, toHex, fromHex, readU32, writeU32, utf8 } from '../src/core/bytes.js';

test('crc32 matches the standard check value', () => {
  assert.equal(crc32(utf8('123456789')), 0xcbf43926);
  assert.equal(crc32(new Uint8Array(0)), 0);
});

test('crc32 matches zlib for random inputs and sub-ranges', () => {
  for (let n = 0; n < 200; n++) {
    const data = randomBytes(n * 7);
    assert.equal(crc32(data), zlib.crc32(data));
  }
  const data = randomBytes(1000);
  assert.equal(crc32(data, 10, 900), zlib.crc32(data.subarray(10, 900)));
});

test('sha256 matches known vectors', () => {
  assert.equal(toHex(sha256(utf8(''))), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(toHex(sha256(utf8('abc'))), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(
    toHex(sha256(utf8('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'))),
    '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
  );
});

test('sha256 matches node:crypto across block boundaries', () => {
  for (const n of [0, 1, 54, 55, 56, 57, 63, 64, 65, 119, 120, 121, 127, 128, 129, 1000, 102400]) {
    const data = randomBytes(n);
    assert.equal(toHex(sha256(data)), createHash('sha256').update(data).digest('hex'), `length ${n}`);
  }
});

test('hex and u32 helpers round-trip', () => {
  const data = randomBytes(33);
  assert.deepEqual(fromHex(toHex(data)), new Uint8Array(data));
  assert.throws(() => fromHex('abc'));
  assert.throws(() => fromHex('zz'));
  const buf = new Uint8Array(8);
  for (const v of [0, 1, 0x7fffffff, 0x80000000, 0xffffffff, 0xa7010203]) {
    writeU32(buf, 2, v);
    assert.equal(readU32(buf, 2), v);
  }
});
