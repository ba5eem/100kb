import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { FramePump, finderSquare, middleSquare, wholePicture } from '../src/pump.js';

let drawn;
let brightness;

/** Stands in for a <video> that shows a new frame whenever the test says so. */
class FakeVideo {
  constructor(width, height, { callbacks = true } = {}) {
    Object.assign(this, { videoWidth: width, videoHeight: height, paused: false, ended: false, waiting: [] });
    if (callbacks) this.requestVideoFrameCallback = (callback) => this.waiting.push(callback);
  }
  showFrame() {
    brightness++;
    const callbacks = this.waiting;
    this.waiting = [];
    for (const callback of callbacks) callback();
  }
  pause() {
    this.paused = true;
  }
  async play() {
    this.paused = false;
  }
}

/** Stands in for a <canvas>, and notes in `log` what is drawn on it. */
const fakeCanvas = (log) => ({
  width: 0,
  height: 0,
  getContext: () => ({
    drawImage: (video, ...area) => log.push(area),
    getImageData: (x, y, width, height) => ({ data: new Uint8ClampedArray(width * height * 4).fill(brightness & 255) }),
  }),
});

beforeEach(() => {
  drawn = [];
  brightness = 0;
  globalThis.document = { createElement: () => fakeCanvas(drawn) };
});

function pumpOf(video, { areas = [middleSquare], isRecording = false } = {}) {
  const sent = [];
  const shown = [];
  const view = fakeCanvas(shown);
  const pump = new FramePump({ video, view, areas, resume: isRecording ? () => video.play() : null, send: (picture) => sent.push(picture) });
  return { pump, sent, shown, view };
}

test('from the camera, pictures that the reader has no time for are skipped', () => {
  const video = new FakeVideo(1080, 1920);
  const { pump, sent } = pumpOf(video);
  pump.start();
  for (let i = 0; i < 5; i++) video.showFrame();
  assert.equal(sent.length, 2);
  assert.equal(pump.frames, 5);
  assert.equal(video.paused, false);
  pump.answered(sent[0].id, true);
  video.showFrame();
  assert.equal(sent.length, 3);
  assert.deepEqual([sent[2].width, sent[2].height, sent[2].pixels.byteLength], [1080, 1080, 1080 * 1080 * 4]);
  assert.deepEqual(drawn[2], [0, 420, 1080, 1080, 0, 0, 1080, 1080]);
  pump.stop();
  video.showFrame();
  assert.equal(sent.length, 3, 'nothing is taken after stop()');
});

test('a recording waits for the reader instead, and the pictures it still delivers are not lost', () => {
  const video = new FakeVideo(1920, 1080);
  const { pump, sent } = pumpOf(video, { areas: [wholePicture], isRecording: true });
  pump.start();
  video.showFrame();
  assert.equal(video.paused, false);
  video.showFrame();
  assert.equal(video.paused, true);
  assert.equal(pump.held, true);
  video.showFrame();
  assert.equal(sent.length, 3);
  pump.answered(sent[0].id, true);
  assert.equal(video.paused, true, 'two are still waiting');
  pump.answered(sent[1].id, true);
  assert.equal(video.paused, false);
  assert.equal(pump.held, false);
  pump.stop();
});

test('the finder shows the part of the picture that is read, also while the reader is busy', () => {
  const video = new FakeVideo(1080, 1920);
  const { pump, sent, shown, view } = pumpOf(video, { areas: [finderSquare] });
  pump.start();
  for (let i = 0; i < 4; i++) video.showFrame();
  assert.equal(sent.length, 2);
  assert.equal(shown.length, 4);
  assert.deepEqual(shown[3].slice(0, 4), drawn[0].slice(0, 4));
  assert.deepEqual(drawn[0].slice(0, 4), [189, 609, 702, 702]);
  assert.deepEqual([view.width, view.height], [702, 702]);
  assert.deepEqual([sent[0].width, sent[0].height], [702, 702], 'at full detail');
  pump.stop();
});

test('looks at another part of the picture when one brings nothing, and stays with the one that does', () => {
  const video = new FakeVideo(3840, 2160);
  const { pump, sent } = pumpOf(video, { areas: [wholePicture, middleSquare] });
  pump.start();
  const show = (wasRead) => {
    video.showFrame();
    const picture = sent.at(-1);
    pump.answered(picture.id, wasRead);
    return `${picture.width}x${picture.height}`;
  };
  assert.equal(show(true), '2000x1125', 'large pictures are made smaller');
  // two codes at once now and then are no reason to look elsewhere
  for (const wasRead of [false, false, true, false, false, false, false, true]) assert.equal(show(wasRead), '2000x1125');
  for (let i = 0; i < 5; i++) assert.equal(show(false), '2000x1125');
  assert.equal(show(true), '2000x2000');
  assert.deepEqual(drawn.at(-1).slice(0, 4), [840, 0, 2160, 2160]);
  for (let i = 0; i < 5; i++) assert.equal(show(false), '2000x2000');
  assert.equal(show(true), '2000x1125', 'and back again');
  pump.stop();
});

test('an answer to a picture of an earlier scan is ignored', () => {
  const first = pumpOf(new FakeVideo(1080, 1080));
  first.pump.start();
  first.pump.video.showFrame();
  first.pump.stop();
  const second = pumpOf(new FakeVideo(1080, 1080));
  second.pump.start();
  second.pump.video.showFrame();
  second.pump.answered(first.sent[0].id, true);
  assert.equal(second.pump.waiting.size, 1);
  second.pump.stop();
});

/** Lets the test say what time it is. */
function clock(t) {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  return (ms) => (now += ms);
}

/** Stands in for the browser's repainting. Calling it is one repaint; `wanted` says how many callbacks wait for the next. */
function repaints() {
  let callbacks = new Map();
  let id = 0;
  globalThis.requestAnimationFrame = (callback) => callbacks.set(++id, callback) && id;
  globalThis.cancelAnimationFrame = (which) => callbacks.delete(which);
  const repaint = () => {
    const due = callbacks;
    callbacks = new Map();
    for (const callback of due.values()) callback();
  };
  return Object.defineProperty(repaint, 'wanted', { get: () => callbacks.size });
}

function wait(pump, pass, ms) {
  for (let i = 0; i < ms; i += 200) {
    pass(200);
    pump.watch();
  }
}

test('looks by itself while the browser announces no pictures, and only then', (t) => {
  const pass = clock(t);
  const repaint = repaints();
  const video = new FakeVideo(1080, 1080);
  const { pump, sent } = pumpOf(video);
  pump.start();
  video.showFrame();
  pump.answered(sent[0].id, true);
  wait(pump, pass, 1000);
  assert.equal(repaint.wanted, 0);
  wait(pump, pass, 200);
  assert.equal(repaint.wanted, 1);
  brightness++;
  repaint();
  assert.equal(sent.length, 2);
  assert.equal(repaint.wanted, 1, 'and goes on');
  assert.equal(video.waiting.length, 1, 'while it still listens');
  video.showFrame();
  assert.equal(sent.length, 3);
  assert.equal(repaint.wanted, 0, 'the announcements are back');
  video.showFrame();
  assert.equal(video.waiting.length, 1);
  pump.stop();
});

test('works in a browser that never announces pictures', (t) => {
  clock(t);
  const repaint = repaints();
  const { pump, sent } = pumpOf(new FakeVideo(1080, 1080, { callbacks: false }));
  pump.start();
  repaint();
  assert.equal(sent.length, 1);
  assert.equal(repaint.wanted, 1);
  pump.stop();
  repaint();
  assert.equal(sent.length, 1);
  assert.equal(repaint.wanted, 0);
});

test('a picture that is still the same is not read again', (t) => {
  clock(t);
  const repaint = repaints();
  const video = new FakeVideo(1080, 1080, { callbacks: false });
  const { pump, sent } = pumpOf(video, { isRecording: true });
  brightness = 1;
  pump.start();
  for (let i = 0; i < 5; i++) repaint();
  assert.equal(sent.length, 1);
  assert.equal(video.paused, false, 'so the recording need not wait for the reader');
  brightness = 2;
  repaint();
  assert.equal(sent.length, 2);
  pump.stop();
});

test('a recording that is still loading, or waits for the reader, has not fallen silent', (t) => {
  const pass = clock(t);
  const repaint = repaints();
  const video = new FakeVideo(1080, 1080);
  video.readyState = 1;
  const { pump, sent } = pumpOf(video, { isRecording: true });
  pump.start();
  wait(pump, pass, 3000);
  assert.equal(repaint.wanted, 0);
  video.readyState = 4;
  video.showFrame();
  video.showFrame();
  assert.equal(pump.held, true);
  wait(pump, pass, 3000);
  assert.equal(repaint.wanted, 0);
  for (const { id } of sent) pump.answered(id, true);
  wait(pump, pass, 1200);
  assert.equal(repaint.wanted, 1);
  pump.stop();
});

test('knows for how long the reader has not answered', (t) => {
  const pass = clock(t);
  const video = new FakeVideo(1080, 1080);
  const { pump, sent } = pumpOf(video);
  pump.start();
  assert.equal(pump.unansweredFor, 0);
  video.showFrame();
  pass(400);
  video.showFrame();
  pass(100);
  assert.equal(pump.unansweredFor, 0.5);
  pump.answered(sent[0].id, false);
  assert.equal(pump.unansweredFor, 0.1);
  pass(60000);
  pump.watch(); // the page was in the background
  assert.equal(pump.unansweredFor, 0);
  pump.answered(sent[1].id, false);
  pass(500);
  assert.equal(pump.unansweredFor, 0);
  pump.stop();
});

test('a recording that has come to its end is not started again', () => {
  const video = new FakeVideo(1080, 1080);
  const { pump, sent } = pumpOf(video, { isRecording: true });
  pump.start();
  video.showFrame();
  video.showFrame();
  assert.equal(video.paused, true);
  video.ended = true;
  for (const { id } of sent) pump.answered(id, true);
  assert.equal(video.paused, true, 'play() would begin at the start');
  assert.equal(pump.held, false);
  pump.stop();
});

test('notices a camera that keeps sending the same picture', (t) => {
  const pass = clock(t);
  const video = new FakeVideo(1080, 1080);
  const { pump, sent } = pumpOf(video);
  brightness = 100;
  pump.start();
  const show = (changes) => {
    pass(500);
    if (!changes) brightness--;
    video.showFrame();
    pump.answered(sent.at(-1).id, true);
    return pump.watch();
  };
  assert.equal(show(true), 0);
  assert.equal(show(true), 0);
  for (let i = 1; i <= 6; i++) assert.equal(show(false), i / 2);
  assert.equal(show(true), 0);
  pump.stop();
});

test('while the reader is busy, nothing is said against the camera', (t) => {
  const pass = clock(t);
  const video = new FakeVideo(1080, 1080);
  const { pump, sent } = pumpOf(video);
  pump.start();
  video.showFrame();
  video.showFrame();
  for (let i = 0; i < 10; i++) {
    pass(500);
    video.showFrame();
    assert.equal(pump.watch(), 0);
  }
  assert.equal(pump.unansweredFor, 5);
  pump.answered(sent[0].id, true);
  pass(500);
  assert.equal(pump.watch(), 0.5);
  pump.stop();
});

test('a page in the background is no reason to worry', (t) => {
  const pass = clock(t);
  const { pump } = pumpOf(new FakeVideo(1080, 1080));
  pump.start();
  pass(60000);
  assert.equal(pump.watch(), 0);
  pass(500);
  assert.equal(pump.watch(), 0.5);
  pump.stop();
});

test('a covered lens counts as nothing, but not as a broken camera', (t) => {
  const pass = clock(t);
  const video = new FakeVideo(1080, 1080);
  const { pump, sent } = pumpOf(video);
  pump.start();
  let still;
  for (let i = 0; i < 6; i++) {
    pass(500);
    brightness = i; // a little noise
    video.showFrame();
    pump.answered(sent.at(-1).id, false);
    still = pump.watch();
  }
  assert.equal(still, 3);
  assert.equal(pump.isDark, true);
  brightness = 200;
  video.showFrame();
  assert.equal(pump.watch(), 0);
  assert.equal(pump.isDark, false);
  pump.stop();
});

test('a recording that shows the same picture for long still plays, and one that stands still does not', (t) => {
  const pass = clock(t);
  const video = new FakeVideo(1080, 1080);
  video.currentTime = 0;
  const { pump, sent } = pumpOf(video, { isRecording: true });
  pump.start();
  const show = (seconds) => {
    pass(500);
    video.currentTime += seconds;
    brightness = 99;
    video.showFrame();
    return pump.watch();
  };
  for (let i = 0; i < 20; i++) {
    assert.equal(show(0.5), 0);
    pump.answered(sent.at(-1).id, true);
  }
  assert.equal(show(0), 0.5);
  assert.equal(show(0), 1);
  pump.stop();
});
