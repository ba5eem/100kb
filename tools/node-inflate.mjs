// The raw-DEFLATE decoder the JavaScript reference receiver uses under Node (tests and vector generation).
// The receiver that matters, the iOS app, has its own decoder in ios/AGQRKit/Sources/AGQRKit/Inflate.swift;
// both follow the same rule: never produce more than the envelope declares, and the stream must end
// exactly where the blob ends.

import zlib from 'node:zlib';

/**
 * @param {Uint8Array} data            one raw DEFLATE stream (RFC 1951)
 * @param {number}     originalLength  the size the envelope declares; decoding fails rather than exceed it
 * @returns {Uint8Array}
 */
export function inflateRawStrict(data, originalLength) {
  const { buffer, engine } = zlib.inflateRawSync(data, { info: true, maxOutputLength: Math.max(1, originalLength) });
  if (engine.bytesWritten !== data.length) throw new Error('data after the end of the DEFLATE stream');
  return new Uint8Array(buffer);
}
