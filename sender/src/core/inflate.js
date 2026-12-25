// A small raw-DEFLATE (RFC 1951) decoder, after Mark Adler's `puff`, for the scanner page. The iPhone app has the
// same one in ios/AGQRKit/Sources/AGQRKit/Inflate.swift. The browser's own DecompressionStream will not do: it
// is asynchronous, and it does not stop at the size the envelope announces.

const LENGTH_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DISTANCE_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DISTANCE_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CODE_LENGTH_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

/** A canonical Huffman code, from the length in bits of the code of each symbol (0 = the symbol is not used). */
function huffman(lengths) {
  const count = new Uint16Array(16); // count[n] = how many codes are n bits long
  for (const length of lengths) count[length]++;
  let left = 1; // 0 for a complete code, positive when some bit patterns mean nothing, negative when it is impossible
  for (let n = 1; n <= 15 && left >= 0; n++) left = left * 2 - count[n];
  const offsets = new Uint16Array(17);
  for (let n = 1; n <= 15; n++) offsets[n + 1] = offsets[n] + count[n];
  const symbol = new Uint16Array(lengths.length); // the symbols in the order of their codes
  lengths.forEach((length, index) => {
    if (length) symbol[offsets[length]++] = index;
  });
  return { count, symbol, left };
}

const FIXED_LENGTHS = huffman(Array.from({ length: 288 }, (_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)));
const FIXED_DISTANCES = huffman(new Array(30).fill(5));

/**
 * Decodes exactly one DEFLATE stream. Throws when it is damaged, cut short, followed by anything else, or
 * would produce more than `maxOutput` bytes.
 * @param {Uint8Array} input
 * @param {number} maxOutput
 * @returns {Uint8Array}
 */
export function inflateRaw(input, maxOutput) {
  const output = new Uint8Array(maxOutput);
  let written = 0;
  let position = 0;
  let bitBuffer = 0;
  let bitCount = 0; // always below 8 between two reads, so `position` is exactly what the stream has used

  const fail = (why) => {
    throw new Error(why);
  };
  const room = (bytes) => {
    if (maxOutput - written < bytes) fail(`the content is more than the ${maxOutput} bytes that were announced`);
  };

  /** The next `need` bits (0 to 16), the first one lowest. */
  function bits(need) {
    while (bitCount < need) {
      if (position >= input.length) fail('the compressed data stops too early');
      bitBuffer |= input[position++] << bitCount;
      bitCount += 8;
    }
    const value = bitBuffer & ((1 << need) - 1);
    bitBuffer >>>= need;
    bitCount -= need;
    return value;
  }

  function decode({ count, symbol }) {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let length = 1; length <= 15; length++) {
      if (bitCount === 0) {
        if (position >= input.length) fail('the compressed data stops too early');
        bitBuffer = input[position++];
        bitCount = 8;
      }
      code |= bitBuffer & 1;
      bitBuffer >>>= 1;
      bitCount--;
      if (code - count[length] < first) return symbol[index + code - first];
      index += count[length];
      first = (first + count[length]) << 1;
      code <<= 1;
    }
    return fail('a code in the compressed data has no meaning');
  }

  function storedBlock() {
    bitBuffer = 0;
    bitCount = 0;
    if (input.length - position < 4) fail('the compressed data stops too early');
    const length = input[position] | (input[position + 1] << 8);
    const check = input[position + 2] | (input[position + 3] << 8);
    if (length !== (~check & 0xffff)) fail('a stored block is damaged');
    position += 4;
    if (input.length - position < length) fail('the compressed data stops too early');
    room(length);
    output.set(input.subarray(position, position + length), written);
    position += length;
    written += length;
  }

  function codedBlock(lengthCode, distanceCode) {
    for (;;) {
      const symbol = decode(lengthCode);
      if (symbol < 256) {
        if (written >= maxOutput) room(1);
        output[written++] = symbol;
        continue;
      }
      if (symbol === 256) return;
      const lengthIndex = symbol - 257;
      if (lengthIndex >= LENGTH_BASE.length) fail('a length in the compressed data has no meaning');
      const length = LENGTH_BASE[lengthIndex] + bits(LENGTH_EXTRA[lengthIndex]);
      const distanceIndex = decode(distanceCode);
      if (distanceIndex >= DISTANCE_BASE.length) fail('a distance in the compressed data has no meaning');
      const distance = DISTANCE_BASE[distanceIndex] + bits(DISTANCE_EXTRA[distanceIndex]);
      if (distance > written) fail('the compressed data refers to bytes before its start');
      room(length);
      for (const end = written + length; written < end; written++) output[written] = output[written - distance];
    }
  }

  function dynamicBlock() {
    const literalCount = bits(5) + 257;
    const distanceCount = bits(5) + 1;
    const codeLengthCount = bits(4) + 4;
    if (literalCount > 286 || distanceCount > 30) fail('the code tables are damaged');
    const codeLengthLengths = new Array(19).fill(0);
    for (let i = 0; i < codeLengthCount; i++) codeLengthLengths[CODE_LENGTH_ORDER[i]] = bits(3);
    const codeLengthCode = huffman(codeLengthLengths);
    if (codeLengthCode.left !== 0) fail('the code tables are damaged');

    const lengths = [];
    while (lengths.length < literalCount + distanceCount) {
      const symbol = decode(codeLengthCode);
      if (symbol < 16) {
        lengths.push(symbol);
        continue;
      }
      if (symbol === 16 && !lengths.length) fail('the code tables are damaged');
      const repeated = symbol === 16 ? lengths[lengths.length - 1] : 0;
      const times = symbol === 16 ? 3 + bits(2) : symbol === 17 ? 3 + bits(3) : 11 + bits(7);
      if (lengths.length + times > literalCount + distanceCount) fail('the code tables are damaged');
      for (let i = 0; i < times; i++) lengths.push(repeated);
    }
    if (!lengths[256]) fail('the code tables are damaged'); // nothing could end the block

    // An incomplete code is only legal when it consists of a single one-bit code.
    const usable = ({ left, count }, size) => left === 0 || (left > 0 && size === count[0] + count[1]);
    const lengthCode = huffman(lengths.slice(0, literalCount));
    const distanceCode = huffman(lengths.slice(literalCount));
    if (!usable(lengthCode, literalCount) || !usable(distanceCode, distanceCount)) fail('the code tables are damaged');
    codedBlock(lengthCode, distanceCode);
  }

  for (let last = false; !last; ) {
    last = bits(1) === 1;
    const type = bits(2);
    if (type === 0) storedBlock();
    else if (type === 1) codedBlock(FIXED_LENGTHS, FIXED_DISTANCES);
    else if (type === 2) dynamicBlock();
    else fail('the compressed data has a block of an unknown type');
  }
  if (position !== input.length) fail('there is data after the end of the compressed stream');
  return written === maxOutput ? output : output.slice(0, written);
}
