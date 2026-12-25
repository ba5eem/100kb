// Lux scanner: reads the still picture of the Lux sender with the camera, or from photos of it, and gives back the file that is
// in it. The photos and the file never leave the page.

import workerSource from 'worker-source';
import { copyText, inClaude, isHomeScreenApp, saveFile, waysToSave } from '../../../scanner/src/save.js';
import { screenKeeper } from '../../../sender/src/awake.js';
import { Advisor, BEHIND, LIMITS } from './advice.js';
import { Album, testPictures } from './album.js';
import { Camera, listCameras } from './camera.js';
import { median, rowsOf, textOf, trace } from './details.js';
import { FramePump, newNumber } from './frames.js';
import { outlineOf } from './geometry.js';
import { PhotoReader } from './photo.js';
import { cameraProblem, contentProblem, fileProblem, isClear, photoProblem, readerProblem } from './problems.js';
import { RemoteReader } from './remote.js';
import { Slip } from './slip.js';

/** Which version of the page this is. The build fills it in. */
const BUILD = '__BUILD__';

/** When the video has stood still for so many seconds, the camera is started anew, once. */
const REVIVE_AFTER = 2;
/** After so many seconds it is given up. */
const FROZEN_AFTER = 6;
/** The first picture of a camera may take longer. */
const STUCK_AFTER = 12;
/**
 * After so many seconds without an answer the reader is gone. A blurred picture can take it a minute on an old iPhone, but then it gives
 * a sign of life every few seconds.
 */
const READER_GONE_AFTER = 60;
/** A try for the content that takes longer than so many seconds is worth a word. */
const LONG_TRY = 3;
/** The reader starts over after a failure. After so many in a row, at photos or in tries for the content, it has no use. */
const MOST_FAILURES = 3;
/** A browser asks before it opens the camera. An answer that comes faster than this is its own. */
const AT_ONCE_MS = 150;
/** That a read picture did not pass the check stays on the page for so long. */
const FAILED_MS = 3000;
/** Whoever stops after so many seconds without a result is offered to save the test pictures. */
const PATIENCE = 8;
/** The finder shows a photo from the library with so many pixels on each side. */
const FINDER_SIDE = 800;
/** So many of the last answers and times are kept for the details. */
const KEPT_ANSWERS = 40;

/** A tiny program with the fast arithmetic that the reader needs: Safari has it since iOS 16.4. */
const VECTORS = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11);

const FIRST_WORDS = { title: 'Scan the picture', detail: 'Show it with the Lux sender on another screen. The file is read on this phone and goes nowhere else.' };
const IS_KEPT = 'What has been read so far is kept.';
const ABOUT_SHOTS = 'The file holds the last photos of that screen and the details of this scan, nothing else. It helps to improve this scanner. Anyone who gets it can read the picture.';

const $ = (id) => document.getElementById(id);
const els = {
  scan: $('scan'), video: $('video'), view: $('view'), found: $('found'), zoom: $('zoom'), start: $('start'), camera: $('camera'),
  photos: $('photos'), photosLabel: $('photos-label'), how: $('how'), stop: $('stop'), title: $('title'), detail: $('detail'), tips: $('tips'),
  signal: $('signal'), progress: $('progress'), percent: $('percent'), level: $('level'), count: $('count'), forget: $('forget'), offer: $('offer'),
  result: $('result'), details: $('details'), figures: $('figures'), report: $('report'), reportNote: $('report-note'), shots: $('shots'),
};

/** iPhone apps that show web pages leave out the word Safari, and give those pages no camera. Pages on the Home Screen leave it out too. */
const inApp = /iPhone|iPad|iPod/.test(navigator.userAgent) && !/Safari\//.test(navigator.userAgent) && !isHomeScreenApp;

const state = {
  phase: 'idle', // 'idle', 'opening' (the camera), 'scanning', 'photos' (from the library) or 'done'
  attempt: 0, // goes up whenever something starts or stops, so that what is still under way from before gives up
  camera: null,
  pump: null,
  zoom: 2, // what the person has chosen
  since: 0, // when scanning began
  firstPhoto: 0, // the photos of this scan, or the ones that were chosen, have higher numbers
  isRevived: false, // the camera has been started anew because the video stood still
  advisor: null,

  // What is known about the picture. All of it is kept when scanning stops, until another one begins.
  from: 0, // photos with a lower number belong to an earlier picture
  isOver: false, // the content is out, or it was forgotten: the next photo begins another picture
  progress: null, // what the reader has, see Reading.progress. null: nothing yet
  last: null, // what is known from the last photos with the picture: scale, light, sharpness and classIndex, see Reading.add()
  missingSince: 0, // when the first photo without the picture was taken, after one with it. 0: it is in the last one
  refused: 0, // photos in a row in which the picture was found, but which could not be used
  failure: '', // why the last content that came out did not pass the check
  failedAt: -Infinity,
  needsHelp: false, // the signal does not rise any more, or the person has given up
  file: null,

  photo: { index: 0, count: 0 }, // which one of the chosen photos is being read
  askedAt: 0, // when the reader was last asked about one of them; 0: it owes no answer
  askedId: 0, // the number that it was asked with
  tryingSince: 0, // when the reader said first that it is trying for the content and has a chance; 0: it is not
};

const reader = { remote: null, isBroken: false, failures: 0, failedTries: 0 };
const album = new Album();

const newStats = () => ({
  frames: 0, photos: { nothing: 0, seen: 0, poor: 0, added: 0 }, copyMs: [], addMs: [], solveMs: [], trace: [], bits: 0, need: 0,
  pixels: null, photo: null, measured: null,
});
/** What the details at the bottom of the page show, about this picture and about this phone. */
let stats = newStats();
const phone = { camera: null, cameras: [], error: '' };

const keepLast = (list, item) => {
  list.push(item);
  if (list.length > KEPT_ANSWERS) list.shift();
};

// ---------- the reader ----------

const browser = {
  hasWebAssembly: typeof WebAssembly === 'object',
  hasVectors: typeof WebAssembly === 'object' && WebAssembly.validate(VECTORS),
};

function startReader() {
  if (!browser.hasVectors) {
    readerIsGone(browser.hasWebAssembly ? 'no fixed-width SIMD' : 'no WebAssembly');
    return;
  }
  const packed = atob($('reader-wasm').textContent.trim());
  const wasm = Uint8Array.from(packed, (character) => character.charCodeAt(0)).buffer;
  reader.remote = new RemoteReader({ source: workerSource, wasm, onAnswer, onGone: readerIsGone });
}

/** Nothing can be read any more, and only loading the page anew helps. */
function readerIsGone(reason) {
  if (reader.isBroken) return;
  reader.isBroken = true;
  state.tryingSince = 0;
  if (reader.remote) reader.remote.end();
  phone.error = `reader: ${reason}`;
  if (state.phase === 'done') return; // the file is there, and stays
  stopAndSay(readerProblem(browser));
}

/** Resolves with false when something else has begun in the meantime, also because the reader is broken. */
async function readerIsReady(attempt) {
  const isLoaded = !reader.isBroken && (await reader.remote.loaded);
  return isLoaded && attempt === state.attempt;
}

/** The next photo begins another picture. */
function startOver() {
  if (reader.remote) reader.remote.send({ type: 'over' });
  album.clear();
  stats = newStats();
  Object.assign(state, {
    from: newNumber(), isOver: false, progress: null, last: null, missingSince: 0, refused: 0, failure: '', failedAt: -Infinity, needsHelp: false, file: null,
    tryingSince: 0,
  });
}

function onAnswer(answer) {
  if (state.askedAt) {
    // Only the answer that is owed ends the wait for it. Until then the reader may be at work on something from before the last stop: a
    // sign of life, on whatever it is, starts the wait anew, and so does an answer that says that one more is to come.
    if (answer.type === 'working' || (answer.id === state.askedId && answer.isSolving)) state.askedAt = performance.now();
    else if (answer.id === state.askedId) state.askedAt = 0;
  }
  if (answer.type === 'added') onAdded(answer);
  else if (answer.type === 'working') onWorking(answer);
  else if (answer.type === 'solved') onSolved(answer);
  else if (answer.type === 'measured') stats.measured = answer.report;
  if (answer.error) onReaderFailure(answer);
  else if (answer.type !== 'measured') reader.failures = 0;
  // Before every try a photo is added without an error, so tries that fail are never in a row for the count above. They have their own.
  if (answer.type === 'solved') {
    reader.failedTries = answer.error ? reader.failedTries + 1 : 0;
    if (reader.failedTries >= MOST_FAILURES) readerIsGone(answer.error);
  }
  render();
}

/** The reader has failed at a photo, and has forgotten all others with it. */
function onReaderFailure({ id = Infinity, error }) {
  phone.error = `reader: ${error}`;
  if (id > state.from) state.progress = null;
  if (++reader.failures >= MOST_FAILURES) readerIsGone(error);
}

/** The first answer to every photo: is the picture in it, and did it help? See Reading.add(). */
function onAdded(answer) {
  const { id, state: outcome, marks = null, isSolving, kept, scale, light, sharpness, classIndex, count, signal, sinceRise } = answer;
  const { pump } = state;
  const photo = pump && pump.current && pump.current.id === id ? pump.current : null; // null: it is from the library, or outdated
  const isOutdated = id < state.from || state.phase === 'done';
  if (!isOutdated && outcome === 'added' && count === 1) album.clear(); // of a picture that was in view before
  if (photo) {
    keep(answer, photo, isOutdated);
    showFound(pump.answered(id, marks));
    if (!isSolving) pump.release(id);
  } else if (kept && pump) pump.takeBack(kept);
  if (isOutdated || answer.error) return;

  keepLast(stats.trace, trace(answer));
  keepLast(stats.addMs, answer.ms);
  stats.photos[outcome]++;
  if (state.phase === 'scanning' && id < state.firstPhoto) {
    // It is from before the camera was started, a frame of the scan before or a chosen photo: it says how far the reading is, and
    // nothing about what is in view now.
    if (outcome === 'added') state.progress = { count, signal, sinceRise };
    return;
  }
  if (outcome === 'nothing') {
    // Whoever comes closer leaves the part of the finder where the picture was before. The next photo shows all of it.
    if (!(photo && photo.isPart)) state.missingSince = state.missingSince || performance.now() - answer.ms;
    return;
  }
  state.missingSince = 0;
  state.last = { ...state.last, light, ...(photo && photo.isOutdated ? {} : { scale }) }; // or it is from before the zoom was changed
  if (outcome === 'added') {
    Object.assign(state.last, { sharpness, classIndex });
    state.refused = 0;
    state.progress = { count, signal, sinceRise };
  } else state.refused++;
}

/** Keeps a camera frame for "Save test pictures" if it is worth it, and has the buffers used again that are not needed any more. */
function keep({ state: outcome, marks, scale, match, light, sharpness, kept }, { area }, isOutdated) {
  if (!kept) return;
  const { pump, zoom, since } = state;
  if (!marks || isOutdated) {
    pump.takeBack(kept);
    return;
  }
  const { width, height } = pump.format;
  const facts = { state: outcome, scale, match, light, sharpness, zoom, turn: pump.turn, frame: [width, height], seconds: Math.round((performance.now() - since) / 100) / 10 };
  for (const data of album.keep({ ...kept, marks, origin: area, facts }, outcome === 'added')) pump.takeBack({ ...kept, data });
}

/** A try for the content takes long, with a blurred photo for example: this is how far it has come. See Reading.solve(). */
function onWorking({ id, count, signal, sinceRise }) {
  if (state.pump) state.pump.stillAtWork(); // also when it is a photo from before the last stop that keeps the reader busy
  if (id < state.from || state.phase === 'done') return;
  state.progress = { count, signal, sinceRise };
  state.tryingSince = state.tryingSince || performance.now();
}

/** The second answer, after a try for the content. See Reading.solve(). */
function onSolved(answer) {
  const { id, ms, isDone, file, failure, bits, need, count, signal, sinceRise } = answer;
  state.tryingSince = 0;
  if (state.pump) state.pump.release(id);
  if (id < state.from || state.phase === 'done' || answer.error) return;
  keepLast(stats.solveMs, ms);
  Object.assign(stats, { bits, need });
  state.progress = { count, signal, sinceRise };
  if (isDone) finish(file, count);
  else if (failure) contentFailed(failure, id);
}

// ---------- scanning ----------

/** What both ways to scan begin with. Returns the number that tells this attempt from later ones. */
function begin(phase) {
  stop();
  if (state.isOver) startOver();
  phone.error = '';
  state.phase = phase;
  state.firstPhoto = newNumber();
  render();
  focusTitle();
  return state.attempt;
}

/** Call directly from a tap: see Camera.open. */
async function startCamera() {
  const attempt = begin('opening');
  const asked = performance.now();
  let camera;
  try {
    camera = await Camera.open();
  } catch (error) {
    if (attempt !== state.attempt) return;
    phone.error = `${error.name}: ${error.message}`;
    stopAndSay(cameraProblem(error, { inApp, inFrame: inClaude, atOnce: performance.now() - asked < AT_ONCE_MS }));
    return;
  }
  if (attempt !== state.attempt) {
    camera.close();
    return;
  }
  state.camera = camera; // from here on, stop() switches it off
  camera.onEnded = () => {
    stopAndSay({ title: 'The camera has stopped', detail: `Something else may be using it. Start it again.${state.progress ? ` ${IS_KEPT}` : ''}` });
  };
  camera.zoom = state.zoom;
  camera.showIn(els.video);
  if (!(await readerIsReady(attempt))) return;
  scan();
  phone.cameras = camera.others.length ? camera.others : await listCameras();
}

function scan() {
  state.pump = new FramePump({
    video: els.video,
    view: els.view,
    send: (id, picture) => reader.remote.send({ type: 'add', id, picture: { ...picture, isLive: true } }),
  });
  state.pump.start();
  state.pump.holdUntil(state.camera.isSet);
  state.phase = 'scanning';
  state.advisor = new Advisor();
  state.since = state.missingSince = performance.now();
  state.last = null; // what it was like before says nothing about what is in view now
  state.refused = 0;
  keepAwake();
  render();
}

function changeZoom(factor) {
  const { camera, pump, last } = state;
  if (!pump || factor === camera.zoom) return;
  if (last && last.scale) last.scale *= factor / camera.zoom; // until the next photo says so
  state.zoom = factor;
  state.advisor = new Advisor(); // what it said was about the other zoom
  pump.holdUntil(camera.zoomTo(factor));
  showFound(null);
  render();
}

/** Reads photos from the library, one after the other, until the content is out. */
async function readPhotos(files) {
  state.photo = { index: 0, count: files.length };
  const attempt = begin('photos');
  keepAwake();
  if (!(await readerIsReady(attempt))) return;
  const isOver = () => attempt !== state.attempt;
  const ask = (message) => {
    state.askedAt = performance.now();
    state.askedId = message.id;
    reader.remote.send(message);
  };
  let hasFailed = false; // the reader, at one of these photos: then it has forgotten all of them
  const search = async (picture) => {
    const id = newNumber();
    const answer = reader.remote.answer('found', id);
    ask({ type: 'search', id, picture });
    const { marks, error } = await answer;
    if (isOver()) throw new Error('stopped');
    if (error) hasFailed = true;
    return marks;
  };

  /**
   * Reads one photo. Resolves with what became of it, or with nothing when all is over: the content is out, or somebody has tapped Stop.
   * isLast: no other photo follows. Then the content is not tried for here: that is done with all patience right after.
   */
  const readOne = async (file, isLast) => {
    const show = (...photo) => {
      if (isOver()) throw new Error('stopped');
      showPhoto(...photo);
    };
    const { picture, area, scale, size, kind } = await photoReader.read(file, { search, show });
    if (isOver()) return null;
    stats.photo = { kind, size, scale };
    if (!picture) {
      stats.photos.nothing++;
      return { kind, state: 'nothing' };
    }
    const id = newNumber();
    const answers = [reader.remote.answer('added', id), reader.remote.answer('solved', id)];
    ask({ type: 'add', id, picture: { ...picture, isLast } });
    const answer = await answers[0];
    if (isOver()) return null;
    if (answer.marks) showFound(outlineOf(answer.marks).map(({ x, y }) => inPhoto({ x: area.x + x / scale, y: area.y + y / scale }, size)));
    const { error } = answer.isSolving ? await answers[1] : answer;
    if (isOver()) return null;
    if (error) hasFailed = true;
    // how large the picture is in the photo itself, which may have been made smaller for the reader
    return { ...answer, kind, scale: answer.scale / scale };
  };

  let last = null; // the last photo with the picture
  let opened = 0; // how many photos could be opened
  let kind = ''; // what the last one of these was
  let problem = ''; // why the last one that could not be opened could not
  let isWorthIt = false; // there is something that has not been tried with all patience
  for (const [index, file] of files.entries()) {
    state.photo = { index, count: files.length };
    showFound(null);
    render();
    try {
      const photo = await readOne(file, index === files.length - 1);
      if (!photo) return;
      opened++;
      kind = photo.kind;
      if (photo.state !== 'nothing') last = photo;
      if (photo.state === 'added') isWorthIt = true;
    } catch (error) {
      if (isOver()) return;
      problem = error.code || 'unknown';
      phone.error = `photo: ${error.message}`;
    }
  }
  let tried = null; // what the try with all patience answered
  if (isWorthIt) {
    const id = newNumber();
    const answer = reader.remote.answer('solved', id);
    ask({ type: 'solve', id });
    tried = await answer;
    if (isOver()) return;
    if (tried.error) hasFailed = true;
  }
  if (isClear(tried)) {
    startOver(); // nothing of it is worth keeping: more photos of this picture would end the same way
    phone.error = `picture: clear, and no file (${tried.bits.toFixed(2)} of ${tried.most} bits)`;
  }
  const count = state.progress ? state.progress.count : 0;
  stopAndSay(opened ? photoProblem(last, { kind, photos: files.length, count, hasCamera: !inApp, hasFailed, tried }) : fileProblem(problem));
}

/** Where a point of a photo is in the finder, which shows all of it. */
function inPhoto({ x, y }, { width, height }) {
  const side = Math.max(width, height);
  return { x: (x + (side - width) / 2) / side, y: (y + (side - height) / 2) / side };
}

function showPhoto(image, width, height) {
  els.view.width = els.view.height = FINDER_SIDE;
  const scale = FINDER_SIDE / Math.max(width, height);
  const [w, h] = [width * scale, height * scale];
  const context = els.view.getContext('2d');
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, (FINDER_SIDE - w) / 2, (FINDER_SIDE - h) / 2, w, h);
}

/** Ends scanning, whatever it was doing. What has been read is kept. */
function stop() {
  state.attempt++;
  state.askedAt = 0;
  if (state.pump) {
    state.pump.stop();
    noteFrames();
    stats.frames += state.pump.frames;
  }
  state.pump = null;
  if (state.camera) {
    noteCamera();
    state.camera.close();
  }
  state.camera = null;
  els.view.width = els.view.height = 1; // clears the finder
  showFound([]);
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

function finish(file, photos) {
  file.seconds = state.phase === 'scanning' ? (performance.now() - state.since) / 1000 : 0;
  file.photos = photos;
  state.isOver = true;
  state.file = file;
  state.phase = 'done';
  stop();
  slip.show(file);
  slip.focus();
}

/** Something came out of the photos up to this one, but it is not what the sender put in. The reader has started over by itself. */
function contentFailed(code, id) {
  phone.error = `content: ${code}`;
  state.progress = null;
  const isTwice = state.failure === code;
  state.failure = code;
  state.failedAt = performance.now();
  // From a try that was under way at the last stop: it says nothing about what has begun since, and that has its turn next.
  if (state.phase !== 'idle' && id < state.firstPhoto) return;
  // The camera goes on by itself, once.
  if (isTwice || state.phase !== 'scanning') stopAndSay(contentProblem(code, state.phase === 'photos'));
}

function scanAnother() {
  state.phase = 'idle';
  startOver();
  stopAndSay(reader.isBroken ? readerProblem(browser) : { title: 'Scan the next picture', detail: `Show it on the other screen first, then ${inApp ? 'choose a photo of it' : 'start the camera'}.` });
  window.scrollTo(0, 0);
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

/**
 * Draws where the picture is.
 * @param {{x: number, y: number}[] | null} corners  in the finder, whose sides are 1 long. null: it is out of view, and the outline
 *        fades out. None: there is nothing in the finder any more
 */
function showFound(corners) {
  els.found.classList.toggle('in-view', !!corners && corners.length > 0);
  if (!corners) return;
  const points = corners.map(({ x, y }) => `${(100 * x).toFixed(2)},${(100 * y).toFixed(2)}`).join(' ');
  for (const polygon of els.found.children) polygon.setAttribute('points', points);
}

function currentAdvice() {
  if (state.phase === 'opening') return { title: 'Starting the camera', detail: 'If the phone asks, allow it.' };
  if (state.phase === 'photos') {
    const { index, count } = state.photo;
    if (reader.remote.isBehind(state.firstPhoto)) return { title: BEHIND.title, detail: `${BEHIND.detail} ${count > 1 ? 'The ones you chose come' : 'The one you chose comes'} next.` };
    const detail = isTryingLong() ? 'It is not quite sharp, so this takes longer: up to a minute.' : 'This takes a few seconds.';
    return { title: count > 1 ? `Reading photo ${index + 1} of ${count}` : 'Reading the photo', detail };
  }
  const { camera, pump, last, progress } = state;
  const now = performance.now();
  return state.advisor.advise(
    {
      isPaused: camera.isPaused,
      isStarting: !pump.frames,
      isBehind: reader.remote.isBehind(state.firstPhoto),
      hasFailed: now - state.failedAt < FAILED_MS,
      missingFor: state.missingSince ? (now - state.missingSince) / 1000 : 0,
      scale: last ? last.scale : 0,
      sharpness: (last && last.sharpness) || null,
      light: (last && last.light) || null,
      refused: state.refused,
      count: progress ? progress.count : 0,
      signal: progress ? progress.signal : 0,
      sinceRise: progress ? progress.sinceRise : 0,
      classIndex: last ? last.classIndex : undefined,
      nearest: camera.nearest,
      zoom: camera.zooms.length > 1 ? camera.zoom : 0,
    },
    now / 1000,
  );
}

/** The reader has been trying for the content for a while, and it gets somewhere. */
const isTryingLong = () => state.tryingSince > 0 && performance.now() - state.tryingSince > LONG_TRY * 1000;

let shownAdvice = '';

function render() {
  const { phase, progress, camera } = state;
  const isWorking = ['opening', 'scanning', 'photos'].includes(phase);
  els.scan.hidden = phase === 'done';
  els.result.hidden = phase !== 'done';
  els.stop.hidden = !isWorking;
  els.start.hidden = isWorking || reader.isBroken;
  els.how.hidden = isWorking;
  els.zoom.hidden = !(phase === 'scanning' && camera.zooms.length > 1);
  if (!els.zoom.hidden) for (const button of els.zoom.children) button.setAttribute('aria-pressed', String(Number(button.value) === camera.zoom));

  let shown = '';
  if (isWorking) {
    const { title, detail, tips } = currentAdvice();
    // Written only when it changes: a screen reader announces every change of this text.
    shown = [title, detail, ...(tips || [])].join('\n');
    if (shown !== shownAdvice) say(title, detail, tips);
  }
  shownAdvice = shown;

  const isBegun = !!progress && progress.count > 0;
  els.signal.hidden = !isBegun;
  if (isBegun) {
    // It is not complete before the content has passed the check.
    const percent = Math.min(99, Math.floor(100 * progress.signal));
    // A sharp photo is read in a second or two. A blurred one takes long, and the phone has to stay where it is in case more are needed.
    const count = `${progress.count} ${progress.count === 1 ? 'photo' : 'photos'} added${isTryingLong() ? ', working it out' : ''}`;
    els.percent.textContent = progress.signal ? `${percent} %` : ''; // the first try for the content takes a moment
    els.level.style.transform = `scaleX(${percent / 100})`;
    els.count.textContent = count;
    els.progress.setAttribute('aria-valuenow', String(percent));
    els.progress.setAttribute('aria-valuetext', `${percent} %, ${count}`);
  }
  // Without its reader the page can begin nothing: starting over would only take away the words that say what helps.
  els.forget.hidden = isWorking || reader.isBroken;

  if (phase === 'scanning') {
    const { count, sinceRise } = progress || { count: 0, sinceRise: 0 };
    const inVain = Math.max(state.refused, sinceRise); // photos in a row that did not bring the content closer
    if (inVain >= LIMITS.stuckAfter || count >= LIMITS.slowForLong) state.needsHelp = true;
  }
  const hasShots = album.shots.length > 0;
  els.offer.hidden = !(state.needsHelp && hasShots);
  els.shots.hidden = !hasShots;
  if (els.details.open) renderDetails();
}

// ---------- details ----------

function noteCamera() {
  const facts = state.camera && state.camera.describe();
  if (facts && facts.width) phone.camera = facts;
}

function noteFrames() {
  const { way, format, turn, lastFailure, copyMs } = state.pump;
  stats.pixels = { way, format, turn, lastFailure };
  stats.copyMs = copyMs;
}

/** @returns {import('./details.js').Facts} */
function facts() {
  noteCamera();
  if (state.pump) noteFrames();
  const { photos, pixels, photo, copyMs, addMs, solveMs, bits, need } = stats;
  return {
    build: BUILD,
    browser: navigator.userAgent,
    screen: `${screen.width}x${screen.height} at ${devicePixelRatio}`,
    camera: phone.camera,
    frames: stats.frames + (state.pump ? state.pump.frames : 0),
    photos,
    ms: { copy: median(copyMs), add: median(addMs), solve: median(solveMs) },
    pixels,
    photo,
    last: state.last,
    count: state.progress ? state.progress.count : 0,
    bits,
    need,
    error: phone.error || (pixels && pixels.lastFailure) || '',
  };
}

/** What only the people who improve the scanner can use. */
function moreFacts() {
  const { phase, zoom, progress, file } = state;
  const cameras = phone.cameras.map(({ deviceId, ...camera }) => camera); // the id is long, and says nothing
  return {
    phase, zoom, progress, inClaude, inApp, cameras, pixels: stats.pixels,
    seconds: file ? Math.round(10 * file.seconds) / 10 : 0,
    'answers: state, scale, match, red, green, blue, ms': stats.trace,
    solveMs: stats.solveMs.map(Math.round),
    measured: stats.measured,
  };
}

/** All of it, for report.json and for the automated tests. */
const report = () => ({ page: `lux-scanner ${BUILD}`, ...facts(), ...moreFacts() });

function renderDetails() {
  const text = (name, value) => Object.assign(document.createElement(name), { textContent: value });
  els.figures.replaceChildren(...rowsOf(facts()).flatMap(([name, value]) => [text('dt', name), text('dd', value)]));
}

/** The reader's own report has to be there before the tap that copies it: a page may write to the clipboard only at once. */
function measure() {
  if (reader.remote && !reader.isBroken) reader.remote.send({ type: 'measure' });
}

async function copyDetails() {
  const text = textOf(facts(), moreFacts());
  els.reportNote.textContent = (await copyText(text)) ? 'Copied.' : text;
}

async function saveShots(note) {
  const file = testPictures(album.shots, report());
  const { note: said } = await saveFile(file, waysToSave(file)[0]);
  note.textContent = said || ABOUT_SHOTS;
}

// ---------- the phone ----------

const keepAwake = screenKeeper(() => ['scanning', 'photos'].includes(state.phase));

/** Whatever is waited for has not been late while the page or the camera slept. */
function allIsWell() {
  const now = performance.now();
  if (state.pump) state.pump.allIsWell();
  if (state.missingSince) state.missingSince = now;
  if (state.askedAt) state.askedAt = now;
}

/** Runs a few times a second. */
function tick() {
  const { phase, pump, camera } = state;
  if (document.visibilityState !== 'visible' || (camera && camera.isPaused)) allIsWell();
  const owedFor = pump ? pump.unansweredFor : state.askedAt ? (performance.now() - state.askedAt) / 1000 : 0;
  if (owedFor > READER_GONE_AFTER) {
    readerIsGone('no answer');
    return;
  }
  if (phase !== 'scanning') return;
  // The search begins with the first picture, and not before the reader has done with the photos of an earlier scan.
  if (!pump.frames || reader.remote.isBehind(state.firstPhoto)) state.since = state.missingSince = performance.now();
  const still = pump.watch();
  if (still < 1) {
    state.isRevived = false;
  } else if (still > REVIVE_AFTER && !state.isRevived) {
    state.isRevived = true;
    revive();
  } else if (pump.frames ? still > FROZEN_AFTER && !pump.isDark : still > STUCK_AFTER) {
    phone.error = `nothing new for ${Math.round(still)} s`;
    stopAndSay({
      title: pump.frames ? 'The camera shows nothing new' : 'The camera shows no picture',
      detail: 'Start it again. If that does not help, close this page and open it again in Safari.',
    });
    return;
  }
  render();
}

function revive() {
  state.camera.revive();
  if (state.pump) state.pump.holdUntil(state.camera.isSet);
}

/** iOS pauses the camera of a page in the background, and does not always wake it up again. */
function onVisibility() {
  if (document.visibilityState !== 'visible') return;
  allIsWell();
  if (state.camera) revive();
}

// ---------- start ----------

const slip = new Slip({ onAgain: scanAnother });
const photoReader = new PhotoReader();

els.camera.addEventListener('click', () => {
  if (state.phase === 'idle') startCamera(); // not again for the second tap of a double tap: an iPhone runs one camera at a time
});
els.photos.addEventListener('change', () => {
  const files = Array.from(els.photos.files);
  els.photos.value = ''; // so that choosing the same one again counts as a change
  // While the library was open, a try from before can have brought the file, or the reader can have been given up. That stays on the page.
  if (files.length && state.phase !== 'done' && !reader.isBroken) readPhotos(files);
});
els.zoom.addEventListener('click', ({ target }) => {
  if (target.value) changeZoom(Number(target.value));
});
els.stop.addEventListener('click', () => {
  const { phase, since, progress } = state;
  if (phase === 'scanning' && performance.now() - since > 1000 * PATIENCE) state.needsHelp = true;
  stopAndSay(progress ? { title: 'Stopped', detail: `${IS_KEPT} Go on with ${inApp ? '' : 'the camera or with '}a photo.` } : FIRST_WORDS);
});
els.forget.addEventListener('click', () => {
  startOver();
  stopAndSay(FIRST_WORDS);
});
els.details.addEventListener('toggle', () => {
  if (!els.details.open) return;
  measure();
  renderDetails();
});
els.report.addEventListener('click', copyDetails);
for (const button of document.querySelectorAll('.save-shots')) {
  const note = button.parentElement.querySelector('.shots-note');
  note.textContent = ABOUT_SHOTS;
  button.addEventListener('click', () => saveShots(note));
}
document.addEventListener('visibilitychange', onVisibility);
setInterval(tick, 200);

startReader();
render();
if (inApp && !reader.isBroken) {
  // Photos are the way that works here.
  els.camera.classList.remove('primary');
  els.photosLabel.classList.add('primary');
  els.start.append(els.camera);
  els.how.open = true;
  say('Scan a photo of the picture', 'This page is open inside another app, which has no camera for it. Open the page in Safari to scan directly, or use a photo.');
}

// Hooks for the automated tests.
window.luxScanner = { report, file: () => state.file, loaded: reader.remote ? reader.remote.loaded : Promise.resolve(false), limits: LIMITS };
