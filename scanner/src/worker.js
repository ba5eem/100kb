// The scanner's second thread: finds the QR code in each picture and puts the file together from what the codes
// say. One worker does both, picture after picture; each takes it about 10 ms, and a camera takes 30 a second.
//
// It is sent   { type: 'load', wasm }                           the QR reader's WebAssembly, once
//              { type: 'picture', id, transfer, width, height, pixels }   RGBA; `pixels` is an ArrayBuffer
//              { type: 'next', holdBack }                       start over, for another transfer
// and answers  { type: 'loaded' } or { type: 'broken', message }
//              { type: 'answer', id, transfer, ms, sight, … }   see look()

import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import { toHex } from '../../sender/src/core/bytes.js';
import { inflateRaw } from '../../sender/src/core/inflate.js';
import { Receiver } from '../../sender/src/core/receiver.js';
import { FinishedTransfer } from './finished.js';
import { textOf } from './text.js';

const receiver = new Receiver({ inflateRaw });
/** The transfer that was received last, while its code may still be in view. */
let finished = null;

/** How many codes to look for in one picture. More takes longer, so only when a code that is not ours is in view. */
let codesWanted = 1;

/** The length of one side of a code in the picture, in pixels. */
function sideOf({ topLeft, topRight, bottomRight, bottomLeft }) {
  const length = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  return (length(topLeft, topRight) + length(topRight, bottomRight) + length(bottomRight, bottomLeft) + length(bottomLeft, topLeft)) / 4;
}

/** QR version 1 to 40 -> modules on one side. */
function modulesOf(code) {
  const version = Number.parseInt(code.version, 10);
  return version >= 1 && version <= 40 ? 17 + 4 * version : 0;
}

/**
 * Looks at one picture.
 * `sight` is 'nothing' (no code in it), 'unreadable' (a code that is blurred, cut off or two at once), 'other'
 * (a QR code that is not ours), 'finished' (the code of the file that arrived last) or 'piece'. A piece comes
 * with `kind` (see Receiver.ingest) and `progress`; the last one also with `file`, or with `failure`.
 */
async function look({ width, height, pixels }) {
  const codes = await readBarcodes(
    { width, height, data: new Uint8ClampedArray(pixels) },
    {
      formats: ['QRCode'],
      maxNumberOfSymbols: codesWanted,
      returnErrors: true,
      textMode: 'Plain',
      // The code on the screen is dark on white, and the reader finds it at any angle without turning the picture.
      tryRotate: false,
      tryInvert: false,
      tryDownscale: false,
    },
  );
  let answer = { sight: 'nothing' };
  for (const code of codes) {
    const size = { side: sideOf(code.position), modules: modulesOf(code) };
    if (!code.isValid) {
      if (answer.sight === 'nothing') answer = { sight: 'unreadable', ...size };
      continue;
    }
    if (finished) {
      if (finished.isStillShown(code.text, performance.now())) return { sight: 'finished', ...size };
      if (finished.isOver) finished = null;
    }
    const outcome = receiver.ingest(code.text);
    if (outcome.kind === 'ignored') {
      answer = { sight: 'other', ...size };
      continue;
    }
    answer = { sight: 'piece', kind: outcome.kind, progress: receiver.progress, ...size };
    if (outcome.kind === 'failed') answer.failure = outcome.error;
    if (outcome.kind === 'complete') {
      const { safeName, mime, content, sha256, compressed } = outcome.result;
      answer.file = { name: safeName, type: mime, bytes: content.buffer, sha256: toHex(sha256), compressed, text: textOf(content) };
    }
    break;
  }
  codesWanted = answer.sight === 'other' ? 4 : 1;
  return answer;
}

async function handle(message) {
  if (message.type === 'load') {
    try {
      await prepareZXingModule({ overrides: { wasmBinary: message.wasm }, fireImmediately: true });
      self.postMessage({ type: 'loaded' });
    } catch (error) {
      self.postMessage({ type: 'broken', message: String(error) });
    }
  } else if (message.type === 'next') {
    finished = message.holdBack && receiver.result ? new FinishedTransfer(receiver.progress) : null;
    receiver.reset();
  } else if (message.type === 'picture') {
    const started = performance.now();
    let answer;
    try {
      answer = await look(message);
    } catch (error) {
      answer = { sight: 'nothing', error: String(error) };
    }
    self.postMessage({ type: 'answer', id: message.id, transfer: message.transfer, ms: performance.now() - started, ...answer }, answer.file ? [answer.file.bytes] : []);
  }
}

let queue = Promise.resolve();
self.onmessage = ({ data }) => {
  queue = queue.then(() => handle(data));
};
