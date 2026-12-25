// The fountain code: a dense random linear code over GF(2) with a systematic first pass.
//
// The blob is cut into K source blocks of B bytes. Frame number `seq` carries
//   * seq <  K : source block `seq` itself (a receiver that catches the first pass needs nothing else)
//   * seq >= K : the XOR of a pseudo-random half of the source blocks, chosen by coefficientWords()
// A receiver collects ANY K linearly independent frames, in any order, and solves for the blocks by
// Gaussian elimination. With random halves, K + 2 frames are enough on average, however many were lost.

import { coefficientWords, wordsForBlocks } from './coefficients.js';

/** Protocol limit on the number of source blocks; bounds decoder memory and CPU on a phone. */
export const MAX_BLOCKS = 4096;

export function blockCountFor(blobLength, blockSize) {
  return Math.ceil(blobLength / blockSize);
}

/** Coefficient vector of frame `seq` as 32-bit words; bit i (LSB first) = source block i is included. */
export function frameCoefficients(seq, blockCount) {
  if (seq < blockCount) {
    const words = new Uint32Array(wordsForBlocks(blockCount));
    words[seq >>> 5] = (1 << (seq & 31)) >>> 0;
    return words;
  }
  return coefficientWords(seq, blockCount);
}

export class FountainEncoder {
  /**
   * @param {Uint8Array} blob       the bytes to transfer (1 byte or more)
   * @param {number}     blockSize  B, payload bytes per frame
   */
  constructor(blob, blockSize) {
    if (!(blob instanceof Uint8Array) || blob.length < 1) throw new RangeError('blob must be a non-empty Uint8Array');
    if (!Number.isInteger(blockSize) || blockSize < 1) throw new RangeError('blockSize must be a positive integer');
    this.blobLength = blob.length;
    this.blockSize = blockSize;
    this.blockCount = blockCountFor(blob.length, blockSize);
    if (this.blockCount > MAX_BLOCKS) {
      throw new RangeError(
        `${blob.length} bytes need ${this.blockCount} blocks of ${blockSize} bytes; the limit is ${MAX_BLOCKS}. Use a denser code.`,
      );
    }
    // Blocks live in one zero-padded buffer whose row stride is a multiple of 4 so rows can be XORed 32 bits at a time.
    this.stride = Math.ceil(blockSize / 4) * 4;
    const store = new Uint8Array(this.blockCount * this.stride);
    for (let i = 0; i < this.blockCount; i++) {
      store.set(blob.subarray(i * blockSize, Math.min(blob.length, (i + 1) * blockSize)), i * this.stride);
    }
    this.words = new Uint32Array(store.buffer);
    this.bytes = store;
    this.scratch = new Uint32Array(this.stride / 4);
  }

  /** Payload (B bytes) of frame `seq` (unsigned 32-bit). Returns a fresh Uint8Array. */
  payload(seq) {
    seq >>>= 0;
    const { blockCount, blockSize, stride } = this;
    if (seq < blockCount) return this.bytes.slice(seq * stride, seq * stride + blockSize);
    const coef = coefficientWords(seq, blockCount);
    const acc = this.scratch;
    acc.fill(0);
    const rowWords = stride / 4;
    for (let w = 0; w < coef.length; w++) {
      let bits = coef[w];
      while (bits !== 0) {
        const low = bits & -bits;
        const block = w * 32 + (31 - Math.clz32(low));
        const base = block * rowWords;
        for (let j = 0; j < rowWords; j++) acc[j] ^= this.words[base + j];
        bits ^= low;
      }
    }
    return new Uint8Array(acc.buffer.slice(0, blockSize));
  }
}

/** Online Gaussian elimination over GF(2). Reference implementation; the Swift decoder mirrors it. */
export class FountainDecoder {
  constructor(blockCount, blockSize) {
    if (!Number.isInteger(blockCount) || blockCount < 1 || blockCount > MAX_BLOCKS) throw new RangeError('bad block count');
    if (!Number.isInteger(blockSize) || blockSize < 1) throw new RangeError('bad block size');
    this.blockCount = blockCount;
    this.blockSize = blockSize;
    this.coefWords = wordsForBlocks(blockCount);
    this.rowWords = Math.ceil(blockSize / 4);
    this.rows = new Array(blockCount).fill(null); // rows[p] has its lowest set coefficient bit at p
    this.rank = 0;
  }

  get isComplete() {
    return this.rank === this.blockCount;
  }

  /** Adds one frame. Returns true when it increased the rank (was linearly independent of what we had). */
  add(seq, payload) {
    if (payload.length !== this.blockSize) throw new RangeError('payload length does not match block size');
    if (this.isComplete) return false;
    const coef = frameCoefficients(seq >>> 0, this.blockCount);
    const padded = new Uint8Array(this.rowWords * 4);
    padded.set(payload);
    const data = new Uint32Array(padded.buffer);
    for (let w = 0; w < this.coefWords; w++) {
      while (coef[w] !== 0) {
        const pivot = w * 32 + (31 - Math.clz32(coef[w] & -coef[w]));
        const row = this.rows[pivot];
        if (row === null) {
          this.rows[pivot] = { coef, data };
          this.rank++;
          return true;
        }
        for (let j = w; j < this.coefWords; j++) coef[j] ^= row.coef[j];
        for (let j = 0; j < this.rowWords; j++) data[j] ^= row.data[j];
      }
    }
    return false;
  }

  /** Back-substitutes and returns the K*B recovered bytes (caller truncates to the blob length). */
  solve() {
    if (!this.isComplete) throw new Error('not enough frames yet');
    const { blockCount, blockSize, rows, coefWords, rowWords } = this;
    for (let p = blockCount - 1; p >= 0; p--) {
      const row = rows[p];
      for (let w = p >>> 5; w < coefWords; w++) {
        let bits = row.coef[w];
        if (w === p >>> 5) bits = (bits & ~(1 << (p & 31))) >>> 0; // skip the pivot itself
        while (bits !== 0) {
          const low = bits & -bits;
          const other = rows[w * 32 + (31 - Math.clz32(low))]; // already reduced to a single source block
          for (let j = 0; j < rowWords; j++) row.data[j] ^= other.data[j];
          bits ^= low;
        }
        row.coef[w] = w === p >>> 5 ? (1 << (p & 31)) >>> 0 : 0;
      }
    }
    const out = new Uint8Array(blockCount * blockSize);
    for (let p = 0; p < blockCount; p++) {
      out.set(new Uint8Array(rows[p].data.buffer, 0, blockSize), p * blockSize);
    }
    return out;
  }
}
