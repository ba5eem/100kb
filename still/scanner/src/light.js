// How much red, green and blue light of the picture has arrived in a photo. On average the picture has the same amount of all three,
// so a photo with little blue was taken of a screen in night mode. The reader's sharpness does not show that: it is about contrast.

/** So many places are looked at in each direction. */
const PLACES = 64;

/** Light of a value of a photo, 0 … 1, close enough to the curve of sRGB. */
const LIGHT = Float32Array.from({ length: 256 }, (_, value) => (value / 255) ** 2.2);
const clamp = (value) => Math.max(0, Math.min(255, Math.round(value)));

/** Returns a function that adds the light of one pixel to `sum`. */
function adderFor({ data, width, frame }, sum) {
  const add = (red, green, blue) => {
    sum[0] += LIGHT[clamp(red)];
    sum[1] += LIGHT[clamp(green)];
    sum[2] += LIGHT[clamp(blue)];
  };
  if (!frame) {
    return (x, y) => {
      const at = 4 * (y * width + x);
      add(data[at], data[at + 1], data[at + 2]);
    };
  }
  const [luma, cb, cr] = frame.layout;
  const inTurns = frame.format === 'NV12';
  const [kr, kb] = frame.bt601 ? [0.299, 0.114] : [0.2126, 0.0722];
  const [black, gain, chroma] = frame.limited ? [16, 255 / 219, 255 / 224] : [0, 1, 1];
  return (x, y) => {
    const light = (data[luma.offset + y * luma.stride + x] - black) * gain;
    const column = x >> 1;
    const row = y >> 1;
    const atCb = cb.offset + row * cb.stride + (inTurns ? 2 * column : column);
    const atCr = inTurns ? atCb + 1 : cr.offset + row * cr.stride + column;
    const blue = light + 2 * (1 - kb) * chroma * (data[atCb] - 128);
    const red = light + 2 * (1 - kr) * chroma * (data[atCr] - 128);
    add(red, (light - kr * red - kb * blue) / (1 - kr - kb), blue);
  };
}

/**
 * @param {{data: Uint8Array, width: number, height: number, frame?: object}} photo  as Reading.add() takes it
 * @param {{x: number, y: number}[]} marks  the middles of the corner marks in it, one after the other around the picture
 * @returns {{red: number, green: number, blue: number}}  the mean light, 0 … 1. The picture itself has 0.46 of each, and photos of
 *          it about 0.2 to 0.3, because cameras make a middle grey of whatever fills the frame
 */
export function lightOf(photo, marks) {
  const { width, height } = photo;
  const sum = [0, 0, 0];
  const add = adderFor(photo, sum);
  const [a, b, c, d] = marks;
  const between = (p, q, share) => p + (q - p) * share;
  for (let j = 0; j < PLACES; j++) {
    const down = (j + 0.5) / PLACES;
    for (let i = 0; i < PLACES; i++) {
      const along = (i + 0.5) / PLACES;
      const x = between(between(a.x, b.x, along), between(d.x, c.x, along), down);
      const y = between(between(a.y, b.y, along), between(d.y, c.y, along), down);
      add(Math.max(0, Math.min(width - 1, Math.floor(x))), Math.max(0, Math.min(height - 1, Math.floor(y))));
    }
  }
  const [red, green, blue] = sum.map((light) => light / PLACES ** 2);
  return { red, green, blue };
}
