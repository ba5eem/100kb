import assert from 'node:assert/strict';
import { test } from 'node:test';
import { photo, planes } from '../../test/pictures.mjs';
import { lightOf } from '../src/light.js';

const marksIn = (scale, margin) => [[9, 9], [371, 9], [371, 371], [9, 371]].map(([x, y]) => ({ x: margin + x * scale, y: margin + y * scale }));
const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 0.03, `${message}: ${actual}, not ${expected}`);

test('a photo of the picture as it is shown has the same amount of all three colours', () => {
  const { data, width, height } = photo(0, { scale: 2 });
  for (const [colour, light] of Object.entries(lightOf({ data, width, height }, marksIn(2, 24)))) near(light, 0.46, colour);
});

test('a screen in night mode has little blue, in every format of a photo', () => {
  const shown = photo(0, { scale: 2 });
  for (let i = 2; i < shown.data.length; i += 4) shown.data[i] *= 0.7; // that is 45 % of the light
  const marks = marksIn(2, 24);
  const { width, height } = shown;
  const photos = { rgba: { data: shown.data, width, height } };
  for (const options of [{ format: 'NV12', bt601: true }, { format: 'I420' }, { format: 'NV12', bt601: true, limited: true }]) {
    const { data, frame } = planes(shown, options);
    photos[JSON.stringify(options)] = { data, width, height, frame };
  }
  for (const [name, one] of Object.entries(photos)) {
    const { red, green, blue } = lightOf(one, marks);
    near(red, 0.46, `red, ${name}`);
    near(green, 0.46, `green, ${name}`);
    near(blue, 0.21, `blue, ${name}`);
  }
});

test('marks at the very edge of the photo do no harm', () => {
  const data = new Uint8Array(4 * 10 * 10).fill(255);
  const { red, green, blue } = lightOf({ data, width: 10, height: 10 }, [{ x: -1, y: -1 }, { x: 11, y: 0 }, { x: 10, y: 11 }, { x: 0, y: 10 }]);
  assert.deepEqual([red, green, blue], [1, 1, 1]);
});
