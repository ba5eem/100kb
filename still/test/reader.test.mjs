import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { ADDED, NOTHING, POOR } from '../js/reader.js';
import { blurred, newReader, photo, sha256, spotted, testPayload, within } from './pictures.mjs';

const reader = await newReader();
beforeEach(() => reader.reset());
const add = ({ data, width, height }) => reader.addRgba(data, width, height);

test('nothing is found where there is nothing', () => {
  for (const value of [0, 128, 255]) assert.equal(add({ data: new Uint8Array(800 * 600 * 4).fill(value), width: 800, height: 600 }), NOTHING);
  assert.equal(reader.solve(), false);
});

test('one photo of another picture is not mixed in, and two in a row start over', () => {
  const other = testPayload(4).reverse();
  assert.equal(add(photo(4)), ADDED);
  assert.equal(add(photo(4, { payload: other })), POOR);
  assert.equal(reader.info.count, 1);
  assert.equal(reader.solve(), true);
  assert.equal(sha256(reader.payload()), sha256(testPayload(4)));

  assert.equal(add(photo(4)), ADDED); // the first picture again: the other one was only passing by
  assert.equal(reader.info.count, 2);
  assert.equal(add(photo(4, { payload: other })), POOR);
  assert.equal(add(photo(4, { payload: other })), ADDED);
  assert.equal(reader.info.count, 1);
  assert.equal(reader.solve(), true);
  assert.equal(sha256(reader.payload()), sha256(other));
});

test('a picture of another size takes over just the same', () => {
  assert.equal(add(photo(5)), ADDED);
  assert.equal(add(photo(3)), POOR);
  assert.equal(add(photo(3)), ADDED);
  assert.equal(reader.info.classIndex, 3);
  assert.equal(reader.solve(), true);
  assert.equal(sha256(reader.payload()), sha256(testPayload(3)));
});

for (const [name, background] of [['black', [0, 0, 0]], ['grey', [181, 181, 181]], ['white', [255, 255, 255]]]) {
  test(`a picture on ${name} is found and read when each pixel is smeared over its neighbours`, () => {
    assert.equal(add(blurred(photo(5, { scale: 3, margin: 90, background }), 3)), ADDED);
    assert.equal(reader.solve(), true);
    assert.equal(sha256(reader.payload()), sha256(testPayload(5)));
  });
}

for (const classIndex of [2, 3, 4, 5]) {
  test(`dust on the screen or a mouse pointer over a sharp picture does no harm, class ${classIndex}`, () => {
    assert.equal(add(spotted(photo(classIndex))), ADDED);
    assert.equal(reader.solve(), true);
    assert.equal(sha256(reader.payload()), sha256(testPayload(classIndex)));
  });
}

for (const [width, height] of [[820, 5300], [5300, 820], [900, 13000]]) {
  test(`a picture in a screenshot of a whole page is found and read, ${width} x ${height}`, () => {
    assert.equal(add(within(photo(5), { width, height, x: 7, y: Math.min(height - 810, 4400) })), ADDED);
    assert.equal(reader.solve(), true);
    assert.equal(sha256(reader.payload()), sha256(testPayload(5)));
  });
}

test('the sharpness tells a sharp photo from a blurred one', () => {
  add(photo(2, { scale: 3 }));
  const sharp = reader.info.sharpness;
  reader.reset();
  add(blurred(photo(2, { scale: 3 }), 2));
  const soft = reader.info.sharpness;
  for (const colour of ['red', 'green', 'blue']) {
    assert.ok(sharp[colour] > 0.95, `${colour}: ${sharp[colour]}`);
    assert.ok(soft[colour] < 0.7 && soft[colour] > 0.2, `${colour}: ${soft[colour]}`);
  }
});
