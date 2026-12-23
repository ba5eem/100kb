// Runs inside the scanner page, in front of the page's own script, while safari-check.mjs watches: does what a
// person does and tells the server how it went. iOS Safari itself is what is tested here: its canvas, video,
// WebAssembly and workers. The Simulator has no camera, so a canvas that plays the sender's codes stands in for it.

import { buildEnvelope, Transmission, sha256, toHex } from '../../sender/src/core/index.js';
import { numericQR } from '../../sender/src/qr.js';

const tell = (what, facts = {}) => fetch('/tell', { method: 'POST', body: JSON.stringify({ what, ...facts }) });
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const $ = (id) => document.getElementById(id);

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

const report = () => window.agqrScanner.report();
const says = () => `${$('title').textContent}. ${$('detail').hidden ? '' : $('detail').textContent}`;

function randomBytes(seed, length) {
  const bytes = new Uint8Array(length);
  for (let i = 0, x = seed; i < length; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    bytes[i] = x >>> 24;
  }
  return bytes;
}

const VERSION = 25;
const MODULES = 125; // with the quiet zone
const CODES_PER_SECOND = 12;

/** What a phone's camera delivers, 1080 × 1920, of a screen that plays the codes of a file: 4.8 pixels per module. */
class Scene {
  constructor(name, content) {
    this.name = name;
    this.sha256 = toHex(sha256(content));
    const { blob } = buildEnvelope({ content, name, mime: 'application/octet-stream', deflated: null });
    this.transmission = new Transmission(blob, VERSION);
    this.canvas = Object.assign(document.createElement('canvas'), { width: 1080, height: 1920 });
    this.context = this.canvas.getContext('2d', { alpha: false });
    this.code = Object.assign(document.createElement('canvas'), { width: MODULES * 5, height: MODULES * 5 });
    this.shown = -1;
    this.started = performance.now();
    this.draw();
    this.timer = setInterval(() => this.draw(), 1000 / 30);
  }

  paint(seq) {
    const { size, modules } = numericQR(this.transmission.frameDigits(seq), VERSION);
    const context = this.code.getContext('2d', { alpha: false });
    context.fillStyle = '#fff';
    context.fillRect(0, 0, this.code.width, this.code.height);
    context.fillStyle = '#000';
    for (let row = 0; row < size; row++) {
      for (let col = 0; col < size; col++) if (modules[row * size + col]) context.fillRect((col + 4) * 5, (row + 4) * 5, 5, 5);
    }
  }

  draw() {
    const seq = Math.floor(((performance.now() - this.started) * CODES_PER_SECOND) / 1000);
    if (seq !== this.shown) this.paint(seq);
    this.shown = seq;
    const { context } = this;
    const side = MODULES * 4.8;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.fillStyle = '#d9d9d9';
    context.fillRect(0, 0, 1080, 1920);
    context.translate(540, 960);
    context.rotate(0.05);
    context.drawImage(this.code, -side / 2, -side / 2, side, side);
  }

  /** Takes the place of navigator.mediaDevices.getUserMedia. */
  async film() {
    return this.canvas.captureStream();
  }

  end() {
    clearInterval(this.timer);
  }
}

/**
 * A diary of the page's <video>, for the log: what Safari does with it is most of what can go wrong here. The pump
 * may stop and start a recording many times, so that is only counted.
 */
const diary = [];
let pauses = 0;

function note(what) {
  const video = $('video');
  const { frames, skipped, polling, pictures } = report();
  const read = Object.entries(pictures).filter(([, count]) => count).map(([sight, count]) => `${count} ${sight}`);
  const is = [video.paused && 'paused', video.seeking && 'seeking', video.ended && 'ended', polling && 'polling'].filter(Boolean);
  diary.push(`${(performance.now() / 1000).toFixed(2)} ${what}: at ${video.currentTime.toFixed(2)}, ready ${video.readyState}, ${is.join(' ') || 'playing'}, ${video.playbackRate}x, ${pauses} pauses, ${frames} looks, ${skipped} skipped: ${read.join(', ')}`);
}

function keepDiary() {
  for (const type of ['loadedmetadata', 'loadeddata', 'canplay', 'waiting', 'stalled', 'suspend', 'seeking', 'seeked', 'ended', 'error', 'emptied']) {
    $('video').addEventListener(type, () => note(type));
  }
  $('video').addEventListener('pause', () => pauses++);
  setInterval(() => report().phase === 'scanning' && note('-'), 1000);
}

async function tellDiary() {
  const lines = diary.splice(0);
  await tell('diary', { lines: lines.length > 90 ? [...lines.slice(0, 60), `… ${lines.length - 90} more …`, ...lines.slice(-30)] : lines });
}

let failures = 0;

async function check(name, ok, details) {
  if (!ok) failures++;
  await tell('check', { name, ok: !!ok, details });
}

/** Chooses a recording that this machine serves, as a person does in the photo library. */
async function choose(clip) {
  const transfer = new DataTransfer();
  transfer.items.add(new File([await (await fetch(clip)).blob()], clip.slice(1), { type: 'video/quicktime' }));
  $('recording').files = transfer.files;
  $('recording').dispatchEvent(new Event('change', { bubbles: true }));
}

/**
 * Stops the recording as it shows a picture and starts it again at once, over and over, until it stands still
 * although Safari says that it plays. That is a fault of Safari, and the page has to get it going again. It does not
 * happen every time.
 */
async function disturb() {
  const video = $('video');
  await until(() => video.currentTime > 0.3, 20);
  for (let i = 0; i < 40 && report().phase === 'scanning'; i++) {
    const moves = await Promise.race([new Promise((done) => video.requestVideoFrameCallback(() => done(true))), pause(500)]);
    if (!moves) {
      note('it stands still');
      return true;
    }
    video.pause();
    await pause(i % 3 ? 8 : 0);
    video.play().catch(() => {});
  }
  return false;
}

/** On to the next transfer. Nothing has been saved, so the page wants a second tap, and not that of a double tap. */
async function another() {
  $('again').click();
  await until(() => !$('again').disabled, 5);
  $('again').click();
}

/** From now on the page's reader takes a tenth of a second for each picture, as on a slow phone. */
function slowDown() {
  const { postMessage } = Worker.prototype;
  let turn = Promise.resolve();
  Worker.prototype.postMessage = function (message, ...rest) {
    if (message.type !== 'picture') return postMessage.call(this, message, ...rest);
    turn = turn.then(() => pause(100)).then(() => postMessage.call(this, message, ...rest));
  };
}

/** Waits for a file and compares it with the one that was sent. */
async function receives(label, expected, seconds) {
  const started = performance.now();
  const file = await until(() => report().phase !== 'scanning' && report().phase !== 'opening' && (window.agqrScanner.file() || { missing: true }), seconds);
  const took = `${((performance.now() - started) / 1000).toFixed(1)} s`;
  const intact = file && !file.missing && file.sha256 === expected && toHex(sha256(new Uint8Array(file.bytes))) === expected;
  const { error, pictures, passes, readMs, pixelsPerModule, recording } = report();
  await check(label, intact, { took, page: intact ? '' : says(), error, pictures, passes, readMs, pixelsPerModule, recording });
  await tellDiary();
  await tell('shot', { name: label.replace(/\W+/g, '-') });
  return intact;
}

async function main() {
  await until(() => window.agqrScanner, 20);
  keepDiary();
  await tell('facts', {
    browser: navigator.userAgent,
    page: `${innerWidth}x${innerHeight} at ${devicePixelRatio}`,
    isSecureContext,
    camera: !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia),
    frameCallbacks: 'requestVideoFrameCallback' in HTMLVideoElement.prototype,
    wakeLock: 'wakeLock' in navigator,
    sharesFiles: !!navigator.canShare && navigator.canShare({ files: [new File(['x'], 'x.bin', { type: 'application/octet-stream' })] }),
    hevc: document.createElement('video').canPlayType('video/mp4; codecs="hvc1.1.6.L120.B0"'),
    tooWide: document.documentElement.scrollWidth - innerWidth,
  });
  const started = performance.now();
  const reader = await Promise.race([window.agqrScanner.loaded.then(() => 'ready', String), pause(25000).then(() => 'nothing after 25 s')]);
  await check('the QR reader starts', reader === 'ready', { reader, ms: Math.round(performance.now() - started) });
  await tell('shot', { name: 'start' });

  // As it is: the Simulator has no camera, and the page has to say something sensible.
  $('camera').click();
  await until(() => report().phase === 'idle', 15);
  await check('without a camera, the page offers the recording', report().phase === 'idle' && /recording/.test(says()), { page: says(), error: report().error });
  await tell('shot', { name: 'no-camera' });

  // A camera that is allowed and never shows anything, as on some iPhones. Safari's play() has no end then.
  // On the prototype: Safari may make navigator.mediaDevices anew, without what was changed in it.
  let track = null;
  MediaDevices.prototype.getUserMedia = async () => {
    const canvas = document.createElement('canvas');
    canvas.getContext('2d');
    const stream = canvas.captureStream(0); // has a picture when it is told to, and nobody tells it
    [track] = stream.getVideoTracks();
    return stream;
  };
  $('camera').click();
  await pause(3000);
  const meanwhile = says();
  $('stop').click();
  await check('Stop turns off a camera without a picture', /^Starting the camera/.test(meanwhile) && track.readyState === 'ended', { page: meanwhile, track: track.readyState });
  $('camera').click();
  await until(() => report().phase === 'idle', 20);
  await check('a camera without a picture is given up', /shows no picture/.test(says()) && track.readyState === 'ended', { page: says(), track: track.readyState });

  // A camera that sees the 100 KiB sample.
  let scene = new Scene('sample-100KiB.bin', randomBytes(2026, 102400));
  MediaDevices.prototype.getUserMedia = () => scene.film();
  $('camera').click();
  await until(() => report().progress && report().progress.rank > 15, 30);
  await tell('shot', { name: 'receiving' });
  if (await receives('100 KiB from the camera', scene.sha256, 90)) {
    // The sender goes on showing it.
    await another();
    const noticed = await until(() => /already arrived/.test(says()), 15);
    await check('the same file is not taken twice', noticed, { page: says() });
  }
  $('stop').click();
  scene.end();

  // Another file, and in the middle of it the page comes back from the background.
  scene = new Scene('second.bin', randomBytes(77, 60000));
  $('camera').click();
  await until(() => report().progress && report().progress.rank > 10, 30);
  const before = report().progress;
  document.dispatchEvent(new Event('visibilitychange'));
  await receives(`60 kB with the camera woken up after ${before ? before.rank : 0} pieces`, scene.sha256, 90);
  scene.end();

  // Recordings, as the Camera app makes them.
  const sample = toHex(sha256(randomBytes(2026, 102400)));
  const clips = await (await fetch('/clips')).json();
  for (const clip of clips) {
    await another();
    $('stop').click();
    await choose(clip);
    await until(() => report().progress && report().progress.rank > 15, 30);
    await tell('shot', { name: `reading-${clip.slice(1).replace(/\W+/g, '-')}` });
    await receives(`100 KiB from ${clip.slice(1)}`, sample, 120);
  }
  const [clip] = clips;
  await another();
  $('stop').click();
  await choose(clip);
  const stoodStill = await disturb();
  await receives(`100 KiB from ${clip.slice(1)}, stopped and started ${stoodStill ? 'until it stood still' : 'over and over'}`, sample, 120);

  slowDown();
  await another();
  $('stop').click();
  await choose(clip);
  await until(() => report().phase === 'scanning', 20);
  await receives(`100 KiB from ${clip.slice(1)} on a slow phone`, sample, 120);
  await tell('end', { failures });
}

window.addEventListener('error', (event) => {
  failures++;
  tell('error', { message: String(event.message), at: `${event.filename}:${event.lineno}` });
});
window.addEventListener('unhandledrejection', (event) => {
  failures++;
  tell('error', { message: `unhandled: ${event.reason}` });
});
document.addEventListener('DOMContentLoaded', () => main().catch((error) => tell('end', { failures: failures + 1, error: `${error}\n${error.stack}` })));
