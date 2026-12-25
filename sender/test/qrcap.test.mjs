import test from 'node:test';
import assert from 'node:assert/strict';
import { numericCapacity, modulesPerSide, modulesWithQuietZone } from '../src/core/qrcap.js';

// Numeric-mode capacities at level L, straight from the QR standard's capacity table.
const STANDARD_NUMERIC_L = [
  41, 77, 127, 187, 255, 322, 370, 461, 552, 652, 772, 883, 1022, 1101, 1250, 1408, 1548, 1725, 1903,
  2061, 2232, 2409, 2620, 2812, 3057, 3283, 3517, 3669, 3909, 4158, 4417, 4686, 4965, 5253, 5529, 5836,
  6153, 6479, 6743, 7089,
];

test('numeric capacity formula reproduces the standard table for all 40 versions', () => {
  for (let v = 1; v <= 40; v++) assert.equal(numericCapacity(v), STANDARD_NUMERIC_L[v - 1], `version ${v}`);
});

test('module counts', () => {
  assert.equal(modulesPerSide(1), 21);
  assert.equal(modulesPerSide(25), 117);
  assert.equal(modulesPerSide(40), 177);
  assert.equal(modulesWithQuietZone(25), 125); // 125 x 3 px = 375 px
  assert.equal(modulesWithQuietZone(40), 185); // 185 x 2 px = 370 px
  assert.throws(() => modulesPerSide(0));
  assert.throws(() => numericCapacity(41));
  assert.throws(() => numericCapacity(2.5));
});
