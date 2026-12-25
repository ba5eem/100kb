import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { deflateRawSync } from 'node:zlib';
import { inflateRaw } from '../../sender/src/core/inflate.js';
import { CLASSES, drawPicture, smallestClass } from '../js/lux.js';
import { MAX_PAYLOAD, packPayload, unpackPayload } from '../js/payload.js';
import { sha256 } from './pictures.mjs';

const VECTORS = new URL('./payload.json', import.meta.url);

const noise = (length, seed = 1) => {
  let x = seed;
  return Uint8Array.from({ length }, () => (x = (Math.imul(x, 1664525) + 1013904223) >>> 0) >>> 24);
};

/** How much two pictures have in common, 0 … 1. */
const alike = (a, b) => {
  let [same, all] = [0, 0];
  for (let i = 0; i < a.length; i++) {
    if (i % 4 === 3) continue;
    all++;
    if (a[i] === b[i]) same++;
  }
  return same / all;
};

test('content is packed as agreed', () => {
  const contents = [
    { content: { bytes: 102400, seed: 100 }, name: 'holiday.zip', mime: 'application/zip' },
    { content: { bytes: 60000, seed: 60 }, name: 'mga larawan – Übersicht.tar.gz', mime: '' },
    { content: { bytes: 3000, seed: 7 }, name: 'a b.bin', mime: 'application/x-test' },
    { content: { bytes: 3000, seed: 7 }, name: 'a c.bin', mime: 'application/x-test' },
  ];
  const now = contents.map(({ content, name, mime }) => {
    const { classIndex, payload } = packPayload({ content: noise(content.bytes, content.seed), name, mime });
    const picture = drawPicture(classIndex, payload).filter((_, i) => i % 4 !== 3);
    return { content, name, mime, class: classIndex, begins: Buffer.from(payload.subarray(0, 24)).toString('hex'), payload: sha256(payload), picture: sha256(picture) };
  });
  if (process.env.WRITE_VECTORS || !existsSync(VECTORS)) writeFileSync(VECTORS, `${JSON.stringify(now, null, 2)}\n`);
  assert.deepEqual(now, JSON.parse(readFileSync(VECTORS, 'utf8')));
});

test('two versions of a file, or two names for it, give pictures that have nothing in common', () => {
  const draw = (content, name) => {
    const { classIndex, payload } = packPayload({ content, name });
    return drawPicture(classIndex, payload);
  };
  for (const size of [100000, 60000, 3000]) {
    const file = noise(size, size);
    const newer = file.slice();
    newer[size >> 1] ^= 1;
    const first = draw(file, 'list.csv');
    // What two pictures of the same class share anyway: corner marks and reference modules, and equal levels by chance.
    const byChance = alike(first, draw(noise(size, 5), 'other.bin'));
    for (const [what, second] of [['newer', draw(newer, 'list.csv')], ['renamed', draw(file, 'list 2.csv')]]) {
      assert.ok(Math.abs(alike(first, second) - byChance) < 0.01, `${size} bytes, ${what}: ${alike(first, second)}, by chance ${byChance}`);
    }
  }
});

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
