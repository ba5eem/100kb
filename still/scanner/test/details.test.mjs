import assert from 'node:assert/strict';
import { test } from 'node:test';
import { median, rowsOf, textOf, trace } from '../src/details.js';

const NOTHING_YET = {
  build: '1a2b3c4d', browser: 'Safari', screen: '390x844 at 3', camera: null, frames: 0, photos: { nothing: 0, seen: 0, poor: 0, added: 0 },
  ms: { copy: 0, add: 0, solve: 0 }, pixels: null, photo: null, last: null, count: 0, bits: 0, need: 0, error: '',
};
const SCANNED = {
  ...NOTHING_YET,
  camera: { label: 'Back Camera', width: 4032, height: 3024, frameRate: 30, zoom: 2, nearest: 0.15 },
  frames: 1214,
  photos: { nothing: 3, seen: 1, poor: 2, added: 7 },
  ms: { copy: 23.6, add: 612.2, solve: 2140 },
  pixels: { way: 'planes', format: { format: 'NV12', width: 4032, height: 3024, matrix: null, fullRange: null }, turn: 90, lastFailure: '' },
  last: { scale: 5.314, sharpness: { red: 0.812, green: 0.9, blue: 0.7 }, light: { red: 0.441, green: 0.42, blue: 0.4 }, classIndex: 0 },
  bits: 5.716,
  need: 5.958,
};

test('the numbers of a scan', () => {
  assert.deepEqual(rowsOf(SCANNED), [
    ['Camera', 'Back Camera, 4032 × 3024, 30 a second, zoom 2, focus from 0.15 m'],
    ['Frames', '1,214 shown, 13 read'],
    ['Photos', '7 added, 3 refused, 3 without the picture'],
    ['Times', 'copying 24 ms, adding 612 ms, solving 2.1 s'],
    ['Pixels', 'NV12, 4032 × 3024, matrix unknown, range unknown, turned by 90°'],
    ['Scale', '5.31 camera pixels per module'],
    ['Sharpness', 'red 0.81, green 0.9, blue 0.7'],
    ['Light', 'red 0.44, green 0.42, blue 0.4'],
    ['Class', '0'],
    ['Signal', '5.72 of 5.96 bits per module'],
    ['This page', 'Build 1a2b3c4d'],
  ]);
});

test('before anything has happened, and with a photo from the library', () => {
  assert.deepEqual(rowsOf(NOTHING_YET), [['Camera', 'Not started'], ['This page', 'Build 1a2b3c4d']]);
  const rows = rowsOf({ ...NOTHING_YET, photo: { kind: 'JPEG', size: { width: 5712, height: 4284 }, scale: 0.8 }, error: 'x' });
  assert.deepEqual(rows[1], ['Last photo', 'JPEG, 5712 × 4284, read at 80 %']);
  assert.deepEqual(rows[3], ['Last error', 'x']);
});

test('the zoom was changed while the first photo was being read', () => {
  const names = rowsOf({ ...SCANNED, last: { light: SCANNED.last.light, sharpness: SCANNED.last.sharpness, classIndex: 0 } }).map(([name]) => name);
  assert.ok(!names.includes('Scale') && names.includes('Light'));
});

test('the text to copy has every line, and one more that a program can read', () => {
  const lines = textOf(SCANNED, { measured: { a: [1, 2] } }).split('\n');
  assert.equal(lines[0], 'Lux scanner');
  assert.ok(lines.includes('Browser: Safari'));
  assert.deepEqual(JSON.parse(lines.at(-1)), { measured: { a: [1, 2] } });
});

test('median and trace', () => {
  assert.equal(median([]), 0);
  assert.equal(median([5, 1, 9]), 5);
  assert.equal(median([4, 1, 9, 2]), 3);
  assert.deepEqual(trace({ state: 'added', scale: 5.123, match: 0.777, sharpness: { red: 0.5, green: 0.6, blue: 0.7 }, ms: 612.4 }), ['added', 5.12, 0.78, 0.5, 0.6, 0.7, 612]);
  assert.deepEqual(trace({ state: 'nothing', ms: 50 }), ['nothing', 0, 0, 0, 0, 0, 50]);
});
