// Bytes <-> decimal digits.
//
// Every AGQR frame travels as ONE numeric-mode QR segment, so the receiving app only ever handles a
// plain string of ASCII digits (no binary-payload decoding quirks on any platform). QR numeric mode
// stores 10 bits per 3 digits, and this packing puts 56 bits into 17 digits (56.67 bits of QR space),
// which is 98.8% as dense as QR byte mode.
//
//   * every full group of 7 bytes  -> 17 digits  (big-endian value, left padded with '0')
//   * a final group of r = 1..6 bytes -> TAIL_DIGITS[r] digits (same rule)
//
// The tail lengths are all different and all shorter than 17, so the digit count alone tells the
// decoder how many bytes there are.
//
// A 7-byte group is a 56-bit number, more than a JavaScript double holds exactly (53 bits), so the
// arithmetic below is done in two halves that each stay exact. No BigInt: the sender page has to run
// in old browsers on locked-down machines.

export const GROUP_BYTES = 7;
export const GROUP_DIGITS = 17;
export const TAIL_DIGITS = [0, 3, 5, 8, 10, 13, 15]; // digits used by a tail of r bytes
/** The longest numeric string one QR code can hold (version 40, level L). */
export const MAX_DIGITS = 7089;

const TAIL_BYTES_BY_DIGITS = new Map(TAIL_DIGITS.map((d, r) => [d, r]));
const ZEROS = '0000000000000000';
const TWO_32 = 4294967296;
const TWO_24 = 16777216;

function pad(value, width) {
  const text = String(value);
  return text.length >= width ? text : ZEROS.slice(0, width - text.length) + text;
}

/** Number of digits that encode `byteLength` bytes. */
export function digitsForBytes(byteLength) {
  return Math.floor(byteLength / GROUP_BYTES) * GROUP_DIGITS + TAIL_DIGITS[byteLength % GROUP_BYTES];
}

/** Largest byte length whose encoding fits in `digitCapacity` digits. */
export function bytesForDigits(digitCapacity) {
  const groups = Math.floor(digitCapacity / GROUP_DIGITS);
  const spare = digitCapacity - groups * GROUP_DIGITS;
  let tail = 0;
  for (let r = 1; r < TAIL_DIGITS.length; r++) if (TAIL_DIGITS[r] <= spare) tail = r;
  return groups * GROUP_BYTES + tail;
}

export function bytesToDigits(bytes) {
  const parts = [];
  const full = Math.floor(bytes.length / GROUP_BYTES);
  for (let g = 0; g < full; g++) {
    const o = g * GROUP_BYTES;
    // value = hi * 2^32 + lo, and 2^32 = 42 * 10^8 + 94967296
    const hi = bytes[o] * 65536 + bytes[o + 1] * 256 + bytes[o + 2];
    const lo = bytes[o + 3] * TWO_24 + bytes[o + 4] * 65536 + bytes[o + 5] * 256 + bytes[o + 6];
    const x = hi * 94967296 + lo; // < 2^51
    const low8 = x % 100000000;
    const high9 = hi * 42 + (x - low8) / 100000000;
    parts.push(pad(high9, 9), pad(low8, 8));
  }
  const tail = bytes.length - full * GROUP_BYTES;
  if (tail > 0) {
    let value = 0; // at most 6 bytes: < 2^48, exact
    for (let i = full * GROUP_BYTES; i < bytes.length; i++) value = value * 256 + bytes[i];
    parts.push(pad(value, TAIL_DIGITS[tail]));
  }
  return parts.join('');
}

/** Decimal value of digits[start, end), or -1 if a character is not 0-9. At most 15 digits. */
function parseRun(digits, start, end) {
  let value = 0;
  for (let i = start; i < end; i++) {
    const c = digits.charCodeAt(i) - 48;
    if (c < 0 || c > 9) return -1;
    value = value * 10 + c;
  }
  return value;
}

/** Returns a Uint8Array, or null when the string is not a valid encoding. Never throws. */
export function digitsToBytes(digits) {
  if (typeof digits !== 'string' || digits.length === 0 || digits.length > MAX_DIGITS) return null;
  const full = Math.floor(digits.length / GROUP_DIGITS);
  const tailDigits = digits.length - full * GROUP_DIGITS;
  const tail = TAIL_BYTES_BY_DIGITS.get(tailDigits);
  if (tail === undefined) return null;
  const out = new Uint8Array(full * GROUP_BYTES + tail);
  for (let g = 0; g < full; g++) {
    const at = g * GROUP_DIGITS;
    const high9 = parseRun(digits, at, at + 9);
    const low8 = parseRun(digits, at + 9, at + 17);
    if (high9 < 0 || low8 < 0) return null;
    // value = high9 * 10^8 + low8, rebuilt as hi * 2^32 + lo with every intermediate below 2^53
    const a = Math.floor(high9 / 32768) * 100000000; // the part of high9 * 10^8 that is still to be scaled by 2^15
    const aHigh = Math.floor(a / 131072);
    const t = (a - aHigh * 131072) * 32768 + (high9 % 32768) * 100000000 + low8;
    const carry = Math.floor(t / TWO_32);
    const hi = aHigh + carry;
    const lo = t - carry * TWO_32;
    if (hi >= TWO_24) return null; // 2^56 or more: not produced by bytesToDigits
    const o = g * GROUP_BYTES;
    out[o] = hi >>> 16;
    out[o + 1] = (hi >>> 8) & 255;
    out[o + 2] = hi & 255;
    out[o + 3] = Math.floor(lo / TWO_24);
    out[o + 4] = (lo >>> 16) & 255;
    out[o + 5] = (lo >>> 8) & 255;
    out[o + 6] = lo & 255;
  }
  if (tail > 0) {
    let value = parseRun(digits, full * GROUP_DIGITS, digits.length);
    if (value < 0 || value >= Math.pow(256, tail)) return null;
    const o = full * GROUP_BYTES;
    for (let i = tail - 1; i >= 0; i--) {
      out[o + i] = value % 256;
      value = Math.floor(value / 256);
    }
  }
  return out;
}
