// AirGap QR sender: shows a file as an endless animated QR code, never wider than 380 px.

import {
  buildEnvelope,
  Transmission,
  frameGeometry,
  maxBlobLength,
  bytesEqual,
  toHex,
  utf8,
  QUIET_ZONE_MODULES,
  MAX_CONTENT_LENGTH,
} from './core/index.js';
import { numericQR } from './qr.js';

/** The rule this page exists to keep: the code, quiet zone included, is never wider than this. */
const MAX_WIDTH_PX = 380;
/** A code stays up for at least this many display refreshes, so a camera frame can fall inside one code. */
const MIN_HOLD_REFRESHES = 2;
/** This many slow codes in a row (not one hiccup) mean the machine cannot afford the search for the best mask. */
const SLOW_BUILDS_BEFORE_QUICK_MASK = 8;

const PRESETS = [
  { key: 'steady', label: 'Steady', version: 17, rate: 10, note: 'Larger modules at a slower pace. Use it on a small or dim screen, or when progress stalls.' },
  { key: 'balanced', label: 'Balanced', version: 25, rate: 12, note: 'The default: a 117-module code, 12 times a second.' },
  { key: 'fast', label: 'Fast', version: 25, rate: 20, note: 'The same code as Balanced, shown faster. Wants a steady hand and a recent iPhone.' },
  { key: 'dense', label: 'Dense', version: 40, rate: 12, note: 'The largest QR code there is. Fastest and hardest to read: it wants a sharp screen and a very steady hand.' },
];

const SAMPLE_NAME = 'sample-100KiB.bin';

const $ = (id) => document.getElementById(id);
const els = {
  canvas: $('code'), plate: document.querySelector('.plate'), dimension: document.querySelector('.dimension'),
  widthPx: $('width-px'), widthUnit: $('width-unit'), moduleNote: $('module-note'), seq: $('seq'),
  status: $('status'), statusText: $('status-text'), toggle: $('toggle'), restart: $('restart'),
  file: $('file'), textToggle: $('text-toggle'), textBox: $('text-box'), text: $('text'), textSend: $('text-send'),
  sample: $('sample'), error: $('error'), presets: $('presets'), presetNote: $('preset-note'),
  version: $('version'), versionOut: $('version-out'), rate: $('rate'), rateOut: $('rate-out'), devicePixels: $('device-pixels'),
  rFile: $('r-file'), rSize: $('r-size'), rWire: $('r-wire'), rCodes: $('r-codes'), rBlock: $('r-block'),
  rSpeed: $('r-speed'), rTime: $('r-time'), rHash: $('r-hash'),
};

const state = {
  version: 25,
  rate: 12,
  devicePixels: false, // measure the 380 px in physical screen pixels instead of CSS pixels
  playing: !(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches),
  source: null, // { name, mime, length }
  blob: null,
  compressed: false,
  hash: '',
  tx: null,
  seq: 0, // number of the next code to show
  shown: -1, // number of the code on screen, -1 for none
  shownAt: 0,
  pending: null, // { seq, epoch, image } built ahead of time
  epoch: 0, // bumped whenever the transfer or the code size changes
  loadToken: 0,
  buildMs: 0, // recent average time to build one code
  slowBuilds: 0, // how many codes in a row took too long to build
  quickMask: false, // this machine is too slow to search for the best mask at the chosen speed
  cramped: false, // the window is too narrow to show the code at all
};

/** The canvas and where the code sits inside it. Everything but cssSize is in device pixels. */
const view = { cssSize: 0, width: 0, height: 0, side: 0, left: 0, top: 0, pxPerModule: 0 };

const timing = { refreshMs: 1000 / 60, last: 0, deltas: [] };

const ctx = els.canvas.getContext('2d');
const moduleCanvas = document.createElement('canvas'); // one pixel per module; scaled up without smoothing
const moduleCtx = moduleCanvas.getContext('2d');

// ---------- payload ----------

/** The built-in sample: 102,400 bytes from a fixed generator, so its SHA-256 is the same everywhere. */
function sampleBytes() {
  const out = new Uint8Array(102400);
  let x = 2026;
  for (let i = 0; i < out.length; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    out[i] = x >>> 24;
  }
  return out;
}

async function throughStream(bytes, transform) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(transform)).arrayBuffer());
}

/**
 * Raw DEFLATE through the browser, or null where it is missing or cannot be trusted. The result is
 * inflated again and compared: a transfer that fails its checksum at the very end is worse than a longer one.
 */
async function deflateRaw(bytes) {
  if (typeof CompressionStream !== 'function' || typeof DecompressionStream !== 'function' || bytes.length === 0) return null;
  try {
    const deflated = await throughStream(bytes, new CompressionStream('deflate-raw'));
    if (deflated.length >= bytes.length) return null;
    const back = await throughStream(deflated, new DecompressionStream('deflate-raw'));
    return bytesEqual(back, bytes) ? deflated : null;
  } catch (error) {
    return null;
  }
}

/** Sends this from now on, unless something newer than `token` has been chosen by the time it is ready. */
async function setSource({ name, mime, bytes }, token = ++state.loadToken) {
  showError('');
  const deflated = await deflateRaw(bytes);
  if (token !== state.loadToken) return; // a newer choice replaced this one
  const envelope = buildEnvelope({ content: bytes, name, mime, deflated });
  state.source = { name, mime, length: bytes.length };
  state.blob = envelope.blob;
  state.compressed = envelope.compressed;
  state.hash = toHex(envelope.sha256);
  retune();
}

/** Why the chosen file cannot be sent at the current code size, or an empty string. */
function transferProblem() {
  if (!state.blob) return '';
  const size = state.blob.length;
  const limit = maxBlobLength(state.version);
  const largest = maxBlobLength(40);
  if (size > largest) {
    return `This file is too large: it is ${formatBytes(size)} after compression and the limit is ${formatBytes(largest)}.`;
  }
  if (size > limit) {
    return `At this code size the limit is ${formatBytes(limit)} and this file needs ${formatBytes(size)}. Choose Dense, or raise the code size under Fine tune.`;
  }
  return '';
}

/** (Re)builds the transmission for the current code size and starts again at code 0. */
function retune() {
  state.epoch++;
  state.pending = null;
  state.seq = 0;
  state.shown = -1;
  state.tx = null;
  state.buildMs = 0;
  state.slowBuilds = 0;
  state.quickMask = false;
  const problem = transferProblem();
  showError(problem);
  if (state.blob && !problem) state.tx = new Transmission(state.blob, state.version);
  layoutCanvas();
  renderReadout();
  if (state.tx) showCode(0);
  setStatus();
}

// ---------- drawing ----------

function pixelRatio() {
  return window.devicePixelRatio || 1;
}

/** The canvas element is a square of whole CSS pixels: 380, or what the window leaves. */
function sizeCanvasElement() {
  const room = Math.max(1, Math.floor(Math.min(MAX_WIDTH_PX, els.plate.getBoundingClientRect().width || MAX_WIDTH_PX)));
  if (room === view.cssSize) return;
  view.cssSize = room;
  els.canvas.style.width = `${room}px`;
  els.canvas.style.height = `${room}px`;
}

/**
 * How many device pixels the browser paints the canvas on. Browsers snap each edge of a box to the device
 * pixel grid, so at a fractional pixel ratio this is not simply size x ratio, and need not be square.
 */
function snappedCanvasBox() {
  const rect = els.canvas.getBoundingClientRect();
  const dpr = pixelRatio();
  return {
    width: Math.max(1, Math.round(rect.right * dpr) - Math.round(rect.left * dpr)),
    height: Math.max(1, Math.round(rect.bottom * dpr) - Math.round(rect.top * dpr)),
  };
}

/**
 * Places the code inside the canvas. The canvas has one backing pixel per device pixel, every module is a
 * whole number of device pixels, and the code with its quiet zone is at most 380 px wide.
 */
function layoutCanvas(box) {
  const dpr = pixelRatio();
  sizeCanvasElement();
  const { width, height } = box || snappedCanvasBox();
  view.width = width;
  view.height = height;
  if (els.canvas.width !== width) els.canvas.width = width;
  if (els.canvas.height !== height) els.canvas.height = height;
  const modules = frameGeometry(state.version).modules;
  const limit = state.devicePixels ? MAX_WIDTH_PX : MAX_WIDTH_PX * dpr; // in device pixels
  view.pxPerModule = Math.max(1, Math.floor(Math.min(limit, width, height) / modules));
  view.side = view.pxPerModule * modules;
  view.left = Math.max(0, Math.floor((width - view.side) / 2));
  view.top = Math.max(0, Math.floor((height - view.side) / 2));
  if (moduleCanvas.width !== modules) {
    moduleCanvas.width = modules;
    moduleCanvas.height = modules;
  }
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);

  state.cramped = view.side > Math.min(width, height);
  const cssSide = view.side / dpr;
  els.dimension.style.width = `${Math.min(cssSide, view.cssSize)}px`;
  els.widthPx.textContent = state.cramped ? '—' : trim(state.devicePixels ? view.side : cssSide);
  els.widthUnit.textContent = state.devicePixels ? 'screen pixels wide' : 'px wide';
  const perModule = state.devicePixels ? `${view.pxPerModule} screen pixels` : `${trim(view.pxPerModule / dpr)} px`;
  els.moduleNote.textContent = `${perModule} per module, ${modules - 2 * QUIET_ZONE_MODULES} modules across.`;
  if (state.cramped) showError('This window is too narrow for a code of this size. Widen it, or choose a smaller code under Fine tune.');
}

/** Builds the picture of code number `seq`: one pixel per module, white quiet zone included. */
function codeImage(seq) {
  const started = performance.now();
  const { size, modules } = numericQR(state.tx.frameDigits(seq), state.version, state.quickMask ? seq & 7 : undefined);
  const total = size + 2 * QUIET_ZONE_MODULES;
  const image = new ImageData(total, total);
  const data = image.data;
  data.fill(255);
  for (let row = 0; row < size; row++) {
    let p = ((row + QUIET_ZONE_MODULES) * total + QUIET_ZONE_MODULES) * 4;
    for (let col = 0; col < size; col++, p += 4) {
      if (modules[row * size + col]) {
        data[p] = 0;
        data[p + 1] = 0;
        data[p + 2] = 0;
      }
    }
  }
  // Choosing the best mask is most of the work. A machine that keeps failing to do it in half the time a
  // code is on screen uses a fixed rotation of masks instead: every mask gives a valid code.
  const took = performance.now() - started;
  state.buildMs = state.buildMs ? state.buildMs * 0.8 + took * 0.2 : took;
  state.slowBuilds = took > 0.5 * holdRefreshes() * timing.refreshMs ? state.slowBuilds + 1 : 0;
  if (state.slowBuilds >= SLOW_BUILDS_BEFORE_QUICK_MASK) state.quickMask = true;
  return image;
}

function showCode(seq) {
  if (state.cramped) return;
  const ready = state.pending && state.pending.seq === seq && state.pending.epoch === state.epoch;
  const image = ready ? state.pending.image : codeImage(seq);
  state.pending = null;
  moduleCtx.putImageData(image, 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(moduleCanvas, view.left, view.top, view.side, view.side);
  state.shown = seq;
  els.seq.textContent = seq.toLocaleString('en-US');
}

function prepareNext() {
  if (!state.tx || state.pending || !state.playing) return;
  state.pending = { seq: state.seq, epoch: state.epoch, image: codeImage(state.seq) };
}

// ---------- timing ----------

/** How many display refreshes one code stays up. */
function holdRefreshes() {
  return Math.max(MIN_HOLD_REFRESHES, Math.round(1000 / state.rate / timing.refreshMs));
}

/** Codes per second as this display really shows them (12 asked on a 50 Hz display is 12.5). */
function actualRate() {
  return 1000 / (holdRefreshes() * timing.refreshMs);
}

/** Learns the display's refresh interval from the spacing of animation frames. */
function observeRefresh(now) {
  const delta = now - timing.last;
  timing.last = now;
  if (!(delta > 2 && delta < 100)) return; // the first frame, a hidden tab, or a stall
  timing.deltas.push(delta);
  if (timing.deltas.length < 30) return;
  const sorted = timing.deltas.sort((a, b) => a - b);
  timing.deltas = [];
  const median = sorted[sorted.length >> 1];
  if (Math.abs(median - timing.refreshMs) > 0.04 * timing.refreshMs) {
    timing.refreshMs = median;
    renderReadout();
  }
}

function tick(now) {
  requestAnimationFrame(tick);
  observeRefresh(now);
  if (!state.playing || !state.tx) return;
  // Codes change on the display's own refresh grid: each one is up for a whole number of refreshes.
  if (now - state.shownAt < (holdRefreshes() - 0.5) * timing.refreshMs) return;
  state.shownAt = now;
  showCode(state.seq);
  state.seq = (state.seq + 1) >>> 0;
  setTimeout(prepareNext, 0); // build the next code while this one is on screen
}

// ---------- read-out ----------

function trim(number) {
  return String(Math.round(number * 100) / 100);
}

function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${trim(n / 1024)} KiB`;
  return `${trim(n / (1024 * 1024))} MiB`;
}

function formatSeconds(s) {
  if (s < 59.5) return `${s < 10 ? Math.round(s * 10) / 10 : Math.round(s)} s`;
  const whole = Math.round(s);
  return `${Math.floor(whole / 60)} min ${whole % 60} s`;
}

function renderReadout() {
  const geometry = frameGeometry(state.version);
  for (const preset of PRESETS) {
    const figure = document.querySelector(`[data-preset-speed="${preset.key}"]`);
    if (figure) figure.textContent = `${trim((frameGeometry(preset.version).blockSize * preset.rate) / 1000)} kB/s`;
  }
  els.versionOut.textContent = `${geometry.modules - 2 * QUIET_ZONE_MODULES} modules (version ${state.version})`;
  els.rateOut.textContent = String(state.rate);
  const active = PRESETS.find((p) => p.version === state.version && p.rate === state.rate);
  for (const input of els.presets.querySelectorAll('input')) input.checked = !!active && input.value === active.key;
  els.presetNote.textContent = active ? active.note : 'Custom setting.';

  if (!state.source) return;
  const rate = Math.round(actualRate() * 10) / 10;
  els.rFile.textContent = state.source.name || '(no name)';
  els.rSize.textContent = `${state.source.length.toLocaleString('en-US')} bytes`;
  const ratio = state.source.length ? Math.round((state.blob.length / state.source.length) * 100) : 100;
  els.rWire.textContent = state.compressed
    ? `${formatBytes(state.blob.length)}, compressed to ${ratio}%`
    : `${formatBytes(state.blob.length)}, not compressed`;
  els.rBlock.textContent = `${geometry.blockSize.toLocaleString('en-US')} bytes`;
  els.rSpeed.textContent = `${trim((geometry.blockSize * rate) / 1000)} kB/s at ${rate} codes/s`;
  els.rHash.textContent = '';
  els.rHash.appendChild(Object.assign(document.createElement('b'), { textContent: state.hash.slice(0, 8) }));
  els.rHash.appendChild(document.createTextNode(state.hash.slice(8)));
  if (state.tx) {
    els.rCodes.textContent = `${state.tx.blockCount.toLocaleString('en-US')}, any of them`;
    els.rTime.textContent = `about ${formatSeconds((state.tx.blockCount + 2) / rate)}`;
  } else {
    els.rCodes.textContent = '—';
    els.rTime.textContent = '—';
  }
  els.canvas.setAttribute('aria-label', `Animated QR code carrying ${state.source.name || 'the payload'}`);
}

function setStatus() {
  const live = state.playing && !!state.tx;
  els.status.classList.toggle('live', live);
  els.statusText.textContent = !state.source ? 'Preparing' : !state.tx ? 'Nothing to send' : live ? 'Transmitting' : 'Paused, press Play';
  els.toggle.textContent = state.playing ? 'Pause' : 'Play';
}

function showError(message) {
  els.error.textContent = message;
  els.error.hidden = !message;
}

// ---------- controls ----------

function buildPresets() {
  for (const preset of PRESETS) {
    const label = document.createElement('label');
    label.className = 'preset';
    const input = Object.assign(document.createElement('input'), { type: 'radio', name: 'preset', value: preset.key, id: `preset-${preset.key}` });
    const span = document.createElement('span');
    span.appendChild(Object.assign(document.createElement('b'), { textContent: preset.label }));
    const speed = document.createElement('small');
    speed.setAttribute('data-preset-speed', preset.key);
    span.appendChild(speed);
    label.appendChild(input);
    label.appendChild(span);
    els.presets.appendChild(label);
    input.addEventListener('change', () => tune(preset.version, preset.rate));
  }
}

function tune(version, rate) {
  const versionChanged = version !== state.version;
  state.version = version;
  state.rate = rate;
  els.version.value = String(version);
  els.rate.value = String(rate);
  if (versionChanged) retune();
  else renderReadout();
}

function readFile(file) {
  if (typeof file.arrayBuffer === 'function') return file.arrayBuffer();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(file);
  });
}

/** On a phone the controls are below the code. This brings it back into view, without the keyboard over it. */
function showWhatIsSent() {
  if (!state.tx) return; // the reason why nothing is sent stands beside the controls
  els.text.blur();
  const { top, bottom } = els.canvas.getBoundingClientRect();
  if (top < 0 || bottom > window.innerHeight) els.canvas.scrollIntoView({ block: 'center' });
}

async function takeFile(file) {
  if (!file) return;
  const token = ++state.loadToken; // from here on an older file that is still being read is out of the race
  if (file.size > MAX_CONTENT_LENGTH) {
    showError(`This file is ${formatBytes(file.size)}. The limit is ${formatBytes(MAX_CONTENT_LENGTH)}.`);
    return;
  }
  try {
    const bytes = new Uint8Array(await readFile(file));
    if (token !== state.loadToken) return;
    await setSource({ name: file.name, mime: file.type || 'application/octet-stream', bytes }, token);
    if (token === state.loadToken) showWhatIsSent();
  } catch (error) {
    if (token === state.loadToken) showError('That file could not be read. Choose it again.');
  }
}

let wakeLock = null;

/** Keeps the screen on while codes are playing; the browser drops the lock whenever the tab is hidden. */
function keepAwake() {
  if (!navigator.wakeLock) return;
  if (state.playing && document.visibilityState === 'visible') {
    navigator.wakeLock.request('screen').then((lock) => (wakeLock = lock)).catch(() => {});
  } else if (wakeLock) {
    wakeLock.release().catch(() => {});
    wakeLock = null;
  }
}

function setPlaying(playing) {
  state.playing = playing;
  state.shownAt = 0;
  setStatus();
  keepAwake();
}

/** Places the code again and repaints it: the window, the zoom or the monitor changed. */
function relayout(box) {
  const wasCramped = state.cramped;
  layoutCanvas(box);
  if (wasCramped && !state.cramped) showError(transferProblem()); // the message about the window is out of date
  if (state.tx) showCode(state.shown < 0 ? 0 : state.shown);
}

function watchCanvasSize() {
  const check = (box) => {
    const next = box || snappedCanvasBox();
    const cssBefore = view.cssSize;
    sizeCanvasElement();
    if (view.cssSize !== cssBefore) relayout(); // the element itself changed; measure it afresh
    else if (next.width !== view.width || next.height !== view.height) relayout(next);
  };
  const estimate = () => check(null);
  if (typeof ResizeObserver === 'function') {
    const observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      const exact = entry.target === els.canvas && entry.devicePixelContentBoxSize && entry.devicePixelContentBoxSize[0];
      if (!exact) return estimate();
      // The browser's own answer is the best one, when it is one: under an emulated pixel ratio (developer
      // tools, automated tests) Chromium reports CSS pixels here.
      const guess = snappedCanvasBox();
      const believable = Math.abs(exact.inlineSize - guess.width) <= 1 && Math.abs(exact.blockSize - guess.height) <= 1;
      return check(believable ? { width: exact.inlineSize, height: exact.blockSize } : null);
    });
    try {
      observer.observe(els.canvas, { box: 'device-pixel-content-box' }); // the size the browser really paints at
    } catch (error) {
      observer.observe(els.canvas);
    }
    observer.observe(els.plate);
  }
  window.addEventListener('resize', estimate);
  if (!window.matchMedia) return;
  const watchPixelRatio = () => {
    const query = window.matchMedia(`(resolution: ${pixelRatio()}dppx)`);
    const changed = () => {
      estimate();
      watchPixelRatio();
    };
    if (query.addEventListener) query.addEventListener('change', changed, { once: true });
  };
  watchPixelRatio();
}

function start(saved) {
  buildPresets();
  if (Number.isInteger(saved.version) && saved.version >= 10 && saved.version <= 40) state.version = saved.version;
  if (Number.isInteger(saved.rate) && saved.rate >= 4 && saved.rate <= 30) state.rate = saved.rate;
  if (typeof saved.text === 'string') els.text.value = saved.text;
  state.devicePixels = saved.devicePixels === true;
  els.version.value = String(state.version);
  els.rate.value = String(state.rate);
  els.devicePixels.checked = state.devicePixels;

  els.file.addEventListener('change', () => {
    takeFile(els.file.files[0]);
    els.file.value = '';
  });
  els.sample.addEventListener('click', async () => {
    await setSource({ name: SAMPLE_NAME, mime: 'application/octet-stream', bytes: sampleBytes() });
    showWhatIsSent();
  });
  els.textToggle.addEventListener('click', () => {
    els.textBox.hidden = !els.textBox.hidden;
    els.textToggle.setAttribute('aria-expanded', String(!els.textBox.hidden));
    if (!els.textBox.hidden) els.text.focus();
  });
  els.textSend.addEventListener('click', async () => {
    if (!els.text.value) {
      showError('Type or paste some text first.');
      return;
    }
    await setSource({ name: 'message.txt', mime: 'text/plain;charset=utf-8', bytes: utf8(els.text.value) });
    showWhatIsSent();
  });
  els.version.addEventListener('input', () => tune(Number(els.version.value), state.rate));
  els.rate.addEventListener('input', () => tune(state.version, Number(els.rate.value)));
  els.devicePixels.addEventListener('change', () => {
    state.devicePixels = els.devicePixels.checked;
    showError(transferProblem());
    relayout();
  });
  els.toggle.addEventListener('click', () => setPlaying(!state.playing));
  els.restart.addEventListener('click', () => {
    state.seq = 0;
    state.pending = null;
    if (state.tx) showCode(0);
  });

  // Files may be dropped anywhere. Text goes into the text box as usual, and nothing else may be dropped: the
  // browser would open a link in place of this page.
  const hasFiles = (event) => !!event.dataTransfer && Array.from(event.dataTransfer.types).includes('Files');
  const isTextForTheBox = (event) => !hasFiles(event) && event.target === els.text;
  let dragDepth = 0;
  window.addEventListener('dragenter', (event) => {
    if (isTextForTheBox(event)) return;
    event.preventDefault();
    if (!hasFiles(event)) return;
    dragDepth++;
    document.body.classList.add('dragging');
  });
  window.addEventListener('dragover', (event) => {
    if (!isTextForTheBox(event)) event.preventDefault();
  });
  window.addEventListener('dragleave', (event) => {
    if (!hasFiles(event)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) document.body.classList.remove('dragging');
  });
  window.addEventListener('drop', (event) => {
    if (isTextForTheBox(event)) return;
    event.preventDefault();
    dragDepth = 0;
    document.body.classList.remove('dragging');
    takeFile(event.dataTransfer && event.dataTransfer.files[0]);
  });

  watchCanvasSize();
  document.addEventListener('visibilitychange', keepAwake);

  // Inside a Claude artifact a republish reloads the page; hand the settings over so they survive it.
  const hot = window.claude && window.claude.hot;
  if (hot && typeof hot.snapshot === 'function') {
    hot.snapshot(() => ({ version: state.version, rate: state.rate, text: els.text.value, devicePixels: state.devicePixels }));
  }

  layoutCanvas();
  renderReadout();
  setStatus();
  keepAwake();
  requestAnimationFrame(tick);
  return setSource({ name: SAMPLE_NAME, mime: 'application/octet-stream', bytes: sampleBytes() });
}

const hot = window.claude && window.claude.hot;
const ready = new Promise((resolve) => {
  const boot = (saved) => resolve(start(saved || {}));
  if (hot && typeof hot.ready === 'function') hot.ready(boot);
  else boot((hot && hot.data) || {});
});

// Hooks for the automated end-to-end test (tools/sim): drive the page without a mouse.
window.agqrSender = {
  ready,
  load: (bytes, name = 'file.bin', mime = 'application/octet-stream') => setSource({ name, mime, bytes: new Uint8Array(bytes) }),
  tune,
  play: () => setPlaying(true),
  pause: () => setPlaying(false),
  show(seq) {
    state.seq = seq >>> 0;
    state.pending = null;
    showCode(state.seq);
  },
  info: () => ({
    version: state.version,
    rate: state.rate,
    playing: state.playing,
    seq: state.seq,
    shown: state.shown,
    name: state.source && state.source.name,
    length: state.source && state.source.length,
    sha256: state.hash,
    compressed: state.compressed,
    blobLength: state.blob && state.blob.length,
    blockCount: state.tx && state.tx.blockCount,
    blockSize: state.tx && state.tx.blockSize,
    canvasPx: [els.canvas.width, els.canvas.height],
    canvasCssWidth: els.canvas.getBoundingClientRect().width,
    codePx: view.side,
    codeOriginPx: [view.left, view.top],
    pxPerModule: view.pxPerModule,
    cssWidth: view.side / pixelRatio(),
    pixelRatio: pixelRatio(),
    refreshHz: 1000 / timing.refreshMs,
    hold: holdRefreshes(),
    actualRate: actualRate(),
    buildMs: state.buildMs,
    quickMask: state.quickMask,
    error: els.error.hidden ? '' : els.error.textContent,
  }),
};
