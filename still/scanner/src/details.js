// What is folded away at the bottom of the page: in numbers, how the scan went. Copied and sent, they tell the people who improve the
// scanner what a real camera has delivered.

import { grouped } from '../../../scanner/src/describe.js';

/** The middle one of a list of numbers, 0 when there are none. */
export function median(numbers) {
  if (!numbers.length) return 0;
  const sorted = Float64Array.from(numbers).sort();
  return (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2;
}

const rounded = (n, digits = 2) => Number(n.toFixed(digits));
const colours = ({ red, green, blue }) => `red ${rounded(red)}, green ${rounded(green)}, blue ${rounded(blue)}`;
const milliseconds = (ms) => (ms < 995 ? `${Math.round(ms)} ms` : `${rounded(ms / 1000, 1)} s`);

/** The numbers of an answer of the reader that say how good the photo was, short enough to keep many of them. */
export function trace({ state, scale = 0, match = 0, sharpness, ms }) {
  const { red = 0, green = 0, blue = 0 } = sharpness || {};
  return [state, rounded(scale), rounded(match), rounded(red), rounded(green), rounded(blue), Math.round(ms)];
}

/**
 * @typedef {object} Facts
 * @property {string} build
 * @property {string} browser
 * @property {string} screen
 * @property {object | null} camera     see Camera.describe()
 * @property {number} frames            pictures that the camera has shown
 * @property {{nothing: number, seen: number, poor: number, added: number}} photos  what became of the ones that were read
 * @property {{copy: number, add: number, solve: number}} ms  medians
 * @property {object | null} pixels     how the pixels were read, see FramePump: its way, format, turn and lastFailure
 * @property {object | null} photo      the last photo from the library, see PhotoReader.read()
 * @property {object | null} last       the last answer to a photo with the picture, see Reading.add()
 * @property {number} count             photos added up
 * @property {number} bits              see StillReader.info, as is `need`
 * @property {number} need
 * @property {string} error
 */

/**
 * What the page shows.
 * @param {Facts} facts
 * @returns {[string, string][]}
 */
export function rowsOf({ build, camera, frames, photos, ms, pixels, photo, last, bits, need, error }) {
  const rows = [];
  const read = Object.values(photos).reduce((sum, n) => sum + n, 0);
  if (camera) {
    const { label, width, height, frameRate, zoom, nearest } = camera;
    const facts = [label, `${width} × ${height}`, frameRate && `${Math.round(frameRate)} a second`, zoom ? `zoom ${rounded(zoom)}` : 'no zoom', nearest ? `focus from ${rounded(nearest)} m` : 'focus limit unknown'];
    rows.push(['Camera', facts.filter(Boolean).join(', ')]);
  } else rows.push(['Camera', 'Not started']);
  if (frames) rows.push(['Frames', `${grouped(frames)} shown, ${grouped(read)} read`]);
  if (read) {
    const refused = photos.seen + photos.poor;
    rows.push(['Photos', `${grouped(photos.added)} added, ${grouped(refused)} refused, ${grouped(photos.nothing)} without the picture`]);
  }
  if (ms.add) {
    const times = [ms.copy && `copying ${milliseconds(ms.copy)}`, `adding ${milliseconds(ms.add)}`, ms.solve && `solving ${milliseconds(ms.solve)}`];
    rows.push(['Times', times.filter(Boolean).join(', ')]);
  }
  if (pixels && pixels.format) {
    const { way, format, turn } = pixels;
    const meaning = [format.matrix || 'matrix unknown', format.fullRange === null ? 'range unknown' : format.fullRange ? 'full range' : 'limited range'];
    const how = way === 'planes' ? [format.format, `${format.width} × ${format.height}`, ...meaning, turn ? `turned by ${turn}°` : ''] : ['through a canvas', `${format.width} × ${format.height}`];
    rows.push(['Pixels', how.filter(Boolean).join(', ')]);
  }
  if (photo) rows.push(['Last photo', `${[photo.kind, `${photo.size.width} × ${photo.size.height}`].filter(Boolean).join(', ')}, read at ${rounded(100 * photo.scale, 0)} %`]);
  if (last) {
    if (last.scale) rows.push(['Scale', `${rounded(last.scale)} camera pixels per module`]); // unknown when the zoom has just been changed
    if (last.sharpness) rows.push(['Sharpness', colours(last.sharpness)]);
    if (last.light) rows.push(['Light', colours(last.light)]);
    if (last.classIndex !== undefined) rows.push(['Class', String(last.classIndex)]);
  }
  if (need) rows.push(['Signal', `${rounded(bits)} of ${rounded(need)} bits per module`]);
  rows.push(['This page', `Build ${build}`]);
  if (error) rows.push(['Last error', error]);
  return rows;
}

/**
 * What "Copy these details" copies: the same, and below it on one line what only the people who improve the scanner can use.
 * @param {Facts} facts
 * @param {object} more
 */
export function textOf(facts, more) {
  const lines = rowsOf(facts).map(([name, value]) => `${name}: ${value}`);
  return ['Lux scanner', ...lines, `Browser: ${facts.browser}`, `Screen: ${facts.screen}`, JSON.stringify(more)].join('\n');
}
