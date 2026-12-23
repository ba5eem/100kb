// AirGap QR scanner: reads the sender's animated code with the camera, or from a recording of it, and rebuilds
// the file. The pictures and the file never leave the page.

import workerSource from 'worker-source';
import { Camera, listCameras } from './camera.js';
import { cameraProblem, describe, formatBytes, formatSeconds, grouped, readerProblem } from './describe.js';
import { FramePump, finderSquare, middleSquare, wholePicture } from './pump.js';
import { copyText, inClaude, saveFile, waysToSave } from './save.js';

/** Which version of the page this is. The build fills it in. */
const BUILD = '__BUILD__';

/** New pieces per second are averaged over this long. */
const RATE_SECONDS = 3;
/** When the video has stood still for so many seconds, it is started anew: the camera once, a recording several times. */
const REVIVE_AFTER = 2;
/** After so many seconds it is given up. A large recording takes a moment to start. */
const FROZEN_AFTER = 6;
const STUCK_AFTER = 12;
/** The QR reader is there in well under a second, or never. */
const READER_LATE_MS = 20000;
/** It needs some 10 ms for a picture. After so many seconds without an answer it is gone. */
const READER_GONE_AFTER = 10;
/** A browser asks before it opens the camera. An answer that comes faster than this is its own. */
const AT_ONCE_MS = 150;
/** The browser may skip pictures of a recording, so it is played again while that still brings new pieces. */
const PASSES = 5;
/** A recording with a shorter side than this, in pixels, was not made by the Camera app. */
const SMALL_RECORDING = 700;

const $ = (id) => document.getElementById(id);
const els = {
  scan: $('scan'), finder: $('finder'), video: $('video'), view: $('view'), outline: $('outline'),
  start: $('start'), camera: $('camera'), recording: $('recording'), recordingLabel: $('recording-label'), how: $('how'),
  tap: $('tap'), play: $('play'), stop: $('stop'),
  title: $('title'), detail: $('detail'), tips: $('tips'),
  progress: $('progress'), percent: $('percent'), pieces: $('pieces'), pace: $('pace'),
  result: $('result'), resultTitle: $('result-title'), rName: $('r-name'), rFacts: $('r-facts'), rImage: $('r-image'),
  rText: $('r-text'), rPartial: $('r-partial'), rNote: $('r-note'), rHash: $('r-hash'),
  save: $('save'), download: $('download'), copy: $('copy'), again: $('again'),
  details: $('details'), figures: $('figures'), report: $('report'), reportNote: $('report-note'),
};

/** iPhone apps that show web pages leave out the word Safari, and give those pages no camera. */
const inApp = /iPhone|iPad|iPod/.test(navigator.userAgent) && !/Safari\//.test(navigator.userAgent);

const state = {
  phase: 'idle', // 'idle', 'opening', 'scanning' or 'done'
  source: 'camera', // or 'recording'
  camera: null,
  pump: null,
  attempt: 0, // goes up whenever scanning starts or stops, so that an older start that is still under way gives up
  transfer: 0, // goes up when the receiver starts over; answers about an earlier transfer are ignored
  over: false, // the transfer has ended: the next scan begins another
  needsTap: false, // the browser wants a tap before it plays the recording
  revivals: 0, // how often the video has been started anew since it last moved
  since: 0, // when scanning began or was taken up again
  progress: null, // what the receiver has. It is kept when scanning stops
  firstReadAt: 0,
  lastReadAt: 0,
  arrivals: [], // when the last new pieces came in
  notice: '', // what else is in view: 'newer', 'finished' or 'unreadable'
  noticeAt: 0,
  file: null,
  passes: 0, // how often the recording has been played
  passStart: 0, // pieces there were when this pass over the recording began
};

const newCounts = () => ({ nothing: 0, unreadable: 0, other: 0, finished: 0, piece: 0 });
/** What the details at the bottom of the page show. */
const stats = { counts: newCounts(), readMs: 0, pixelsPerModule: 0, error: '', camera: null, cameras: [], recording: null };

// ---------- the reader ----------

const reader = { worker: null, loaded: null, isBroken: false };

function startReader() {
  reader.loaded = new Promise((resolve, reject) => {
    setTimeout(() => reject(new Error('no answer')), READER_LATE_MS);
    const worker = new Worker(URL.createObjectURL(new Blob([workerSource], { type: 'text/javascript' })));
    worker.onerror = (event) => {
      stats.error = `reader: ${event.message || 'it did not start'}`;
      reject(new Error(event.message || 'it did not start'));
    };
    worker.onmessage = ({ data }) => {
      if (data.type === 'loaded') resolve();
      else if (data.type === 'broken') reject(new Error(data.message));
      else if (data.type === 'answer') onAnswer(data);
    };
    const packed = atob($('reader-wasm').textContent.trim());
    const wasm = new Uint8Array(packed.length);
    for (let i = 0; i < packed.length; i++) wasm[i] = packed.charCodeAt(i);
    worker.postMessage({ type: 'load', wasm: wasm.buffer }, [wasm.buffer]);
    reader.worker = worker;
  });
  reader.loaded.catch((error) => {
    reader.isBroken = true;
    stats.error = `reader: ${error.message}`;
    stop();
    sayReaderIsBroken();
  });
}

function sayReaderIsBroken() {
  const { title, detail } = readerProblem({ hasWebAssembly: typeof WebAssembly === 'object' });
  say(title, detail);
}

/** The receiver starts over. With `holdBack` it ignores the file that has just arrived while its code stays in view. */
function nextTransfer(holdBack) {
  state.transfer++;
  state.over = false;
  state.progress = null;
  state.file = null;
  state.notice = '';
  reader.worker.postMessage({ type: 'next', holdBack });
}

function onAnswer(answer) {
  if (state.pump) state.pump.answered(answer.id, answer.sight === 'piece' || answer.sight === 'finished');
  if (answer.transfer !== state.transfer || state.over) return;
  const now = performance.now();
  if (answer.error) stats.error = `reader: ${answer.error}`;
  stats.counts[answer.sight]++;
  stats.readMs = stats.readMs ? stats.readMs * 0.9 + answer.ms * 0.1 : answer.ms;
  if (answer.modules) stats.pixelsPerModule = answer.side / answer.modules;

  if (answer.sight !== 'piece') {
    if (answer.sight === 'finished' || answer.sight === 'unreadable') notice(answer.sight, now);
    return;
  }
  if (answer.kind === 'unsupported') return notice('newer', now);
  if (answer.kind === 'foreign') return; // a few codes of another transfer; the receiver follows if they go on
  state.progress = answer.progress;
  state.lastReadAt = now;
  if (answer.kind === 'accepted' || answer.kind === 'complete') {
    if (answer.progress.rank === 1) state.firstReadAt = now;
    state.arrivals.push(now);
  }
  if (answer.file) finish(answer.file, now);
  else if (answer.failure) fail(answer.failure);
}

function notice(what, now) {
  state.notice = what;
  state.noticeAt = now;
}

// ---------- scanning ----------

/** What both ways to scan begin with. Returns the number that tells this attempt from later ones. */
function beginning(source) {
  stop();
  state.source = source;
  state.phase = 'opening';
  stats.counts = newCounts();
  stats.error = '';
  render();
  return state.attempt;
}

/** Resolves with false when scanning has been stopped or started anew in the meantime, also because the reader is broken. */
async function readerIsReady(attempt) {
  await reader.loaded.catch(() => {});
  return attempt === state.attempt && !reader.isBroken;
}

/** Call directly from a tap: see Camera.open. */
async function startCamera() {
  if (reader.isBroken) return sayReaderIsBroken();
  const attempt = beginning('camera');
  const asked = performance.now();
  let camera;
  try {
    camera = await Camera.open(els.video);
  } catch (error) {
    if (attempt !== state.attempt) return;
    stats.error = `${error.name}: ${error.message}`;
    stop();
    const { title, detail } = cameraProblem(error, { inApp, inFrame: inClaude, atOnce: performance.now() - asked < AT_ONCE_MS });
    say(title, detail);
    return;
  }
  if (!(await readerIsReady(attempt))) {
    camera.close();
    return;
  }
  state.camera = camera;
  stats.camera = camera.describe();
  camera.onEnded = () => {
    stop();
    say('The camera has stopped', 'Something else may be using it. Start it again; the pieces you have are kept.');
  };
  scan([finderSquare, middleSquare]); // the second for a phone that is held too close
  stats.cameras = await listCameras();
}

async function startRecording(file) {
  if (reader.isBroken) return sayReaderIsBroken();
  const attempt = beginning('recording');
  stats.recording = { type: file.type, bytes: file.size };
  // In a frame without an address of its own, the pictures could not be read out of the canvas otherwise.
  if (self.origin === 'null') els.video.crossOrigin = 'anonymous';
  els.video.src = URL.createObjectURL(file);
  if (!(await readerIsReady(attempt))) return;
  state.passes = 1;
  state.passStart = state.progress ? state.progress.rank : 0;
  scan([wholePicture, middleSquare]);
  playRecording();
}

/** Plays it from where it is. */
async function playRecording() {
  const { attempt } = state;
  state.needsTap = false;
  try {
    await els.video.play();
  } catch (error) {
    if (attempt !== state.attempt || error.name === 'AbortError') return; // stopped, or started anew
    if (error.name === 'NotAllowedError') {
      state.needsTap = true;
      render();
      return;
    }
    cannotPlay(`${error.name}: ${error.message}`);
  }
}

/** Safari may say that a recording plays while it stands still, above all after a pause. Finding the place anew helps. */
function nudgeRecording() {
  const { currentTime } = els.video;
  els.video.pause();
  els.video.currentTime = currentTime;
  playRecording();
}

function cannotPlay(reason) {
  stats.error = reason;
  stop();
  say('That recording could not be played', 'Choose another one, or record the code again with the Camera app.');
}

/** Starts to read what the video shows. `areas` are the parts of the picture to look at: see FramePump. */
function scan(areas) {
  if (state.over) nextTransfer(state.source === 'camera');
  const { transfer } = state;
  state.pump = new FramePump({
    video: els.video,
    view: els.view,
    areas,
    isRecording: state.source === 'recording',
    send: (picture) => reader.worker.postMessage({ type: 'picture', transfer, ...picture }, [picture.pixels]),
  });
  state.pump.start();
  state.phase = 'scanning';
  state.since = performance.now();
  state.arrivals = [];
  state.notice = '';
  state.revivals = 0;
  keepAwake();
  render();
}

function releaseVideo() {
  if (state.camera) state.camera.close();
  state.camera = null;
  if (els.video.getAttribute('src')) {
    URL.revokeObjectURL(els.video.src);
    els.video.removeAttribute('src');
    els.video.load();
  }
  els.view.width = els.view.height = 1; // clears the finder
}

/** Ends scanning, whatever it was doing. The pieces that have arrived are kept. */
function stop() {
  state.attempt++;
  state.needsTap = false;
  if (state.pump) state.pump.stop();
  state.pump = null;
  releaseVideo();
  if (state.phase !== 'done') state.phase = 'idle';
  keepAwake();
  render();
}

/** The recording is over, all its pictures are read, and the file is not complete. */
function recordingEnded() {
  const rank = state.progress ? state.progress.rank : 0;
  if (rank > state.passStart && state.passes < PASSES) {
    state.passes++;
    state.passStart = rank;
    els.video.currentTime = 0;
    playRecording();
    return;
  }
  const { width, height } = stats.recording;
  const isSmall = Math.min(width, height) < SMALL_RECORDING;
  stop();
  if (isSmall) {
    say('This recording is too small', `Its picture has only ${width} × ${height} pixels. Record with the Camera app, then choose it from the Photo Library. Take Video makes small ones.`);
  } else if (!rank) {
    say('No code was found in the recording', 'Film the moving code so that it fills most of the width, hold still, and record for 20 seconds.');
  } else {
    const missing = state.progress.blockCount - rank;
    say('The recording ended too early', `${grouped(missing)} ${missing === 1 ? 'piece is' : 'pieces are'} missing. Record the code again and choose that recording too: the pieces you have are kept.`);
  }
}

function finish(file, now) {
  file.seconds = state.source === 'camera' && state.firstReadAt >= state.since ? (now - state.firstReadAt) / 1000 : 0;
  state.over = true;
  state.file = file;
  state.phase = 'done';
  stop();
  showResult(file);
  els.resultTitle.focus({ preventScroll: true });
  els.result.scrollIntoView({ block: 'start' });
}

function fail(reason) {
  state.over = true;
  state.progress = null;
  stats.error = reason;
  stop();
  say('The pieces do not fit together', 'Every piece arrived, but the file did not pass its checksum. Start again.');
}

// ---------- what the page says ----------

function say(title, detail = '', tips = []) {
  els.title.textContent = title;
  els.detail.textContent = detail;
  els.detail.hidden = !detail;
  els.tips.replaceChildren(...tips.map((tip) => Object.assign(document.createElement('li'), { textContent: tip })));
  els.tips.hidden = !tips.length;
}

function currentStatus() {
  const now = performance.now();
  state.arrivals = state.arrivals.filter((at) => now - at < RATE_SECONDS * 1000);
  const span = Math.min(RATE_SECONDS, Math.max(0.5, (now - state.since) / 1000));
  return describe({
    source: state.source,
    paused: !!state.camera && state.camera.isPaused,
    needsTap: state.needsTap,
    searchingFor: (now - state.since) / 1000,
    sinceLastRead: state.progress ? (now - state.lastReadAt) / 1000 : null,
    notice: now - state.noticeAt < 1500 ? state.notice : '',
    pixelsPerModule: stats.pixelsPerModule,
    progress: state.progress,
    rate: state.arrivals.length / span,
  });
}

/** Runs a few times a second. */
function tick() {
  if (state.phase !== 'scanning') return;
  const { pump, camera } = state;
  if (document.visibilityState !== 'visible' || state.needsTap || (camera && camera.isPaused)) pump.allIsWell();
  const still = pump.watch();
  if (pump.unansweredFor > READER_GONE_AFTER) {
    reader.isBroken = true;
    stats.error = 'reader: no answer';
    stop();
    sayReaderIsBroken();
    return;
  }
  if (state.source === 'recording' && els.video.ended) {
    if (!pump.waiting.size) recordingEnded();
    return;
  }
  if (still < 1) {
    state.revivals = 0;
  } else if (still > REVIVE_AFTER * (state.revivals + 1) && state.revivals < (camera ? 1 : 5)) {
    state.revivals++;
    if (camera) camera.revive();
    else nudgeRecording();
  } else if (camera ? still > FROZEN_AFTER && !pump.isDark : still > STUCK_AFTER) {
    stats.error = `nothing new for ${Math.round(still)} s`;
    stop();
    if (camera) say('The camera shows nothing new', 'Start it again. If that does not help, close this page and open it again in Safari.');
    else say('The recording does not play', 'Choose it again; the pieces you have are kept. If that does not help, reload this page.');
    return;
  }
  render();
}

let shownStatus = '';

function render() {
  const { phase, progress } = state;
  const scanning = phase === 'scanning';
  els.scan.hidden = phase === 'done';
  els.result.hidden = phase !== 'done';
  els.start.hidden = phase !== 'idle';
  els.how.hidden = phase !== 'idle';
  els.tap.hidden = !state.needsTap;
  els.stop.hidden = phase !== 'scanning' && phase !== 'opening';
  els.finder.classList.toggle('receiving', !!progress);
  els.progress.hidden = !progress;

  const status = currentStatus();
  let shown = '';
  if (phase === 'opening') {
    say(state.source === 'camera' ? 'Starting the camera' : 'Opening the recording');
  } else if (scanning) {
    // Written only when it changes: a screen reader announces every change of this text.
    shown = `${status.title} ${status.detail}`;
    if (shown !== shownStatus) say(status.title, status.detail, status.tips);
  }
  shownStatus = shown;
  if (progress) {
    els.outline.style.strokeDashoffset = String(100 - 100 * status.fraction);
    els.percent.textContent = status.percent;
    els.pieces.textContent = status.pieces;
    els.pace.textContent = scanning ? status.pace : '';
    els.progress.setAttribute('aria-valuenow', String(Math.floor(status.fraction * 100)));
    els.progress.setAttribute('aria-valuetext', status.pieces);
  }
  if (els.details.open) renderDetails();
}

// ---------- the result ----------

let imageUrl = '';

function showResult(file) {
  els.rName.textContent = file.name;
  const facts = [formatBytes(file.bytes.byteLength)];
  if (file.type) facts.push(file.type.split(';')[0]);
  if (file.seconds) facts.push(formatSeconds(file.seconds));
  els.rFacts.textContent = facts.join(' · ');

  if (imageUrl) URL.revokeObjectURL(imageUrl);
  imageUrl = /^image\/(png|jpeg|gif|webp)$/.test(file.type) ? URL.createObjectURL(new Blob([file.bytes], { type: file.type })) : '';
  els.rImage.hidden = !imageUrl;
  if (imageUrl) els.rImage.src = imageUrl;
  else els.rImage.removeAttribute('src');

  els.rText.hidden = !file.text;
  els.rText.textContent = file.text ? file.text.preview : '';
  els.rPartial.hidden = !(file.text && file.text.partial);
  els.copy.hidden = !file.text;
  els.copy.textContent = 'Copy text';
  const [way, other] = waysToSave(file);
  els.save.onclick = () => save(way);
  els.download.hidden = !other;
  els.download.onclick = () => save(other);
  els.rNote.textContent = way === 'share' ? 'Then choose Save to Files.' : '';

  els.rHash.replaceChildren(
    ...file.sha256.match(/.{8}/g).flatMap((group, index) =>
      index ? [' ', group] : [Object.assign(document.createElement('b'), { textContent: group })],
    ),
  );
}

async function save(way) {
  // The call comes first: the browser only allows it directly after a tap.
  const said = await saveFile(state.file, way);
  if (said) els.rNote.textContent = said;
}

function scanAnother() {
  state.phase = 'idle';
  render();
  say('Scan the moving code', 'Start the next transfer on the sender page first.');
  els.title.focus({ preventScroll: true });
  window.scrollTo(0, 0);
  if (state.source === 'camera') startCamera();
}

// ---------- details ----------

function report() {
  return {
    page: `agqr-scanner ${BUILD}`,
    browser: navigator.userAgent,
    screen: `${screen.width}x${screen.height} at ${devicePixelRatio}`,
    inClaude,
    phase: state.phase,
    source: state.source,
    camera: stats.camera,
    cameras: stats.cameras,
    recording: stats.recording,
    video: `${els.video.videoWidth}x${els.video.videoHeight}`,
    frames: state.pump ? state.pump.frames : 0,
    polling: state.pump ? state.pump.polling : false,
    pictures: stats.counts,
    readMs: Math.round(stats.readMs * 10) / 10,
    grabMs: state.pump ? Math.round(state.pump.grabMs * 10) / 10 : 0,
    pixelsPerModule: Math.round(stats.pixelsPerModule * 10) / 10,
    progress: state.progress && { rank: state.progress.rank, blockCount: state.progress.blockCount, blockSize: state.progress.blockSize },
    seconds: state.file ? Math.round(state.file.seconds * 10) / 10 : Math.round((performance.now() - state.since) / 100) / 10,
    error: stats.error,
  };
}

function renderDetails() {
  const { counts, camera } = stats;
  const looked = Object.values(counts).reduce((sum, count) => sum + count, 0);
  const rows = [
    ['Camera', camera ? `${camera.label}, ${camera.width} × ${camera.height}, ${Math.round(camera.frameRate || 0)} a second, zoom ${camera.zoom || 'none'}` : 'Not started'],
    ['Pictures', looked ? `${grouped(looked)} looked at, ${grouped(counts.piece)} read, ${grouped(counts.unreadable)} blurred or cut off` : 'None yet'],
    ['Reader', stats.readMs ? `${Math.round(stats.readMs)} ms a picture` : 'Waiting'],
    ['Code size', stats.pixelsPerModule ? `${stats.pixelsPerModule.toFixed(1)} pixels per module` : 'Not seen yet'],
    ['This page', `Build ${BUILD}`],
  ];
  if (stats.error) rows.push(['Last error', stats.error]);
  els.figures.replaceChildren(
    ...rows.flatMap(([name, value]) => [
      Object.assign(document.createElement('dt'), { textContent: name }),
      Object.assign(document.createElement('dd'), { textContent: value }),
    ]),
  );
}

// ---------- the phone ----------

let screenLock = Promise.resolve(null);

/** Keeps the screen on while scanning. The browser drops the lock whenever the page is hidden. */
function keepAwake() {
  if (!navigator.wakeLock) return;
  screenLock = screenLock
    .then(async (lock) => {
      const isWanted = state.phase === 'scanning' && document.visibilityState === 'visible';
      if (lock && !lock.released && isWanted) return lock;
      if (lock) await lock.release();
      return isWanted ? navigator.wakeLock.request('screen') : null;
    })
    .catch(() => null); // the screen may go dark, as it would without this
}

/** iOS pauses the camera and the recording of a page in the background, and does not always wake them up again. */
function onVisibility() {
  if (document.visibilityState === 'visible' && state.phase === 'scanning') {
    state.pump.allIsWell();
    if (state.camera) state.camera.revive();
    else if (!state.needsTap && !els.video.ended) playRecording();
  }
  keepAwake();
}

// ---------- start ----------

els.camera.addEventListener('click', () => startCamera());
els.recording.addEventListener('change', () => {
  const [file] = els.recording.files;
  if (file) startRecording(file);
  els.recording.value = ''; // so that choosing the same one again counts as a change
});
els.play.addEventListener('click', () => playRecording());
els.video.addEventListener('loadedmetadata', () => {
  if (state.source !== 'recording') return;
  const { duration, videoWidth, videoHeight } = els.video;
  Object.assign(stats.recording, { seconds: duration, width: videoWidth, height: videoHeight });
});
els.video.addEventListener('error', () => {
  if (state.source !== 'recording' || !els.video.getAttribute('src') || !els.video.error) return;
  cannotPlay(`video: ${els.video.error.message || els.video.error.code}`);
});
els.stop.addEventListener('click', () => {
  stop();
  if (state.progress) say('Stopped', 'The pieces you have are kept. Go on with the camera or a recording.');
  else say('Scan the moving code', 'Show it with AirGap QR sender on another screen.');
});
els.copy.addEventListener('click', async () => {
  const copied = await copyText(new TextDecoder().decode(state.file.bytes));
  els.copy.textContent = copied ? 'Copied' : 'Copy text';
  if (!copied) els.rNote.textContent = 'The text could not be copied. Select it above instead.';
});
els.again.addEventListener('click', scanAnother);
els.details.addEventListener('toggle', () => els.details.open && renderDetails());
els.report.addEventListener('click', async () => {
  const text = JSON.stringify(report(), null, 1);
  els.reportNote.textContent = (await copyText(text)) ? 'Copied.' : text;
});
document.addEventListener('visibilitychange', onVisibility);
setInterval(tick, 200);

startReader();
render();
if (inApp) {
  // The recording is the way that works here.
  els.camera.classList.remove('primary');
  els.recordingLabel.classList.add('primary');
  els.start.append(els.camera);
  els.how.open = true;
  say('Scan a recording of the code', 'This page is open inside another app, which has no camera for it. Open the page in Safari to scan directly, or use a recording.');
}

// Hooks for the automated tests (tools/sim).
window.agqrScanner = { report, file: () => state.file, loaded: reader.loaded };
