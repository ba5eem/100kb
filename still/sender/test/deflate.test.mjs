// The compressor for browsers that have none, held to zlib and to the decoder of the scanner.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { inflateRaw } from '../../../sender/src/core/inflate.js';
import { testBytes } from '../../test/pictures.mjs';
import { codeLengths, deflateRaw, deflating } from '../src/deflate.js';

const text = (words) => new TextEncoder().encode(words);

function compress(bytes) {
  const work = deflating(bytes);
  for (;;) {
    const { done, value } = work.next();
    if (done) return value;
  }
}

const cases = {
  nothing: new Uint8Array(0),
  'one byte': Uint8Array.of(7),
  'two bytes': Uint8Array.of(7, 7),
  'three equal bytes': Uint8Array.of(7, 7, 7),
  'every byte once': Uint8Array.from({ length: 256 }, (_, i) => i),
  'the longest repetition': new Uint8Array(259).fill(9),
  'one more than that': new Uint8Array(260).fill(9),
  'a million equal bytes': new Uint8Array(1e6),
  noise: testBytes(70000, 1),
  'a repetition from as far back as possible': new Uint8Array([...testBytes(32768, 2), ...testBytes(300, 2)]),
  'and from one byte too far': new Uint8Array([...testBytes(32769, 3), ...testBytes(300, 3)]),
  'few symbols, of very different frequency': Uint8Array.from(testBytes(50000, 4), (x) => Math.clz32(x + 1)),
  'a text': text('A line that repeats, with number 12345.\n'.repeat(3000)),
  'a program': readFileSync(new URL('../src/deflate.js', import.meta.url)),
  'a font': readFileSync(new URL('../../../node_modules/@fontsource/b612/files/b612-latin-400-normal.woff', import.meta.url)),
};

test('zlib and the scanner expand what the page has compressed', () => {
  for (const [name, bytes] of Object.entries(cases)) {
    const deflated = compress(bytes);
    assert.ok(inflateRawSync(deflated).equals(Buffer.from(bytes)), `${name}: zlib`);
    assert.ok(Buffer.from(inflateRaw(deflated, bytes.length)).equals(Buffer.from(bytes)), `${name}: scanner`);
  }
});

test('it compresses about as well as zlib', () => {
  for (const name of ['a million equal bytes', 'few symbols, of very different frequency', 'a text', 'a program']) {
    const ours = compress(cases[name]).length;
    const zlibs = deflateRawSync(cases[name]).length;
    assert.ok(ours <= zlibs * 1.04 + 16, `${name}: ${ours} bytes, zlib ${zlibs}`);
  }
});

test('codes are complete, and never longer than they may be', () => {
  const steep = Array.from({ length: 19 }, (_, i) => 2 ** i); // would need 18 bits without a limit
  const equal = new Array(286).fill(1);
  for (const [counts, limit] of [[steep, 7], [steep, 15], [[5], 15], [[0, 0, 3], 7], [[], 7], [[1, 1, 1], 15], [equal, 15]]) {
    const lengths = codeLengths(counts.length < 2 ? [...counts, 0, 0] : counts, limit);
    assert.ok(Math.max(...lengths) <= limit);
    assert.equal(lengths.reduce((sum, bits) => sum + (bits && 2 ** -bits), 0), 1);
    counts.forEach((count, i) => assert.ok(!count || lengths[i], `symbol ${i} has a code`));
  }
});

test('what does not become shorter stays as it is', async () => {
  assert.equal(await deflateRaw(cases.noise), null);
  assert.equal(await deflateRaw(cases.nothing), null);
});

test('with and without a compressor in the browser', async () => {
  const Kept = globalThis.CompressionStream;
  const bytes = cases['a text'];
  const outcomes = [];
  const broken = class { constructor() { return new Kept('gzip'); } }; // expands to something else, so it must not be used
  try {
    for (const kind of [Kept, undefined, class { constructor() { throw new TypeError('no such format'); } }, broken]) {
      globalThis.CompressionStream = kind;
      outcomes.push(await deflateRaw(bytes));
    }
  } finally {
    globalThis.CompressionStream = Kept;
  }
  for (const deflated of outcomes) assert.ok(inflateRawSync(deflated).equals(Buffer.from(bytes)));
});
