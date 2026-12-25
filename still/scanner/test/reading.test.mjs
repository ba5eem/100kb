import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ADDED, NOTHING, POOR, SEEN } from '../../js/reader.js';
import { packPayload } from '../../js/payload.js';
import { newReader, photo, planes } from '../../test/pictures.mjs';
import { LIMITS } from '../src/advice.js';
import { Reading } from '../src/reading.js';

const content = new TextEncoder().encode('One still picture, read in a test. Grüße.\n'.repeat(20));
const { classIndex, payload } = packPayload({ content, name: 'note.txt', mime: 'text/plain' });

/** A reader that says what the test wants it to say. */
function fake(steps) {
  const info = { scale: 5, match: 0.7, bits: 0, need: 6, count: 0, classIndex: 0, sharpness: { red: 0, green: 0, blue: 0 }, corners: [1, 2, 3, 4].map((x) => ({ x, y: x })) };
  const next = (kind) => {
    const step = steps.shift();
    assert.equal(step[0], kind);
    Object.assign(info, step[2]);
    return step[1];
  };
  return { info, resets: 0, reset() { this.resets++; }, addRgba: () => next('add'), addPlanes: () => next('add'), solve: () => next('solve'), payload: () => new Uint8Array(17100), isTimeToSolve: true };
}
const picture = { data: new Uint8Array(4), width: 1, height: 1 };

test('a photo in, the file out', async () => {
  const reading = new Reading(await newReader());
  const { data, frame } = planes(photo(classIndex, { payload, scale: 3 }), { bt601: true });
  const added = reading.add({ data, width: frame.width, height: frame.height, frame });
  assert.equal(added.state, 'added');
  assert.equal(added.count, 1);
  assert.equal(added.classIndex, classIndex);
  assert.ok(Math.abs(added.scale - 3) < 0.05, `scale ${added.scale}`);
  assert.ok(Math.abs(added.marks[0].x - (24 + 27)) < 1 && Math.abs(added.marks[0].y - (24 + 27)) < 1, JSON.stringify(added.marks));
  assert.ok(reading.isTimeToSolve(true));

  const turns = [];
  const { isDone, file, signal } = reading.solve(false, ({ turn, count }) => turns.push([turn, count]));
  assert.ok(isDone);
  assert.deepEqual(turns[0], [0, 1], 'a sign of life as soon as there is a chance');
  assert.ok(signal >= 1);
  assert.equal(file.name, 'note.txt');
  assert.equal(file.type, 'text/plain');
  assert.deepEqual(new Uint8Array(file.bytes), content);
  assert.match(file.sha256, /^[0-9a-f]{64}$/);
  assert.match(file.text.preview, /^One still picture/);
  assert.equal(reading.measure(), null);
});

test('without more photos to come, the reader takes its time', () => {
  const reader = fake([['add', ADDED, { count: 1 }], ['solve', false, { bits: 5 }], ['solve', false, { bits: 5 }]]);
  const { solve } = reader;
  const loops = [];
  reader.solve = (n) => loops.push(n) && solve();
  const reading = new Reading(reader);
  reading.add(picture);
  reading.solve();
  reading.solve(true);
  assert.deepEqual(loops, [3, 4]);
});

test('the last photo that was chosen is not tried for twice', () => {
  const reading = new Reading(fake([['add', ADDED, { count: 1 }], ['add', ADDED, { count: 2 }]]));
  reading.add(picture);
  assert.equal(reading.isTimeToSolve(false), true);
  reading.add(picture);
  assert.equal(reading.isTimeToSolve(false, true), false, 'all patience is asked for right after it');
});

test('while a try takes long, it says how far it has come', () => {
  const reader = fake([['add', ADDED, { count: 1 }], ['solve', false, { bits: 5.4 }], ['solve', false, { bits: 5.4 }]]);
  const { solve } = reader;
  reader.solve = (effort, onTurn) => {
    for (const [turn, bits] of [[0, 3], [1, 4.5]]) {
      reader.info.bits = bits;
      onTurn(turn);
    }
    return solve();
  };
  const reading = new Reading(reader);
  reading.add(picture);
  const said = [];
  const { signal, sinceRise } = reading.solve(false, (progress) => said.push(progress));
  assert.deepEqual(said, [{ turn: 0, count: 1, signal: 0.5, sinceRise: 0 }, { turn: 1, count: 1, signal: 0.75, sinceRise: 0 }]);
  assert.deepEqual([Math.round(signal * 100), sinceRise], [90, 0]);
  reading.solve(); // nobody listens
});

test('a file without a name is called after its hash', () => {
  const { payload: nameless } = packPayload({ content, name: '', mime: '' });
  const reader = fake([['add', ADDED, { count: 1 }], ['solve', true, { bits: 6.2 }]]);
  reader.payload = () => nameless;
  const reading = new Reading(reader);
  reading.add(picture);
  const { file } = reading.solve();
  assert.equal(file.name, `lux-${file.sha256.slice(0, 8)}.bin`);
});

test('a search in a mirror finds the picture and adds nothing', async () => {
  const reading = new Reading(await newReader());
  const { data, width, height } = photo(classIndex, { payload, scale: 1, margin: 100 });
  const mirrored = new Uint8Array(data.length);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) mirrored.set(data.subarray(4 * (y * width + x), 4 * (y * width + x) + 4), 4 * (y * width + width - 1 - x));
  const marks = reading.search({ data: mirrored, width, height });
  const expected = [[109, 109], [471, 109], [471, 471], [109, 471]]; // clockwise in the photo itself
  const first = marks.findIndex(({ x, y }) => Math.hypot(x - 109, y - 109) < 2);
  assert.ok(first >= 0, JSON.stringify(marks));
  expected.forEach(([x, y], i) => assert.ok(Math.hypot(marks[(first + i) % 4].x - x, marks[(first + i) % 4].y - y) < 2, JSON.stringify(marks)));
  assert.equal(reading.count, 0);
  assert.equal(reading.reader.info.count, 0);
  assert.equal(reading.search({ data: new Uint8Array(4 * 100 * 100).fill(200), width: 100, height: 100 }), null);
});

test('what is known about the photo before is not said about one without a picture', () => {
  const reading = new Reading(fake([['add', ADDED, { count: 1 }], ['add', NOTHING, {}], ['add', SEEN, { scale: 1.5 }], ['add', POOR, { scale: 5 }]]));
  assert.equal(reading.add(picture).scale, 5);
  const nothing = reading.add(picture);
  assert.deepEqual(nothing, { state: 'nothing', count: 1, signal: 0, sinceRise: 1 });
  assert.equal(reading.add(picture).state, 'seen');
  assert.equal(reading.add(picture).state, 'poor');
});

test('the signal is the best one so far, and it is known since when it has not risen', () => {
  const reading = new Reading(
    fake([
      ['add', ADDED, { count: 1 }], ['solve', false, { bits: 3 }],
      ['add', ADDED, { count: 2 }], ['solve', false, { bits: 2.4 }],
      ['add', ADDED, { count: 3 }], ['solve', false, { bits: 3.03 }], // half a hundredth more: that is not a rise
      ['add', ADDED, { count: 4 }], ['solve', false, { bits: 4.5 }],
    ]),
  );
  const steps = [0, 0, 0, 0].map(() => {
    reading.add(picture);
    const { signal, sinceRise } = reading.solve();
    return [Math.round(signal * 1000) / 1000, sinceRise];
  });
  assert.deepEqual(steps, [[0.5, 0], [0.5, 1], [0.505, 2], [0.75, 0]]);
});

test('the content is not tried for as long as the phone is still on its way to the picture', () => {
  const sharp = { red: 0.5, green: 0.6, blue: 0.5 };
  const soft = { red: 0.1, green: 0.2, blue: 0.1 };
  const after = (...photos) => {
    const reading = new Reading(fake(photos.map((info, i) => ['add', ADDED, { count: i + 1, ...info }])));
    for (const _ of photos) reading.add(picture);
    return [reading.isTimeToSolve(true), reading.isTimeToSolve(false)];
  };
  assert.deepEqual(after({ scale: 5 }), [true, true]);
  assert.deepEqual(after({ scale: 2.5 }), [false, true], 'a photo from the library is all there is');
  assert.deepEqual(after({ scale: 2.5, classIndex: 5 }), [true, true], 'a picture with little in it is easier to read');
  assert.deepEqual(after({ scale: 5, sharpness: soft }), [false, true]);
  assert.deepEqual(after({ scale: 5, sharpness: soft }, { scale: 5, sharpness: sharp }), [true, true]);
  assert.deepEqual(after(...Array(LIMITS.tryAnyway).fill({ scale: 2.5 })), [true, true], 'the person cannot get closer');
});

test('a try says how much a picture of its class can carry at the most', () => {
  for (const [index, most] of [9, 9, 6, 6, 3, 3].entries()) {
    const reading = new Reading(fake([['add', ADDED, { count: 1, classIndex: index }], ['solve', false, { bits: most - 0.002 }]]));
    reading.add(picture);
    const answer = reading.solve(true);
    assert.deepEqual([answer.bits, answer.most], [most - 0.002, most], `class ${index}`);
  }
});

test('another picture starts with no signal', () => {
  const reading = new Reading(fake([['add', ADDED, { count: 5 }], ['solve', false, { bits: 5 }], ['add', ADDED, { count: 1 }]]));
  reading.add(picture);
  assert.ok(reading.solve().signal > 0.8);
  assert.deepEqual([reading.add(picture).signal, reading.count], [0, 1]);
});

test('content that does not pass the check starts everything over', () => {
  const reader = fake([['add', ADDED, { count: 1 }], ['solve', true, { bits: 6.2 }]]); // its payload holds no envelope
  const reading = new Reading(reader);
  reading.add(picture);
  const answer = reading.solve();
  assert.equal(answer.isDone, false);
  assert.equal(answer.failure, 'malformed');
  assert.deepEqual([answer.count, answer.signal, reader.resets], [0, 0, 2]);
});

test('sharpness that the reader does not know is not taken for a blurred picture', () => {
  const reading = new Reading(fake([['add', ADDED, { count: 1 }], ['add', ADDED, { count: 2, sharpness: { red: 0.6, green: 0.7, blue: 0 } }]]));
  assert.equal(reading.add(picture).sharpness, null);
  assert.deepEqual(reading.add(picture).sharpness, { red: 0.6, green: 0.7, blue: 0 });
});

test('what a later reader measures is handed on as plain values', () => {
  const reader = fake([]);
  reader.measure = () => ({ curve: new Float32Array([1, 2]), note: 'x' });
  assert.deepEqual(new Reading(reader).measure(), { curve: [1, 2], note: 'x' });
});
