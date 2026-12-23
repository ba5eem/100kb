import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { CLASSES, SIDE, drawPicture } from '../js/lux.js';
import { newReader, sha256, testPayload } from './pictures.mjs';

const VECTORS = new URL('./vectors.json', import.meta.url);

const pictureHash = (classIndex) => {
  const rgba = drawPicture(classIndex, testPayload(classIndex));
  return sha256(rgba.filter((_, i) => i % 4 !== 3));
};

test('the pictures are the ones that were agreed on', () => {
  const now = CLASSES.map(({ index, bytes }) => ({ class: index, bytes, payload: sha256(testPayload(index)), picture: pictureHash(index) }));
  if (process.env.WRITE_VECTORS || !existsSync(VECTORS)) writeFileSync(VECTORS, `${JSON.stringify(now, null, 2)}\n`);
  assert.deepEqual(now, JSON.parse(readFileSync(VECTORS, 'utf8')));
});

test('the C encoder draws the same pictures', async () => {
  const reader = await newReader();
  const { core } = reader;
  for (const { index, bytes } of CLASSES) {
    const room = reader.room(bytes + SIDE * SIDE * 3);
    room.set(testPayload(index));
    assert.equal(core.lux_class_bytes(index), bytes);
    assert.equal(core.lux_encode(index, room.byteOffset, room.byteOffset + bytes), 1);
    assert.equal(sha256(room.subarray(bytes)), pictureHash(index), `class ${index}`);
  }
});

test('the average light of a picture is close to the grey that belongs around it', () => {
  for (const { index } of CLASSES) {
    const rgba = drawPicture(index, testPayload(index));
    const light = (v) => (v <= 10 ? v / 3294.6 : ((v / 255 + 0.055) / 1.055) ** 2.4);
    let sum = 0;
    for (let i = 0; i < rgba.length; i += 4) sum += light(rgba[i]) + light(rgba[i + 1]) + light(rgba[i + 2]);
    assert.ok(Math.abs(sum / (3 * SIDE * SIDE) - light(181)) < 0.05, `class ${index}: ${sum / (3 * SIDE * SIDE)}`);
  }
});
