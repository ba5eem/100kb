import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import zlib from 'node:zlib';
import { inflateRawStrict as inflateRaw } from '../../tools/node-inflate.mjs';
import {
  FountainEncoder,
  FountainDecoder,
  frameCoefficients,
  coefficientWords,
  buildEnvelope,
  parseEnvelope,
  Transmission,
  Receiver,
  frameGeometry,
  parseFrameDigits,
  inspectFrameDigits,
  buildFrame,
  bytesToDigits,
  crc32,
  writeU32,
  sha256,
  toHex,
  utf8,
  MAX_BLOCKS,
  MIN_BLOB_LENGTH,
  MAX_BLOB_LENGTH,
  SWITCH_AFTER_FOREIGN_FRAMES,
  FOREIGN_TRANSFERS_REMEMBERED,
} from '../src/core/index.js';


function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('systematic frames carry the source blocks; coded frames are XORs of them', () => {
  const blob = new Uint8Array(randomBytes(1000));
  const enc = new FountainEncoder(blob, 64);
  assert.equal(enc.blockCount, 16);
  for (let s = 0; s < 16; s++) {
    const expected = new Uint8Array(64);
    expected.set(blob.subarray(s * 64, (s + 1) * 64));
    assert.deepEqual(enc.payload(s), expected);
  }
  for (const seq of [16, 17, 1000, 0xffffffff]) {
    const coef = frameCoefficients(seq, 16);
    const expected = new Uint8Array(64);
    for (let i = 0; i < 16; i++) {
      if ((coef[0] >>> i) & 1) for (let j = 0; j < 64; j++) expected[j] ^= blob[i * 64 + j] ?? 0;
    }
    assert.deepEqual(enc.payload(seq), expected, `seq ${seq}`);
  }
});

test('coefficient vectors: right width, never zero, unused bits clear', () => {
  for (const k of [1, 2, 3, 31, 32, 33, 64, 65, 83, 1000, 4096]) {
    for (const seq of [k, k + 1, 12345, 0x7fffffff, 0x80000000, 0xffffffff]) {
      const w = coefficientWords(seq, k);
      assert.equal(w.length, Math.ceil(k / 32));
      assert.ok(w.some((x) => x !== 0), `nonzero k=${k} seq=${seq}`);
      if (k % 32) assert.equal(w[w.length - 1] >>> (k % 32), 0, `spare bits k=${k}`);
    }
  }
  assert.deepEqual(Array.from(coefficientWords(999, 1)), [1]);
});

test('decoder recovers the blob from any mix of frames; overhead stays near K + 2', () => {
  const rand = mulberry(7);
  for (const [len, B] of [[1, 5], [5, 5], [6, 5], [1000, 37], [5000, 100], [102400 + 70, 1240]]) {
    const blob = new Uint8Array(randomBytes(len));
    const enc = new FountainEncoder(blob, B);
    const K = enc.blockCount;
    let worst = 0;
    for (let trial = 0; trial < 8; trial++) {
      const dec = new FountainDecoder(K, B);
      let seq = trial % 2 === 0 ? 0 : Math.floor(rand() * 0xfffffff0) >>> 0; // from the start, or mid-stream
      const loss = [0, 0.1, 0.3, 0.5][trial % 4];
      let used = 0;
      while (!dec.isComplete) {
        const s = seq++ >>> 0;
        if (rand() < loss) continue;
        dec.add(s, enc.payload(s));
        used++;
        assert.ok(used < K + 64, `K=${K} never completes`);
      }
      worst = Math.max(worst, used - K);
      assert.deepEqual(dec.solve().subarray(0, len), blob, `len=${len} B=${B} trial=${trial}`);
    }
    assert.ok(worst <= 25, `K=${K} worst overhead ${worst}`);
  }
});

test('the code behaves like an ideal random binary code (guards against a weak coefficient generator)', () => {
  // Frames needed beyond K when only coded frames are seen. For a truly random binary matrix the
  // expectation is 1.607 and the chance of needing no extra frame is 0.289, whatever K is.
  const rand = mulberry(2026);
  for (const K of [31, 83, 200]) {
    const words = Math.ceil(K / 32);
    const trials = K === 83 ? 12000 : 3000;
    let extraTotal = 0;
    let exact = 0;
    let worst = 0;
    for (let trial = 0; trial < trials; trial++) {
      const rows = new Array(K).fill(null);
      let rank = 0;
      let used = 0;
      let seq = (K + Math.floor(rand() * 0xf0000000)) >>> 0;
      while (rank < K) {
        const coef = coefficientWords(seq, K);
        seq = (seq + 1) >>> 0;
        if (seq < K) seq = K;
        used++;
        reduce: for (let w = 0; w < words; w++) {
          while (coef[w] !== 0) {
            const pivot = w * 32 + (31 - Math.clz32(coef[w] & -coef[w]));
            const row = rows[pivot];
            if (row === null) {
              rows[pivot] = coef;
              rank++;
              break reduce;
            }
            for (let j = w; j < words; j++) coef[j] ^= row[j];
          }
        }
      }
      extraTotal += used - K;
      if (used === K) exact++;
      worst = Math.max(worst, used - K);
    }
    const mean = extraTotal / trials;
    const pExact = exact / trials;
    assert.ok(mean > 1.45 && mean < 1.77, `K=${K}: mean overhead ${mean}`);
    assert.ok(pExact > 0.25 && pExact < 0.33, `K=${K}: P(no extra frame) ${pExact}`);
    assert.ok(worst <= 28, `K=${K}: worst overhead ${worst}`);
  }
});

test('block count limit is enforced', () => {
  assert.throws(() => new FountainEncoder(new Uint8Array(MAX_BLOCKS * 10 + 1), 10), /limit/);
  assert.doesNotThrow(() => new FountainEncoder(new Uint8Array(MAX_BLOCKS * 10), 10));
});

test('end to end: 100 KiB through digits, shuffled, with loss and repeats', () => {
  const content = new Uint8Array(randomBytes(102400));
  const { blob, compressed } = buildEnvelope({ content, name: 'random-100KiB.bin', mime: 'application/octet-stream' });
  assert.equal(compressed, false);
  const tx = new Transmission(blob, 25);
  assert.equal(tx.blockSize, 1240);
  assert.equal(tx.blockCount, Math.ceil(blob.length / 1240));
  const rx = new Receiver({ inflateRaw });
  const rand = mulberry(99);
  let seq = 4000000000;
  let frames = 0;
  let last;
  while (true) {
    const digits = tx.frameDigits(seq++ >>> 0);
    assert.ok(digits.length <= 3057);
    if (rand() < 0.25) continue; // lost
    frames++;
    last = rx.ingest(digits);
    if (rand() < 0.2) assert.equal(rx.ingest(digits).kind === 'duplicate' || last.kind === 'complete', true);
    if (last.kind === 'complete' || last.kind === 'failed') break;
    assert.ok(frames < tx.blockCount + 60);
  }
  assert.equal(last.kind, 'complete');
  assert.equal(last.result.name, 'random-100KiB.bin');
  assert.equal(last.result.mime, 'application/octet-stream');
  assert.deepEqual(last.result.content, content);
  assert.equal(toHex(last.result.sha256), toHex(sha256(content)));
  assert.ok(frames <= tx.blockCount + 20, `needed ${frames} frames for ${tx.blockCount} blocks`);
});

test('compressible content is sent deflated and inflated on arrival', () => {
  const content = utf8('air gap '.repeat(5000));
  const deflated = new Uint8Array(zlib.deflateRawSync(content, { level: 9 }));
  const { blob, compressed } = buildEnvelope({ content, name: 'note.txt', mime: 'text/plain', deflated });
  assert.equal(compressed, true);
  assert.ok(blob.length < 1000);
  const parsed = parseEnvelope(blob, inflateRaw);
  assert.deepEqual(parsed.content, content);
  assert.equal(parsed.compressed, true);
  const tx = new Transmission(blob, 10);
  const rx = new Receiver({ inflateRaw });
  let out;
  for (let s = 0; s < 50 && (!out || out.kind !== 'complete'); s++) out = rx.ingest(tx.frameDigits(s));
  assert.equal(out.kind, 'complete');
  assert.deepEqual(out.result.content, content);
});

test('receiver ignores junk, and follows the sender to a new transfer', () => {
  const rx = new Receiver({ inflateRaw });
  for (const junk of ['', 'https://example.com', '123', '0'.repeat(170), '9'.repeat(3056)]) {
    assert.equal(rx.ingest(junk).kind, 'ignored');
  }
  const a = new Transmission(buildEnvelope({ content: new Uint8Array(randomBytes(3000)), name: 'a' }).blob, 5);
  const b = new Transmission(buildEnvelope({ content: new Uint8Array(randomBytes(3000)), name: 'b' }).blob, 5);
  assert.equal(rx.ingest(a.frameDigits(0)).kind, 'accepted');
  assert.equal(rx.ingest(b.frameDigits(0)).kind, 'foreign');
  assert.equal(rx.ingest(a.frameDigits(1)).kind, 'accepted'); // run of foreign frames is broken
  assert.equal(rx.ingest(b.frameDigits(1)).kind, 'foreign');
  assert.equal(rx.ingest(b.frameDigits(2)).kind, 'foreign');
  assert.equal(rx.ingest(b.frameDigits(3)).kind, 'foreign');
  assert.equal(rx.ingest(b.frameDigits(4)).kind, 'accepted'); // fourth in a row: switch
  assert.equal(rx.progress.sessionId, b.sessionId);
  let out;
  for (let s = 5; s < 200 && (!out || out.kind !== 'complete'); s++) out = rx.ingest(b.frameDigits(s));
  assert.equal(out.kind, 'complete');
  assert.equal(out.result.name, 'b');
  assert.equal(rx.ingest(a.frameDigits(7)).kind, 'done');
});

test('one repeated frame of another transfer never makes the receiver abandon its own', () => {
  const rx = new Receiver({ inflateRaw });
  const a = new Transmission(buildEnvelope({ content: new Uint8Array(randomBytes(3000)), name: 'a' }).blob, 5);
  const b = new Transmission(buildEnvelope({ content: new Uint8Array(randomBytes(3000)), name: 'b' }).blob, 5);
  assert.equal(rx.ingest(a.frameDigits(0)).kind, 'accepted');
  for (let i = 0; i < 50; i++) assert.equal(rx.ingest(b.frameDigits(9)).kind, 'foreign'); // a still code in view
  assert.equal(rx.ingest(b.frameDigits(10)).kind, 'foreign');
  assert.equal(rx.ingest(b.frameDigits(11)).kind, 'foreign');
  assert.equal(rx.progress.sessionId, a.sessionId);
  assert.equal(rx.ingest(a.frameDigits(1)).kind, 'accepted'); // own frame: the count starts over
  for (let s = 0; s < SWITCH_AFTER_FOREIGN_FRAMES - 1; s++) assert.equal(rx.ingest(b.frameDigits(20 + s)).kind, 'foreign');
  assert.equal(rx.progress.sessionId, a.sessionId);
  assert.equal(rx.ingest(b.frameDigits(30)).kind, 'accepted');
  assert.equal(rx.progress.sessionId, b.sessionId);
});

test('a still code read first does not hold up the transfer running next to it', () => {
  const still = new Transmission(buildEnvelope({ content: new Uint8Array(randomBytes(3000)), name: 'still' }).blob, 5);
  const running = new Transmission(buildEnvelope({ content: new Uint8Array(randomBytes(3000)), name: 'running' }).blob, 5);
  const rx = new Receiver({ inflateRaw });
  let out;
  let pictures = 0;
  while ((!out || out.kind !== 'complete') && pictures < 200) {
    rx.ingest(still.frameDigits(3)); // in every picture; a repeat says nothing about the sender still being on it
    out = rx.ingest(running.frameDigits(pictures++));
  }
  assert.equal(out.kind, 'complete');
  assert.equal(out.result.name, 'running');
});

test('a third code in view does not hide that the sender has moved on', () => {
  const [old, next, still] = ['old', 'next', 'still'].map(
    (name) => new Transmission(buildEnvelope({ content: new Uint8Array(randomBytes(3000)), name }).blob, 5),
  );
  const rx = new Receiver({ inflateRaw });
  for (let s = 0; s < 5; s++) rx.ingest(old.frameDigits(s));
  for (let s = 0; s < SWITCH_AFTER_FOREIGN_FRAMES; s++) {
    assert.equal(rx.progress.sessionId, old.sessionId);
    rx.ingest(still.frameDigits(7));
    rx.ingest(next.frameDigits(s));
  }
  assert.equal(rx.progress.sessionId, next.sessionId);
});

test('the receiver remembers a bounded number of other transfers', () => {
  const rx = new Receiver({ inflateRaw });
  const make = (name) => new Transmission(buildEnvelope({ content: new Uint8Array(randomBytes(300)), name }).blob, 5);
  rx.ingest(make('own').frameDigits(0));
  for (let i = 0; i < 50; i++) assert.equal(rx.ingest(make(`other ${i}`).frameDigits(0)).kind, 'foreign');
  assert.equal(rx.foreign.size, FOREIGN_TRANSFERS_REMEMBERED);
});

test('the same file at another density is a different transfer', () => {
  const blob = buildEnvelope({ content: new Uint8Array(randomBytes(20000)), name: 'same.bin' }).blob;
  const coarse = new Transmission(blob, 17);
  const fine = new Transmission(blob, 25);
  assert.equal(coarse.sessionId, fine.sessionId);
  assert.notEqual(coarse.blockCount, fine.blockCount);
  const rx = new Receiver({ inflateRaw });
  assert.equal(rx.ingest(coarse.frameDigits(0)).kind, 'accepted');
  assert.equal(rx.ingest(fine.frameDigits(0)).kind, 'foreign');
  let out;
  for (let s = 1; s < 200 && (!out || out.kind !== 'complete'); s++) out = rx.ingest(coarse.frameDigits(s));
  assert.equal(out.kind, 'complete');
});

test('frames of an unknown protocol version are reported, frames with impossible headers are ignored', () => {
  const blob = buildEnvelope({ content: new Uint8Array(randomBytes(300)), name: 'v' }).blob;
  const tx = new Transmission(blob, 6);
  const good = tx.frameBytes(0);
  const reseal = (bytes) => {
    writeU32(bytes, bytes.length - 4, crc32(bytes, 0, bytes.length - 4));
    return bytesToDigits(bytes);
  };
  const withByte = (index, value) => {
    const copy = good.slice();
    copy[index] = value;
    return reseal(copy);
  };
  const withLength = (blobLength, payloadLength = tx.blockSize) =>
    bytesToDigits(buildFrame({ sessionId: 1, blobLength, seq: 0, payload: new Uint8Array(payloadLength) }));

  assert.deepEqual(inspectFrameDigits(withByte(1, 2)), { kind: 'unsupported', version: 2 });
  assert.deepEqual(inspectFrameDigits(withByte(1, 0x10)), { kind: 'unsupported', version: 0x10 });
  assert.equal(inspectFrameDigits(withByte(0, 0xa6)).kind, 'invalid'); // wrong magic, CRC right
  const unsealed = good.slice();
  unsealed[1] = 2;
  assert.equal(inspectFrameDigits(bytesToDigits(unsealed)).kind, 'invalid'); // unknown version AND bad CRC: just noise

  assert.equal(inspectFrameDigits(withLength(0)).kind, 'invalid');
  assert.equal(inspectFrameDigits(withLength(MIN_BLOB_LENGTH - 1)).kind, 'invalid');
  assert.equal(inspectFrameDigits(withLength(MIN_BLOB_LENGTH)).kind, 'frame');
  assert.equal(inspectFrameDigits(withLength(MAX_BLOB_LENGTH, 2901)).kind, 'invalid'); // 5784 blocks
  assert.equal(inspectFrameDigits(withLength(MAX_BLOCKS * 2901, 2901)).kind, 'frame');
  assert.equal(inspectFrameDigits(withLength(MAX_BLOCKS * 2901 + 1, 2901)).kind, 'invalid');
  assert.equal(inspectFrameDigits(withLength(MAX_BLOB_LENGTH + 1, 2901)).kind, 'invalid');
  assert.equal(inspectFrameDigits(withLength(0xfffffff0, 2901)).kind, 'invalid');
  assert.equal(inspectFrameDigits(withLength(0xffffffff, 1)).kind, 'invalid');
  assert.equal(inspectFrameDigits(withLength(100, 0)).kind, 'invalid'); // no payload at all
  assert.equal(inspectFrameDigits(withLength(MAX_BLOCKS, 1)).kind, 'frame');
  assert.equal(inspectFrameDigits(withLength(MAX_BLOCKS + 1, 1)).kind, 'invalid');

  const rx = new Receiver({ inflateRaw });
  assert.deepEqual(rx.ingest(withByte(1, 2)), { kind: 'unsupported', version: 2 });
  assert.equal(rx.stats.unsupported, 1);
  assert.equal(rx.progress, null);
});

test('a transmission needs an envelope-sized blob within the limits', () => {
  assert.throws(() => new Transmission(new Uint8Array(39), 10), /envelope/);
  assert.throws(() => new Transmission(new Uint8Array(MAX_BLOB_LENGTH + 1), 40), /16 MiB/);
  assert.throws(() => new Transmission(new Uint8Array(4096 * 1240 + 1), 25), /limit/);
  assert.doesNotThrow(() => new Transmission(new Uint8Array(4096 * 1240), 25));
});

test('a corrupted digit is caught by the frame CRC', () => {
  const tx = new Transmission(buildEnvelope({ content: new Uint8Array(randomBytes(500)) }).blob, 8);
  const digits = tx.frameDigits(3);
  assert.notEqual(parseFrameDigits(digits), null);
  for (let i = 0; i < digits.length; i += 7) {
    const flipped = digits.slice(0, i) + ((Number(digits[i]) + 1) % 10) + digits.slice(i + 1);
    assert.equal(parseFrameDigits(flipped), null, `digit ${i}`);
  }
});

test('frame geometry for the presets', () => {
  assert.deepEqual(frameGeometry(25), { version: 25, capacityDigits: 3057, frameBytes: 1258, blockSize: 1240, modules: 125 });
  assert.equal(frameGeometry(40).blockSize, 2901);
  assert.equal(frameGeometry(40).modules, 185);
});
