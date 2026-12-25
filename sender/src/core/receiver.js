// Reference receiver: the same state machine the iOS app runs (ios/AGQRKit TransferSession).
// Feed it the text of every QR code the camera decodes, in any order, with any repeats or gaps.

import { sha256, readU32 } from './bytes.js';
import { inspectFrameDigits } from './frame.js';
import { FountainDecoder } from './fountain.js';
import { parseEnvelope } from './envelope.js';

/**
 * The receiver abandons the transfer in progress once it has seen this many DIFFERENT frames of one other
 * transfer without a single NEW frame of its own in between (the sender moved on to another file or density).
 */
export const SWITCH_AFTER_FOREIGN_FRAMES = 4;
/** For how many other transfers those frames are counted at the same time; the oldest makes room. */
export const FOREIGN_TRANSFERS_REMEMBERED = 4;
/** How many frame numbers the receiver remembers for telling repeats from new frames. */
export const SEEN_LIMIT = 65536;

export class Receiver {
  /** @param {{inflateRaw?: (deflated: Uint8Array, originalLength: number) => Uint8Array}} [options] */
  constructor({ inflateRaw } = {}) {
    this.inflateRaw = inflateRaw;
    this.reset();
  }

  reset() {
    this.session = null; // { key, sessionId, blobLength, blockSize, blockCount, decoder, seen }
    this.result = null;
    this.error = null;
    this.foreign = new Map(); // key of another transfer -> the frame numbers seen of it
    this.stats = { accepted: 0, redundant: 0, duplicate: 0, foreign: 0, unsupported: 0, ignored: 0 };
  }

  get progress() {
    if (!this.session) return null;
    const { blockCount, blobLength, blockSize, sessionId, decoder } = this.session;
    return { sessionId, blobLength, blockSize, blockCount, rank: decoder.rank, fraction: decoder.rank / blockCount };
  }

  /**
   * @param {string} digits  text of one scanned QR code
   * @returns {{kind: 'ignored'|'unsupported'|'foreign'|'duplicate'|'redundant'|'accepted'|'complete'|'failed'|'done'}}
   */
  ingest(digits) {
    if (this.result || this.error) return { kind: 'done' };
    const inspected = inspectFrameDigits(digits);
    if (inspected.kind === 'unsupported') {
      this.stats.unsupported++;
      return { kind: 'unsupported', version: inspected.version };
    }
    if (inspected.kind !== 'frame') {
      this.stats.ignored++;
      return { kind: 'ignored' };
    }
    const frame = inspected.frame;
    const key = `${frame.sessionId}:${frame.blobLength}:${frame.blockSize}`;
    if (this.session && key !== this.session.key) {
      this.stats.foreign++;
      if (!this.foreign.has(key)) {
        if (this.foreign.size >= FOREIGN_TRANSFERS_REMEMBERED) this.foreign.delete(this.foreign.keys().next().value);
        this.foreign.set(key, new Set());
      }
      const seqs = this.foreign.get(key).add(frame.seq);
      if (seqs.size < SWITCH_AFTER_FOREIGN_FRAMES) return { kind: 'foreign' };
      this.session = null; // the sender moved on to another transfer: follow it
    }
    if (!this.session) {
      this.session = {
        key,
        sessionId: frame.sessionId,
        blobLength: frame.blobLength,
        blockSize: frame.blockSize,
        blockCount: frame.blockCount,
        decoder: new FountainDecoder(frame.blockCount, frame.blockSize),
        seen: new Set(),
      };
    }
    const { decoder, seen } = this.session;
    if (seen.has(frame.seq)) {
      this.stats.duplicate++;
      return { kind: 'duplicate' };
    }
    // Only a new frame shows that the sender is still on this transfer: a still code that was read first
    // repeats for ever, and must not hold up the one running next to it.
    this.foreign.clear();
    if (seen.size >= SEEN_LIMIT) seen.clear(); // a forgotten repeat is still harmless: it adds no rank
    seen.add(frame.seq);
    if (!decoder.add(frame.seq, frame.payload)) {
      this.stats.redundant++;
      return { kind: 'redundant' };
    }
    this.stats.accepted++;
    if (!decoder.isComplete) return { kind: 'accepted' };
    return this.finish();
  }

  finish() {
    try {
      const blob = this.session.decoder.solve().subarray(0, this.session.blobLength);
      if (readU32(sha256(blob), 0) !== this.session.sessionId) throw new Error('blob checksum mismatch: the transfer is corrupt');
      this.result = parseEnvelope(blob, this.inflateRaw);
      return { kind: 'complete', result: this.result };
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
      return { kind: 'failed', error: this.error };
    }
  }
}
