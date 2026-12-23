import assert from 'node:assert/strict';
import { test } from 'node:test';
import { areaAround, inFinder, likeness, middleSquare, outlineOf, thumbnail, turnOf, turned } from '../src/geometry.js';

const square = (x, y, side) => [{ x, y }, { x: x + side, y }, { x: x + side, y: y + side }, { x, y: y + side }];
const near = (actual, expected, what) => assert.ok(Math.abs(actual - expected) < 1e-6, `${what}: ${actual} instead of ${expected}`);

test('the outline of the picture lies 9 of its pixels outside of the middles of its marks', () => {
  const outline = outlineOf(square(109, 209, 362)); // one pixel for each of the picture, which begins at 100, 200
  square(100, 200, 380).forEach((corner, i) => {
    near(outline[i].x, corner.x, `corner ${i}`);
    near(outline[i].y, corner.y, `corner ${i}`);
  });
});

test('the finder shows the middle square of a frame, held either way', () => {
  assert.deepEqual(middleSquare(4032, 3024), { x: 504, y: 0, width: 3024, height: 3024 });
  assert.deepEqual(middleSquare(3024, 4032), { x: 0, y: 504, width: 3024, height: 3024 });
  const { x, y, width, height } = middleSquare(1921, 1083);
  assert.ok([x, y, width, height].every((n) => n % 2 === 0), 'all numbers are even');
});

test('the area around the picture is even, has room around it, and stays inside of the frame', () => {
  const area = areaAround(square(1009, 1009, 1448), 4032, 3024, 0.1); // the picture: 973 to 2493
  assert.ok(Object.values(area).every((n) => n % 2 === 0));
  assert.ok(area.x <= 973 - 152 && area.x >= 973 - 156, `left: ${area.x}`);
  assert.ok(area.x + area.width >= 2493 + 152 && area.x + area.width <= 2493 + 156, `right: ${area.x + area.width}`);

  const cut = areaAround(square(80, 80, 2900), 3001, 3001, 0.1);
  assert.deepEqual(cut, { x: 0, y: 0, width: 3000, height: 3000 });
});

test('a point of a frame that is turned', () => {
  // the sensor of a phone held upright: 4032 x 3024, and the video shows 3024 x 4032
  assert.deepEqual(turned({ x: 0, y: 0 }, 4032, 3024, 90), { x: 3024, y: 0 });
  assert.deepEqual(turned({ x: 4032, y: 0 }, 4032, 3024, 90), { x: 3024, y: 4032 });
  assert.deepEqual(turned({ x: 10, y: 20 }, 4032, 3024, 180), { x: 4022, y: 3004 });
  assert.deepEqual(turned({ x: 10, y: 20 }, 4032, 3024, 270), { x: 20, y: 4022 });
  assert.deepEqual(turned({ x: 10, y: 20 }, 4032, 3024, 0), { x: 10, y: 20 });
});

/** What the finder shows of a frame of 400 x 300 with corner marks in it: 200 pixels wide, RGBA. */
function finderWith(marks, turn) {
  const side = 200;
  const data = new Uint8ClampedArray(4 * side * side).fill(170);
  for (const mark of marks) {
    const place = inFinder(mark, 400, 300, turn);
    for (let y = 0; y < side; y++) {
      for (let x = 0; x < side; x++) {
        const away = Math.max(Math.abs(x + 0.5 - place.x * side), Math.abs(y + 0.5 - place.y * side)) / ((200 / 362) * (side / 300)); // in pixels of the picture
        if (away < 7) data[4 * (y * side + x) + 1] = away < 3 || away > 5 ? 40 : 230;
      }
    }
  }
  return { data, width: side, height: side };
}

test('which way a frame lies is seen from the corner marks in the finder', () => {
  const marks = square(70, 30, 200); // of the 400 x 300
  for (const turn of [0, 90, 180, 270]) assert.equal(turnOf(marks, 400, 300, finderWith(marks, turn)), turn);
  assert.equal(turnOf(marks, 400, 300, finderWith([], 0)), null, 'without marks in the finder it cannot be told');
  const middle = square(100, 50, 200);
  assert.equal(turnOf(middle, 400, 300, finderWith(middle, 90)), null, 'a picture exactly in the middle looks the same at every turn');
  assert.equal(turnOf(marks, 400, 300, finderWith(square(150, 90, 200), 0)), null, 'nor when they are somewhere else');
});

test('the finder shows the middle square, also of a frame that lies on its side', () => {
  // the middle of the frame's lower edge is at the left of a phone that is held upright
  assert.deepEqual(inFinder({ x: 2016, y: 3024 }, 4032, 3024, 90), { x: 0, y: 0.5 });
  assert.deepEqual(inFinder({ x: 504, y: 0 }, 4032, 3024, 0), { x: 0, y: 0 });
  assert.deepEqual(inFinder({ x: 504, y: 0 }, 4032, 3024, 180), { x: 1, y: 1 });
});

/** A square scene with something different in every quarter, as brightness; `turn` as in turned(). */
function scene(side, turn) {
  const data = new Uint8Array(side * side);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const light = x < side / 2 ? (y < side / 2 ? 40 : 120) : y < side / 2 ? 200 : 90;
      const p = turned({ x: x + 0.5, y: y + 0.5 }, side, side, turn);
      data[Math.floor(p.y) * side + Math.floor(p.x)] = light + ((x * 7 + y * 13) % 11);
    }
  }
  return data;
}

test('a frame is recognised in the finder, whichever way it lies, and one that was copied wrongly is not', () => {
  const side = 240;
  const small = (data) => thumbnail(data, side, { stride: side });
  const frame = small(scene(side, 0));
  for (const turn of [0, 90, 180, 270]) {
    const rgba = new Uint8ClampedArray(4 * side * side).fill(255); // as a canvas gives it
    scene(side, turn).forEach((v, i) => (rgba[4 * i + 1] = v));
    assert.ok(likeness(frame, thumbnail(rgba, side, { offset: 1, stride: 4 * side, step: 4 })) > 0.95);
  }
  const garbage = Uint8Array.from({ length: side * side }, (_, i) => (i * 7919) % 251);
  const constant = new Uint8Array(side * side).fill(16);
  assert.ok(likeness(small(garbage), frame) < 0.5);
  assert.ok(likeness(small(constant), frame) < 0.5);
  assert.equal(likeness(frame, small(constant)), null, 'a plain view says nothing');
});
