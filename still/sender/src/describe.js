// What the page says, as plain values: app.js only puts them on the page.

/** Content of this size always fits, whatever its name and type are. */
export const LIMIT = 102400;

/**
 * How demanding each class of picture is for the camera, the fullest first. In simulated photos where the first takes three, the
 * second takes two and the others one; from twice as far away, only the last one can still be read.
 */
const DEMANDS = [
  ['Full', 'Needs a close, sharp look and a little patience.'],
  ['Nearly full', 'Needs a close, sharp look and a steady hand.'],
  ['Fairly full', 'Needs a sharp look and a steady hand.'],
  ['Half full', 'Reads well when it is sharp.'],
  ['Light', 'Easy to read when it is sharp.'],
  ['Sturdy', 'Easy to read, even from further away.'],
];

/** @returns {{grade: string, needs: string}} */
export function demand(classIndex) {
  const [grade, needs] = DEMANDS[classIndex];
  return { grade, needs };
}

export function grouped(number) {
  return number.toLocaleString('en-US');
}

/** "102,400 bytes" */
export function inBytes(number) {
  return `${grouped(number)} ${number === 1 ? 'byte' : 'bytes'}`;
}

/**
 * Why something does not fit into a picture.
 * @param {string} what  its name, or what else to call it: "this text"
 * @param {number} size
 * @param {number | null} [compressed]  its size after compression, null when that would not be smaller; left out when it is so large
 *                                      that nobody has tried
 */
export function tooLarge(what, size, compressed) {
  const has = `Too large: ${what} has ${inBytes(size)}`;
  const most = `At most ${grouped(LIMIT)} fit into one picture`;
  if (compressed === undefined) return `${has}. ${most}, after compression.`;
  if (compressed === null) return `${has}, and compression does not make it smaller. ${most}.`;
  return `${has}, and ${grouped(compressed)} after compression. ${most}.`;
}

/**
 * What the person should know about how the picture is drawn, '' when all is well.
 * @param {{isFull: boolean, isCut: boolean}} drawn  see fit() in placement.js
 * @param {{isZoomed?: boolean, isLow?: boolean, isWholeScreen?: boolean, pinch?: number}} window  isZoomed: see placement.js; isLow: it is
 *        wider than high; isWholeScreen: it cannot be made wider, as on a phone; pinch: how much two fingers have enlarged the page
 */
export function drawingNote({ isFull, isCut }, { isZoomed = false, isLow = false, isWholeScreen = false, pinch = 1 }) {
  const small = 'for the full size, so the picture is smaller and harder to read.';
  if (Math.abs(pinch - 1) > 0.01) return 'The page is zoomed. Pinch it back to its normal size, or the picture is not sharp.';
  if (isZoomed) return 'The browser zoom is not at 100\u00a0%. Set it back to 100\u00a0%, so that the picture has its right size.';
  if (isCut) return 'This window is smaller than the picture. A part of it is missing, and it cannot be read. Make the window larger.';
  if (!isFull && isLow) return `This window is too low ${small} Make it higher, or hold the phone upright.`;
  if (!isFull && isWholeScreen) return `This screen is too narrow ${small} A larger one helps.`;
  if (!isFull) return `This window is too narrow ${small} Make it wider.`;
  return '';
}

/** Of longer names, only the beginning and the ending (".pdf") are kept: 60 characters of four bytes each are safe on every disk. */
const LONGEST_NAME = 60;

function cut(name, mark) {
  const characters = Array.from(name);
  if (characters.length <= LONGEST_NAME) return name;
  const dot = characters.lastIndexOf('.');
  const ending = dot > 0 && characters.length - dot <= 16 ? characters.slice(dot) : [];
  return characters.slice(0, LONGEST_NAME - ending.length).join('') + mark + ending.join('');
}

/** Characters that draw nothing, and can hide the text around them or turn it round. Those that join letters may stay. */
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;

/** The name of a file as the page shows it. '' when nothing of it can be seen. */
export function shownName(name) {
  return cut(name.replace(HIDDEN, '').trim(), '…');
}

/** The name of the file with the picture: "report.pdf.lux.png" */
export function pictureName(name) {
  // a dot at the beginning would hide the file
  const safe = name.replace(HIDDEN, '').replace(/[\\/:*?"<>|]/g, '_').trim().replace(/^\.+/, '_');
  return `${cut(safe, '') || 'picture'}.lux.png`;
}
