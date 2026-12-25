// One AGQR frame = one QR code.
//
//   offset  size  field
//   0       1     magic            0xA7
//   1       1     version          0x01
//   2       4     session id       first 4 bytes of SHA-256(blob)
//   6       4     blob length L    total bytes being transferred (envelope included), 40 .. 16 MiB
//   10      4     sequence number  seq, selects which blocks are XORed into the payload
//   14      B     payload          B = frame length - 18
//   14+B    4     CRC-32           of bytes [0, 14+B)
//
// All integers are big-endian. The receiver learns B from the frame length and K = ceil(L / B).

import { crc32, readU32, writeU32 } from './bytes.js';
import { bytesToDigits, digitsToBytes } from './digits.js';
import { MAX_BLOCKS, blockCountFor } from './fountain.js';

export const MAGIC = 0xa7;
export const FRAME_VERSION = 0x01;
export const HEADER_LENGTH = 14;
export const TRAILER_LENGTH = 4;
export const FRAME_OVERHEAD = HEADER_LENGTH + TRAILER_LENGTH;
/** The blob is always an envelope, and an envelope is at least 40 bytes. */
export const MIN_BLOB_LENGTH = 40;
/** Protocol limit on the blob: 16 MiB. */
export const MAX_BLOB_LENGTH = 16 * 1024 * 1024;

export function buildFrame({ sessionId, blobLength, seq, payload }) {
  const frame = new Uint8Array(FRAME_OVERHEAD + payload.length);
  frame[0] = MAGIC;
  frame[1] = FRAME_VERSION;
  writeU32(frame, 2, sessionId);
  writeU32(frame, 6, blobLength);
  writeU32(frame, 10, seq);
  frame.set(payload, HEADER_LENGTH);
  writeU32(frame, HEADER_LENGTH + payload.length, crc32(frame, 0, HEADER_LENGTH + payload.length));
  return frame;
}

/**
 * Classifies raw frame bytes. Never throws.
 * @returns {{kind: 'frame', frame: object} | {kind: 'unsupported', version: number} | {kind: 'invalid'}}
 *   'unsupported' = intact AGQR frame (magic and CRC are right) of a protocol version this code does not speak.
 */
export function inspectFrame(frame) {
  const invalid = { kind: 'invalid' };
  if (!(frame instanceof Uint8Array) || frame.length < FRAME_OVERHEAD + 1) return invalid;
  if (frame[0] !== MAGIC) return invalid;
  const bodyEnd = frame.length - TRAILER_LENGTH;
  if (readU32(frame, bodyEnd) !== crc32(frame, 0, bodyEnd)) return invalid;
  if (frame[1] !== FRAME_VERSION) return { kind: 'unsupported', version: frame[1] };
  const blobLength = readU32(frame, 6);
  if (blobLength < MIN_BLOB_LENGTH || blobLength > MAX_BLOB_LENGTH) return invalid;
  const blockSize = bodyEnd - HEADER_LENGTH;
  const blockCount = blockCountFor(blobLength, blockSize);
  if (blockCount > MAX_BLOCKS) return invalid;
  return {
    kind: 'frame',
    frame: {
      sessionId: readU32(frame, 2),
      blobLength,
      seq: readU32(frame, 10),
      blockSize,
      blockCount,
      payload: frame.subarray(HEADER_LENGTH, bodyEnd),
    },
  };
}

/** Returns the parsed frame, or null when the bytes are not a valid AGQR v1 frame. Never throws. */
export function parseFrame(frame) {
  const result = inspectFrame(frame);
  return result.kind === 'frame' ? result.frame : null;
}

export function frameToDigits(frame) {
  return bytesToDigits(frame);
}

/** Like inspectFrame, for the text of a scanned QR code. */
export function inspectFrameDigits(digits) {
  const bytes = digitsToBytes(digits);
  return bytes === null ? { kind: 'invalid' } : inspectFrame(bytes);
}

/** Digit string (the text of a scanned QR code) -> parsed frame, or null if it is not one of ours. */
export function parseFrameDigits(digits) {
  const result = inspectFrameDigits(digits);
  return result.kind === 'frame' ? result.frame : null;
}
