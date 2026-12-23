// Draws the still picture: 380 x 380 pixels that hold up to 102,600 bytes. See ../FORMAT.md.
// The reader is the C core in ../core; this encoder is written independently and checked against it.

import { GRAPHS } from './tables.js';

/** The picture is this many pixels ("modules") wide and high. */
export const SIDE = 380;
const CIRCULANT = 1520; // bits in one column of the error-correcting code
const COLUMNS_PER_BIT = 272; // columns for each bit that a colour shows
const DATA_MODULES = 137823;
const COLOURS = 3 * DATA_MODULES; // places where data can go: red, green and blue of every data module

/** What the levels are on the screen, for 1, 2 and 3 bits per colour. */
const LEVELS = [null, [0, 255], [0, 149, 209, 255], [0, 88, 130, 162, 189, 213, 235, 255]];
const REFERENCE_LEVELS = [0, 255, 0, 255, 0, 255, 130, 213];

/** SplitMix32: the pseudo-random numbers of the format. */
export function randomNumbers(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x9e3779b9) >>> 0;
    let z = state;
    z = Math.imul(z ^ (z >>> 16), 0x21f0aaad);
    z = Math.imul(z ^ (z >>> 15), 0x735a2d97);
    return (z ^ (z >>> 15)) >>> 0;
  };
}

/** The sizes a picture can have, largest first: how many bytes each holds. */
export const CLASSES = GRAPHS.map(({ bits, info }, index) => ({ index, bits, bytes: (info * CIRCULANT) / 8 }));

/** The class with the least room that still holds `length` bytes, or null. */
export function smallestClass(length) {
  const fitting = CLASSES.filter((c) => c.bytes >= length);
  return fitting.length ? fitting[fitting.length - 1] : null;
}

let layoutCache = null;

/** Which pixel is what: corner marks and frame (with their level), reference pixels, data pixels. */
function layout() {
  if (layoutCache) return layoutCache;
  const fixed = [];
  const reference = [];
  const data = new Int32Array(DATA_MODULES);
  let n = 0;
  for (let y = 0; y < SIDE; y++) {
    for (let x = 0; x < SIDE; x++) {
      const at = y * SIDE + x;
      const u = Math.min(x, SIDE - 1 - x);
      const v = Math.min(y, SIDE - 1 - y);
      if (u < 18 && v < 18) {
        const ring = Math.max(Math.abs(2 * u - 17), Math.abs(2 * v - 17));
        fixed.push([at, ring < 6 || (ring > 10 && ring < 14) ? 0 : 255]);
      } else if (u === 0 || v === 0) {
        fixed.push([at, 255]);
      } else if (x % 6 === 3 + (Math.floor(y / 6) % 2) && y % 6 === 3 + (Math.floor(x / 6) % 2) && !(u < 24 && v < 24)) {
        // in odd and even rows and columns equally often
        reference.push(at);
      } else {
        data[n++] = at;
      }
    }
  }
  layoutCache = { fixed, reference, data };
  return layoutCache;
}

const orderCache = [];

/** The order in which the bits of strength `w` (0: strongest) are spread over the colours of the data pixels. */
function order(w) {
  if (orderCache[w]) return orderCache[w];
  const places = new Int32Array(COLOURS);
  for (let i = 0; i < COLOURS; i++) places[i] = i;
  const next = randomNumbers(0x51a7 + w);
  for (let i = COLOURS - 1; i > 0; i--) {
    const j = Math.floor((next() * (i + 1)) / 4294967296);
    const t = places[i];
    places[i] = places[j];
    places[j] = t;
  }
  orderCache[w] = places;
  return places;
}

/** The bits of the picture: the content first, then the check bits of the error-correcting code. */
function codeBits(graph, payload) {
  const infoBits = graph.info * CIRCULANT;
  const layers = graph.layers.length;
  const bits = new Uint8Array(COLUMNS_PER_BIT * graph.bits * CIRCULANT);
  const next = randomNumbers(0x7e57ab1e);
  for (let i = 0; i < infoBits / 8; i++) {
    const byte = payload[i] ^ (next() >>> 24);
    for (let j = 0; j < 8; j++) bits[i * 8 + j] = (byte >> (7 - j)) & 1;
  }
  // one long chain: every check bit is the one before it, plus the content bits that its layer names
  let sum = 0;
  for (let t = 0; t < CIRCULANT; t++) {
    for (let l = 0; l < layers; l++) {
      const layer = graph.layers[l];
      for (let e = 0; e < layer.length; e += 2) sum ^= bits[layer[e] * CIRCULANT + ((t + layer[e + 1]) % CIRCULANT)];
      bits[infoBits + l * CIRCULANT + t] = sum;
    }
  }
  return bits;
}

/**
 * Draws `payload`, which must have exactly the size of the class.
 * @returns {Uint8ClampedArray} 380 x 380 pixels, RGBA
 */
export function drawPicture(classIndex, payload) {
  const graph = GRAPHS[classIndex];
  if (payload.length !== CLASSES[classIndex].bytes) throw new RangeError('payload does not fit the class');
  const m = graph.bits;
  const bits = codeBits(graph, payload);

  // what each colour of each data pixel shows, as a Gray code of m bits; places without a bit show noise
  const shown = new Uint8Array(COLOURS);
  const noise = randomNumbers(0xf111);
  for (let i = 0; i < COLOURS; i++) shown[i] = noise() >>> (32 - m);
  const used = new Array(m).fill(0);
  graph.strength.forEach((w, column) => {
    const places = order(w);
    const from = used[w]++ * CIRCULANT;
    const shift = m - 1 - w;
    for (let t = 0; t < CIRCULANT; t++) {
      const place = places[from + t];
      shown[place] = (shown[place] & ~(1 << shift)) | (bits[column * CIRCULANT + t] << shift);
    }
  });

  const rgba = new Uint8ClampedArray(SIDE * SIDE * 4).fill(255);
  const { fixed, reference, data } = layout();
  for (const [at, value] of fixed) rgba[4 * at] = rgba[4 * at + 1] = rgba[4 * at + 2] = value;
  const level = randomNumbers(0x4c555831 + classIndex);
  for (const at of reference) for (let c = 0; c < 3; c++) rgba[4 * at + c] = REFERENCE_LEVELS[level() >>> 29];
  const levelOfGray = new Uint8Array(1 << m);
  for (let k = 0; k < 1 << m; k++) levelOfGray[k ^ (k >> 1)] = LEVELS[m][k];
  for (let i = 0; i < DATA_MODULES; i++) for (let c = 0; c < 3; c++) rgba[4 * data[i] + c] = levelOfGray[shown[3 * i + c]];
  return rgba;
}
