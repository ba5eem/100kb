// The envelope wraps the user's content with what the receiver needs to rebuild a file and to prove it
// arrived intact. The envelope bytes ("the blob") are what the fountain code transfers.
//
//   offset  size  field
//   0       1     envelope version   1
//   1       1     flags              bit 0: content is raw DEFLATE (RFC 1951); other bits MUST be 0
//   2       4     original length    of the content before compression, big-endian, at most 64 MiB
//   6       32    SHA-256            of the ORIGINAL content
//   38      1     n                  file-name length in bytes (0..255)
//   39      n     file name          UTF-8, no path
//   39+n    1     m                  media-type length in bytes (0..255)
//   40+n    m     media type         printable ASCII, e.g. "text/plain"; a hint only
//   40+n+m  ...   content            to the end of the blob (compressed if flag bit 0 is set)

import { sha256, readU32, writeU32, bytesEqual, utf8, toHex } from './bytes.js';

export const ENVELOPE_VERSION = 1;
export const FLAG_DEFLATE = 0x01;
export const ENVELOPE_FIXED_LENGTH = 40; // bytes of envelope with an empty name and media type
/** Protocol limit on the original (decompressed) content: 64 MiB. */
export const MAX_CONTENT_LENGTH = 64 * 1024 * 1024;
/** Longest file name the receiver keeps, in Unicode scalar values. */
export const MAX_NAME_SCALARS = 100;

/** Cuts a string so its UTF-8 form is at most maxBytes long, without splitting a character. */
function truncate(text, maxBytes) {
  const scalars = Array.from(text);
  while (utf8(scalars.join('')).length > maxBytes) scalars.pop();
  return scalars.join('');
}

/** Where the extension of a name starts, or the name's length: at most 16 characters, and never the whole name. */
function extensionStart(scalars) {
  const dot = scalars.lastIndexOf('.');
  return dot > 0 && scalars.length - dot <= 16 ? dot : scalars.length;
}

/** Shortens a name before its extension, which is how the receiver knows what the file is. */
function truncateName(name, maxBytes) {
  const scalars = Array.from(name);
  const dot = extensionStart(scalars);
  const extension = scalars.slice(dot).join('');
  return truncate(scalars.slice(0, dot).join(''), maxBytes - utf8(extension).length) + extension;
}

/**
 * @param {object} p
 * @param {Uint8Array} p.content        original content
 * @param {string}     [p.name]         file name
 * @param {string}     [p.mime]         media type
 * @param {Uint8Array} [p.deflated]     raw-DEFLATE form of the content; used only if it is shorter than the content
 * @returns {{blob: Uint8Array, compressed: boolean, sha256: Uint8Array}}
 */
export function buildEnvelope({ content, name = '', mime = '', deflated = null }) {
  if (!(content instanceof Uint8Array)) throw new TypeError('content must be a Uint8Array');
  if (content.length > MAX_CONTENT_LENGTH) throw new RangeError('content is larger than 64 MiB');
  const normalized = typeof name.normalize === 'function' ? name.normalize('NFC') : name;
  const nameBytes = utf8(truncateName(normalized.replace(/[\\/\u0000-\u001f\u007f]/g, '_'), 255));
  const mimeBytes = utf8(truncate(mime.replace(/[^\u0020-\u007e]/g, ''), 255));
  const compressed = deflated instanceof Uint8Array && deflated.length < content.length;
  const body = compressed ? deflated : content;
  const digest = sha256(content);

  const blob = new Uint8Array(ENVELOPE_FIXED_LENGTH + nameBytes.length + mimeBytes.length + body.length);
  let o = 0;
  blob[o++] = ENVELOPE_VERSION;
  blob[o++] = compressed ? FLAG_DEFLATE : 0;
  writeU32(blob, o, content.length);
  o += 4;
  blob.set(digest, o);
  o += 32;
  blob[o++] = nameBytes.length;
  blob.set(nameBytes, o);
  o += nameBytes.length;
  blob[o++] = mimeBytes.length;
  blob.set(mimeBytes, o);
  o += mimeBytes.length;
  blob.set(body, o);
  return { blob, compressed, sha256: digest };
}

// Characters a received file name must not keep: C0 and C1 controls, ':', line and paragraph separators,
// and the invisible formatting characters that can reorder or hide text (bidirectional controls, zero-width
// space, word joiner, byte-order mark, interlinear annotation, tag characters). ZERO WIDTH JOINER and
// NON-JOINER stay: Persian, Indic scripts and emoji sequences need them.
const UNSAFE_NAME_CHARACTERS =
  /[\u0000-\u001f\u007f-\u009f:\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]|\udb40[\udc00-\udc7f]/g;

/** Shows nothing: white space, characters meant to be ignored, and the empty Braille pattern. */
const BLANK_NAME = /^[\p{White_Space}\p{Default_Ignorable_Code_Point}\u2800]*$/u;

function trimDotsAndSpaces(text) {
  return text.replace(/^[ .]+/, '').replace(/[ .]+$/, '');
}

/**
 * Turns the untrusted file name of an envelope into a name that is safe to show and to use for a file in
 * a directory the receiver controls. Returns null when nothing usable is left (the receiver then uses
 * a default name). The Swift receiver implements exactly the same rule.
 */
export function sanitizeFileName(name) {
  if (typeof name !== 'string') return null;
  const leaf = name.slice(Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\')) + 1);
  const cleaned = trimDotsAndSpaces(leaf.replace(UNSAFE_NAME_CHARACTERS, ''));
  const scalars = Array.from(cleaned);
  let kept = cleaned;
  if (scalars.length > MAX_NAME_SCALARS) {
    // too long: keep the start and a short extension
    const extension = scalars.slice(extensionStart(scalars));
    kept = trimDotsAndSpaces(scalars.slice(0, MAX_NAME_SCALARS - extension.length).concat(extension).join(''));
  }
  return BLANK_NAME.test(kept) ? null : kept;
}

/** Why a blob could not be turned into a file. `code` matches the Swift TransferError cases. */
export class EnvelopeError extends Error {
  /** @param {'malformed'|'version'|'too-large'|'decompression'|'length'|'checksum'} code */
  constructor(code, message) {
    super(message);
    this.name = 'EnvelopeError';
    this.code = code;
  }
}

function decodeUtf8Strict(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

/**
 * @param {Uint8Array} blob
 * @param {(deflated: Uint8Array, originalLength: number) => Uint8Array} inflateRaw  raw-DEFLATE decoder;
 *        must fail or return more than originalLength bytes rather than allocate without bound
 * @returns {{name: string, safeName: string, mime: string, content: Uint8Array, sha256: Uint8Array, compressed: boolean}}
 * @throws {Error} when the envelope is malformed or the content does not match its SHA-256
 */
export function parseEnvelope(blob, inflateRaw) {
  if (blob.length < ENVELOPE_FIXED_LENGTH) throw new EnvelopeError('malformed', 'envelope too short');
  if (blob[0] !== ENVELOPE_VERSION) throw new EnvelopeError('version', `unsupported envelope version ${blob[0]}`);
  const flags = blob[1];
  if ((flags & ~FLAG_DEFLATE) !== 0) throw new EnvelopeError('malformed', 'unsupported envelope flags');
  const originalLength = readU32(blob, 2);
  if (originalLength > MAX_CONTENT_LENGTH) throw new EnvelopeError('too-large', 'content is larger than 64 MiB');
  const digest = blob.slice(6, 38);
  let o = 38;
  const nameLength = blob[o++];
  if (o + nameLength + 1 > blob.length) throw new EnvelopeError('malformed', 'envelope name runs past the end');
  const name = decodeUtf8Strict(blob.subarray(o, o + nameLength)) ?? '';
  o += nameLength;
  const mimeLength = blob[o++];
  if (o + mimeLength > blob.length) throw new EnvelopeError('malformed', 'envelope media type runs past the end');
  const mimeBytes = blob.subarray(o, o + mimeLength);
  const mime = mimeBytes.every((c) => c >= 0x20 && c <= 0x7e) ? String.fromCharCode(...mimeBytes) : '';
  o += mimeLength;
  const body = blob.subarray(o);

  const compressed = (flags & FLAG_DEFLATE) !== 0;
  let content;
  if (compressed) {
    // a compressed body is only legal when it is shorter than what it expands to
    if (body.length >= originalLength) throw new EnvelopeError('malformed', 'compressed content is not shorter than the original');
    if (typeof inflateRaw !== 'function') throw new EnvelopeError('decompression', 'content is compressed and no inflater was given');
    try {
      content = inflateRaw(body, originalLength);
    } catch (err) {
      throw new EnvelopeError('decompression', `content could not be decompressed: ${err instanceof Error ? err.message : err}`);
    }
  } else {
    content = body.slice();
  }
  if (content.length !== originalLength) throw new EnvelopeError('length', 'content length does not match the envelope');
  if (!bytesEqual(sha256(content), digest)) throw new EnvelopeError('checksum', 'SHA-256 mismatch: the transfer is corrupt');
  const safeName = sanitizeFileName(name) ?? `agqr-${toHex(digest.subarray(0, 4))}.bin`;
  return { name, safeName, mime, content, sha256: digest, compressed };
}
