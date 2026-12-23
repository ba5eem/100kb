// What goes into the picture: the length of the envelope, the envelope (name, type, SHA-256, content), zeros up to the size
// of the class. The envelope is the one of the animated code, see "Envelope" in docs/PROTOCOL.md.

import { bytesEqual, readU32, sha256, toHex, utf8, writeU32 } from '../../sender/src/core/bytes.js';
import { buildEnvelope, EnvelopeError, ENVELOPE_FIXED_LENGTH, parseEnvelope } from '../../sender/src/core/envelope.js';
import { CLASSES, smallestClass } from './lux.js';

const LENGTH_FIELD = 4;
/** The largest picture holds this much, length field and envelope included. */
export const MAX_PAYLOAD = CLASSES[0].bytes;
/** Names and media types are cut to these lengths (bytes), so that 100 KiB always fit with both. */
const MAX_NAME = 100;
const MAX_MIME = 56;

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
  const needed = LENGTH_FIELD + blob.length;
  const chosen = smallestClass(needed);
  if (!chosen) return { fits: false, needed, compressed, sha256: digest };
  const payload = new Uint8Array(chosen.bytes);
  writeU32(payload, 0, blob.length);
  payload.set(blob, LENGTH_FIELD);
  return { fits: true, needed, compressed, sha256: digest, classIndex: chosen.index, payload };
}

/**
 * The content of a picture that has been read.
 * @param {Uint8Array} payload
 * @param {(deflated: Uint8Array, originalLength: number) => Uint8Array} inflateRaw  see parseEnvelope
 * @throws {EnvelopeError}
 */
export function unpackPayload(payload, inflateRaw) {
  const length = payload.length < LENGTH_FIELD ? 0 : readU32(payload, 0);
  if (length < ENVELOPE_FIXED_LENGTH || length > payload.length - LENGTH_FIELD) throw new EnvelopeError('malformed', 'the picture holds no envelope');
  return parseEnvelope(payload.subarray(LENGTH_FIELD, LENGTH_FIELD + length), inflateRaw);
}

export { bytesEqual, EnvelopeError, sha256, toHex };
