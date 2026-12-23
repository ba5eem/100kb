// Pictures for the tests: content, its picture, and photos of it that are perfect.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { CLASSES, SIDE, drawPicture } from '../js/lux.js';
import { StillReader } from '../js/reader.js';

export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
export const newReader = () => StillReader.create(readFileSync(new URL('../core/lux.wasm', import.meta.url)));

/** Bytes from a fixed generator, the same on every machine and in every language. */
export function testBytes(length, seed) {
  const out = new Uint8Array(length);
  let x = seed >>> 0;
  for (let i = 0; i < length; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    out[i] = x >>> 24;
  }
  return out;
}

export const testPayload = (classIndex) => testBytes(CLASSES[classIndex].bytes, 2026 + classIndex);

/** The picture, `scale` times as large, on a background of one colour. */
export function photo(classIndex, { scale = 2, margin = 24, background = [30, 30, 34], payload = testPayload(classIndex) } = {}) {
  const picture = drawPicture(classIndex, payload);
  const side = SIDE * scale + 2 * margin;
  const data = new Uint8ClampedArray(side * side * 4);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const px = Math.floor((x - margin) / scale);
      const py = Math.floor((y - margin) / scale);
      const at = 4 * (y * side + x);
      const inside = px >= 0 && py >= 0 && px < SIDE && py < SIDE;
      for (let c = 0; c < 3; c++) data[at + c] = inside ? picture[4 * (py * SIDE + px) + c] : background[c];
      data[at + 3] = 255;
    }
  }
  return { data, width: side, height: side };
}

/** The same photo as a camera would deliver it: 4:2:0, full or limited range. */
export function planes({ data, width, height }, { format = 'NV12', bt601 = false, limited = false } = {}) {
  const [kr, kb] = bt601 ? [0.299, 0.114] : [0.2126, 0.0722];
  const [black, gain, chroma] = limited ? [16, 219 / 255, 224 / 255] : [0, 1, 1];
  const w2 = width >> 1;
  const h2 = height >> 1;
  const out = new Uint8Array(width * height + 2 * w2 * h2);
  const u = new Float32Array(w2 * h2);
  const v = new Float32Array(w2 * h2);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = data.subarray(4 * (y * width + x), 4 * (y * width + x) + 3);
      const luma = kr * r + (1 - kr - kb) * g + kb * b;
      out[y * width + x] = Math.round(black + gain * luma);
      const half = (y >> 1) * w2 + (x >> 1);
      u[half] += (b - luma) / (2 * (1 - kb)) / 4;
      v[half] += (r - luma) / (2 * (1 - kr)) / 4;
    }
  }
  const c = width * height;
  const byte = (value) => Math.max(0, Math.min(255, Math.round(128 + chroma * value)));
  for (let i = 0; i < w2 * h2; i++) {
    if (format === 'NV12') [out[c + 2 * i], out[c + 2 * i + 1]] = [byte(u[i]), byte(v[i])];
    else [out[c + i], out[c + w2 * h2 + i]] = [byte(u[i]), byte(v[i])];
  }
  const layout = format === 'NV12'
    ? [{ offset: 0, stride: width }, { offset: c, stride: 2 * w2 }]
    : [{ offset: 0, stride: width }, { offset: c, stride: w2 }, { offset: c + w2 * h2, stride: w2 }];
  return { data: out, frame: { format, width, height, layout, bt601, limited } };
}
