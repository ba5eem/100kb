// Sender side: turns a blob into the endless stream of digit strings that become QR codes.

import { sha256, readU32 } from './bytes.js';
import { bytesForDigits, bytesToDigits } from './digits.js';
import { numericCapacity, modulesWithQuietZone } from './qrcap.js';
import { FountainEncoder, MAX_BLOCKS } from './fountain.js';
import { buildFrame, FRAME_OVERHEAD, MIN_BLOB_LENGTH, MAX_BLOB_LENGTH } from './frame.js';

/** Frame sizes that follow from choosing a QR version (level L, one numeric segment). */
export function frameGeometry(version) {
  const capacityDigits = numericCapacity(version);
  const frameBytes = bytesForDigits(capacityDigits);
  return {
    version,
    capacityDigits,
    frameBytes,
    blockSize: frameBytes - FRAME_OVERHEAD,
    modules: modulesWithQuietZone(version),
  };
}

/** Largest blob (envelope included) a QR version can carry within the protocol limits. */
export function maxBlobLength(version) {
  return Math.min(MAX_BLOB_LENGTH, Math.max(0, frameGeometry(version).blockSize) * MAX_BLOCKS);
}

export class Transmission {
  /**
   * @param {Uint8Array} blob     envelope bytes from buildEnvelope()
   * @param {number}     version  QR version 1..40
   */
  constructor(blob, version) {
    this.geometry = frameGeometry(version);
    if (this.geometry.blockSize < 1) throw new RangeError(`QR version ${version} is too small to carry a frame`);
    if (!(blob instanceof Uint8Array) || blob.length < MIN_BLOB_LENGTH) throw new RangeError('blob is not an envelope');
    if (blob.length > MAX_BLOB_LENGTH) throw new RangeError('blob is larger than 16 MiB');
    this.encoder = new FountainEncoder(blob, this.geometry.blockSize);
    this.blobLength = blob.length;
    this.blockSize = this.geometry.blockSize;
    this.blockCount = this.encoder.blockCount;
    this.sessionId = readU32(sha256(blob), 0);
  }

  /** Raw bytes of frame `seq` (header + payload + CRC). */
  frameBytes(seq) {
    seq >>>= 0;
    return buildFrame({
      sessionId: this.sessionId,
      blobLength: this.blobLength,
      seq,
      payload: this.encoder.payload(seq),
    });
  }

  /** The text of QR code number `seq`: decimal digits only. */
  frameDigits(seq) {
    return bytesToDigits(this.frameBytes(seq));
  }
}
