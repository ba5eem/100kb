import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import {
  bytesToDigits,
  digitsToBytes,
  digitsForBytes,
  bytesForDigits,
  TAIL_DIGITS,
  GROUP_DIGITS,
} from '../src/core/digits.js';

test('fixed examples', () => {
  assert.equal(bytesToDigits(new Uint8Array([0])), '000');
  assert.equal(bytesToDigits(new Uint8Array([255])), '255');
  assert.equal(bytesToDigits(new Uint8Array([1, 0])), '00256');
  assert.equal(bytesToDigits(new Uint8Array(7)), '0'.repeat(17));
  assert.equal(bytesToDigits(new Uint8Array(7).fill(255)), '72057594037927935');
  assert.equal(bytesToDigits(new Uint8Array([0, 0, 0, 0, 0, 0, 1, 2])), '00000000000000001002');
});

test('every tail length holds its largest value and is unambiguous', () => {
  for (let r = 1; r <= 6; r++) {
    const max = (1n << BigInt(8 * r)) - 1n;
    assert.ok(max.toString().length <= TAIL_DIGITS[r], `tail ${r} fits`);
    assert.ok(TAIL_DIGITS[r] < GROUP_DIGITS);
    // one digit fewer would not be enough
    assert.ok(max.toString().length > TAIL_DIGITS[r] - 1);
  }
  assert.equal(new Set(TAIL_DIGITS).size, TAIL_DIGITS.length);
  assert.equal(((1n << 56n) - 1n).toString().length, 17);
});

test('round trip for every length 1..200 and for random data', () => {
  for (let n = 1; n <= 200; n++) {
    for (const fill of [0x00, 0xff, null]) {
      const data = fill === null ? new Uint8Array(randomBytes(n)) : new Uint8Array(n).fill(fill);
      const digits = bytesToDigits(data);
      assert.equal(digits.length, digitsForBytes(n));
      assert.match(digits, /^[0-9]+$/);
      assert.deepEqual(digitsToBytes(digits), data, `length ${n}`);
    }
  }
});

// The codec itself avoids BigInt (old browsers); the test uses it as the independent reference.
function referenceDigits(bytes) {
  let out = '';
  for (let o = 0; o < bytes.length; o += 7) {
    const group = bytes.subarray(o, Math.min(bytes.length, o + 7));
    let value = 0n;
    for (const b of group) value = (value << 8n) | BigInt(b);
    out += value.toString().padStart(group.length === 7 ? 17 : TAIL_DIGITS[group.length], '0');
  }
  return out;
}

test('agrees with exact big-integer arithmetic, including values beyond 2^53', () => {
  const edges = [
    '00000000000000', '00000000000001', '000000ffffffff', '00000100000000', '001fffffffffff', '00200000000000',
    '00200000000001', '7fffffffffffff', '80000000000000', 'fffffffffffffe', 'ffffffffffffff', '2386f26fc10000',
    '2386f26fc0ffff', '016345785d8a0000'.slice(2), 'a7010000000000', 'a701ffffffffff',
  ];
  for (const hex of edges) {
    const bytes = Uint8Array.from(hex.match(/../g), (h) => parseInt(h, 16));
    const digits = bytesToDigits(bytes);
    assert.equal(digits, referenceDigits(bytes), hex);
    assert.deepEqual(digitsToBytes(digits), bytes, hex);
  }
  for (let trial = 0; trial < 20000; trial++) {
    const bytes = new Uint8Array(randomBytes(1 + (trial % 21)));
    const digits = bytesToDigits(bytes);
    assert.equal(digits, referenceDigits(bytes));
    assert.deepEqual(digitsToBytes(digits), bytes);
  }
  // every 17-digit string is either rejected or decodes to the bytes that encode back to it
  for (let trial = 0; trial < 20000; trial++) {
    let digits = '';
    for (const b of randomBytes(17)) digits += b % 10;
    const value = BigInt(digits);
    const bytes = digitsToBytes(digits);
    if (value >= 1n << 56n) assert.equal(bytes, null, digits);
    else assert.equal(bytesToDigits(bytes), digits);
  }
  assert.equal(bytesToDigits(Uint8Array.from([0xa7, 0x01, 0, 0, 0, 0, 0])), '47007420622307328');
});

test('bytesForDigits is the inverse bound of digitsForBytes', () => {
  for (let cap = 0; cap <= 8000; cap++) {
    const n = bytesForDigits(cap);
    assert.ok(digitsForBytes(n) <= cap);
    assert.ok(digitsForBytes(n + 1) > cap, `capacity ${cap}`);
  }
  assert.equal(bytesForDigits(3057), 1258); // QR version 25, level L
  assert.equal(bytesForDigits(7089), 2919); // QR version 40, level L
});

test('invalid digit strings are rejected, never thrown on', () => {
  assert.equal(digitsToBytes(''), null);
  assert.equal(digitsToBytes('12a'), null);
  assert.equal(digitsToBytes('1'), null); // 1 digit is not a valid tail
  assert.equal(digitsToBytes('12'), null);
  assert.equal(digitsToBytes('1234'), null);
  assert.equal(digitsToBytes('256'), null); // 256 does not fit one byte
  assert.equal(digitsToBytes('65536'), null);
  assert.equal(digitsToBytes('72057594037927936'), null); // 2^56
  assert.equal(digitsToBytes('99999999999999999'), null);
  assert.equal(digitsToBytes(undefined), null);
  assert.equal(digitsToBytes('１２３'), null); // full-width digits are not ASCII digits
  assert.equal(digitsToBytes('٣٣٣'), null); // nor are Arabic-Indic ones
  assert.equal(digitsToBytes('12 '), null);
  assert.equal(digitsToBytes('1e2'), null);
  assert.equal(digitsToBytes('-12'), null);
  assert.equal(digitsToBytes('0'.repeat(7089 + 17)), null); // longer than any QR code can hold
  assert.notEqual(digitsToBytes('0'.repeat(7089 - 17)), null);
  assert.deepEqual(digitsToBytes('72057594037927935'), new Uint8Array(7).fill(255));
});
