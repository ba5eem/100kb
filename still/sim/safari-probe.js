// Runs inside the scanner page, in front of the page's own script, while safari-check.mjs watches: does what a person does and tells the
// server how it went. iOS Safari itself is what is tested here: its WebAssembly, workers, canvas, photos and video.

import { sha256, toHex } from '../../sender/src/core/index.js';
import { testBytes } from '../sender/src/test-file.js';

const tell = (what, facts = {}) => fetch('/tell', { method: 'POST', body: JSON.stringify({ what, ...facts }) });
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const $ = (id) => document.getElementById(id);
const report = () => window.luxScanner.report();
const says = () => `${$('title').textContent}. ${$('detail').hidden ? '' : $('detail').textContent}`;

/** Waits until `condition` returns something, for so many seconds at most. Resolves with that, or with null. */
async function until(condition, seconds) {
  const end = performance.now() + seconds * 1000;
  for (;;) {
    const value = condition();
    if (value) return value;
    if (performance.now() > end) return null;
    await pause(100);
  }
}

let failures = 0;

async function check(name, ok, details) {
  if (!ok) failures++;
  await tell('check', { name, ok: !!ok, details });
}

const expected = toHex(sha256(testBytes()));

/** On to the next picture. Nothing has been saved, so the page wants a second tap, and not that of a double tap. */
async function another() {
  $('again').click();
  await until(() => !$('again').disabled, 5);
  $('again').click();
  await until(() => report().phase === 'idle', 5);
}

/** Waits for the file and compares it with the one that the sender page shows when it opens. */
async function receives(name, seconds) {
  const started = performance.now();
  await until(() => ['done', 'idle'].includes(report().phase), seconds);
  const took = `${((performance.now() - started) / 1000).toFixed(1)} s`;
  const file = window.luxScanner.file();
  const isIntact = !!file && file.sha256 === expected && toHex(sha256(new Uint8Array(file.bytes))) === expected;
  const { photos, ms, last, photo, pixels, bits, need, error } = report();
  await check(name, isIntact, { took, page: isIntact ? '' : says(), photos, ms, scale: last && last.scale, photo, pixels, bits, need, error });
  await tell('shot', { name: name.replace(/\W+/g, '-') });
  if (file) {
    await another();
    return;
  }
  if (!$('stop').hidden) $('stop').click();
  if (!$('signal').hidden) $('forget').click(); // so that what has been read does not help the next one
}

/** Chooses photos that this machine serves, as a person does in the photo library. */
async function choose(paths) {
  const transfer = new DataTransfer();
  for (const path of paths) {
    const blob = await (await fetch(path)).blob();
    transfer.items.add(new File([blob], path.split('/').pop(), { type: blob.type }));
  }
  $('photos').files = transfer.files;
  $('photos').dispatchEvent(new Event('change', { bubbles: true }));
  await until(() => report().phase === 'photos', 5);
}

/** Takes the place of the camera: shows one photo after the other, a little further each time, as a hand does. */
async function film(paths) {
  const images = await Promise.all(paths.map(async (path) => createImageBitmap(await (await fetch(path)).blob())));
  const canvas = Object.assign(document.createElement('canvas'), { width: 1512, height: 2016 });
  const context = canvas.getContext('2d', { alpha: false });
  let count = 0;
  const draw = () => {
    const image = images[count++ % images.length];
    const { width, height } = canvas;
    context.drawImage(image, Math.round((width - image.width) / 2) + (count % 5), Math.round((height - image.height) / 2) + (count % 3));
  };
  draw();
  const timer = setInterval(draw, 200);
  MediaDevices.prototype.getUserMedia = async () => canvas.captureStream(); // on the prototype: Safari may make navigator.mediaDevices anew
  return () => clearInterval(timer);
}

async function main() {
  await until(() => window.luxScanner, 20);
  await tell('facts', {
    browser: navigator.userAgent,
    page: `${innerWidth}x${innerHeight} at ${devicePixelRatio}`,
    isSecureContext,
    camera: !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia),
    frames: typeof VideoFrame === 'function',
    frameCallbacks: 'requestVideoFrameCallback' in HTMLVideoElement.prototype,
    sharesFiles: !!navigator.canShare && navigator.canShare({ files: [new File(['x'], 'x.bin', { type: 'application/octet-stream' })] }),
    tooWide: document.documentElement.scrollWidth - innerWidth,
  });
  const started = performance.now();
  const isLoaded = await Promise.race([window.luxScanner.loaded, pause(25000).then(() => false)]);
  await check('the reader starts', isLoaded, { ms: Math.round(performance.now() - started), error: report().error });
  await tell('shot', { name: 'start' });

  // As it is: the Simulator has no camera, and the page has to say something sensible.
  $('camera').click();
  await until(() => report().phase === 'idle', 15);
  await check('without a camera, the page offers photos', report().phase === 'idle' && /photo/.test(says()), { page: says(), error: report().error });

  const paths = await (await fetch('/photos')).json();
  const screenshot = paths.find((path) => path.endsWith('.png'));
  await choose([screenshot]);
  await receives('100 KiB from a screenshot of the sender page', 60);
  const taken = paths.filter((path) => path !== screenshot);
  await choose(taken);
  await receives('100 KiB from simulated photos', 120);

  const end = await film([screenshot]);
  $('camera').click();
  await until(() => report().phase === 'scanning', 20);
  await receives('100 KiB from a stand-in for the camera', 120);
  end();
  await tell('end', { failures });
}

window.addEventListener('error', (event) => {
  failures++;
  tell('error', { message: String(event.message), at: `${event.filename}:${event.lineno}:${event.colno}`, stack: event.error && event.error.stack });
});
window.addEventListener('unhandledrejection', (event) => {
  failures++;
  tell('error', { message: `unhandled: ${event.reason}` });
});
document.addEventListener('DOMContentLoaded', () => main().catch((error) => tell('end', { failures: failures + 1, error: `${error}\n${error.stack}` })));
