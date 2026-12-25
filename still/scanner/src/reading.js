// What becomes of each photo: it is added to those before it, the content is tried for, and the page learns how far it is.

import { ADDED, NOTHING, POOR, SEEN } from '../../js/reader.js';
import { toHex, unpackPayload } from '../../js/payload.js';
import { inflateRaw } from '../../../sender/src/core/inflate.js';
import { textOf } from '../../../scanner/src/text.js';
import { CLASSES } from '../../js/lux.js';
import { LIMITS } from './advice.js';
import { lightOf } from './light.js';

/** nothing: no picture in the photo. seen: too small or too blurred. poor: too poor to help. added: it helped. */
const STATES = { [NOTHING]: 'nothing', [SEEN]: 'seen', [ADDED]: 'added', [POOR]: 'poor' };

/** The signal has risen when it is higher by this much, as a share of what is needed. */
const RISE = 0.01;

/** Numbers that the page can work with: the reader is allowed to have none. */
const number = (n) => (Number.isFinite(n) ? n : 0);

export class Reading {
  /** @param {import('../../js/reader.js').StillReader} reader */
  constructor(reader) {
    this.reader = reader;
    this.startOver();
  }

  /** Forgets all photos. */
  startOver() {
    this.reader.reset();
    this.#begin();
  }

  #begin() {
    this.count = 0; // photos added up
    this.signal = 0; // the best share of what is needed that has got through, 0 … 1 and a little more
    this.level = 0; // what the signal was when it last rose
    this.roseAt = 0; // how many photos there were then
    this.isGood = false; // the last photo is large and sharp enough to try for the content
  }

  /** How far it is, for every answer. */
  get progress() {
    return { count: this.count, signal: this.signal, sinceRise: this.count - this.roseAt };
  }

  /**
   * Adds a photo.
   * @param {{data: Uint8Array, width: number, height: number, frame?: object}} picture  RGBA, or with `frame` the planes of a
   *        camera frame, as StillReader.addPlanes takes them
   * @returns {{state: 'nothing'|'seen'|'poor'|'added', count: number, signal: number, sinceRise: number}}  When there is a
   *          picture in the photo, also `marks`, `scale`, `match`, `light` and `sharpness` (null when it is not known)
   */
  add({ data, width, height, frame }) {
    const { reader } = this;
    const state = STATES[frame ? reader.addPlanes(data, frame) : reader.addRgba(data, width, height)];
    if (state === 'nothing') return { state, ...this.progress }; // everything else in reader.info is still about the photo before
    const { scale, match, corners, sharpness, count, classIndex } = reader.info;
    if (state === 'added') {
      if (count <= this.count) this.#begin(); // another picture has come into view
      this.count = count;
    }
    const isKnown = state === 'added' && Object.values(sharpness).some((share) => share > 0);
    const answer = {
      state,
      marks: corners,
      scale: number(scale),
      match: number(match),
      light: lightOf({ data, width, height, frame }, corners),
      sharpness: isKnown ? sharpness : null,
      ...this.progress,
    };
    if (state !== 'added') return answer;
    const best = isKnown ? Math.max(...Object.values(sharpness)) : 1;
    const scaleWanted = 1 + ((LIMITS.tryScale - 1) * CLASSES[classIndex].bytes) / CLASSES[0].bytes;
    this.isGood = answer.scale >= scaleWanted && best >= LIMITS.trySharpness;
    return { ...answer, classIndex };
  }

  /**
   * Whether solve() should be called after the photo that has just been added.
   * @param {boolean} isLive  more photos will come by themselves, and better ones perhaps
   * @param {boolean} isLast  no other photo follows, and all patience is asked for next: a try before that would be the same work twice
   */
  isTimeToSolve(isLive, isLast = false) {
    const isWorthIt = !isLive || this.isGood || this.count >= LIMITS.tryAnyway;
    return isWorthIt && !isLast && this.reader.isTimeToSolve;
  }

  /**
   * Tries to get the content out of the photos so far. If something comes out that does not pass the check, everything starts over.
   * @param {boolean} isPatient  no other photo follows by itself, so it goes on for as long as it gets anywhere at all
   * @param {((progress: object) => void) | null} onProgress  A blurred photo takes many seconds. This is called again and again in that
   *        time, with how far it has come
   * @returns {{isDone: boolean, bits: number, need: number, most: number, file?: object, failure?: string}}  and the progress. bits, need:
   *          see StillReader.info. most: the bits per module that a picture of this class shows
   */
  solve(isPatient = false, onProgress = null) {
    const isDone = this.reader.solve(isPatient ? 4 : 3, (turn) => {
      this.#noteSignal();
      if (onProgress) onProgress({ turn, ...this.progress });
    });
    const { bits, need } = this.#noteSignal();
    const { bits: perColour = 0 } = CLASSES[this.reader.info.classIndex] || {};
    const most = 3 * perColour; // red, green and blue
    if (!isDone) return { isDone, bits, need, most, ...this.progress };
    try {
      const { safeName, mime, content, sha256, compressed } = unpackPayload(this.reader.payload(), inflateRaw);
      const hash = toHex(sha256);
      const nameless = `-${hash.slice(0, 8)}.bin`; // the envelope is the one of the animated code, and calls a file without a name after it
      const name = safeName === `agqr${nameless}` ? `lux${nameless}` : safeName;
      const file = { name, type: mime, bytes: content.buffer, sha256: hash, compressed, text: textOf(content) };
      return { isDone, bits, need, most, file, ...this.progress };
    } catch (error) {
      this.startOver();
      return { isDone: false, bits, need, most, failure: error.code || String(error), ...this.progress };
    }
  }

  /** Takes what the reader says about the bits that have got through. */
  #noteSignal() {
    const bits = number(this.reader.info.bits);
    const need = number(this.reader.info.need);
    const reached = need > 0 ? bits / need : 0;
    if (reached >= this.level + RISE) {
      this.level = reached;
      this.roseAt = this.count;
    }
    this.signal = Math.max(this.signal, reached);
    return { bits, need };
  }

  /**
   * Where the picture is in a photo that is too large to be read in one piece. Nothing may be added up here, so the reader is
   * given the photo in a mirror: the corner marks look the same in it, and nothing else fits.
   * @param {{data: Uint8Array, width: number, height: number}} picture  RGBA, mirrored
   * @returns {{x: number, y: number}[] | null}  the middles of the corner marks as they are without the mirror
   */
  search({ data, width, height }) {
    if (this.reader.addRgba(data, width, height) === NOTHING) return null;
    return this.reader.info.corners.map(({ x, y }) => ({ x: width - x, y })).reverse();
  }

  /** What the reader can say about the photos so far, for the people who improve it. Readers that cannot say it have none. */
  measure() {
    if (typeof this.reader.measure !== 'function') return null;
    // as plain values: a view into the reader's memory would take all of that memory with it to the page
    return JSON.parse(JSON.stringify(this.reader.measure() ?? null, (_, value) => (ArrayBuffer.isView(value) ? Array.from(value) : value)));
  }
}
