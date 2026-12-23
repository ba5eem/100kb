import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateRawSync } from 'node:zlib';
import { inflateRaw } from '../../sender/src/core/inflate.js';
import { CLASSES, smallestClass } from '../js/lux.js';
import { MAX_PAYLOAD, packPayload, unpackPayload } from '../js/payload.js';

const noise = (length, seed = 1) => {
  let x = seed;
  return Uint8Array.from({ length }, () => (x = (Math.imul(x, 1664525) + 1013904223) >>> 0) >>> 24);
};

test('100 KiB that cannot be compressed fit with a long name and a type', () => {
  const content = noise(102400);
  const packed = packPayload({ content, name: `${'long name '.repeat(30)}.tar.gz`, mime: 'application/octet-stream' });
  assert.equal(packed.fits, true);
  assert.equal(packed.classIndex, 0);
  assert.equal(packed.payload.length, 102600);
  const back = unpackPayload(packed.payload, inflateRaw);
  assert.deepEqual(back.content, content);
  assert.match(back.safeName, /^long name .*\.gz$/);
  assert.equal(back.mime, 'application/octet-stream');
});

test('content is packed into the smallest picture that holds it', () => {
  for (const { index, bytes } of CLASSES) {
    const full = packPayload({ content: noise(bytes - 44) });
    assert.deepEqual([full.fits, full.classIndex, full.needed, full.payload.length], [true, index, bytes, bytes]);
    const more = packPayload({ content: noise(bytes - 43) });
    assert.deepEqual([more.fits, more.classIndex], index ? [true, index - 1] : [false, undefined]);
  }
  assert.equal(smallestClass(MAX_PAYLOAD + 1), null);
});

test('content that compresses gets a smaller picture', () => {
  const content = new TextEncoder().encode('{"id": 1234, "name": "a line that repeats"}\n'.repeat(2400));
  const packed = packPayload({ content, name: 'list.json', mime: 'application/json', deflated: new Uint8Array(deflateRawSync(content)) });
  assert.equal(packed.compressed, true);
  assert.equal(packed.classIndex, CLASSES.length - 1);
  assert.deepEqual(unpackPayload(packed.payload, inflateRaw).content, content);
});

test('an empty file goes through', () => {
  const packed = packPayload({ content: new Uint8Array(0), name: 'empty.txt' });
  assert.equal(unpackPayload(packed.payload, inflateRaw).content.length, 0);
});

test('damage is noticed', () => {
  const { payload } = packPayload({ content: noise(5000), name: 'a.bin' });
  for (const at of [0, 3, 4, 5, 20, 60, 3000]) {
    const broken = payload.slice();
    broken[at] ^= 0x40;
    assert.throws(() => unpackPayload(broken, inflateRaw), { name: 'EnvelopeError' }, `byte ${at}`);
  }
  assert.throws(() => unpackPayload(new Uint8Array(3), inflateRaw), { name: 'EnvelopeError' });
});
