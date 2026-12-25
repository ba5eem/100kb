import test from 'node:test';
import assert from 'node:assert/strict';
import qrcodeGenerator from 'qrcode-generator';
import { numericQR } from '../src/qr.js';
import { numericCapacity, modulesPerSide } from '../src/core/qrcap.js';

function digits(n, seed = 1) {
  let x = seed >>> 0;
  let s = '';
  for (let i = 0; i < n; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    s += (x >>> 24) % 10;
  }
  return s;
}

/** The same symbol from a second, unrelated encoder (it chooses its own mask). */
function secondOpinion(text, version) {
  const qr = qrcodeGenerator(version, 'L');
  qr.addData(text, 'Numeric');
  qr.make();
  const size = qr.getModuleCount();
  const modules = new Uint8Array(size * size);
  for (let row = 0; row < size; row++) for (let col = 0; col < size; col++) modules[row * size + col] = qr.isDark(row, col) ? 1 : 0;
  return { size, modules };
}

/** Reads the mask number out of a symbol's format information (bits 12..10 after removing the fixed XOR mask). */
function maskOf({ size, modules }) {
  // the copy beside the top-left finder: bits 14..9 run down column 8 from the bottom-left copy; use the top-left one
  const at = (row, col) => modules[row * size + col];
  const bits = [at(8, 0), at(8, 1), at(8, 2), at(8, 3), at(8, 4)]; // format bits 14..10, most significant first
  let value = 0;
  for (const bit of bits) value = (value << 1) | bit;
  value ^= 0b10101; // top five bits of the format mask 101010000010010
  assert.equal(value >> 3, 0b01, 'error-correction level L');
  return value & 7;
}

test('the capacity table agrees with the QR encoder for all 40 versions', () => {
  for (let v = 1; v <= 40; v++) {
    const cap = numericCapacity(v);
    const qr = numericQR(digits(cap, v), v);
    assert.equal(qr.size, modulesPerSide(v), `version ${v} size`);
    assert.equal(qr.modules.length, qr.size * qr.size);
    assert.throws(() => numericQR(digits(cap + 1, v), v), `version ${v} must overflow at capacity + 1`);
  }
});

test('modules are a square 0/1 matrix with finder patterns in three corners', () => {
  const { size, modules } = numericQR(digits(3056), 25);
  assert.equal(size, 117);
  assert.equal(modules.length, 117 * 117);
  assert.ok(modules.every((m) => m === 0 || m === 1));
  const at = (r, c) => modules[r * size + c];
  for (const [r0, c0] of [[0, 0], [0, size - 7], [size - 7, 0]]) {
    for (let i = 0; i < 7; i++) {
      assert.equal(at(r0, c0 + i), 1);
      assert.equal(at(r0 + 6, c0 + i), 1);
      assert.equal(at(r0 + i, c0), 1);
      assert.equal(at(r0 + i, c0 + 6), 1);
    }
    assert.equal(at(r0 + 1, c0 + 1), 0);
    assert.equal(at(r0 + 3, c0 + 3), 1);
  }
});

test('a second encoder draws the same symbol, module for module, at every version', () => {
  for (let v = 1; v <= 40; v++) {
    for (const length of [numericCapacity(v), Math.max(1, numericCapacity(v) - 1), Math.max(1, numericCapacity(v) - 2), Math.ceil(numericCapacity(v) / 2), 1]) {
      const text = digits(length, v * 131 + length);
      const other = secondOpinion(text, v);
      const mask = maskOf(other);
      const mine = numericQR(text, v, mask);
      assert.equal(mine.mask, mask);
      assert.equal(mine.size, other.size);
      assert.deepEqual(mine.modules, other.modules, `version ${v}, ${length} digits, mask ${mask}`);
    }
  }
});

test('leading zeros and all-zero digits survive (a frame can start with any digit group)', () => {
  for (const text of ['0'.repeat(3057), '000' + digits(3054, 9), '4700' + '0'.repeat(3053), '9'.repeat(3057)]) {
    const other = secondOpinion(text, 25);
    assert.deepEqual(numericQR(text, 25, maskOf(other)).modules, other.modules);
  }
});

test('every mask can be forced and the automatic choice is one of them', () => {
  const text = digits(3057, 5);
  const auto = numericQR(text, 25);
  assert.ok(auto.mask >= 0 && auto.mask <= 7);
  const seen = new Set();
  for (let mask = 0; mask < 8; mask++) {
    const forced = numericQR(text, 25, mask);
    assert.equal(forced.mask, mask);
    assert.equal(maskOf(forced), mask);
    seen.add(forced.modules.join(''));
    if (mask === auto.mask) assert.deepEqual(forced.modules, auto.modules);
  }
  assert.equal(seen.size, 8);
});

test('anything but digits is refused', () => {
  for (const bad of ['', '12a', ' 12', '１２３', '-1', '1.5']) assert.throws(() => numericQR(bad, 10), RangeError, JSON.stringify(bad));
});
