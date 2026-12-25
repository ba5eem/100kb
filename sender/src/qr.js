// Turns the digit string of one frame into a QR module matrix: one numeric-mode segment, error-correction
// level L, and an exact version so that every frame of a transfer has the same size.
//
// The encoder is the core of the `qrcode` package (MIT). It picks the mask the QR standard asks for in a
// few milliseconds; pass `mask` to skip that search on a machine too slow to keep up with the frame rate.

import QRCode from 'qrcode/lib/core/qrcode.js';

/**
 * @param {string} digits   decimal digits only
 * @param {number} version  QR version 1..40
 * @param {number} [mask]   mask pattern 0..7; omitted = the best one by the standard's penalty rules
 * @returns {{size: number, modules: Uint8Array, mask: number}} size = modules per side;
 *          modules[row * size + col] is 1 for a dark module
 */
export function numericQR(digits, version, mask) {
  if (!/^[0-9]+$/.test(digits)) throw new RangeError('a frame is written in decimal digits only');
  const options = { version, errorCorrectionLevel: 'L' };
  if (mask !== undefined) options.maskPattern = mask;
  const symbol = QRCode.create([{ data: digits, mode: 'numeric' }], options);
  if (symbol.version !== version) throw new RangeError(`the digits do not fit QR version ${version}`);
  return { size: symbol.modules.size, modules: symbol.modules.data, mask: symbol.maskPattern };
}
