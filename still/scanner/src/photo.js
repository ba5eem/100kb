// Reads the picture out of a photo or a screenshot of any size, from the library or from Files.
//
// The photo is decoded once. A large one is looked at in a small version first, then in parts with more and more detail, until the
// reader finds the picture. Then only the area around the picture is read, with all its detail.

import { contextFor } from './frames.js';
import { areaAround } from './geometry.js';

/** The reader looks for the picture in views of at most so many pixels on each side. */
const VIEW_SIDE = 2048;
/** It finds a picture for certain if each of its pixels takes at least so many of the view. */
const SURE = 1.2;
/** A photo with no more pixels than this, and no longer than that, is read as it is, without a search. The reader has no room for more. */
const READ_WHOLE = 4_400_000;
const LONGEST_WHOLE = 8400;

/** The most views of one photo. A screenshot of 48 megapixels needs 42 of them, and none should keep anybody waiting for minutes. */
const MOST_VIEWS = 120;

/** A photo with more pixels than this was made by a camera, and then a picture whose pixels are smaller than the second number is no use. */
const LARGE_PHOTO = 9_000_000;
const USEFUL_IN_PHOTO = 2.4;

/** The reader gets at most so many pixels at once. Its memory is made for that from the start. */
export const MOST_PIXELS = 12_500_000;
/** More detail than so many pixels for each pixel of the picture brings nothing. */
const FINEST = 8;
/** The room around the picture that is read too, as a share of its width. */
const ROOM_AROUND = 0.04;
const PICTURE_SIDE = 380;
/** Photos are made smaller in strips of so many rows. */
const STRIP = 1024;

/** The picture alone takes 50,000 bytes and more. The library of an iPhone now and then hands over some 100 instead of a photo. */
const SMALLEST_FILE = 1000;

/** `code` says what is wrong with a file: 'broken' (what arrived is not a photo) or 'unknown'. */
export class PhotoError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'PhotoError';
    this.code = code;
  }
}

/** What a file is, by its first bytes: its name and type may say anything. '' when it is none of these. */
export function kindOf(bytes) {
  const text = String.fromCharCode(...bytes.subarray(0, 16));
  if (text.startsWith('\xff\xd8\xff')) return 'JPEG';
  if (text.startsWith('\x89PNG')) return 'PNG';
  if (text.startsWith('GIF8')) return 'GIF';
  if (text.startsWith('BM')) return 'BMP';
  if (text.startsWith('II*\0') || text.startsWith('MM\0*')) return 'TIFF'; // DNG too
  if (text.startsWith('RIFF') && text.endsWith('WEBP', 12)) return 'WebP';
  if (text.startsWith('ftyp', 4)) return /^(he|mif1|msf1)/.test(text.slice(8)) ? 'HEIC' : 'AVIF';
  return '';
}

/**
 * The views in which the picture is searched, one after the other: all of the photo first, then parts of it, each time with twice
 * the detail. The parts overlap by as much as the largest picture takes that may have been missed before.
 * @param {{isPhoto?: boolean}} what  whether a camera made it. Then the picture may lie at any angle, and very small ones are left out.
 * @returns {Array<{x: number, y: number, width: number, height: number, scale: number}>}  areas of the photo, and their size in the view
 */
export function viewsOf(width, height, { isPhoto = false } = {}) {
  const smallest = isPhoto ? USEFUL_IN_PHOTO : 1;
  const extent = isPhoto ? 1.45 : 1.1; // the picture's width and height in its own sides, with a little to spare: 1.41 at 45 degrees
  const views = [];
  let scale = Math.min(1, VIEW_SIDE / Math.max(width, height));
  let overlap = 0;
  for (;;) {
    const side = Math.floor(VIEW_SIDE / scale);
    const startsOf = (length) => {
      const steps = Math.max(0, Math.ceil((length - side) / (side - overlap)));
      return Array.from({ length: steps + 1 }, (_, i) => (steps ? Math.floor((i * (length - side)) / steps) : 0));
    };
    const rows = startsOf(height);
    const columns = startsOf(width);
    if (views.length + rows.length * columns.length > MOST_VIEWS) return views;
    for (const y of rows) {
      for (const x of columns) views.push({ x, y, width: Math.min(side, width), height: Math.min(side, height), scale });
    }
    if (scale === 1 || SURE / scale <= smallest) return views;
    overlap = Math.ceil((extent * PICTURE_SIDE * SURE) / scale);
    scale = Math.min(1, 2 * scale);
  }
}

/** How much smaller an area has to be made for the reader, 1 when it can stay as it is. `size`: its pixels for each pixel of the picture. */
export function scaleFor({ width, height }, size) {
  return Math.min(1, FINEST / size, Math.sqrt((0.99 * MOST_PIXELS) / (width * height)));
}

/** The photo as an <img>. */
async function asElement(file) {
  const image = new Image();
  // In a frame without an address of its own, the pixels could not be read out of the canvas otherwise.
  if (self.origin === 'null') image.crossOrigin = 'anonymous';
  image.src = URL.createObjectURL(file);
  try {
    await image.decode();
  } catch (error) {
    letGo(image);
    throw error;
  }
  return image;
}

/** Decodes the photo at its full size. It has to be given back with letGo(). */
async function decode(file) {
  try {
    return await createImageBitmap(file);
  } catch {
    return asElement(file); // there are photos that a browser can only show in this way
  }
}

/** A decoded photo takes up to 200 MB, so it is given back as early as possible. */
function letGo(image) {
  if (typeof image.close === 'function') {
    image.close();
    return;
  }
  URL.revokeObjectURL(image.src);
  image.removeAttribute('src');
}

export class PhotoReader {
  constructor() {
    this.canvas = document.createElement('canvas');
    this.context = contextFor(this.canvas);
  }

  /** The pixels of an area of the photo, `scale` times as large. */
  draw(image, area, scale, { isMirrored = false } = {}) {
    const { canvas, context } = this;
    canvas.width = Math.max(1, Math.round(area.width * scale));
    canvas.height = Math.max(1, Math.round(area.height * scale));
    context.imageSmoothingQuality = 'high';
    if (isMirrored) context.setTransform(-1, 0, 0, 1, canvas.width, 0);
    context.drawImage(image, area.x, area.y, area.width, area.height, 0, 0, canvas.width, canvas.height);
    return this.pixels();
  }

  /**
   * The same, without a loss: Safari takes a large photo at half its detail as soon as it is to be drawn a little smaller. So it is
   * drawn at its own size first, strip by strip.
   */
  drawFine(image, area, scale) {
    if (scale === 1) return this.draw(image, area, 1);
    const { canvas, context } = this;
    canvas.width = Math.round(area.width * scale);
    canvas.height = Math.round(area.height * scale);
    context.imageSmoothingQuality = 'high';
    const strip = document.createElement('canvas');
    strip.width = area.width;
    strip.height = Math.ceil(STRIP / scale) + 16;
    const stripContext = contextFor(strip);
    for (let row = 0; row < canvas.height; row += STRIP) {
      const from = Math.max(0, Math.floor(row / scale) - 8); // the strips overlap, so that no seam is seen
      const rows = Math.min(strip.height, area.height - from);
      stripContext.drawImage(image, area.x, area.y + from, area.width, rows, 0, 0, area.width, rows);
      context.save();
      context.beginPath();
      context.rect(0, row, canvas.width, STRIP);
      context.clip();
      context.drawImage(strip, 0, 0, area.width, rows, 0, from * scale, canvas.width, rows * scale);
      context.restore();
    }
    strip.width = strip.height = 1;
    return this.pixels();
  }

  pixels() {
    const { width, height } = this.canvas;
    return { data: this.context.getImageData(0, 0, width, height).data.buffer, width, height };
  }

  /** Safari sometimes draws a decoded photo as nothing at all. */
  isBlank(image, { width, height }) {
    const { canvas, context } = this;
    canvas.width = canvas.height = 16;
    context.fillStyle = '#f0f';
    context.fillRect(0, 0, 16, 16);
    const before = new Uint32Array(this.pixels().data);
    context.drawImage(image, 0, 0, width, height, 0, 0, 16, 16);
    return new Uint32Array(this.pixels().data).every((pixel, i) => pixel === before[i]);
  }

  /**
   * @param {File} file
   * @param {object} steps
   * @param {(picture: {data: ArrayBuffer, width: number, height: number}) => Promise<{x: number, y: number}[] | null>} steps.search
   *        where the picture is in a view, which is mirrored: the middles of its corner marks as they are without the mirror
   * @param {(image: CanvasImageSource, width: number, height: number) => void} steps.show  shows the photo to the person
   * @returns {Promise<{picture: {data: ArrayBuffer, width: number, height: number} | null, area: object, scale: number, size: object, kind: string}>}
   *          what the reader gets, and which area of the photo that is; `picture` is null when none was found
   * @throws {PhotoError}
   */
  async read(file, { search, show }) {
    if (file.size < SMALLEST_FILE) throw new PhotoError('broken', `only ${file.size} bytes`);
    let kind = '';
    let image;
    try {
      kind = kindOf(new Uint8Array(await file.slice(0, 16).arrayBuffer()));
      image = await decode(file);
    } catch (error) {
      throw new PhotoError('unknown', `${kind || file.type || 'a file'} of ${file.size} bytes: ${error.message || error}`);
    }
    try {
      const size = { width: image.naturalWidth || image.width, height: image.naturalHeight || image.height };
      if (typeof image.close === 'function' && this.isBlank(image, size)) {
        letGo(image);
        image = await asElement(file);
      }
      show(image, size.width, size.height);
      const pixels = size.width * size.height;
      const whole = { x: 0, y: 0, ...size };
      if (pixels <= READ_WHOLE && Math.max(size.width, size.height) <= LONGEST_WHOLE) return { picture: this.draw(image, whole, 1), area: whole, scale: 1, size, kind };
      const isPhoto = pixels > LARGE_PHOTO && ['JPEG', 'HEIC'].includes(kind);
      for (const view of viewsOf(size.width, size.height, { isPhoto })) {
        const found = await search(this.draw(image, view, view.scale, { isMirrored: true }));
        if (!found) continue;
        const marks = found.map(({ x, y }) => ({ x: view.x + x / view.scale, y: view.y + y / view.scale }));
        const area = areaAround(marks, size.width, size.height, ROOM_AROUND);
        const scale = scaleFor(area, Math.hypot(marks[0].x - marks[1].x, marks[0].y - marks[1].y) / PICTURE_SIDE);
        return { picture: this.drawFine(image, area, scale), area, scale, size, kind };
      }
      return { picture: null, area: whole, scale: 1, size, kind };
    } finally {
      letGo(image);
      this.canvas.width = this.canvas.height = 1; // gives its memory back
    }
  }
}
