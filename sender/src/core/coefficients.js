// Which source blocks go into frame `seq` (for seq >= K): K pseudo-random bits, each 1 with probability 1/2.
//
// The generator MUST NOT be linear over GF(2). With an xorshift, LFSR or Mersenne-Twister style generator
// every output bit is an XOR of seed bits, so the coefficient vectors of ALL frames together span at most
// 32 dimensions and a transfer with more than 32 blocks could never complete. Integer multiplication
// breaks that linearity, so every word comes out of a multiply-based mixer (murmur3's finalizer), and
// it is counter based: each word is a hash of (seq, K, word index), with no state carried between frames.
//
// Everything is unsigned 32-bit wrapping arithmetic so that Swift (&+, &*) reproduces it bit for bit.

export function wordsForBlocks(blockCount) {
  return (blockCount + 31) >>> 5;
}

/** murmur3's 32-bit finalizer: a bijective, strongly avalanching mix. mix32(1) = 0x514E28B7. */
export function mix32(h) {
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/**
 * Coefficient vector for a coded frame.
 * Bit i of the result (word i >>> 5, bit i & 31, least significant bit first) says whether source block i
 * is XORed into the frame. Bits at positions >= blockCount are zero. The vector is never all-zero.
 */
export function coefficientWords(seq, blockCount) {
  const count = wordsForBlocks(blockCount);
  const words = new Uint32Array(count);
  const s = mix32((mix32((seq ^ 0xa7c15eed) >>> 0) ^ blockCount) >>> 0);
  let any = 0;
  for (let j = 0; j < count; j++) {
    let word = mix32((s + Math.imul(j + 1, 0x9e3779b9)) >>> 0);
    if (j === count - 1 && (blockCount & 31) !== 0) word = (word & ((1 << (blockCount & 31)) - 1)) >>> 0;
    words[j] = word;
    any |= word;
  }
  if (any === 0) {
    const only = seq % blockCount;
    words[only >>> 5] = (1 << (only & 31)) >>> 0;
  }
  return words;
}
