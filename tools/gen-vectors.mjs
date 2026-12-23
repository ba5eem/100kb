// Generates testvectors/agqr-v1.json from the JavaScript reference implementation.
// The Swift test suite (ios/AGQRKit) must reproduce every value in it bit for bit.
//
//   node tools/gen-vectors.mjs            write the file
//   node tools/gen-vectors.mjs --check    exit 1 if the file on disk differs from what would be written

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { inflateRawStrict as inflateRaw } from './node-inflate.mjs';
import {
  crc32,
  sha256,
  toHex,
  fromHex,
  utf8,
  writeU32,
  bytesToDigits,
  mix32,
  coefficientWords,
  frameGeometry,
  buildFrame,
  inspectFrameDigits,
  buildEnvelope,
  parseEnvelope,
  sanitizeFileName,
  Transmission,
  Receiver,
  SWITCH_AFTER_FOREIGN_FRAMES,
  SEEN_LIMIT,
  MAX_BLOCKS,
  MIN_BLOB_LENGTH,
  MAX_BLOB_LENGTH,
  MAX_CONTENT_LENGTH,
  MAX_DIGITS,
  MAX_NAME_SCALARS,
} from '../sender/src/core/index.js';

const require = createRequire(import.meta.url);
const QRBitBuffer = require('qrcode/lib/core/bit-buffer.js');
const QRNumericData = require('qrcode/lib/core/numeric-data.js');
const QRMode = require('qrcode/lib/core/mode.js');
const QRUtils = require('qrcode/lib/core/utils.js');
const QRErrorCorrectionCode = require('qrcode/lib/core/error-correction-code.js');
const QRErrorCorrectionLevel = require('qrcode/lib/core/error-correction-level.js');

const OUTPUT = resolve(dirname(fileURLToPath(import.meta.url)), '../testvectors/agqr-v1.json');

/** Deterministic filler shared with the Swift tests: a 32-bit LCG, one output byte per step. */
export function lcgBytes(seed, length) {
  const out = new Uint8Array(length);
  let x = seed >>> 0;
  for (let i = 0; i < length; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    out[i] = x >>> 24;
  }
  return out;
}

function deflateRaw(bytes, options = {}) {
  return new Uint8Array(zlib.deflateRawSync(bytes, options));
}

function primitives() {
  const samples = [
    new Uint8Array(0),
    utf8('a'),
    utf8('abc'),
    utf8('123456789'),
    utf8('The quick brown fox jumps over the lazy dog'),
    lcgBytes(1, 55),
    lcgBytes(2, 56),
    lcgBytes(3, 64),
    lcgBytes(4, 1000),
  ];
  const digitSamples = [];
  for (let n = 1; n <= 30; n++) digitSamples.push(lcgBytes(100 + n, n));
  for (const n of [7, 14, 70]) digitSamples.push(new Uint8Array(n).fill(0), new Uint8Array(n).fill(255));
  for (let r = 1; r <= 6; r++) digitSamples.push(new Uint8Array(r).fill(255), new Uint8Array(r));
  digitSamples.push(lcgBytes(5, 1258), lcgBytes(6, 2919));

  const coefficientCases = [];
  for (const blockCount of [1, 2, 3, 5, 31, 32, 33, 63, 64, 65, 83, 200, 1000, MAX_BLOCKS]) {
    for (const seq of [blockCount, blockCount + 1, blockCount + 2, 1000003, 0x7fffffff, 0x80000000, 0xfffffffe, 0xffffffff]) {
      const words = Array.from(coefficientWords(seq >>> 0, blockCount));
      // long vectors are stored as a CRC of their big-endian word bytes to keep the file small
      if (words.length <= 8) {
        coefficientCases.push({ seq: seq >>> 0, blockCount, words });
      } else {
        const raw = new Uint8Array(words.length * 4);
        words.forEach((w, i) => new DataView(raw.buffer).setUint32(i * 4, w));
        coefficientCases.push({ seq: seq >>> 0, blockCount, wordCount: words.length, firstWords: words.slice(0, 4), wordsCrc32: crc32(raw) });
      }
    }
  }

  return {
    crc32: samples.map((s) => ({ hex: toHex(s), crc32: crc32(s) })),
    sha256: samples.map((s) => ({ hex: toHex(s), sha256: toHex(sha256(s)) })),
    digits: digitSamples.map((s) => ({ hex: toHex(s), digits: bytesToDigits(s) })),
    invalidDigits: [
      '', '1', '12', '1234', '123456', '1234567', '123456789', '12345678901', '123456789012', '12345678901234',
      '1234567890123456', '256', '65536', '16777216', '4294967296', '1099511627776', '281474976710656',
      '72057594037927936', '99999999999999999', '12a', ' 123', '123 ', '-12', '+12', '1.5', '１２３', '12\n',
      '٣٣٣', '1e2', '0x1', 'https://example.com/', '0'.repeat(MAX_DIGITS + 17), '0'.repeat(MAX_DIGITS + 1),
    ],
    mix32: [0, 1, 2, 0x7fffffff, 0x80000000, 0xffffffff, 0x9e3779b9, 0xa7c15eed, 0xdeadbeef, 123456789].map((x) => ({
      x,
      y: mix32(x),
    })),
    coefficients: coefficientCases,
    geometry: Array.from({ length: 40 }, (_, i) => frameGeometry(i + 1)),
    names: nameCases(),
    limits: {
      maxBlocks: MAX_BLOCKS,
      minBlobLength: MIN_BLOB_LENGTH,
      maxBlobLength: MAX_BLOB_LENGTH,
      maxContentLength: MAX_CONTENT_LENGTH,
      maxDigits: MAX_DIGITS,
      maxNameScalars: MAX_NAME_SCALARS,
      switchAfterForeignFrames: SWITCH_AFTER_FOREIGN_FRAMES,
      seenLimit: SEEN_LIMIT,
    },
  };
}

/** Untrusted file names and what the receiver must turn them into (null = use the default name). */
function nameCases() {
  const names = [
    'report.pdf', '', '.', '..', '....', '/', 'dir/', '   ', ' . . ', '../../etc/passwd', 'a/b/c.txt',
    'C:\\Users\\x\\evil.exe', 'mixed/sep\\leaf.bin', '.hidden', '  padded.txt  ', 'trailing.dot.', '.. two dots ..',
    'a:b', 'COM1:', 'nul\u0000tab\tnew\nline.txt', 'del\u007f.txt', 'c1\u0085\u009f.txt', 'photo\u202egpj.exe',
    'embed\u202a\u202b\u202c\u202d.txt', 'iso\u2066late\u2067\u2068\u2069.txt', 'marks\u200e\u200f\u061c.txt',
    'zero\u200bwidth\ufeff.txt', 'joiner\u2060\u2061\u2064\u206f.txt', 'line\u2028sep\u2029.txt',
    'anno\ufff9\ufffa\ufffb.txt', 'tag\u{e0001}\u{e0041}\u{e007f}.txt', 'ключ – 鍵 🔑.key',
    'family 👨\u200d👩\u200d👧.png', 'می\u200cخواهم.txt', 'cafe\u0301.txt', 'nbsp\u00a0kept.txt', 'tilde~and-dash_.x',
    'a'.repeat(255) + '.jpeg', 'a'.repeat(300), 'x'.repeat(100), 'x'.repeat(101), 'y'.repeat(95) + '.jpeg',
    'y'.repeat(96) + '.jpeg', 'b'.repeat(99) + '. tail that is far too long to count as an extension',
    '🔑'.repeat(120) + '.key', 'c'.repeat(84) + '.' + 'e'.repeat(15), 'c'.repeat(90) + '.' + 'e'.repeat(15),
    'c'.repeat(90) + '.' + 'e'.repeat(16), 'd'.repeat(110) + '.', '.' + 'f'.repeat(120), 'g'.repeat(99) + ' .h',
    '\u200d', '\u200c', '\u3164', '\u00ad', '\u2800', '\u00a0', '\u3000', '\u180e', '\u034f', '\ufe0f',
    '\u00a0\u200d \u3164', '\u200d.pdf', '\u200d'.repeat(120) + 'a', '\u00a0a',
  ];
  return names.map((name) => {
    const safe = sanitizeFileName(name);
    return { nameHex: toHex(utf8(name)), safeHex: safe === null ? null : toHex(utf8(safe)) };
  });
}

/** Frames a receiver must classify the same way everywhere: valid, unknown version, or noise. */
function frameInspectionCases() {
  const blob = buildEnvelope({ content: lcgBytes(21, 200), name: 'f.bin', mime: 'application/octet-stream' }).blob;
  const tx = new Transmission(blob, 5);
  const good = tx.frameBytes(1);
  const reseal = (bytes) => {
    writeU32(bytes, bytes.length - 4, crc32(bytes, 0, bytes.length - 4));
    return bytes;
  };
  const patched = (index, value, seal = true) => {
    const copy = good.slice();
    copy[index] = value;
    return bytesToDigits(seal ? reseal(copy) : copy);
  };
  const header = (blobLength, payloadLength) =>
    bytesToDigits(buildFrame({ sessionId: 0x01020304, blobLength, seq: 7, payload: lcgBytes(22, payloadLength) }));
  const goodDigits = bytesToDigits(good);
  const cases = [
    ['a good frame', goodDigits],
    ['payload bit flipped, CRC not updated', patched(20, good[20] ^ 0x10, false)],
    ['wrong magic, CRC right', patched(0, 0xa6)],
    ['protocol version 2, CRC right', patched(1, 0x02)],
    ['protocol version 0, CRC right', patched(1, 0x00)],
    ['protocol version 255, CRC right', patched(1, 0xff)],
    ['protocol version 2, CRC wrong', patched(1, 0x02, false)],
    ['one digit changed', goodDigits.slice(0, 40) + ((Number(goodDigits[40]) + 1) % 10) + goodDigits.slice(41)],
    ['last 17 digits missing', goodDigits.slice(0, -17)],
    ['one digit missing', goodDigits.slice(0, -1)],
    ['blob length 0', header(0, 8)],
    ['blob length 39: shorter than any envelope', header(MIN_BLOB_LENGTH - 1, 8)],
    ['blob length 40: the smallest envelope', header(MIN_BLOB_LENGTH, 8)],
    ['frame with no payload (18 bytes)', header(100, 0)],
    ['one byte of payload, K = 4096', header(MAX_BLOCKS, 1)],
    ['one byte of payload, K = 4097', header(MAX_BLOCKS + 1, 1)],
    ['K = 4096 with 11-byte blocks', header(MAX_BLOCKS * 11, 11)],
    ['K = 4097 with 11-byte blocks', header(MAX_BLOCKS * 11 + 1, 11)],
    ['blob length 16 MiB + 1', header(MAX_BLOB_LENGTH + 1, 64)],
    ['blob length 0x7FFFFFFF', header(0x7fffffff, 64)],
    ['blob length 0x80000000', header(0x80000000, 64)],
    ['blob length 0xFFFFFFF0: overflow bait', header(0xfffffff0, 64)],
    ['blob length 0xFFFFFFFF', header(0xffffffff, 1)],
    ['not digits at all', 'https://example.com/?q=4700842062230732'],
    ['empty text', ''],
  ];
  return cases.map(([name, digits]) => {
    const result = inspectFrameDigits(digits);
    const item = { name, digits, kind: result.kind };
    if (result.kind === 'unsupported') item.version = result.version;
    if (result.kind === 'frame') {
      item.blobLength = result.frame.blobLength;
      item.blockSize = result.frame.blockSize;
      item.blockCount = result.frame.blockCount;
      item.seq = result.frame.seq;
    }
    return item;
  });
}

/** Blobs that reassemble correctly (so the transfer "completes") but must not be accepted as a file. */
function rejectedEnvelopeCases() {
  const sentence = 'Air-gapped transfer: the only wire is light. ';
  const text = utf8(sentence.repeat(40));
  const stored = buildEnvelope({ content: text, name: 'note.txt', mime: 'text/plain' }).blob;
  const deflated = deflateRaw(text, { level: 9 });
  const packed = buildEnvelope({ content: text, name: 'note.txt', mime: 'text/plain', deflated }).blob;
  const bodyAt = 40 + 8 + 10;
  const edit = (blob, fn) => {
    const copy = blob.slice();
    fn(copy);
    return copy;
  };
  const withBody = (blob, body, originalLength) => {
    const out = new Uint8Array(bodyAt + body.length);
    out.set(blob.subarray(0, bodyAt));
    out.set(body, bodyAt);
    if (originalLength !== undefined) writeU32(out, 2, originalLength);
    return out;
  };
  const bomb = deflateRaw(new Uint8Array(4 * 1024 * 1024), { level: 9 });
  // "corrupt" = any of decompression / length / checksum: implementations may notice a damaged stream at different points
  const cases = [
    ['shorter than 40 bytes', stored.subarray(0, 39), 'malformed'],
    ['empty blob', new Uint8Array(0), 'malformed'],
    ['envelope version 2', edit(stored, (b) => (b[0] = 2)), 'version'],
    ['envelope version 0', edit(stored, (b) => (b[0] = 0)), 'version'],
    ['reserved flag bit 1 set', edit(stored, (b) => (b[1] = 0x02)), 'malformed'],
    ['reserved flag bit 7 set with deflate', edit(packed, (b) => (b[1] = 0x81)), 'malformed'],
    ['name length runs past the end', edit(stored, (b) => (b[38] = 255)).subarray(0, 120), 'malformed'],
    ['media-type length runs past the end', edit(stored, (b) => (b[38 + 1 + 8] = 255)).subarray(0, 120), 'malformed'],
    ['original length one more than the stored content', edit(stored, (b) => writeU32(b, 2, text.length + 1)), 'length'],
    ['original length one less than the stored content', edit(stored, (b) => writeU32(b, 2, text.length - 1)), 'length'],
    ['original length above 64 MiB', edit(stored, (b) => writeU32(b, 2, MAX_CONTENT_LENGTH + 1)), 'too-large'],
    ['original length 0xFFFFFFFF', edit(packed, (b) => writeU32(b, 2, 0xffffffff)), 'too-large'],
    ['digest bit flipped', edit(stored, (b) => (b[6] ^= 0x80)), 'checksum'],
    ['stored content bit flipped', edit(stored, (b) => (b[b.length - 1] ^= 1)), 'checksum'],
    ['deflate flag set on stored content', edit(stored, (b) => (b[1] = 1)), 'malformed'],
    ['deflate flag cleared on compressed content', edit(packed, (b) => (b[1] = 0)), 'length'],
    ['compressed stream cut short', packed.subarray(0, packed.length - 3), 'corrupt'],
    ['compressed stream with a damaged byte', edit(packed, (b) => (b[bodyAt + 9] ^= 0x55)), 'corrupt'],
    ['compressed, original length one less than real', edit(packed, (b) => writeU32(b, 2, text.length - 1)), 'corrupt'],
    ['compressed, original length one more than real', edit(packed, (b) => writeU32(b, 2, text.length + 1)), 'corrupt'],
    ['one extra byte after the compressed stream', withBody(packed, concat(deflated, new Uint8Array([0]))), 'corrupt'],
    ['a second stream after the compressed stream', withBody(packed, concat(deflated, deflateRaw(utf8('x')))), 'corrupt'],
    ['zlib-wrapped stream where raw DEFLATE is required', withBody(packed, new Uint8Array(zlib.deflateSync(text))), 'corrupt'],
    ['decompression bomb: 4 MiB of zeros declared as 20 kB', withBody(packed, bomb, 20000), 'corrupt'],
    ['compressed body as long as the declared original', withBody(packed, deflated, deflated.length), 'malformed'],
  ];
  return cases.map(([name, blob, expected]) => {
    let code = null;
    try {
      parseEnvelope(blob, inflateRaw);
    } catch (err) {
      code = err.code ?? 'threw';
    }
    const ok = expected === 'corrupt' ? ['decompression', 'length', 'checksum'].includes(code) : code === expected;
    if (!ok) throw new Error(`rejected-envelope case "${name}": reference says ${code}, expected ${expected}`);
    return { name, blobHex: toHex(blob), error: expected };
  });
}

/** A scripted sequence of scans and what the receiver state machine must answer to each. */
function sessionScript(all) {
  // transfers 0, 1 and 2 of the script: 'medium' (K = 45), 'unicode file name' (K = 3), '100 KiB at the default density'
  const items = [all[2], all[4], all[5]];
  const digitsOf = new Map();
  const txOf = new Map();
  const frame = (t, seq) => {
    const item = items[t];
    if (!txOf.has(t)) {
      const content = contentFromSpec(item.content);
      txOf.set(t, new Transmission(buildEnvelope({ content, name: item.fileName, mime: item.mediaType }).blob, item.version));
    }
    const key = `${t}:${seq}`;
    if (!digitsOf.has(key)) digitsOf.set(key, txOf.get(t).frameDigits(seq));
    return digitsOf.get(key);
  };
  const future = (() => {
    const bytes = new Transmission(buildEnvelope({ content: lcgBytes(31, 60) }).blob, 4).frameBytes(0);
    bytes[1] = 9;
    writeU32(bytes, bytes.length - 4, crc32(bytes, 0, bytes.length - 4));
    return bytesToDigits(bytes);
  })();
  const steps = [];
  const add = (step) => steps.push(step);
  add({ text: 'WIFI:S:guest;T:WPA;P:hunter2;;' });
  add({ text: '12345' });
  add({ transfer: 0, seq: 0 });
  add({ transfer: 0, seq: 0 });
  add({ transfer: 0, seq: 50 });
  add({ transfer: 1, seq: 0 });
  add({ transfer: 1, seq: 0 });
  add({ transfer: 1, seq: 0 });
  add({ transfer: 1, seq: 1 });
  add({ transfer: 1, seq: 2 });
  add({ transfer: 0, seq: 1 }); // own frame: the foreign count starts over
  add({ transfer: 1, seq: 0 });
  add({ transfer: 1, seq: 1 });
  add({ text: future });
  add({ transfer: 1, seq: 2 });
  add({ transfer: 1, seq: 2 });
  add({ text: 'not a frame' });
  add({ transfer: 1, seq: 7 }); // fourth different foreign frame: switch
  add({ transfer: 0, seq: 2 }); // now the old transfer is the foreign one
  add({ transfer: 1, seq: 7 });
  add({ transfer: 1, seq: 0 });
  add({ transfer: 1, seq: 9 });
  add({ transfer: 1, seq: 1 });
  add({ transfer: 1, seq: 2 });
  add({ transfer: 1, seq: 3 });
  add({ transfer: 0, seq: 3 });
  // a still code that was read first, next to a running one: its repeats do not reset the foreign count
  add({ reset: true });
  add({ transfer: 2, seq: 5 });
  for (const seq of [0, 1, 2, 3]) {
    add({ transfer: 0, seq });
    add({ transfer: 2, seq: 5 });
  }
  // the sender moves on while a third code is in view: every other transfer has its own count
  add({ reset: true });
  add({ transfer: 0, seq: 0 });
  for (const seq of [0, 1, 2, 9]) {
    add({ transfer: 2, seq: 5 });
    add({ transfer: 1, seq });
  }
  const rx = new Receiver({ inflateRaw });
  return steps.map((step) => {
    if (step.reset) {
      rx.reset();
      return step;
    }
    const text = step.text ?? frame(step.transfer, step.seq);
    const result = rx.ingest(text);
    const out = { ...step, expect: result.kind };
    if (result.kind === 'unsupported') out.version = result.version;
    const progress = rx.progress;
    out.rank = progress ? progress.rank : null;
    out.sessionId = progress ? progress.sessionId : null;
    return out;
  });
}

function contentFromSpec(spec) {
  switch (spec.kind) {
    case 'utf8':
      return utf8(spec.text);
    case 'utf8-repeat':
      return utf8(spec.text.repeat(spec.count));
    case 'hex':
      return fromHex(spec.hex);
    case 'lcg':
      return lcgBytes(spec.seed, spec.length);
    default:
      throw new Error(`unknown content kind ${spec.kind}`);
  }
}

function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

function inflateCases() {
  const { Z_FIXED, Z_HUFFMAN_ONLY, Z_RLE, Z_FILTERED, Z_SYNC_FLUSH } = zlib.constants;
  const sentence = 'Air-gapped transfer: the only wire is light. ';
  const text = utf8(sentence.repeat(400));
  const shortText = utf8(sentence.repeat(40));
  const mixed = concat(lcgBytes(11, 1500), utf8('abcdefghij'.repeat(3000)), lcgBytes(12, 1500));
  // A 300-byte pattern that repeats exactly 32768 bytes later: the longest back-reference DEFLATE allows.
  const far = concat(lcgBytes(15, 300), new Uint8Array(32468), lcgBytes(15, 300), lcgBytes(16, 40));
  // Three independent segments glued together: a sync flush ends a segment on a byte boundary without
  // a final block, so the concatenation is one valid stream with stored, fixed and dynamic blocks.
  const partA = utf8('stored segment / ');
  const partB = utf8('fixed fixed fixed fixed segment / ');
  const partC = utf8(sentence.repeat(30));
  const multiBlock = {
    original: concat(partA, partB, partC),
    deflated: concat(
      deflateRaw(partA, { level: 0, finishFlush: Z_SYNC_FLUSH }),
      deflateRaw(partB, { strategy: Z_FIXED, finishFlush: Z_SYNC_FLUSH }),
      deflateRaw(partC, { level: 9 }),
    ),
  };
  const cases = [
    ['empty', new Uint8Array(0), {}],
    ['one byte', utf8('a'), {}],
    ['stored, level 0', utf8('hello, stored block'), { level: 0 }],
    ['fixed codes', utf8('aaaaaaaaaabbbbbbbbbbaaaaaaaaaa'), { strategy: Z_FIXED }],
    ['fixed codes, long', text, { strategy: Z_FIXED }],
    ['dynamic codes, text', text, { level: 9 }],
    ['dynamic codes, level 1', text, { level: 1 }],
    ['huffman only', shortText, { strategy: Z_HUFFMAN_ONLY }],
    ['run length', new Uint8Array(5000).fill(7), { strategy: Z_RLE }],
    ['filtered', mixed, { strategy: Z_FILTERED }],
    ['single repeated byte, 100 kB', new Uint8Array(100000), { level: 9 }],
    ['incompressible', lcgBytes(14, 600), { level: 9 }],
    ['mixed', mixed, { level: 6 }],
    ['all byte values', Uint8Array.from({ length: 256 * 4 }, (_, i) => i & 255), { level: 9 }],
    ['back-reference at distance 32768', far, { level: 9 }],
  ].map(([name, original, options]) => ({ name, original, deflated: deflateRaw(original, options) }));
  cases.push({ name: 'stored + fixed + dynamic blocks in one stream', ...multiBlock });
  return cases.map(({ name, original, deflated }) => {
    if (!Buffer.from(zlib.inflateRawSync(deflated)).equals(Buffer.from(original))) throw new Error(`bad inflate case ${name}`);
    return { name, deflatedHex: toHex(deflated), length: original.length, sha256: toHex(sha256(original)) };
  });
}

function transfer({ name, content, contentSpec, fileName, mediaType, version, compress, frameSeqs }) {
  const deflated = compress ? deflateRaw(content, { level: 9 }) : null;
  const { blob, compressed } = buildEnvelope({ content, name: fileName, mime: mediaType, deflated });
  const tx = new Transmission(blob, version);
  const seqs = frameSeqs(tx.blockCount);
  return {
    name,
    content: contentSpec,
    contentLength: content.length,
    contentSha256: toHex(sha256(content)),
    fileName,
    mediaType,
    version,
    compressed,
    deflatedHex: compressed ? toHex(deflated) : null,
    blobLength: blob.length,
    blobSha256: toHex(sha256(blob)),
    sessionId: tx.sessionId,
    blockSize: tx.blockSize,
    blockCount: tx.blockCount,
    // Small transfers list whole frames (the Swift decoder is fed with them); large ones list a CRC of the digits.
    frames: seqs.map((seq) => {
      const digits = tx.frameDigits(seq >>> 0);
      if (digits.length <= 400) return { seq: seq >>> 0, digits };
      return { seq: seq >>> 0, digitsLength: digits.length, digitsPrefix: digits.slice(0, 51), digitsCrc32: crc32(utf8(digits)) };
    }),
  };
}

function transfers() {
  const edge = (k) => [0, 1, k - 1, k, k + 1, k + 2, 1000003, 0x7fffffff, 0x80000000, 0xffffffff].filter((s) => s >= 0);
  const all = (k) => Array.from({ length: 2 * k + 8 }, (_, i) => i);
  const note = 'Meet at the usual place.\nBring the keys.\n';
  return [
    transfer({
      name: 'one block',
      content: utf8('hi'),
      contentSpec: { kind: 'utf8', text: 'hi' },
      fileName: 'hi.txt',
      mediaType: 'text/plain',
      version: 5,
      compress: false,
      frameSeqs: () => [0, 1, 2, 77, 0xffffffff],
    }),
    transfer({
      name: 'empty content',
      content: new Uint8Array(0),
      contentSpec: { kind: 'hex', hex: '' },
      fileName: '',
      mediaType: '',
      version: 3,
      compress: false,
      frameSeqs: () => [0, 1, 5],
    }),
    transfer({
      name: 'medium, every frame listed',
      content: lcgBytes(42, 5000),
      contentSpec: { kind: 'lcg', seed: 42, length: 5000 },
      fileName: 'medium.bin',
      mediaType: 'application/octet-stream',
      version: 6,
      compress: false,
      frameSeqs: all,
    }),
    transfer({
      name: 'compressed text, every frame listed',
      content: utf8(note.repeat(300)),
      contentSpec: { kind: 'utf8-repeat', text: note, count: 300 },
      fileName: 'note.txt',
      mediaType: 'text/plain',
      version: 4,
      compress: true,
      frameSeqs: all,
    }),
    transfer({
      name: 'unicode file name',
      content: lcgBytes(7, 300),
      contentSpec: { kind: 'lcg', seed: 7, length: 300 },
      fileName: 'ключ – 鍵 🔑.key',
      mediaType: 'application/x-key',
      version: 7,
      compress: false,
      frameSeqs: all,
    }),
    transfer({
      name: '100 KiB at the default density',
      content: lcgBytes(2026, 102400),
      contentSpec: { kind: 'lcg', seed: 2026, length: 102400 },
      fileName: 'random-100KiB.bin',
      mediaType: 'application/octet-stream',
      version: 25,
      compress: false,
      frameSeqs: edge,
    }),
    transfer({
      name: '100 KiB at the highest density',
      content: lcgBytes(2027, 102400),
      contentSpec: { kind: 'lcg', seed: 2027, length: 102400 },
      fileName: 'random-100KiB.bin',
      mediaType: 'application/octet-stream',
      version: 40,
      compress: false,
      frameSeqs: edge,
    }),
  ];
}

/**
 * The data codewords of a numeric QR symbol (level L), written with the QR library's own bit writer the way
 * its encoder does: mode, digit count, digits, terminator, padding. This is what Apple's reader reports as
 * `errorCorrectedPayload`, and what the scanner's fallback parser reads the digits back from.
 */
function numericCodewords(digits, version) {
  const capacity = QRUtils.getSymbolTotalCodewords(version) - QRErrorCorrectionCode.getTotalCodewordsCount(version, QRErrorCorrectionLevel.L);
  const bits = new QRBitBuffer();
  const data = new QRNumericData(digits);
  bits.put(QRMode.NUMERIC.bit, 4);
  bits.put(data.getLength(), QRMode.getCharCountIndicator(QRMode.NUMERIC, version));
  data.write(bits);
  if (bits.getLengthInBits() > capacity * 8) throw new Error(`${digits.length} digits do not fit QR version ${version}`);
  bits.put(0, Math.min(4, capacity * 8 - bits.getLengthInBits()));
  while (bits.getLengthInBits() % 8 !== 0) bits.putBit(false);
  for (let i = 0; bits.buffer.length < capacity; i++) bits.put(i % 2 ? 0x11 : 0xec, 8);
  return Uint8Array.from(bits.buffer);
}

function numericSegmentCases(all) {
  const digitsOf = (seed, count) => Array.from(lcgBytes(seed, count), (b) => String(b % 10)).join('');
  const cases = [
    { version: 1, digits: '01234567' }, // the worked example of ISO/IEC 18004
    { version: 1, digits: '0' },
    { version: 1, digits: '00' },
    { version: 1, digits: '000' },
    { version: 1, digits: '0000000' },
    { version: 1, digits: digitsOf(1, 41) }, // version 1 full
    { version: 9, digits: digitsOf(2, 552) }, // last version with a 10-bit count, full
    { version: 10, digits: digitsOf(3, 100) }, // first version with a 12-bit count
    { version: 10, digits: digitsOf(4, 652) },
    { version: 17, digits: digitsOf(5, 1548) },
    { version: 25, digits: all[0].frames[0].digits },
    { version: 25, digits: digitsOf(6, 3057) }, // version 25 full
    { version: 26, digits: digitsOf(7, 3283) }, // last version with a 12-bit count, full
    { version: 27, digits: digitsOf(8, 1001) }, // first version with a 14-bit count
    { version: 40, digits: digitsOf(9, 7089) }, // the largest numeric symbol there is
    { version: 40, digits: '9'.repeat(47) },
  ];
  return cases.map(({ version, digits }) => ({ version, digits, codewordsHex: toHex(numericCodewords(digits, version)) }));
}

export function generate() {
  const all = transfers();
  return {
    format: 'AGQR v1 test vectors',
    note: 'Generated by tools/gen-vectors.mjs from sender/src/core. Do not edit by hand.',
    primitives: primitives(),
    inflate: inflateCases(),
    frameInspection: frameInspectionCases(),
    rejectedEnvelopes: rejectedEnvelopeCases(),
    transfers: all,
    sessionScript: sessionScript(all),
    qrNumericSegments: numericSegmentCases(all),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const text = JSON.stringify(generate(), null, 1) + '\n';
  if (process.argv.includes('--check')) {
    const current = readFileSync(OUTPUT, 'utf8');
    if (current !== text) {
      console.error('testvectors/agqr-v1.json is out of date: run `npm run vectors`');
      process.exit(1);
    }
    console.log('test vectors are up to date');
  } else {
    mkdirSync(dirname(OUTPUT), { recursive: true });
    writeFileSync(OUTPUT, text);
    console.log(`wrote ${OUTPUT} (${text.length} bytes)`);
  }
}
