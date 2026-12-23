import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { packPayload } from '../js/payload.js';
import { ADDED, NOTHING } from '../js/reader.js';
import { blurred, covered, newReader, photo, planes, sha256, spotted, striped, testBytes, testPayload, wavy, within } from './pictures.mjs';

const reader = await newReader();
beforeEach(() => reader.reset());
const add = ({ data, width, height }) => reader.addRgba(data, width, height);

test('nothing is found where there is nothing', () => {
  for (const value of [0, 128, 255]) assert.equal(add({ data: new Uint8Array(800 * 600 * 4).fill(value), width: 800, height: 600 }), NOTHING);
  assert.equal(reader.solve(), false);
});

test('another picture starts over with its first photo', () => {
  const other = testPayload(4).reverse();
  for (const payload of [testPayload(4), other, testPayload(4)]) {
    assert.equal(add(photo(4, { payload })), ADDED);
    assert.equal(reader.info.count, 1);
  }
  assert.equal(add(photo(4)), ADDED);
  assert.equal(reader.info.count, 2);
  assert.equal(add(photo(3)), ADDED); // of another size
  assert.deepEqual([reader.info.count, reader.info.classIndex], [1, 3]);
  assert.equal(reader.solve(), true);
  assert.equal(sha256(reader.payload()), sha256(testPayload(3)));
});

const text = (content) => packPayload({ content: new TextEncoder().encode(content), name: 'note.txt', mime: 'text/plain' });
const file = (content) => packPayload({ content, name: 'a.bin' });
for (const [name, first, second] of [
  ['two notes', text('Hello'), text('Hello!')],
  ['a file and a newer version of it', file(testBytes(30000, 5)), file(testBytes(30000, 5).fill(0, 29900))],
  ['the same file under two names', packPayload({ content: testBytes(9000, 5), name: 'a' }), packPayload({ content: testBytes(9000, 5), name: 'b' })],
]) {
  test(`${name} are told apart, in blurred photos with moire too`, () => {
    for (const spoilt of [(shot) => shot, (shot) => wavy(blurred(shot, 1.2))]) {
      reader.reset();
      const [before, after] = [first, second].map(({ classIndex, payload }) => spoilt(photo(classIndex, { payload })));
      for (const [shot, count] of [[before, 1], [before, 2], [after, 1], [after, 2]]) {
        assert.equal(add(shot), ADDED);
        assert.equal(reader.info.count, count);
      }
      assert.equal(reader.solve(), true);
      assert.equal(sha256(reader.payload()), sha256(second.payload));
    }
  });
}

test('photos of one picture stay together, sharp and blurred ones', () => {
  const shots = [photo(1), blurred(photo(1), 1.8), wavy(blurred(photo(1), 1.2)), covered(photo(1), { share: 0.4, colour: [0, 0, 0] }), photo(1, { scale: 1 })];
  for (const [n, shot] of [...shots, ...shots.reverse()].entries()) {
    assert.equal(add(shot), ADDED);
    assert.equal(reader.info.count, n + 1);
  }
});

test('after a picture that could not be read, another one is tried at its first photo', () => {
  add(covered(photo(0), { share: 0.45, colour: [128, 128, 128] }));
  assert.equal(reader.isTimeToSolve, true);
  assert.equal(reader.solve(), false);
  assert.equal(reader.isTimeToSolve, false);
  add(photo(5));
  assert.equal(reader.isTimeToSolve, true);
  assert.equal(reader.solve(), true);
});

for (const [classIndex, share, colour] of [[0, 0.3, [242, 242, 247]], [2, 0.4, [28, 28, 30]], [5, 0.4, [242, 242, 247]]]) {
  test(`a window of one colour over a screenshot hides what is behind it and no more, class ${classIndex}`, () => {
    for (const scale of [2, 3]) {
      reader.reset();
      assert.equal(add(covered(photo(classIndex, { scale }), { share, colour })), ADDED);
      assert.equal(reader.solve(), true);
      assert.equal(sha256(reader.payload()), sha256(testPayload(classIndex)));
    }
  });
}

test('where a lamp is reflected nothing is left, and the rest is still read', () => {
  const { data, frame } = planes(photo(5, { scale: 3 }));
  const { width, height } = frame;
  const [a, b] = [Math.round(0.3 * width) & ~1, Math.round(0.65 * width)];
  for (let y = a; y < b; y++) data.fill(255, y * width + a, y * width + b);
  for (let y = a / 2; y < b / 2; y++) data.fill(128, width * height + y * width + a, width * height + y * width + b);
  assert.equal(reader.addPlanes(data, frame), ADDED);
  assert.equal(reader.solve(), true);
  assert.equal(sha256(reader.payload()), sha256(testPayload(5)));
});

for (const [name, background] of [['black', [0, 0, 0]], ['grey', [181, 181, 181]], ['white', [255, 255, 255]]]) {
  test(`a picture on ${name} is found and read when each pixel is smeared over its neighbours`, () => {
    assert.equal(add(blurred(photo(5, { scale: 3, margin: 90, background }), 3)), ADDED);
    assert.equal(reader.solve(), true);
    assert.equal(sha256(reader.payload()), sha256(testPayload(5)));
  });
}

for (const [classIndex, scale] of [[0, 6], [2, 5], [5, 7]]) {
  test(`a picture whose pixels show as red, green and blue stripes is found and read, class ${classIndex}, ${scale} pixels wide`, () => {
    const { data, frame } = planes(striped(photo(classIndex, { scale }), scale));
    assert.equal(reader.addPlanes(data, frame), ADDED);
    assert.equal(reader.solve(), true);
    assert.equal(sha256(reader.payload()), sha256(testPayload(classIndex)));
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
