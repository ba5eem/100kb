// What becomes of the QR codes in a picture: pieces go to the receiver, and the page learns what is in view.

import { toHex } from '../../sender/src/core/bytes.js';
import { inflateRaw } from '../../sender/src/core/inflate.js';
import { Receiver } from '../../sender/src/core/receiver.js';
import { FinishedTransfer } from './finished.js';
import { textOf } from './text.js';

/**
 * What a code can be, the most telling last. When there are several in a picture, the best one counts: beside the
 * moving code there may be a sticker with a code of its own, or a second sender.
 *   'other'       a QR code that is not ours
 *   'unreadable'  a code that is blurred, cut off, or two at once
 *   'newer'       one of a sender this page is too old for
 *   'finished'    one of the file that arrived last
 *   'foreign'     a piece of another transfer than the one in progress; the receiver follows if they go on
 *   'piece'       a piece of the transfer in progress
 */
const SIGHTS = ['other', 'unreadable', 'newer', 'finished', 'foreign', 'piece'];

/** The length of one side of a code in the picture, in pixels. */
function sideOf({ topLeft, topRight, bottomRight, bottomLeft }) {
  const length = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  return (length(topLeft, topRight) + length(topRight, bottomRight) + length(bottomRight, bottomLeft) + length(bottomLeft, topLeft)) / 4;
}

/** QR version 1 to 40 -> modules on one side; 0 when it is unknown. */
function modulesOf(code) {
  const version = Number.parseInt(code.version, 10);
  return version >= 1 && version <= 40 ? 17 + 4 * version : 0;
}

export class Intake {
  constructor() {
    this.receiver = new Receiver({ inflateRaw });
    this.finished = null; // the transfer that was received last, while its code may still be in view
    this.lastText = ''; // of the last code of a transfer. One that says the same again is still that code
  }

  /** Starts over, for another transfer. With `holdBack`, not for the file that has just arrived while its code stays in view. */
  next(holdBack, now) {
    this.finished = holdBack && this.receiver.result ? new FinishedTransfer(this.receiver.progress, now) : null;
    this.receiver.reset();
  }

  /** Holds nothing back any more. */
  release() {
    this.finished = null;
  }

  /**
   * @param {Array<{isValid: boolean, text: string, version: string, position: object}>} codes  all in one picture
   * @param {number} now  in milliseconds
   * @returns {{sight: string}}  'nothing' or one of SIGHTS. With it come the size of the code, as `side` in pixels
   *   and `modules`, and `isRepeat` when it is still the same code of a transfer as before. A piece has
   *   `progress`, and `isNew` when it was still missing; the last one also has `file`, or `failure`
   */
  look(codes, now) {
    let best = null;
    let code = null;
    for (const next of codes) {
      const answer = this.take(next, now);
      if (!best || answer.isNew || SIGHTS.indexOf(answer.sight) > SIGHTS.indexOf(best.sight)) {
        best = answer;
        code = next;
      }
      if (answer.isNew) break;
    }
    if (!best) return { sight: 'nothing' };
    const isRepeat = code.text === this.lastText;
    if (best.sight === 'piece' || best.sight === 'foreign') this.lastText = code.text;
    return { ...best, isRepeat, side: sideOf(code.position), modules: modulesOf(code) };
  }

  take(code, now) {
    if (!code.isValid) return { sight: 'unreadable' };
    if (this.finished) {
      if (this.finished.isStillShown(code.text, now)) return { sight: 'finished' };
      if (this.finished.isOver) this.finished = null;
    }
    const { kind, result, error } = this.receiver.ingest(code.text);
    if (kind === 'ignored') return { sight: 'other' };
    if (kind === 'unsupported') return { sight: 'newer' };
    if (kind === 'foreign') return { sight: 'foreign' };
    const piece = { sight: 'piece', isNew: kind !== 'duplicate' && kind !== 'redundant', progress: this.receiver.progress };
    if (kind === 'failed') piece.failure = error;
    if (kind === 'complete') {
      const { safeName, mime, content, sha256, compressed } = result;
      piece.file = { name: safeName, type: mime, bytes: content.buffer, sha256: toHex(sha256), compressed, text: textOf(content) };
    }
    return piece;
  }
}
