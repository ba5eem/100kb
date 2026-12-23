import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { inflateRawStrict as inflateRaw } from '../../tools/node-inflate.mjs';
import {
  buildEnvelope,
  parseEnvelope,
  sanitizeFileName,
  sha256,
  toHex,
  utf8,
  writeU32,
  MAX_CONTENT_LENGTH,
} from '../src/core/index.js';


test('round trip, stored and deflated', () => {
  const content = utf8('air gap '.repeat(400));
  const stored = buildEnvelope({ content, name: 'note.txt', mime: 'text/plain' });
  assert.equal(stored.compressed, false);
  assert.equal(stored.blob.length, 40 + 8 + 10 + content.length);
  const a = parseEnvelope(stored.blob, inflateRaw);
  assert.deepEqual(a.content, content);
  assert.equal(a.name, 'note.txt');
  assert.equal(a.safeName, 'note.txt');
  assert.equal(a.mime, 'text/plain');
  assert.equal(toHex(a.sha256), toHex(sha256(content)));

  // A byte-order mark is part of the name, as it is for the app; only the name for the file drops it.
  const marked = parseEnvelope(buildEnvelope({ content, name: '\ufeffnote.txt' }).blob, inflateRaw);
  assert.equal(marked.name, '\ufeffnote.txt');
  assert.equal(marked.safeName, 'note.txt');

  const deflated = new Uint8Array(zlib.deflateRawSync(content));
  const packed = buildEnvelope({ content, name: 'note.txt', mime: 'text/plain', deflated });
  assert.equal(packed.compressed, true);
  assert.deepEqual(parseEnvelope(packed.blob, inflateRaw).content, content);
});

test('compression is used only when it makes the content shorter', () => {
  const content = utf8('x');
  const deflated = new Uint8Array(zlib.deflateRawSync(content)); // longer than one byte
  assert.equal(buildEnvelope({ content, deflated }).compressed, false);
  const empty = buildEnvelope({ content: new Uint8Array(0), deflated: new Uint8Array(zlib.deflateRawSync(new Uint8Array(0))) });
  assert.equal(empty.compressed, false);
  assert.equal(empty.blob.length, 40);
  assert.equal(parseEnvelope(empty.blob, inflateRaw).content.length, 0);
});

test('malformed envelopes are rejected', () => {
  const content = utf8('hello hello hello hello hello hello hello hello');
  const good = buildEnvelope({ content, name: 'a.txt', mime: 'text/plain' }).blob;
  const mutate = (fn) => {
    const copy = good.slice();
    fn(copy);
    return copy;
  };
  assert.throws(() => parseEnvelope(good.subarray(0, 39), inflateRaw), /too short/);
  assert.throws(() => parseEnvelope(mutate((b) => (b[0] = 2)), inflateRaw), /version/);
  assert.throws(() => parseEnvelope(mutate((b) => (b[1] = 0x02)), inflateRaw), /flags/);
  assert.throws(() => parseEnvelope(mutate((b) => (b[1] = 0x81)), inflateRaw), /flags/);
  assert.throws(() => parseEnvelope(mutate((b) => writeU32(b, 2, content.length + 1)), inflateRaw), /length/);
  assert.throws(() => parseEnvelope(mutate((b) => writeU32(b, 2, MAX_CONTENT_LENGTH + 1)), inflateRaw), /64 MiB/);
  assert.throws(() => parseEnvelope(mutate((b) => (b[10] ^= 1)), inflateRaw), /SHA-256/);
  assert.throws(() => parseEnvelope(mutate((b) => (b[b.length - 1] ^= 1)), inflateRaw), /SHA-256/);
  assert.throws(() => parseEnvelope(mutate((b) => (b[38] = 255)), inflateRaw), /name/);
  assert.throws(() => parseEnvelope(mutate((b) => (b[38 + 1 + 5] = 255)), inflateRaw), /media type/);
  // the deflate flag on content that is not shorter than the original
  assert.throws(() => parseEnvelope(mutate((b) => (b[1] = 1)), inflateRaw), /not shorter/);
});

test('a decompression bomb is refused, not inflated', () => {
  const bomb = new Uint8Array(zlib.deflateRawSync(new Uint8Array(8 * 1024 * 1024)));
  assert.ok(bomb.length < 10000);
  const blob = new Uint8Array(40 + bomb.length);
  blob[0] = 1;
  blob[1] = 1;
  writeU32(blob, 2, 20000); // claims 20 kB, expands to 8 MiB
  blob.set(bomb, 40);
  assert.throws(() => parseEnvelope(blob, inflateRaw), { code: 'decompression' });
});

test('bytes after the end of the compressed stream are refused', () => {
  const content = utf8('air gap '.repeat(400));
  const deflated = new Uint8Array(zlib.deflateRawSync(content));
  const padded = new Uint8Array(deflated.length + 1);
  padded.set(deflated);
  const blob = buildEnvelope({ content, deflated: padded }).blob;
  assert.throws(() => parseEnvelope(blob, inflateRaw), { code: 'decompression' });
});

test('names that are not valid UTF-8 and media types that are not printable ASCII are dropped', () => {
  const content = utf8('x');
  const blob = buildEnvelope({ content, name: 'abcd', mime: 'te/xt' }).blob;
  blob[39] = 0xff;
  blob[40] = 0xfe;
  blob[45] = 0x07;
  const parsed = parseEnvelope(blob, inflateRaw);
  assert.equal(parsed.name, '');
  assert.equal(parsed.mime, '');
  assert.match(parsed.safeName, /^agqr-[0-9a-f]{8}\.bin$/);
  assert.equal(parsed.safeName, `agqr-${toHex(sha256(content)).slice(0, 8)}.bin`);
});

test('sender cleans the name it writes', () => {
  const parsed = parseEnvelope(buildEnvelope({ content: utf8('x'), name: 'a/b\\c\u0000d.txt', mime: 'text/plain\n' }).blob, inflateRaw);
  assert.equal(parsed.name, 'a_b_c_d.txt');
  assert.equal(parsed.mime, 'text/plain');
  // decomposed "é" is stored composed
  assert.equal(parseEnvelope(buildEnvelope({ content: utf8('x'), name: 'cafe\u0301.txt' }).blob, inflateRaw).name, 'caf\u00e9.txt');
  // a name longer than 255 bytes is cut on a character boundary
  const long = parseEnvelope(buildEnvelope({ content: utf8('x'), name: '鍵'.repeat(100) }).blob, inflateRaw).name;
  assert.equal(long, '鍵'.repeat(85));
  // and keeps its extension, which tells the receiver what the file is
  const nameAfter = (name) => parseEnvelope(buildEnvelope({ content: utf8('x'), name }).blob, inflateRaw).name;
  assert.equal(nameAfter('鍵'.repeat(90) + '.pdf'), '鍵'.repeat(83) + '.pdf');
  assert.equal(nameAfter('ю'.repeat(144) + '.docx'), 'ю'.repeat(125) + '.docx');
  assert.equal(nameAfter('鍵'.repeat(90) + '.' + 'x'.repeat(16)), '鍵'.repeat(85)); // too long to be an extension
  assert.equal(nameAfter('.' + '鍵'.repeat(90)), '.' + '鍵'.repeat(84)); // a leading dot starts no extension
});

test('file-name sanitiser', () => {
  const cases = [
    ['report.pdf', 'report.pdf'],
    ['', null],
    ['.', null],
    ['..', null],
    ['....', null],
    ['/', null],
    ['dir/', null],
    ['   ', null],
    ['../../etc/passwd', 'passwd'],
    ['a/b/c.txt', 'c.txt'],
    ['C:\\Users\\x\\evil.exe', 'evil.exe'],
    ['.hidden', 'hidden'],
    ['  padded.txt  ', 'padded.txt'],
    ['trailing.dot.', 'trailing.dot'],
    ['a:b', 'ab'],
    ['nul\u0000tab\tnew\nline.txt', 'nultabnewline.txt'],
    ['photo\u202egpj.exe', 'photogpj.exe'], // right-to-left override
    ['iso\u2066late\u2069.txt', 'isolate.txt'],
    ['zero\u200bwidth\ufeff.txt', 'zerowidth.txt'],
    ['line\u2028sep\u2029.txt', 'linesep.txt'],
    ['c1\u0085\u009f.txt', 'c1.txt'],
    ['tag\u{e0041}\u{e007f}.txt', 'tag.txt'],
    ['ключ – 鍵 🔑.key', 'ключ – 鍵 🔑.key'],
    ['family 👨\u200d👩\u200d👧.png', 'family 👨\u200d👩\u200d👧.png'], // joiners inside emoji stay
    ['می\u200cخواهم.txt', 'می\u200cخواهم.txt'], // Persian needs the zero-width non-joiner
    ['a'.repeat(255) + '.jpeg', 'a'.repeat(95) + '.jpeg'],
    ['a'.repeat(300), 'a'.repeat(100)],
    ['b'.repeat(99) + '. tail that is far too long to count as an extension', 'b'.repeat(99)],
    ['🔑'.repeat(120) + '.key', '🔑'.repeat(96) + '.key'],
    ['x'.repeat(100), 'x'.repeat(100)],
    ['x'.repeat(101), 'x'.repeat(100)],
    ['\u200d', null], // nothing but characters that show nothing
    ['\u3164\u2800\u00a0\u3000', null],
    ['\u200d'.repeat(120) + 'a', null],
    ['\u200d.pdf', '\u200d.pdf'],
  ];
  for (const [input, expected] of cases) assert.equal(sanitizeFileName(input), expected, JSON.stringify(input));
  assert.equal(sanitizeFileName(undefined), null);
});
