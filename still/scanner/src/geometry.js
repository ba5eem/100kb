// Where the picture is in a photo, which part of the photo to read, and which way up a camera frame lies.
// Points are {x, y}, areas {x, y, width, height}, both in pixels.

/** The picture is 380 pixels wide, and the middles of its corner marks sit 9 of them away from its edges. */
const BETWEEN_MARKS = 362;
const MARK_TO_EDGE = 9;

const even = (n) => 2 * Math.floor(n / 2);

/** The four corners of the picture, from the middles of its corner marks. Both go round the picture. */
export function outlineOf(marks) {
  const k = MARK_TO_EDGE / BETWEEN_MARKS;
  return marks.map((mark, i) => {
    const before = marks[(i + 3) % 4];
    const after = marks[(i + 1) % 4];
    return { x: mark.x + k * (2 * mark.x - before.x - after.x), y: mark.y + k * (2 * mark.y - before.y - after.y) };
  });
}

/** The largest square in the middle of a frame: what the finder shows. Even, because colour has half the resolution. */
export function middleSquare(width, height) {
  const side = even(Math.min(width, height));
  return { x: even((width - side) / 2), y: even((height - side) / 2), width: side, height: side };
}

/**
 * The part of a photo that holds the picture, with some room around it. All its numbers are even.
 * @param {number} share  how much room, as a share of the picture's width
 */
export function areaAround(marks, width, height, share) {
  const outline = outlineOf(marks);
  const xs = outline.map(({ x }) => x);
  const ys = outline.map(({ y }) => y);
  const room = share * Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  const within = (n, limit) => Math.min(Math.max(0, n), even(limit));
  const x = within(even(Math.min(...xs) - room), width);
  const y = within(even(Math.min(...ys) - room), height);
  return {
    x,
    y,
    width: within(even(Math.max(...xs) + room + 2), width) - x,
    height: within(even(Math.max(...ys) + room + 2), height) - y,
  };
}

/** Where a point of a frame ends up when the frame is turned clockwise by 0, 90, 180 or 270 degrees. */
export function turned({ x, y }, width, height, turn) {
  if (turn === 90) return { x: height - y, y: x };
  if (turn === 180) return { x: width - x, y: height - y };
  if (turn === 270) return { x: y, y: width - x };
  return { x, y };
}

/** The turns a frame can have: the sensor sits in the phone in one way, and the phone can be held in four. */
const TURNS = [0, 90, 180, 270];

/** How much brighter the white ring of a corner mark is than its black middle; `size`: pixels for each pixel of the picture. */
function ringContrast({ data, width, height }, { x, y }, size) {
  let ring = 0;
  let middle = 0;
  for (const [i, j] of [[-4, -4], [0, -4], [4, -4], [4, 0], [4, 4], [0, 4], [-4, 4], [-4, 0]]) {
    const at = (share) => {
      const column = Math.floor(x + share * i * size);
      const row = Math.floor(y + share * j * size);
      return column >= 0 && row >= 0 && column < width && row < height ? data[4 * (row * width + column) + 1] : NaN;
    };
    ring += at(1) / 8;
    middle += at(0.4) / 8;
  }
  return Number.isNaN(ring) ? 0 : ring - middle;
}

/** Below this the marks have not been found in the finder, of 255. */
const RING_WANTED = 20;
/** The next best turn has to have less than this share of the best one's contrast. A picture in the middle fits with several. */
const CLEARLY_LESS = 0.5;

/**
 * How a frame has to be turned to lie as the finder shows it. iPhones hand over the frames as the sensor lies in the phone,
 * whichever way the phone is held, and not every Safari says so. The corner marks tell: at the right turn the finder shows them
 * where the reader has found them.
 * @param {{x: number, y: number}[]} marks   in the frame
 * @param {{data: Uint8ClampedArray, width: number, height: number}} view  the finder, RGBA
 * @returns {0 | 90 | 180 | 270 | null}  null when it cannot be told: the marks are not in view, or they fit in several ways
 */
export function turnOf(marks, width, height, view) {
  const [best, next] = TURNS.map((turn) => {
    const places = marks.map((mark) => inFinder(mark, width, height, turn)).map(({ x, y }) => ({ x: x * view.width, y: y * view.height }));
    const size = Math.hypot(places[0].x - places[1].x, places[0].y - places[1].y) / BETWEEN_MARKS;
    return { turn, contrast: places.reduce((sum, place) => sum + ringContrast(view, place, size) / 4, 0) };
  }).sort((a, b) => b.contrast - a.contrast);
  return best.contrast > RING_WANTED && next.contrast < CLEARLY_LESS * best.contrast ? best.turn : null;
}

/** Where a point of a frame is in the finder, whose sides are 1 long. */
export function inFinder(point, width, height, turn) {
  const { x, y } = turned(point, width, height, turn);
  const square = turn % 180 ? middleSquare(height, width) : middleSquare(width, height);
  return { x: (x - square.x) / square.width, y: (y - square.y) / square.height };
}

/** So many cells in each direction are enough to recognise a view. */
const CELLS = 24;
/**
 * At most so many pixels of each cell are looked at, in each direction. Fewer would do for a room, but the picture itself looks
 * like noise, and the mean of a few of its pixels says nothing.
 */
const MOST_PROBES = 32;

/**
 * A very small version of a square picture: the mean brightness of CELLS x CELLS cells.
 * @param {Uint8Array | Uint8ClampedArray} data
 * @param {{offset?: number, stride: number, step?: number}} layout  bytes to the first pixel, from row to row, from pixel to pixel
 */
export function thumbnail(data, side, { offset = 0, stride, step = 1 }) {
  const cells = new Float32Array(CELLS * CELLS);
  const probes = Math.max(1, Math.min(MOST_PROBES, Math.floor(side / CELLS)));
  const places = Int32Array.from({ length: CELLS * probes }, (_, i) => Math.floor(((i + 0.5) * side) / (CELLS * probes)));
  places.forEach((y, j) => {
    const row = offset + stride * y;
    const line = CELLS * Math.floor(j / probes);
    for (let i = 0; i < places.length; i++) cells[line + Math.floor(i / probes)] += data[row + places[i] * step];
  });
  return cells.map((sum) => sum / (probes * probes));
}

/** Below this spread of brightness (standard deviation, of 255) a thumbnail shows nothing that could be compared. */
const FLAT = 4;

function evened(cells) {
  const mean = cells.reduce((sum, v) => sum + v, 0) / cells.length;
  const spread = Math.sqrt(cells.reduce((sum, v) => sum + (v - mean) ** 2, 0) / cells.length);
  return { spread, values: cells.map((v) => (v - mean) / (spread || 1)) };
}

/**
 * How much a frame has in common with what the finder shows, whichever way it lies: 1 when they show the same, about 0 when they
 * have nothing in common. null when the finder is too dark or too plain to tell.
 * @param {Float32Array} frame  a thumbnail, as is `shown`
 */
export function likeness(frame, shown) {
  const a = evened(frame);
  const b = evened(shown);
  if (b.spread < FLAT) return null;
  const last = CELLS - 1;
  const from = {
    0: (x, y) => y * CELLS + x,
    90: (x, y) => (last - x) * CELLS + y,
    180: (x, y) => (last - y) * CELLS + last - x,
    270: (x, y) => x * CELLS + last - y,
  };
  return Math.max(
    ...TURNS.map((turn) => {
      let sum = 0;
      for (let y = 0; y < CELLS; y++) for (let x = 0; x < CELLS; x++) sum += a.values[from[turn](x, y)] * b.values[y * CELLS + x];
      return sum / (CELLS * CELLS);
    }),
  );
}
