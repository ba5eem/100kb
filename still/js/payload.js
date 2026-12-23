// What goes into the picture: a header, the envelope (name, type, SHA-256, content), zeros up to the size of the class. The envelope is
// the one of the animated code, see "Envelope" in docs/PROTOCOL.md. A mask lies over all but the header, a different one for each content:
// the reader adds up photos, and notices by the data alone that the picture has changed. Without it, two versions of a file would look
// much the same.

import { bytesEqual, readU32, sha256, toHex, utf8, writeU32 } from '../../sender/src/core/bytes.js';
import { buildEnvelope, EnvelopeError, ENVELOPE_FIXED_LENGTH, parseEnvelope } from '../../sender/src/core/envelope.js';
import { CLASSES, randomNumbers, smallestClass } from './lux.js';

/** Four bytes, big-endian: the number of the mask, then the length of the envelope in the lower 17 bits. */
const HEADER = 4;
const LENGTH_BITS = 17;
const MASK_SEED = 0x5ea1ed00;
/** The largest picture holds this much, header and envelope included. */
export const MAX_PAYLOAD = CLASSES[0].bytes;
/** Names and media types are cut to these lengths (bytes), so that 100 KiB always fit with both. */
const MAX_NAME = 100;
const MAX_MIME = 56;

/** Lays mask number `mask` over `bytes`, or takes it off again. */
function applyMask(bytes, mask) {
  const next = randomNumbers(MASK_SEED + mask);
  for (let i = 0; i < bytes.length; i++) bytes[i] ^= next() >>> 24;
}

/** Cuts a name to `limit` UTF-8 bytes; the ending (".pdf") stays, because it says what the file is. */
function shorten(name, limit) {
  const characters = Array.from(name.normalize('NFC'));
  const dot = characters.lastIndexOf('.');
  const ending = dot > 0 && characters.length - dot <= 16 ? characters.splice(dot).join('') : '';
  while (characters.length && utf8(characters.join('') + ending).length > limit) characters.pop();
  return characters.join('') + ending;
}

/**
 * Packs content for the smallest picture that holds it.
 * @param {{content: Uint8Array, name?: string, mime?: string, deflated?: Uint8Array | null}} item
 *        `deflated` is the raw-DEFLATE form of the content; it is used if it is shorter
 * @returns {{fits: boolean, needed: number, compressed: boolean, sha256: Uint8Array, classIndex?: number, payload?: Uint8Array}}
 *          `needed` is what the item takes in bytes, `payload` has exactly the size of the class
 */
export function packPayload({ content, name = '', mime = '', deflated = null }) {
  const { blob, compressed, sha256: digest } = buildEnvelope({
    content, deflated, name: shorten(name, MAX_NAME), mime: utf8(mime).length > MAX_MIME ? '' : mime,
  });
  const needed = HEADER + blob.length;
  const chosen = smallestClass(needed);
  if (!chosen) return { fits: false, needed, compressed, sha256: digest };
  const payload = new Uint8Array(chosen.bytes);
  const mask = readU32(sha256(blob), 0) >>> LENGTH_BITS;
  writeU32(payload, 0, ((mask << LENGTH_BITS) | blob.length) >>> 0);
  payload.set(blob, HEADER);
  applyMask(payload.subarray(HEADER), mask);
  return { fits: true, needed, compressed, sha256: digest, classIndex: chosen.index, payload };
}

/**
 * The content of a picture that has been read.
 * @param {Uint8Array} payload
 * @param {(deflated: Uint8Array, originalLength: number) => Uint8Array} inflateRaw  see parseEnvelope
 * @throws {EnvelopeError}
 */
export function unpackPayload(payload, inflateRaw) {
  const header = payload.length < HEADER ? 0 : readU32(payload, 0);
  const length = header & ((1 << LENGTH_BITS) - 1);
  if (length < ENVELOPE_FIXED_LENGTH || length > payload.length - HEADER) throw new EnvelopeError('malformed', 'the picture holds no envelope');
  const blob = payload.slice(HEADER, HEADER + length);
  applyMask(blob, header >>> LENGTH_BITS);
  return parseEnvelope(blob, inflateRaw);
}

export { bytesEqual, EnvelopeError, sha256, toHex };
