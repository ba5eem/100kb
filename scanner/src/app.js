// AirGap QR scanner: reads the sender's animated code with the camera, or from a recording of it, and rebuilds
// the file. The pictures and the file never leave the page.

import workerSource from 'worker-source';
import { Camera, listCameras } from './camera.js';
import {
  STANDS_STILL_AFTER, cameraProblem, describe, formatBytes, formatSeconds, grouped, isTooSmall, readerProblem, recordingProblem,
} from './describe.js';
import { FramePump, finderSquare, middleSquare, wholePicture } from './pump.js';
import { copyText, inClaude, saveFile, waysToSave } from './save.js';

/** Which version of the page this is. The build fills it in. */
const BUILD = '__BUILD__';

/** New pieces per second are averaged over this long. */
const RATE_SECONDS = 3;
/** When the video has stood still for so many seconds, it is started anew: the camera once, a recording several times. */
const REVIVE_AFTER = 2;
/** After so many seconds it is given up. */
const FROZEN_AFTER = 6;
/** The same for a recording, and for the first picture of the camera: both may take a moment. */
const STUCK_AFTER = 12;
/** The QR reader is there in well under a second, or never. */
const READER_LATE_MS = 20000;
/** It needs some 10 ms for a picture. After so many seconds without an answer it is gone. */
const READER_GONE_AFTER = 10;
/** A browser asks before it opens the camera. An answer that comes faster than this is its own. */
const AT_ONCE_MS = 150;
/** Not every picture of a recording gets read the first time, so it is played again while that still helps. */
const PASSES = 5;
/** What was seen less than this ago is still in view. */
const IN_VIEW_MS = 1500;
/** When the reader has had no time for this share of the pictures, the next time is at half the speed. */
const TOO_FAST = 0.2;
const SLOWEST = 0.25;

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
  codes: 0, // how many codes have followed one another in this scan
  codeSince: 0, // when the last of them was read for the first time
  codeAt: 0, // and when for the last time
  arrivals: [], // when the last new pieces came in
  found: 0, // how many there have been on this page, of all transfers
  notice: '', // what else is in view: 'newer', 'finished' or 'unreadable'
  noticeAt: 0,
  isSmall: false, // the code is too small in the picture
  file: null,
  mayForget: false, // the file has been saved, or the person does not want it
  passes: 0, // how often the recording has been played
  passStart: { found: 0, frames: 0, skipped: 0 }, // how things stood when this pass over the recording began
};

const newCounts = () => ({ nothing: 0, unreadable: 0, other: 0, newer: 0, finished: 0, foreign: 0, piece: 0 });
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
  reader.loaded.catch((error) => readerIsGone(error.message));
}

function readerIsGone(reason) {
  reader.isBroken = true;
  stats.error = `reader: ${reason}`;
  sayReaderIsBroken();
}

function sayReaderIsBroken() {
  stopAndSay(readerProblem({ hasWebAssembly: typeof WebAssembly === 'object' }));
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

/** For what the reader says about a picture, see Intake.look(). */
function onAnswer(answer) {
  if (state.pump) state.pump.answered(answer.id, ['newer', 'finished', 'foreign', 'piece'].includes(answer.sight));
  if (answer.transfer !== state.transfer || state.over) return;
  const now = performance.now();
  if (answer.error) stats.error = `reader: ${answer.error}`;
  stats.counts[answer.sight]++;
  stats.readMs = stats.readMs ? stats.readMs * 0.9 + answer.ms * 0.1 : answer.ms;
  const isRead = answer.sight !== 'unreadable';
  if (answer.modules && answer.sight !== 'other') {
    stats.pixelsPerModule = answer.side / answer.modules;
    const fill = answer.side / finderSquare(els.video.videoWidth, els.video.videoHeight).width;
    state.isSmall = isTooSmall({ isRead, pixelsPerModule: stats.pixelsPerModule, fill }, state.isSmall);
  } else if (!isRead) {
    state.isSmall = false; // the reader cannot tell how large it is, as a rule because it is cut off
  }

  // A picture taken between two codes shows both at once and cannot be read. It says nothing against what the last one said.
  const saysMore = ['newer', 'finished'].includes(state.notice) && now - state.noticeAt < IN_VIEW_MS;
  if (['newer', 'finished'].includes(answer.sight) || (!isRead && !saysMore)) {
    state.notice = answer.sight;
    state.noticeAt = now;
  }
  if (!['foreign', 'piece'].includes(answer.sight)) return;
  if (!answer.isRepeat || !state.codes) {
    state.codes++;
    state.codeSince = now;
  }
  state.codeAt = now;
  if (answer.sight === 'foreign') return;
  state.progress = answer.progress;
  state.lastReadAt = now;
  if (answer.isNew) {
    if (answer.progress.rank === 1) state.firstReadAt = now;
    state.arrivals.push(now);
    state.found++;
  }
  if (answer.file) finish(answer.file, now);
  else if (answer.failure) fail(answer.failure);
}

// ---------- scanning ----------

/** What both ways to scan begin with. Returns the number that tells this attempt from later ones. */
function beginning(source) {
  stop();
  state.source = source;
  state.phase = 'opening';
  state.isSmall = false;
  stats.counts = newCounts();
  stats.pixelsPerModule = 0;
  stats.error = '';
  render();
  focusTitle();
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
    camera = await Camera.open();
  } catch (error) {
    if (attempt !== state.attempt) return;
    stats.error = `${error.name}: ${error.message}`;
    stopAndSay(cameraProblem(error, { inApp, inFrame: inClaude, atOnce: performance.now() - asked < AT_ONCE_MS }));
    return;
  }
  if (attempt !== state.attempt) {
    camera.close();
    return;
  }
  state.camera = camera; // from here on, stop() switches it off
  camera.onEnded = () => {
    stopAndSay({ title: 'The camera has stopped', detail: 'Something else may be using it. Start it again; the pieces you have are kept.' });
  };
  camera.showIn(els.video);
  if (!(await readerIsReady(attempt))) return;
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
  scan([wholePicture, middleSquare]);
  state.passes = 0;
  nextPass();
}

/** Plays the recording from its beginning. */
function nextPass() {
  const { frames, skipped } = state.pump;
  state.passes++;
  state.passStart = { found: state.found, frames, skipped };
  if (els.video.currentTime > 0) els.video.currentTime = 0;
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
  stopAndSay({ title: 'That recording could not be played', detail: 'Choose another one, or record the code again with the Camera app.' });
}

/** Starts to read what the video shows. `areas` are the parts of the picture to look at: see FramePump. */
function scan(areas) {
  const isRecording = state.source === 'recording';
  if (state.over) nextTransfer(!isRecording);
  else if (isRecording) reader.worker.postMessage({ type: 'release' }); // it was chosen on purpose
  const { transfer } = state;
  state.pump = new FramePump({
    video: els.video,
    view: els.view,
    areas,
    isRecording,
    send: (picture) => reader.worker.postMessage({ type: 'picture', transfer, ...picture }, [picture.pixels]),
  });
  state.pump.start();
  state.phase = 'scanning';
  state.since = performance.now();
  state.arrivals = [];
  state.codes = state.codeSince = state.codeAt = 0;
  state.notice = '';
  state.revivals = 0;
  keepAwake();
  render();
}

function releaseVideo() {
  cameraFacts();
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

/** Ends scanning and says why, or what to do next. */
function stopAndSay({ title, detail }) {
  stop();
  say(title, detail);
  focusTitle();
}

/** The recording is over, all its pictures are read, and the file is not complete. */
function recordingEnded() {
  const { pump, passStart } = state;
  const hasHelped = state.found > passStart.found;
  // At the same speed, a slow phone might skip the same pictures again.
  const slower = els.video.playbackRate / 2;
  const isTooFast = pump.skipped - passStart.skipped > TOO_FAST * (pump.frames - passStart.frames) && slower >= SLOWEST;
  if (state.codes > 1 && (isTooFast || hasHelped) && state.passes < PASSES) {
    if (isTooFast) els.video.playbackRate = slower;
    nextPass();
    return;
  }
  const standsStill = state.codes === 1 && sameCodeFor() > STANDS_STILL_AFTER;
  stopAndSay(recordingProblem({ ...stats.recording, counts: stats.counts, standsStill, progress: state.progress }));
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
  stopAndSay({ title: 'The pieces do not fit together', detail: 'Every piece arrived, but the file did not pass its checksum. Start again.' });
}

// ---------- what the page says ----------

function say(title, detail = '', tips = []) {
  els.title.textContent = title;
  els.detail.textContent = detail;
  els.detail.hidden = !detail;
  els.tips.replaceChildren(...tips.map((tip) => Object.assign(document.createElement('li'), { textContent: tip })));
  els.tips.hidden = !tips.length;
}

/** So that VoiceOver reads it, and keeps its place when the button that was used last has gone. */
function focusTitle() {
  els.title.focus({ preventScroll: true });
}

/** For how many seconds the last code has been the last one. More than a moment, and the sender is paused. */
const sameCodeFor = () => (state.codeAt - state.codeSince) / 1000;

function currentStatus() {
  const now = performance.now();
  state.arrivals = state.arrivals.filter((at) => now - at < RATE_SECONDS * 1000);
  const span = Math.min(RATE_SECONDS, Math.max(0.5, (now - state.since) / 1000));
  return describe({
    source: state.source,
    paused: !!state.camera && state.camera.isPaused,
    needsTap: state.needsTap,
    starting: !state.pump || !state.pump.frames,
    searchingFor: (now - state.since) / 1000,
    sinceLastRead: state.progress ? (now - state.lastReadAt) / 1000 : null,
    sameCodeFor: now - state.codeAt < IN_VIEW_MS ? sameCodeFor() : 0,
    notice: now - state.noticeAt < IN_VIEW_MS ? state.notice : '',
    isSmall: state.isSmall,
    progress: state.progress,
    rate: state.arrivals.length / span,
  });
}

/** Runs a few times a second. */
function tick() {
  if (state.phase !== 'scanning') return;
  const { pump, camera } = state;
  if (!pump.frames) state.since = performance.now(); // the search begins with the first picture
  if (document.visibilityState !== 'visible' || state.needsTap || (camera && camera.isPaused)) pump.allIsWell();
  const still = pump.watch();
  if (pump.unansweredFor > READER_GONE_AFTER) {
    readerIsGone('no answer');
    return;
  }
  if (state.source === 'recording' && (els.video.ended || (still > REVIVE_AFTER && els.video.duration - els.video.currentTime < 0.5))) {
    if (!pump.waiting.size) recordingEnded();
    return;
  }
  if (still < 1) {
    state.revivals = 0;
  } else if (still > REVIVE_AFTER * (state.revivals + 1) && state.revivals < (camera ? 1 : 5)) {
    state.revivals++;
    if (camera) camera.revive();
    else nudgeRecording();
  } else if (camera && pump.frames ? still > FROZEN_AFTER && !pump.isDark : still > STUCK_AFTER) {
    stats.error = `nothing new for ${Math.round(still)} s`;
    stopAndSay(
      camera
        ? {
            title: pump.frames ? 'The camera shows nothing new' : 'The camera shows no picture',
            detail: 'Start it again. If that does not help, close this page and open it again in Safari.',
          }
        : { title: 'The recording does not play', detail: 'Choose it again; the pieces you have are kept. If that does not help, reload this page.' },
    );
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
  if (phase === 'opening' || scanning) {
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
  els.rNote.textContent = `${way === 'share' ? 'Tap Save file, then choose Save to Files. ' : ''}This page forgets the file when you close it.`;
  setMayForget(false);

  els.rHash.replaceChildren(
    ...file.sha256.match(/.{8}/g).flatMap((group, index) =>
      index ? [' ', group] : [Object.assign(document.createElement('b'), { textContent: group })],
    ),
  );
}

async function save(way) {
  // The call comes first: the browser only allows it directly after a tap.
  const { isSaved, note } = await saveFile(state.file, way);
  if (isSaved) setMayForget(true);
  if (note) els.rNote.textContent = note;
}

function setMayForget(may) {
  state.mayForget = may;
  els.again.textContent = 'Scan another file';
}

function scanAnother() {
  if (!state.mayForget) {
    setMayForget(true);
    els.again.textContent = 'Not saved yet. Tap again to forget it';
    els.again.disabled = true; // for the second tap of a double tap
    setTimeout(() => (els.again.disabled = false), 600);
    return;
  }
  state.phase = 'idle';
  state.progress = null;
  render();
  say('Scan the moving code', 'Start the next transfer on the sender page first.');
  els.title.focus({ preventScroll: true });
  window.scrollTo(0, 0);
  if (state.source === 'camera') startCamera();
}

// ---------- details ----------

/** What the camera is doing, or did when it was last on. */
function cameraFacts() {
  const now = state.camera && state.camera.describe();
  if (now && now.width) stats.camera = now;
  return stats.camera;
}

function report() {
  return {
    page: `agqr-scanner ${BUILD}`,
    browser: navigator.userAgent,
    screen: `${screen.width}x${screen.height} at ${devicePixelRatio}`,
    inClaude,
    phase: state.phase,
    source: state.source,
    camera: cameraFacts(),
    cameras: stats.cameras,
    recording: stats.recording,
    video: `${els.video.videoWidth}x${els.video.videoHeight}`,
    frames: state.pump ? state.pump.frames : 0,
    skipped: state.pump ? state.pump.skipped : 0,
    passes: state.passes,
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
  const { counts } = stats;
  const camera = cameraFacts();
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
  stopAndSay(
    state.progress
      ? { title: 'Stopped', detail: 'The pieces you have are kept. Go on with the camera or a recording.' }
      : { title: 'Scan the moving code', detail: 'Show it with AirGap QR sender on another screen.' },
  );
});
els.copy.addEventListener('click', async () => {
  const copied = await copyText(new TextDecoder().decode(state.file.bytes));
  els.copy.textContent = copied ? 'Copied' : 'Copy text';
  if (copied) setMayForget(true);
  else els.rNote.textContent = 'The text could not be copied. Select it above instead.';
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
