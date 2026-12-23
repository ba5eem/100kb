// The sender usually still shows the file that has just arrived. Without this it would simply arrive again when
// the next scan starts. It is accepted again once its code has been out of view for a moment, as in the iPhone
// app (Receiver.resetForAnother in ios/AGQRKit/Sources/AGQRKit/Receiver.swift).

import { inspectFrameDigits } from '../../sender/src/core/frame.js';

/** The code has to be out of view for this long, in milliseconds. */
export const HOLD_MS = 2000;
/** The camera needs a moment to find the code, so the first sight of it may come this late. */
export const FIRST_SIGHT_MS = 5000;

export class FinishedTransfer {
  /** @param {{sessionId: number, blobLength: number}} transfer */
  constructor({ sessionId, blobLength }) {
    this.sessionId = sessionId;
    this.blobLength = blobLength;
    this.heldUntil = null; // set by the first code of any kind that is read
    this.isOver = false; // true once another transfer, or this one after a pause, has been seen
  }

  /** Whether the code just read belongs to the finished transfer and has been in view all along. */
  isStillShown(digits, now) {
    const { kind, frame } = inspectFrameDigits(digits);
    if (kind !== 'frame' || this.isOver) return false;
    if (this.heldUntil === null) this.heldUntil = now + FIRST_SIGHT_MS;
    if (frame.sessionId !== this.sessionId || frame.blobLength !== this.blobLength || now > this.heldUntil) {
      this.isOver = true;
      return false;
    }
    this.heldUntil = now + HOLD_MS;
    return true;
  }
}
