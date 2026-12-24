// The scanner's second thread: it holds the reader and does everything that takes long, one photo after the other.
//
// It is sent   { type: 'load', wasm }                   the reader's WebAssembly, once
//              { type: 'add', id, picture }             picture: { data: ArrayBuffer, width, height, frame?, isLive?, isLast? }, see
//                                                       Reading.add(). isLive: it is from the camera. isLast: 'solve' comes next
//              { type: 'solve', id }                    tries for the content with all patience: no other photo follows by itself
//              { type: 'search', id, picture }          where is the picture? See Reading.search()
//              { type: 'over' }                         forgets all photos
//              { type: 'measure' }
// and answers  { type: 'loaded' } or { type: 'broken', message }
//              { type: 'added', id, ms, isSolving, … }  Reading.add(). The buffer of a camera frame comes back as `kept`, see below
//              { type: 'working', id, turn, … }         again and again while Reading.solve() takes long, with the progress so far
//              { type: 'solved', id, ms, … }            Reading.solve(), also after an 'added' with isSolving
//              { type: 'found', id, marks }             marks: null when there is no picture
//              { type: 'measured', report }             also after every success. null: this reader cannot say it
//
// An answer has `error` when the reader has failed. Then it has forgotten all photos.

import { StillReader } from '../../js/reader.js';
import { planesOf } from './album.js';
import { MOST_PIXELS } from './photo.js';
import { Reading } from './reading.js';

let reading = null;

/** Answers with what `work` returns, and with how long it took. */
function timed(work) {
  const started = performance.now();
  let answer;
  try {
    answer = work();
  } catch (error) {
    reading.startOver();
    answer = { error: String(error) };
  }
  return { ...answer, ms: performance.now() - started };
}

function add({ id, picture }) {
  const { width, height, frame, data, isLive, isLast } = picture;
  const added = timed(() => reading.add({ data: new Uint8Array(data), width, height, frame }));
  const isSolving = added.state === 'added' && reading.isTimeToSolve(isLive, isLast);
  // The page keeps the last camera frames, for "Save test pictures", and uses the buffers of the others again.
  let kept = null;
  if (frame) kept = { data, frame };
  else if (isLive && added.marks) kept = planesOf(new Uint8Array(data), width, height);
  self.postMessage({ type: 'added', id, isSolving, state: 'nothing', ...added, kept }, kept ? [kept.data] : []);
  if (isSolving) solve({ id });
}

function solve({ id }, isPatient = false) {
  // isSolving: the answer is still to come
  const solved = timed(() => reading.solve(isPatient, (progress) => self.postMessage({ type: 'working', id, isSolving: true, ...progress })));
  self.postMessage({ type: 'solved', id, isDone: false, ...solved }, solved.file ? [solved.file.bytes] : []);
  if (solved.isDone) measure();
}

function measure() {
  const { report = null, error } = timed(() => ({ report: reading.measure() }));
  self.postMessage({ type: 'measured', report, error });
}

async function handle(message) {
  if (message.type === 'load') {
    try {
      const reader = await StillReader.create(message.wasm);
      reader.room(4 * MOST_PIXELS); // now, once and for all: later, iPhones have refused to let such a memory grow
      reading = new Reading(reader);
      self.postMessage({ type: 'loaded' });
    } catch (error) {
      self.postMessage({ type: 'broken', message: String(error) });
    }
  } else if (message.type === 'add') {
    add(message);
  } else if (message.type === 'solve') {
    solve(message, true);
  } else if (message.type === 'search') {
    const { data, width, height } = message.picture;
    const { marks = null, error } = timed(() => ({ marks: reading.search({ data: new Uint8Array(data), width, height }) }));
    self.postMessage({ type: 'found', id: message.id, marks, error });
  } else if (message.type === 'over') {
    reading.startOver();
  } else if (message.type === 'measure') {
    measure();
  }
}

let queue = Promise.resolve();
self.onmessage = ({ data }) => {
  queue = queue.then(() => handle(data));
};
