// Pictures for the tests: content, its picture, and photos of it that are perfect, or perfect but blurred.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { CLASSES, SIDE, drawPicture } from '../js/lux.js';
import { ADDED, StillReader } from '../js/reader.js';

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

/** The same photo out of focus: `sigma` pixels of blur, in light as a lens does it, not in brightness values. */
export function blurred({ data, width, height }, sigma) {
  const reach = Math.ceil(3 * sigma);
  const weights = Array.from({ length: 2 * reach + 1 }, (_, i) => Math.exp(-((i - reach) ** 2) / (2 * sigma * sigma)));
  const total = weights.reduce((a, b) => a + b);
  const light = Float32Array.from({ length: 256 }, (_, v) => (v / 255) ** 2.2);
  let plane = new Float32Array(width * height * 3);
  for (let i = 0; i < width * height; i++) for (let c = 0; c < 3; c++) plane[3 * i + c] = light[data[4 * i + c]];
  for (const [step, length, lines, next] of [[3, width, height, 3 * width], [3 * width, height, width, 3]]) {
    const out = new Float32Array(plane.length);
    for (let line = 0; line < lines; line++) {
      for (let i = 0; i < length; i++) {
        for (let k = -reach; k <= reach; k++) {
          const from = line * next + Math.max(0, Math.min(length - 1, i + k)) * step;
          const w = weights[k + reach] / total;
          const to = line * next + i * step;
          out[to] += w * plane[from];
          out[to + 1] += w * plane[from + 1];
          out[to + 2] += w * plane[from + 2];
        }
      }
    }
    plane = out;
  }
  const out = new Uint8ClampedArray(data.length).fill(255);
  for (let i = 0; i < width * height; i++) for (let c = 0; c < 3; c++) out[4 * i + c] = 255 * plane[3 * i + c] ** (1 / 2.2);
  return { data: out, width, height };
}

/** The same photo as the software of a phone may leave it: the edges in its brightness sharpened, its colours smeared over `colours` pixels. */
export function developed(shot, { sharpening = 1.5, colours = 1.6 } = {}) {
  const [near, far] = [blurred(shot, 2).data, blurred(shot, colours).data];
  const out = Uint8ClampedArray.from(shot.data);
  const luma = (data, i) => 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
  for (let i = 0; i < out.length; i += 4) {
    const own = luma(shot.data, i);
    const change = own + sharpening * (own - luma(near, i)) - luma(far, i);
    for (let c = 0; c < 3; c++) out[i + c] = far[i + c] + change;
  }
  return { ...shot, data: out };
}

/** The same photo with something on the screen: `spots` round spots of any colour, `radius` pixels wide, always at the same places. */
export function spotted({ data, width, height }, { spots = 60, radius = 4 } = {}) {
  const out = Uint8ClampedArray.from(data);
  const at = testBytes(5 * spots, 99);
  for (let n = 0; n < spots; n++) {
    const [across, down, ...colour] = at.subarray(5 * n, 5 * n + 5);
    const [x, y] = [Math.round((width * across) / 256), Math.round((height * down) / 256)];
    for (let j = Math.max(0, y - radius); j <= Math.min(height - 1, y + radius); j++) {
      for (let i = Math.max(0, x - radius); i <= Math.min(width - 1, x + radius); i++) {
        if (Math.hypot(i - x, j - y) <= radius) out.set(colour, 4 * (j * width + i));
      }
    }
  }
  return { data: out, width, height };
}

/** The same photo with a window of one colour over a part of the screen, `share` of the photo wide and high. */
export function covered({ data, width, height }, { share, colour }) {
  const out = Uint8ClampedArray.from(data);
  const [w, h] = [Math.round(share * width), Math.round(share * height)];
  const [left, top] = [Math.round(0.3 * width), Math.round(0.35 * height)];
  for (let y = top; y < top + h; y++) for (let x = left; x < left + w; x++) out.set(colour, 4 * (y * width + x));
  return { data: out, width, height };
}

/** The same photo with noise on every value, `sigma` steps of the 255 wide. From the same seed it is the same. */
export function noisy({ data, width, height }, sigma, seed = 1) {
  const out = Uint8ClampedArray.from(data);
  let x = seed;
  const next = () => ((x = (Math.imul(x, 1664525) + 1013904223) >>> 0) + 0.5) / 2 ** 32;
  for (let i = 0; i < out.length; i++) if (i % 4 !== 3) out[i] += sigma * Math.sqrt(-2 * Math.log(next())) * Math.cos(2 * Math.PI * next());
  return { data: out, width, height };
}

/** The same photo with moire, the coloured waves that the grids of screen and camera make together. From the same place they are the same. */
export function wavy({ data, width, height }, strength = 45) {
  const out = Uint8ClampedArray.from(data);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      for (let c = 0; c < 3; c++) out[4 * (y * width + x) + c] += strength * Math.sin(1.1 * x + 0.7 * y + 2.1 * c) + strength * Math.sin(0.23 * x - 0.31 * y + c);
    }
  }
  return { data: out, width, height };
}

/** The photo of a monitor, so sharp that the red, green and blue stripes show of which each of its pixels is made, `scale` pixels wide. */
export function striped({ data, width, height }, scale) {
  const out = Uint8ClampedArray.from(data);
  const stripe = scale / 3;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      for (let c = 0; c < 3; c++) {
        const share = Math.max(0, Math.min((x % scale) + 1, (c + 1) * stripe) - Math.max(x % scale, c * stripe));
        out[4 * (y * width + x) + c] *= share ** (1 / 2.2);
      }
    }
  }
  return { data: out, width, height };
}

/** The same photo with the camera turned by `turn` degrees and `tilt` degrees to the side, `far` photo widths away; on white. */
export function seenFrom({ data, width }, { turn = 0, tilt = 0, far = 1.7 }) {
  const [t, l] = [(turn * Math.PI) / 180, (tilt * Math.PI) / 180];
  const side = Math.ceil(1.5 * width);
  const out = new Uint8ClampedArray(side * side * 4).fill(255);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const [u, v] = [x + 0.5 - side / 2, y + 0.5 - side / 2];
      const across = u / (Math.cos(l) - (u * Math.sin(l)) / (far * width)); // where this ray meets the screen
      const down = v * (1 + (across * Math.sin(l)) / (far * width));
      const [from, row] = [across * Math.cos(t) + down * Math.sin(t) + width / 2 - 0.5, down * Math.cos(t) - across * Math.sin(t) + width / 2 - 0.5];
      const [i, j] = [Math.floor(from), Math.floor(row)];
      if (i < 0 || j < 0 || i > width - 2 || j > width - 2) continue;
      const at = 4 * (j * width + i);
      for (let c = 0; c < 3; c++) {
        const upper = data[at + c] * (1 - from + i) + data[at + 4 + c] * (from - i);
        const lower = data[at + 4 * width + c] * (1 - from + i) + data[at + 4 * width + 4 + c] * (from - i);
        out[4 * (y * side + x) + c] = upper * (1 - row + j) + lower * (row - j);
      }
    }
  }
  return { data: out, width: side, height: side };
}

/** The same photo somewhere in a larger one, as in a screenshot of a whole page. */
export function within({ data, width, height }, { width: across, height: down, x, y }) {
  const out = new Uint8ClampedArray(across * down * 4).fill(255);
  for (let row = 0; row < height; row++) out.set(data.subarray(4 * width * row, 4 * width * (row + 1)), 4 * ((y + row) * across + x));
  return { data: out, width: across, height: down };
}

/** The content comes back out of screenshots and of a camera frame. */
export function comesBack(reader, classIndex) {
  const shots = [
    ['1 pixel per module', photo(classIndex, { scale: 1 })],
    ['3 pixels per module on white', photo(classIndex, { scale: 3, background: [255, 255, 255] })],
  ];
  for (const [name, { data, width, height }] of shots) {
    reader.reset();
    assert.equal(reader.addRgba(data, width, height), ADDED, name);
    assert.equal(reader.solve(), true, name);
    assert.equal(reader.info.classIndex, classIndex, name);
    assert.equal(sha256(reader.payload()), sha256(testPayload(classIndex)), name);
  }
  const variant = [{ format: 'NV12' }, { format: 'I420' }, { format: 'NV12', bt601: true }, { format: 'I420', limited: true }][classIndex % 4];
  const { data, frame } = planes(photo(classIndex, { scale: 3 }), variant);
  reader.reset();
  assert.equal(reader.addPlanes(data, frame), ADDED);
  assert.equal(reader.solve(), true);
  assert.equal(sha256(reader.payload()), sha256(testPayload(classIndex)));
}
