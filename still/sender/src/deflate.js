// Makes content smaller with raw DEFLATE (RFC 1951): with the browser's own compressor, or, in older browsers that have none,
// with the small one below. Smaller content means a picture that is easier to read, so it is worth having everywhere.

import { bytesEqual } from '../../../sender/src/core/bytes.js';
import { inflateRaw } from '../../../sender/src/core/inflate.js';

const WINDOW = 32768; // how far back a repetition may lie
const LONGEST = 258;
const TRIES = 96; // how many earlier places are looked at for each repetition
const GOOD_ENOUGH = 64; // a repetition of this length is taken without looking for a longer one
const TOO_FAR = 4096; // three bytes repeated from further back take more bits than the bytes themselves
const BLOCK = 16384; // literals and repetitions in one block; each block has codes of its own
const END = 256;
const CODE_LENGTH_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

/** For each value from `first` up to `count` values: its symbol, how many extra bits follow it, and the least value of the symbol. */
function ranges(first, extraBits) {
  const base = [];
  const symbolOf = [];
  let value = first;
  extraBits.forEach((extra, symbol) => {
    base.push(value);
    for (let i = 0; i < 1 << extra; i++) symbolOf[value++] = symbol;
  });
  return { base, extraBits, symbolOf };
}

const LENGTHS = ranges(3, [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5]);
LENGTHS.base.push(LONGEST); // the greatest length has a symbol of its own, without extra bits
LENGTHS.extraBits.push(0);
LENGTHS.symbolOf[LONGEST] = 28;
const DISTANCES = ranges(1, [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13]);

/** The best code lengths for symbols that occur so often, none longer than `limit` bits (package-merge). */
export function codeLengths(counts, limit) {
  const lengths = new Uint8Array(counts.length);
  const leaves = [];
  counts.forEach((count, symbol) => {
    if (count) leaves.push({ count, symbols: [symbol] });
  });
  // a code needs two symbols to be complete, and some decoders accept no other
  for (let symbol = 0; leaves.length < 2; symbol++) if (!counts[symbol]) leaves.push({ count: 0, symbols: [symbol] });
  const byCount = (a, b) => a.count - b.count;
  leaves.sort(byCount);
  let row = leaves;
  for (let bits = 1; bits < limit; bits++) {
    const pairs = [];
    for (let i = 0; i + 1 < row.length; i += 2) {
      pairs.push({ count: row[i].count + row[i + 1].count, symbols: row[i].symbols.concat(row[i + 1].symbols) });
    }
    row = leaves.concat(pairs).sort(byCount);
  }
  for (const { symbols } of row.slice(0, 2 * leaves.length - 2)) for (const symbol of symbols) lengths[symbol]++;
  return lengths;
}

/** The bits of each symbol, turned round: DEFLATE writes codes from their highest bit, everything else from its lowest. */
function codesOf(lengths) {
  const codes = new Uint16Array(lengths.length);
  let next = 0;
  for (let bits = 1; bits <= 15; bits++) {
    lengths.forEach((length, symbol) => {
      if (length !== bits) return;
      let turned = 0;
      for (let i = 0; i < bits; i++) if (next & (1 << i)) turned |= 1 << (bits - 1 - i);
      codes[symbol] = turned;
      next++;
    });
    next <<= 1;
  }
  return codes;
}

/** The code lengths of a block, written as DEFLATE wants them: [symbol, extra bits, their value] */
function runs(lengths) {
  const out = [];
  for (let i = 0; i < lengths.length; ) {
    let same = 1;
    while (i + same < lengths.length && lengths[i + same] === lengths[i]) same++;
    let left = same;
    if (lengths[i] === 0) {
      for (; left >= 11; left -= Math.min(left, 138)) out.push([18, 7, Math.min(left, 138) - 11]);
      if (left >= 3) {
        out.push([17, 3, left - 3]);
        left = 0;
      }
    } else {
      out.push([lengths[i], 0, 0]);
      left--;
      while (left >= 3) {
        const taken = Math.min(left, 6);
        out.push([16, 2, taken - 3]);
        left -= taken;
      }
    }
    for (; left > 0; left--) out.push([lengths[i], 0, 0]);
    i += same;
  }
  return out;
}

class BitWriter {
  constructor(size) {
    this.bytes = new Uint8Array(size);
    this.length = 0;
    this.buffer = 0;
    this.count = 0;
  }

  /** Up to 16 bits, the lowest first. */
  write(value, bits) {
    this.buffer |= value << this.count;
    this.count += bits;
    while (this.count >= 8) {
      if (this.length === this.bytes.length) {
        const larger = new Uint8Array(2 * this.length + 1024);
        larger.set(this.bytes);
        this.bytes = larger;
      }
      this.bytes[this.length++] = this.buffer & 255;
      this.buffer >>>= 8;
      this.count -= 8;
    }
  }

  finish() {
    if (this.count) this.write(0, 8 - this.count);
    return this.bytes.slice(0, this.length);
  }
}

/** Writes one block with codes of its own. `values`: a literal, or a length and `distances` its distance. */
function writeBlock(out, values, distances, count, isLast) {
  const literalCounts = new Array(286).fill(0);
  const distanceCounts = new Array(30).fill(0);
  for (let i = 0; i < count; i++) {
    if (distances[i]) {
      literalCounts[257 + LENGTHS.symbolOf[values[i]]]++;
      distanceCounts[DISTANCES.symbolOf[distances[i]]]++;
    } else {
      literalCounts[values[i]]++;
    }
  }
  literalCounts[END]++;
  const literalLengths = codeLengths(literalCounts, 15);
  const distanceLengths = codeLengths(distanceCounts, 15);
  const literalCodes = codesOf(literalLengths);
  const distanceCodes = codesOf(distanceLengths);

  const upTo = (lengths, least) => {
    let n = lengths.length;
    while (n > least && !lengths[n - 1]) n--;
    return n;
  };
  const literalsUsed = upTo(literalLengths, 257);
  const distancesUsed = upTo(distanceLengths, 1);
  const header = runs([...literalLengths.subarray(0, literalsUsed), ...distanceLengths.subarray(0, distancesUsed)]);
  const headerCounts = new Array(19).fill(0);
  for (const [symbol] of header) headerCounts[symbol]++;
  const headerLengths = codeLengths(headerCounts, 7);
  const headerCodes = codesOf(headerLengths);
  const headerUsed = upTo(CODE_LENGTH_ORDER.map((symbol) => headerLengths[symbol]), 4);

  out.write(isLast ? 1 : 0, 1);
  out.write(2, 2);
  out.write(literalsUsed - 257, 5);
  out.write(distancesUsed - 1, 5);
  out.write(headerUsed - 4, 4);
  for (const symbol of CODE_LENGTH_ORDER.slice(0, headerUsed)) out.write(headerLengths[symbol], 3);
  for (const [symbol, bits, value] of header) {
    out.write(headerCodes[symbol], headerLengths[symbol]);
    if (bits) out.write(value, bits);
  }
  for (let i = 0; i < count; i++) {
    if (distances[i]) {
      const length = LENGTHS.symbolOf[values[i]];
      out.write(literalCodes[257 + length], literalLengths[257 + length]);
      out.write(values[i] - LENGTHS.base[length], LENGTHS.extraBits[length]);
      const distance = DISTANCES.symbolOf[distances[i]];
      out.write(distanceCodes[distance], distanceLengths[distance]);
      out.write(distances[i] - DISTANCES.base[distance], DISTANCES.extraBits[distance]);
    } else {
      out.write(literalCodes[values[i]], literalLengths[values[i]]);
    }
  }
  out.write(literalCodes[END], literalLengths[END]);
}

/** Compresses in steps, so that a page can do something else in between: yields after each block, returns the bytes. */
export function* deflating(input) {
  const out = new BitWriter(Math.ceil(input.length / 2) + 1024);
  const heads = new Int32Array(WINDOW).fill(-1); // for each hash of three bytes, the last place where it was seen
  const before = new Int32Array(WINDOW); // for each place, the one before it with the same hash
  const values = new Uint16Array(BLOCK);
  const distances = new Uint16Array(BLOCK);
  const lastStart = input.length - 3; // no repetition is shorter than three bytes
  const hash = (at) => ((input[at] << 10) ^ (input[at + 1] << 5) ^ input[at + 2]) & (WINDOW - 1);
  let count = 0;
  let found = 0; // the distance of the repetition that `longest` has found

  const remember = (at) => {
    if (at > lastStart) return;
    const h = hash(at);
    before[at & (WINDOW - 1)] = heads[h];
    heads[h] = at;
  };
  const longest = (at, atLeast) => {
    if (at > lastStart) return 0;
    const limit = Math.min(LONGEST, input.length - at);
    let best = atLeast;
    let candidate = heads[hash(at)];
    for (let tries = TRIES; tries && candidate >= 0 && at - candidate < WINDOW && best < limit; tries--) {
      if (input[candidate + best] === input[at + best]) {
        let length = 0;
        while (length < limit && input[candidate + length] === input[at + length]) length++;
        if (length > best) {
          best = length;
          found = at - candidate;
        }
      }
      const next = before[candidate & (WINDOW - 1)];
      if (next >= candidate) break; // that place has been overwritten by a later one
      candidate = next;
    }
    return best > atLeast && (best > 3 || found <= TOO_FAR) ? best : 0;
  };

  for (let at = 0; at < input.length; ) {
    let length = longest(at, 2);
    let distance = found;
    remember(at);
    if (length && length < GOOD_ENOUGH && longest(at + 1, length)) length = 0; // the next place begins a longer one
    values[count] = length || input[at];
    distances[count++] = length ? distance : 0;
    for (let i = 1; i < length; i++) remember(at + i);
    at += length || 1;
    if (count === BLOCK) {
      writeBlock(out, values, distances, count, false);
      count = 0;
      yield;
    }
  }
  writeBlock(out, values, distances, count, true);
  return out.finish();
}

const pause = () => new Promise((resolve) => setTimeout(resolve, 0));

async function deflateHere(bytes) {
  const work = deflating(bytes);
  let since = Date.now();
  for (;;) {
    const { done, value } = work.next();
    if (done) return value;
    if (Date.now() - since > 40) {
      await pause();
      since = Date.now();
    }
  }
}

async function deflateByBrowser(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * The raw-DEFLATE form of the content, or null when that is not shorter.
 *
 * It is expanded again and compared, with the decoder of the scanner: content that arrives and then cannot be expanded is worse
 * than a picture that is a little harder to read. That is left out for what is longer than `useful` bytes anyway.
 */
export async function deflateRaw(bytes, useful = Infinity) {
  for (const compress of [deflateByBrowser, deflateHere]) {
    try {
      const deflated = await compress(bytes);
      if (deflated.length >= bytes.length) return null;
      if (deflated.length > useful || bytesEqual(inflateRaw(deflated, bytes.length), bytes)) return deflated;
    } catch (error) {
      // the browser has no compressor, or not this kind of it
    }
  }
  return null;
}
