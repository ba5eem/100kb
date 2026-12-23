// Where the picture stands and how large it is, so that each of its pixels covers the same whole number of screen pixels in both
// directions. Otherwise the browser would have to smear it, and what is smeared here cannot be read by the camera.
//
// `ratio` is window.devicePixelRatio everywhere: the number of screen pixels for each CSS pixel. It need not be a whole number.

import { SIDE } from '../../js/lux.js';

/** Browsers give ratios and sizes with small errors: 1.9999999 is 2. */
const SLACK = 0.001;

/**
 * How large the picture can be drawn: never wider than 380 CSS pixels, and as large as the room allows.
 * @param {number} room  CSS pixels between the walls, in the direction that has fewer
 * @returns {{pixels: number, size: number, isFull: boolean, isCut: boolean}}  pixels: screen pixels for each pixel of the picture;
 *          size: CSS pixels, not always a whole number; isFull: it would not be larger with more room; isCut: not all of it can be seen
 */
export function fit(ratio, room) {
  const most = Math.max(1, Math.floor(ratio + SLACK));
  const possible = Math.floor((room * ratio) / SIDE + SLACK);
  const pixels = Math.max(1, Math.min(most, possible));
  return { pixels, size: (SIDE * pixels) / ratio, isFull: pixels === most, isCut: possible < 1 };
}

/**
 * Whether the zoom of the browser is certainly not at 100 %. Zoomed out, the picture can be half as wide as it should be: a screen with a
 * ratio of 2 has 1.8 at 90 %. But the ratio alone does not tell, because there are screens with 1.8, too. Zoomed in, it is as wide as at
 * 100 % or wider, so that need not be known.
 * @param {{ratio: number, inner: number, outer: number, isMac: boolean}} window  inner, outer: its width without and with its frame, in
 *        CSS pixels; 0 for the second where it says nothing
 */
export function isZoomed({ ratio, inner, outer, isMac }) {
  if (ratio < 1 - SLACK) return true;
  if (outer > 0 && inner > 1.01 * outer) return true; // the frame does not take part in the zoom
  return isMac && ratio > 1 + SLACK && ratio < 2 - SLACK; // the screens of a Mac have 1 or 2
}

/**
 * How far from the wall the picture begins, in one direction: as near to the middle as a whole screen pixel allows.
 * @param {number} wall   where the box around the picture begins, counted from the edge of the window
 * @param {number} width  of that box
 */
export function inset(wall, width, size, ratio) {
  const wanted = wall + Math.max(0, width - size) / 2;
  return Math.round(wanted * ratio) / ratio - wall;
}
