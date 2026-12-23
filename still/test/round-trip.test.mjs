import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { before, test } from 'node:test';
import { CLASSES, SIDE, drawPicture } from '../js/lux.js';
import { ADDED, NOTHING, POOR } from '../js/reader.js';
import { newReader, photo, planes, sha256, testPayload } from './pictures.mjs';

const VECTORS = new URL('./vectors.json', import.meta.url);
let reader;
before(async () => (reader = await newReader()));

const pictureHash = (classIndex) => {
  const rgba = drawPicture(classIndex, testPayload(classIndex));
  return sha256(rgba.filter((_, i) => i % 4 !== 3));
};

test('the pictures are the ones that were agreed on', () => {
  const now = CLASSES.map(({ index, bytes }) => ({ class: index, bytes, payload: sha256(testPayload(index)), picture: pictureHash(index) }));
  if (process.env.WRITE_VECTORS || !existsSync(VECTORS)) writeFileSync(VECTORS, `${JSON.stringify(now, null, 2)}\n`);
  assert.deepEqual(now, JSON.parse(readFileSync(VECTORS, 'utf8')));
});

test('the C encoder draws the same pictures', () => {
  const { core } = reader;
  for (const { index, bytes } of CLASSES) {
    const room = reader.room(bytes + SIDE * SIDE * 3);
    room.set(testPayload(index));
    assert.equal(core.lux_class_bytes(index), bytes);
    assert.equal(core.lux_encode(index, room.byteOffset, room.byteOffset + bytes), 1);
    assert.equal(sha256(room.subarray(bytes)), pictureHash(index), `class ${index}`);
  }
});

for (const { index, bytes } of CLASSES) {
  test(`class ${index}, ${bytes} bytes, comes back out of a screenshot and a camera frame`, () => {
    const shots = [
      ['1 pixel per module', photo(index, { scale: 1 })],
      ['3 pixels per module on white', photo(index, { scale: 3, background: [255, 255, 255] })],
    ];
    for (const [name, { data, width, height }] of shots) {
      reader.reset();
      assert.equal(reader.addRgba(data, width, height), ADDED, name);
      assert.equal(reader.solve(), true, name);
      assert.equal(reader.info.classIndex, index, name);
      assert.equal(sha256(reader.payload()), sha256(testPayload(index)), name);
    }
    const variant = [{ format: 'NV12' }, { format: 'I420' }, { format: 'NV12', bt601: true }, { format: 'I420', limited: true }][index % 4];
    const { data, frame } = planes(photo(index, { scale: 3 }), variant);
    reader.reset();
    assert.equal(reader.addPlanes(data, frame), ADDED);
    assert.equal(reader.solve(), true);
    assert.equal(sha256(reader.payload()), sha256(testPayload(index)));
  });
}

test('nothing is found where there is nothing', () => {
  reader.reset();
  for (const value of [0, 128, 255]) assert.equal(reader.addRgba(new Uint8Array(800 * 600 * 4).fill(value), 800, 600), NOTHING);
  assert.equal(reader.solve(), false);
});

test('a photo of another picture is not mixed in', () => {
  reader.reset();
  const first = photo(4);
  const other = photo(4, { payload: testPayload(4).reverse() });
  assert.equal(reader.addRgba(first.data, first.width, first.height), ADDED);
  assert.equal(reader.addRgba(other.data, other.width, other.height), POOR);
  assert.equal(reader.solve(), true);
  assert.equal(sha256(reader.payload()), sha256(testPayload(4)));
});
