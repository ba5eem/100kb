// Where the picture stands: whole screen pixels at every ratio, wherever the box around it begins.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fit, inset, isZoomed } from '../src/placement.js';

const RATIOS = [0.5, 0.8, 0.9, 1, 1.1, 1.25, 1.375, 1.5, 1.75, 1.875, 2, 2.2, 2.5, 2.625, 2.75, 3, 3.5, 4];
const near = (a, b, what) => assert.ok(Math.abs(a - b) < 1e-6, `${what}: ${a} instead of ${b}`);

test('with room, each pixel of the picture covers as many whole screen pixels as fit into one CSS pixel', () => {
  const expected = { 1: [1, 380], 1.25: [1, 304], 1.5: [1, 760 / 3], 2: [2, 380], 2.625: [2, 760 / 2.625], 3: [3, 380], 4: [4, 380] };
  for (const [ratio, [pixels, size]] of Object.entries(expected)) {
    const drawn = fit(Number(ratio), 1000);
    assert.deepEqual([drawn.pixels, drawn.isFull, drawn.isCut], [pixels, true, false], `ratio ${ratio}`);
    near(drawn.size, size, `ratio ${ratio}`);
  }
});

test('it is never wider than 380 CSS pixels, and its width is a whole number of screen pixels', () => {
  for (const ratio of RATIOS) {
    for (let room = 1; room < 1200; room += 7) {
      const { pixels, size, isFull, isCut } = fit(ratio, room);
      assert.ok(Number.isInteger(pixels) && pixels >= 1);
      near(size * ratio, 380 * pixels, `ratio ${ratio}, room ${room}`);
      if (ratio >= 1) assert.ok(size <= 380 + 1e-9, `ratio ${ratio}, room ${room}: ${size}`);
      assert.equal(isCut, size > room + 0.01, `ratio ${ratio}, room ${room}: ${size}`);
      if (!isFull && !isCut) assert.ok((380 * (pixels + 1)) / ratio > room, 'a larger one would fit');
    }
  }
});

test('phones: the largest picture that fits', () => {
  const pixels = (ratio, width) => fit(ratio, width).pixels;
  assert.equal(pixels(3, 390), 3);
  assert.equal(pixels(3, 375), 2);
  assert.equal(pixels(2, 375), 1);
  assert.equal(pixels(2, 320), 1);
  assert.equal(pixels(2.625, 412), 2);
});

test('small errors in the ratio and the room do not cost a screen pixel', () => {
  assert.equal(fit(1.9999999, 500).pixels, 2);
  assert.equal(fit(3, 379.9999).pixels, 3);
  assert.equal(fit(2.9999, 379.99).pixels, 3);
  assert.equal(fit(1.99, 500).pixels, 1);
});

test('a browser that is zoomed out is found out, and nobody is suspected without a reason', () => {
  const zoomed = (ratio, inner, outer, isMac = false) => isZoomed({ ratio, inner, outer, isMac });
  // the screen has a ratio of 2, the window is 1000 pixels wide and has a frame of 8 on each side
  for (const zoom of [0.5, 0.67, 0.75, 0.8, 0.9]) assert.equal(zoomed(2 * zoom, 984 / zoom, 1000), true, `zoom ${zoom}`);
  for (const zoom of [1, 1.1, 1.5, 3]) assert.equal(zoomed(2 * zoom, 984 / zoom, 1000), false, `zoom ${zoom}`);
  assert.equal(zoomed(2, 1250, 1000), true, 'the ratio does not show the zoom');
  // within a frame of another page, there is nothing but the ratio
  assert.equal(zoomed(0.9, 600, 1000), true);
  assert.equal(zoomed(1.8, 600, 1000), false, 'it may be the screen');
  assert.equal(zoomed(1.8, 600, 1000, true), true, 'no Mac has such a screen');
  for (const ratio of [0.9999999, 1, 1.9999999, 2, 2.2]) assert.equal(zoomed(ratio, 600, 1000, true), false, `a Mac with ${ratio}`);
  assert.equal(zoomed(1.25, 1280, 0), false, 'the width of the whole window is not known');
  assert.equal(zoomed(2.625, 412, 411), false, 'sizes are rounded');
});

test('the picture begins on a whole screen pixel, as near to the middle as possible', () => {
  for (const ratio of RATIOS) {
    for (const wall of [0, 0.3, 10.7, -123.456, 819.2]) {
      for (const width of [380, 393, 700.25, 1000]) {
        const { size } = fit(ratio, width);
        const at = inset(wall, width, size, ratio);
        const onScreen = (wall + at) * ratio;
        near(onScreen, Math.round(onScreen), `ratio ${ratio}, wall ${wall}, width ${width}`);
        assert.ok(Math.abs(at - Math.max(0, (width - size) / 2)) <= 0.5 / ratio + 1e-9);
      }
    }
  }
});

test('a picture that does not fit begins at the wall, so that at least two of its corners can be seen', () => {
  assert.equal(inset(0, 320, 380, 1), 0);
});
