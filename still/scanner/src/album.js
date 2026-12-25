// The last photos in which the picture was found, for the people who improve the scanner: untouched, in the layout that
// still/sim/read-shots.mjs reads, so that a scan from a real phone can be repeated on a desk.

import { crc32, utf8 } from '../../../sender/src/core/bytes.js';
import { areaAround } from './geometry.js';

/** So many photos are kept that were added up … */
const KEPT = 4;
/** … and, as long as there is none, so many of those that were refused: they show why. */
const KEPT_REFUSED = 2;
/** The room around the picture that is saved with it, as a share of its width. */
const ROOM_AROUND = 0.05;
/** So many bytes of photos are saved at most. The file has to get from the phone to those people, and GitHub takes no more than 25 MB. */
const LARGEST = 24e6;

/**
 * A photo as it is kept.
 * @typedef {object} Shot
 * @property {ArrayBuffer} data
 * @property {{format: 'NV12' | 'I420', width: number, height: number, layout: {offset: number, stride: number}[], bt601: boolean, limited: boolean}} frame
 * @property {{x: number, y: number}[]} marks  the middles of the corner marks in it
 * @property {{x: number, y: number}} origin  where the photo was in the frame of the camera
 * @property {object} facts  what else is known about it
 */

export class Album {
  /** @type {Shot[]} */
  shots = [];
  #areRefused = false;

  /**
   * Keeps a photo if it is worth it.
   * @param {Shot} shot
   * @param {boolean} isAdded  the reader has added it up
   * @returns {ArrayBuffer[]}  the buffers that are not needed any more, perhaps its own
   */
  keep(shot, isAdded) {
    const free = [];
    if (isAdded && this.#areRefused) free.push(...this.shots.splice(0));
    if (!isAdded && this.shots.length && !this.#areRefused) return [shot.data];
    this.#areRefused = !isAdded;
    this.shots.push(shot);
    while (this.shots.length > (isAdded ? KEPT : KEPT_REFUSED)) free.push(this.shots.shift());
    return free.map(({ data }) => data);
  }

  clear() {
    this.shots = [];
  }
}

/** The part of a photo that holds the picture, as NV12 without gaps: brightness, then Cb and Cr in turns at half the size. */
function planesWriter({ data, frame }, { x, y, width, height }) {
  const from = new Uint8Array(data);
  const [light, cb, cr] = frame.layout;
  const write = (out) => {
    for (let row = 0; row < height; row++) {
      const at = light.offset + (y + row) * light.stride + x;
      out.set(from.subarray(at, at + width), row * width);
    }
    for (let row = 0; row < height / 2; row++) {
      const start = width * (height + row);
      if (frame.format === 'NV12') {
        const at = cb.offset + (y / 2 + row) * cb.stride + x;
        out.set(from.subarray(at, at + width), start);
      } else {
        const atCb = cb.offset + (y / 2 + row) * cb.stride + x / 2;
        const atCr = cr.offset + (y / 2 + row) * cr.stride + x / 2;
        for (let i = 0; i < width / 2; i++) {
          out[start + 2 * i] = from[atCb + i];
          out[start + 2 * i + 1] = from[atCr + i];
        }
      }
    }
  };
  return { length: (width * height * 3) / 2, write };
}

/** The same photo as a camera would have delivered it, for one that had to be read through a canvas: RGBA becomes NV12. */
export function planesOf(rgba, width, height) {
  const w = width & ~1;
  const h = height & ~1;
  const data = new Uint8Array((w * h * 3) / 2);
  for (let y = 0; y < h; y += 2) {
    for (let x = 0; x < w; x += 2) {
      let u = 0;
      let v = 0;
      for (let k = 0; k < 4; k++) {
        const at = 4 * ((y + (k >> 1)) * width + x + (k & 1));
        const light = 0.299 * rgba[at] + 0.587 * rgba[at + 1] + 0.114 * rgba[at + 2];
        data[(y + (k >> 1)) * w + x + (k & 1)] = light + 0.5;
        u += rgba[at + 2] - light;
        v += rgba[at] - light;
      }
      const at = w * (h + y / 2) + x;
      data[at] = Math.max(0, Math.min(255, 128.5 + u / 4 / 1.772));
      data[at + 1] = Math.max(0, Math.min(255, 128.5 + v / 4 / 1.402));
    }
  }
  const layout = [{ offset: 0, stride: w }, { offset: w * h, stride: w }];
  return { data: data.buffer, frame: { format: 'NV12', width: w, height: h, layout, bt601: true, limited: false } };
}

/** MS-DOS date and time, as zip files store them. */
function dosTime(date) {
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  const day = ((Math.max(1980, date.getFullYear()) - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return { time, day };
}

/**
 * A zip file whose files are not compressed. They are written straight into it, because photos are large.
 * @param {Array<{name: string, length: number, write: (out: Uint8Array) => void}>} files
 * @returns {Uint8Array}
 */
export function zipOf(files, modified = new Date()) {
  const entries = files.map((file) => ({ ...file, nameBytes: utf8(file.name) }));
  const total = entries.reduce((sum, { nameBytes, length }) => sum + 30 + 46 + 2 * nameBytes.length + length, 22);
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  const { time, day } = dosTime(modified);
  /** The fields that the header of a file and its line in the directory at the end have in common. */
  const describe = (at, { crc, length, nameBytes }) => {
    view.setUint16(at, 20, true); // version needed to extract: 2.0
    view.setUint16(at + 2, 0x0800, true); // the name is UTF-8
    view.setUint16(at + 6, time, true); // the method before it is 0: stored
    view.setUint16(at + 8, day, true);
    view.setUint32(at + 10, crc, true);
    view.setUint32(at + 14, length, true);
    view.setUint32(at + 18, length, true);
    view.setUint16(at + 22, nameBytes.length, true);
  };
  let at = 0;
  for (const entry of entries) {
    const { nameBytes, length, write } = entry;
    const start = at + 30 + nameBytes.length;
    const content = out.subarray(start, start + length);
    write(content);
    entry.at = at;
    entry.crc = crc32(content);
    view.setUint32(at, 0x04034b50, true);
    describe(at + 4, entry);
    out.set(nameBytes, at + 30);
    at = start + length;
  }
  const directoryAt = at;
  for (const entry of entries) {
    view.setUint32(at, 0x02014b50, true);
    view.setUint16(at + 4, 0x031e, true); // made by: Unix, zip 3.0
    describe(at + 6, entry);
    view.setUint32(at + 38, 0o100644 * 0x10000, true); // an ordinary file
    view.setUint32(at + 42, entry.at, true);
    out.set(entry.nameBytes, at + 46);
    at += 46 + entry.nameBytes.length;
  }
  view.setUint32(at, 0x06054b50, true);
  view.setUint16(at + 8, entries.length, true);
  view.setUint16(at + 10, entries.length, true);
  view.setUint32(at + 12, at - directoryAt, true);
  view.setUint32(at + 16, directoryAt, true);
  return out;
}

const textFile = (name, value) => {
  const bytes = utf8(`${JSON.stringify(value, null, 2)}\n`);
  return { name, length: bytes.length, write: (out) => out.set(bytes) };
};

/**
 * One file with everything: the photos, shots.json that says how to read them, and the report.
 * @param {Shot[]} taken  the newest ones that fit are in the file, and at least one
 * @param {object} report
 */
export function testPictures(taken, report, { now = new Date(), largest = LARGEST } = {}) {
  const shots = [];
  const areas = [];
  let size = 0;
  for (const shot of [...taken].reverse()) {
    const area = areaAround(shot.marks, shot.frame.width, shot.frame.height, ROOM_AROUND);
    size += (area.width * area.height * 3) / 2;
    if (shots.length && size > largest) break;
    shots.unshift(shot);
    areas.unshift(area);
  }
  const photos = shots.map((shot, i) => ({ name: `shot-${i + 1}.nv12`, ...planesWriter(shot, areas[i]) }));
  const { bt601, limited } = shots[shots.length - 1].frame;
  const tenths = (n) => Math.round(10 * n) / 10;
  const list = {
    format: 'NV12',
    bt601,
    limited,
    shots: shots.map(({ marks, origin, facts }, i) => {
      const { x, y, width, height } = areas[i];
      return {
        file: photos[i].name,
        width,
        height,
        // where this part was in the frame of the camera, and where the middles of the corner marks are in it
        x: origin.x + x,
        y: origin.y + y,
        marks: marks.map((mark) => [tenths(mark.x - x), tenths(mark.y - y)]),
        ...facts,
      };
    }),
  };
  const two = (n) => String(n).padStart(2, '0');
  const date = [now.getFullYear(), two(now.getMonth() + 1), two(now.getDate()), two(now.getHours()) + two(now.getMinutes())].join('-');
  return {
    name: `lux-test-${date}.zip`,
    type: 'application/zip',
    bytes: zipOf([...photos, textFile('shots.json', list), textFile('report.json', report)], now),
  };
}
