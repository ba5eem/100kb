// The scanner's second thread: finds the QR codes in each picture and puts the file together from what they say.
// One worker does both, picture after picture; each takes it about 10 ms, and a camera takes 30 a second.
//
// It is sent   { type: 'load', wasm }                           the QR reader's WebAssembly, once
//              { type: 'picture', id, transfer, width, height, pixels }   RGBA; `pixels` is an ArrayBuffer
//              { type: 'next', holdBack } or { type: 'release' }          see Intake
// and answers  { type: 'loaded' } or { type: 'broken', message }
//              { type: 'answer', id, transfer, ms, sight, … }   see Intake.look()

import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import { Intake } from './intake.js';

const intake = new Intake();

const OPTIONS = {
  formats: ['QRCode'],
  // All of them. With one code in the picture that takes no longer, and the first may be one that is of no use.
  maxNumberOfSymbols: 255,
  returnErrors: true,
  textMode: 'Plain',
  // The code on the screen is dark on white, and the reader finds it at any angle without turning the picture.
  tryRotate: false,
  tryInvert: false,
  tryDownscale: false,
};

async function handle(message) {
  if (message.type === 'load') {
    try {
      await prepareZXingModule({ overrides: { wasmBinary: message.wasm }, fireImmediately: true });
      self.postMessage({ type: 'loaded' });
    } catch (error) {
      self.postMessage({ type: 'broken', message: String(error) });
    }
  } else if (message.type === 'next') {
    intake.next(message.holdBack, performance.now());
  } else if (message.type === 'release') {
    intake.release();
  } else if (message.type === 'picture') {
    const { id, transfer, width, height, pixels } = message;
    const started = performance.now();
    let answer;
    try {
      const codes = await readBarcodes({ width, height, data: new Uint8ClampedArray(pixels) }, OPTIONS);
      answer = intake.look(codes, performance.now());
    } catch (error) {
      answer = { sight: 'nothing', error: String(error) };
    }
    self.postMessage({ type: 'answer', id, transfer, ms: performance.now() - started, ...answer }, answer.file ? [answer.file.bytes] : []);
  }
}

let queue = Promise.resolve();
self.onmessage = ({ data }) => {
  queue = queue.then(() => handle(data));
};
