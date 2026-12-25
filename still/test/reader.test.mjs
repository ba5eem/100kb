import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { packPayload } from '../js/payload.js';
import { ADDED, NOTHING, POOR } from '../js/reader.js';
import { darkFrames, fifthHidden, muchNoise } from './frames.mjs';
import { blurred, covered, developed, newReader, photo, planes, seenFrom, sha256, spotted, striped, testBytes, testPayload, wavy, within } from './pictures.mjs';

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

test('a picture of which a fifth is hidden is read all the same', () => {
  assert.equal(add(fifthHidden.make()), ADDED);
  assert.equal(reader.solve(), true);
  assert.equal(sha256(reader.payload()), sha256(testPayload(fifthHidden.classIndex)));
  // Not all of what is hidden counts as hidden module by module: most of it is known by its region, which is rough as a whole.
  const { hidden } = reader.info;
  assert.ok(hidden > 0.04 && hidden < 0.23, `${(100 * hidden).toFixed(1)} % of the reference modules count as hidden`);
});

test('much noise is not taken for something in front of the picture', () => {
  // The noise is as strong as the light itself. A module that is seen shows nearly any light then, and so does one that is hidden.
  assert.equal(add(muchNoise.make()), ADDED);
  assert.equal(reader.solve(), true);
  assert.equal(sha256(reader.payload()), sha256(testPayload(muchNoise.classIndex)));
  const { hidden } = reader.info;
  assert.ok(hidden < 0.03, `${(100 * hidden).toFixed(1)} % of the reference modules count as hidden, and nothing is in front of them`);
});

test('a try that does not get there is given up sooner while more photos will follow, and says how far it is', () => {
  const turnsOf = (effort) => {
    const turns = [];
    assert.equal(reader.solve(effort, (turn) => turns.push(turn)), false);
    return turns;
  };
  add(covered(photo(0), { share: 0.55, colour: [128, 128, 128] })); // more than a quarter is hidden: it comes close, and no closer
  const live = turnsOf(3);
  const patient = turnsOf(4);
  assert.deepEqual(patient, patient.map((_, turn) => turn), 'a sign of life before the first turn and after each one');
  assert.deepEqual(live, patient.slice(0, live.length));
  assert.ok(live.length >= 2 && live.length < patient.length, `${live.length} and ${patient.length} signs of life`);
});

test('after a picture that could not be read, another one is tried at its first photo', () => {
  add(covered(photo(0), { share: 0.6, colour: [128, 128, 128] })); // more than a third is hidden: what is left cannot hold the content
  assert.equal(reader.isTimeToSolve, true);
  assert.equal(reader.solve(), false);
  assert.equal(reader.isTimeToSolve, false);
  add(photo(5));
  assert.equal(reader.isTimeToSolve, true);
  assert.equal(reader.solve(), true);
});

test('a first photo that is far out of focus gives way to a sharp one, and does not come back', () => {
  const sharp = photo(0, { background: [255, 255, 255] });
  const soft = wavy(blurred(sharp, 2), 30);
  assert.equal(add(soft), ADDED);
  assert.ok(reader.info.match < 0.45, `it is a poor one: ${reader.info.match}`);
  for (const [shot, state] of [[sharp, ADDED], [soft, POOR]]) {
    assert.equal(add(shot), state);
    assert.equal(reader.info.count, 1);
  }
  assert.equal(reader.solve(), true);
  assert.equal(sha256(reader.payload()), sha256(testPayload(0)));
});

test('of two photos that cannot be put together, the one that shows more stays, whichever came first', () => {
  const picture = photo(0, { background: [255, 255, 255] });
  const [sharp, soft] = [developed(picture), blurred(picture, 2.6)];
  const [bits, fewer] = [sharp, soft].map((shot) => {
    reader.reset();
    add(shot);
    reader.solve();
    return reader.info.bits;
  });
  assert.ok(bits > fewer + 0.5, `the sharp one shows ${bits} bits, the soft one ${fewer}`);
  for (const [shots, states] of [[[sharp, soft], [ADDED, POOR]], [[soft, sharp], [ADDED, ADDED]]]) {
    reader.reset();
    assert.deepEqual(shots.map(add), states);
    assert.equal(reader.info.count, 1);
  }
});

test('a reflection that hides a third of the picture does not make it look like another one', () => {
  const [picture, other] = [testPayload(0), testPayload(0).reverse()].map((payload) => {
    return covered(photo(0, { background: [255, 255, 255], payload }), { share: 0.55, colour: [255, 255, 255] });
  });
  for (const [shot, count] of [[picture, 1], [picture, 2], [picture, 3], [other, 1]]) {
    assert.equal(add(shot), ADDED);
    assert.equal(reader.info.count, count);
  }
});

test('photos are put together exactly although a reflection stays in its place when the hand moves', () => {
  for (const n of [0, 1, 2]) {
    const view = within(photo(2, { scale: 3, margin: 0 }), { width: 1220, height: 1220, x: 50 - 5 * n, y: 50 - 2 * n });
    assert.equal(add(covered(view, { share: 0.45, colour: [255, 255, 255] })), ADDED);
  }
  assert.equal(reader.info.count, 3);
  assert.equal(reader.solve(), true);
  assert.equal(sha256(reader.payload()), sha256(testPayload(2)));
});

for (const [classIndex, share, colour] of [[0, 0.3, [242, 242, 247]], [2, 0.4, [28, 28, 30]], [5, 0.4, [242, 242, 247]], [5, 0.4, [250, 250, 250]]]) {
  test(`a window of one colour over a screenshot hides what is behind it and no more, class ${classIndex}, ${colour}`, () => {
    for (const scale of [2, 3]) {
      reader.reset();
      assert.equal(add(covered(photo(classIndex, { scale }), { share, colour })), ADDED);
      assert.equal(reader.solve(), true);
      assert.equal(sha256(reader.payload()), sha256(testPayload(classIndex)));
    }
  });
}

for (const tint of [128, 127]) {
  test(`where a lamp is reflected nothing is left, and the rest is still read, tint ${tint}`, () => {
    const { data, frame } = planes(photo(5, { scale: 3 }));
    const { width, height } = frame;
    const [a, b] = [Math.round(0.3 * width) & ~1, Math.round(0.65 * width)];
    for (let y = a; y < b; y++) data.fill(255, y * width + a, y * width + b);
    for (let y = a / 2; y < b / 2; y++) data.fill(tint, width * height + y * width + a, width * height + y * width + b);
    assert.equal(reader.addPlanes(data, frame), ADDED);
    assert.equal(reader.solve(), true);
    assert.equal(sha256(reader.payload()), sha256(testPayload(5)));
  });
}

// In the dark an index must not leave its table (even() in ../core/read.h), and these tests see that by luck only: WebAssembly stops when
// an address leaves the reader's whole memory, not when an index leaves a table. Take the limits off that index, and two of the three
// get that far while the third is read; so is the first with a window a few pixels wider. The guard is native/check.mjs, which gives the
// same frames to a build that stops at any index outside its table.
for (const { name, classIndex, make } of darkFrames) {
  test(`a dark thing in front of the picture, whose light comes out below nothing, hides what is behind it and no more: ${name}`, () => {
    const { data, frame } = make();
    assert.equal(reader.addPlanes(data, frame), ADDED);
    assert.equal(reader.solve(), true);
    assert.equal(sha256(reader.payload()), sha256(testPayload(classIndex)));
  });
}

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

test('a picture is found however the camera is turned and tilted, and the photos are put together', () => {
  const shot = blurred(photo(4, { scale: 3, background: [255, 255, 255] }), 1);
  const views = [
    { turn: 45 }, { turn: 135 }, { turn: 224 }, { turn: 317 },
    { tilt: 25, far: 1.5 }, { turn: 43, tilt: 20 }, { turn: 32, tilt: 30, far: 1.4 },
  ];
  for (const [n, view] of views.entries()) {
    assert.equal(add(seenFrom(shot, view)), ADDED, JSON.stringify(view));
    assert.equal(reader.info.count, n + 1, JSON.stringify(view));
  }
  assert.equal(reader.solve(), true);
  assert.equal(sha256(reader.payload()), sha256(testPayload(4)));
});

test('the mark of a QR code is not taken for the corner beside it, which lies in the shade and shows later than the others', () => {
  const [scale, margin] = [2, 120];
  const shot = photo(4, { scale, margin, background: [255, 255, 255] });
  const paint = (x, y, reach, change) => { // a square around a place of the picture
    for (let j = margin + (y - reach) * scale; j < margin + (y + reach) * scale; j++) {
      const row = 4 * (j * shot.width + margin);
      for (let at = row + 4 * (x - reach) * scale; at < row + 4 * (x + reach) * scale; at++) shot.data[at] = change(shot.data[at]);
    }
  };
  paint(9, 371, 21, (value) => 0.85 * value);
  for (const [reach, value] of [[9, 0], [6.5, 255], [4, 0]]) paint(-25, 410, reach, () => value);
  assert.equal(add(within(blurred(shot, 0.8), { width: 2400, height: 2400, x: 700, y: 700 })), ADDED);
  assert.equal(reader.solve(), true);
  assert.equal(sha256(reader.payload()), sha256(testPayload(4)));
});

for (const classIndex of [2, 3, 4, 5]) {
  test(`dust on the screen or a mouse pointer over a sharp picture does no harm, class ${classIndex}`, () => {
    assert.equal(add(spotted(photo(classIndex))), ADDED);
    assert.equal(reader.solve(), true);
    assert.equal(sha256(reader.payload()), sha256(testPayload(classIndex)));
  });
}

test('a speck beside a corner mark does not cost the photo', () => {
  const [scale, margin] = [3, 60];
  const shot = blurred(photo(5, { scale, margin, background: [255, 255, 255] }), 1.5);
  const [x, y] = [margin + 9 * scale - 14, margin + 9 * scale - 5]; // seen from the middle of the mark
  for (let j = y - 4; j <= y + 4; j++) {
    for (let i = x - 4; i <= x + 4; i++) if (Math.hypot(i - x, j - y) <= 4) shot.data.fill(0, 4 * (j * shot.width + i), 4 * (j * shot.width + i) + 3);
  }
  assert.equal(add(shot), ADDED);
  const [corner] = reader.info.corners;
  assert.ok(Math.hypot(corner.x - margin - 9 * scale, corner.y - margin - 9 * scale) < 2, `the mark is not at ${corner.x}, ${corner.y}`);
  assert.equal(reader.solve(), true);
  assert.equal(sha256(reader.payload()), sha256(testPayload(5)));
});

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
