// The raw-DEFLATE decoder of the scanner page, held to the reference streams that the iPhone app's decoder is
// tested with, and compared with zlib on damaged input.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import zlib from 'node:zlib';
import { inflateRaw } from '../src/core/inflate.js';
import { inflateRawStrict } from '../../tools/node-inflate.mjs';
import { fromHex, sha256, toHex } from '../src/core/index.js';

const vectors = JSON.parse(readFileSync(new URL('../../testvectors/agqr-v1.json', import.meta.url), 'utf8'));
const cases = vectors.inflate.map((item) => ({ ...item, stream: fromHex(item.deflatedHex) }));

/** xorshift32: the same numbers in every run. */
function random(seed) {
  let x = seed >>> 0 || 1;
  return (below) => {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    return x % below;
  };
}

/** What a decoder makes of a stream: the bytes in hex, or 'rejected'. */
function outcome(decode, stream, limit) {
  try {
    return toHex(sha256(decode(stream, limit)));
  } catch {
    return 'rejected';
  }
}

test('decodes every reference stream', () => {
  assert.ok(cases.length >= 12);
  for (const item of cases) {
    const output = inflateRaw(item.stream, item.length);
    assert.equal(output.length, item.length, item.name);
    assert.equal(toHex(sha256(output)), item.sha256, item.name);
  }
});

test('never produces more than the limit', () => {
  for (const item of cases.filter((c) => c.length > 0)) {
    assert.throws(() => inflateRaw(item.stream, item.length - 1), /more than/, item.name);
    assert.throws(() => inflateRaw(item.stream, 0), /more than/, item.name);
  }
});

test('a larger limit changes nothing: the output has the length the stream gives it', () => {
  for (const item of cases) assert.equal(inflateRaw(item.stream, item.length + 5000).length, item.length, item.name);
});

test('rejects a stream that is cut short, and one with bytes after its end', () => {
  for (const item of cases) {
    const step = Math.max(1, Math.floor(item.stream.length / 97));
    for (let length = 0; length < item.stream.length; length += step) {
      assert.throws(() => inflateRaw(item.stream.subarray(0, length), item.length), `${item.name} cut at ${length}`);
    }
    const longer = new Uint8Array(item.stream.length + 1);
    longer.set(item.stream);
    assert.throws(() => inflateRaw(longer, item.length), /after the end/, item.name);
  }
});

test('agrees with zlib about damaged streams', () => {
  const next = random(3);
  let accepted = 0;
  let rejected = 0;
  for (const item of cases.filter((c) => c.stream.length > 0)) {
    for (let round = 0; round < 250; round++) {
      const damaged = item.stream.slice();
      for (let flips = 0; flips <= next(3); flips++) damaged[next(damaged.length)] ^= 1 << next(8);
      const limit = item.length + 1000;
      const ours = outcome(inflateRaw, damaged, limit);
      assert.equal(ours, outcome(inflateRawStrict, damaged, limit), `${item.name}, round ${round}: ${toHex(damaged.subarray(0, 40))}`);
      if (ours === 'rejected') rejected++;
      else accepted++;
    }
  }
  assert.ok(accepted > 100 && rejected > 1000, `accepted ${accepted}, rejected ${rejected}`);
});

test('agrees with zlib about noise', () => {
  const next = random(4);
  for (let round = 0; round < 6000; round++) {
    const noise = Uint8Array.from({ length: next(100) }, () => next(256));
    if (round % 2 && noise.length) noise[0] = (noise[0] & 0xf8) | 5; // a last block with codes of its own: the hardest to parse
    assert.equal(outcome(inflateRaw, noise, 100000), outcome(inflateRawStrict, noise, 100000), toHex(noise));
  }
});

test('decodes what zlib makes of text, noise and runs, at every level and strategy', () => {
  const next = random(5);
  const word = () => String.fromCharCode(...Array.from({ length: 1 + next(9) }, () => 97 + next(26)));
  const words = Array.from({ length: 300 }, word);
  const text = Buffer.from(Array.from({ length: 30000 }, () => words[next(words.length)]).join(' '));
  const noise = Buffer.from(Uint8Array.from({ length: 70000 }, () => next(256)));
  const { Z_DEFAULT_STRATEGY, Z_FILTERED, Z_FIXED, Z_HUFFMAN_ONLY, Z_RLE } = zlib.constants;
  for (const content of [text, noise, Buffer.alloc(200000, 7), Buffer.concat([noise, text, noise])]) {
    for (const level of [0, 1, 6, 9]) {
      for (const strategy of [Z_DEFAULT_STRATEGY, Z_FILTERED, Z_FIXED, Z_HUFFMAN_ONLY, Z_RLE]) {
        const stream = new Uint8Array(zlib.deflateRawSync(content, { level, strategy }));
        assert.equal(Buffer.compare(Buffer.from(inflateRaw(stream, content.length)), content), 0, `level ${level}, strategy ${strategy}`);
      }
    }
  }
});
