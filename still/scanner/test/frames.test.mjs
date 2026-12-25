import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { Buffers, FramePump, coloursOf } from '../src/frames.js';
import { inFinder } from '../src/geometry.js';

// The sensor of a small phone gives frames of 400 x 300. A picture with corner marks lies in it, 200 wide from mark to mark.
const WIDTH = 400;
const HEIGHT = 300;
const marksAt = (x, y, side = 200) => [{ x, y }, { x: x + side, y }, { x: x + side, y: y + side }, { x, y: y + side }];

let marks; // where they are now
let light; // changes with every frame, as the noise of a camera does
let frames; // every VideoFrame there has been
let turn; // how the phone is held
let copies; // 'right', or how copying goes wrong

/** Brightness at a place of the frame: something of its own in every quarter, and the marks. */
function sceneAt(x, y) {
  for (const mark of marks) {
    const away = Math.max(Math.abs(x + 0.5 - mark.x), Math.abs(y + 0.5 - mark.y)) / (200 / 362);
    if (away < 7) return away < 3 || away > 5 ? 40 : 230;
  }
  return (x < WIDTH / 2 ? (y < HEIGHT / 2 ? 100 : 130) : y < HEIGHT / 2 ? 170 : 200) + (light % 11);
}

class FakeVideo {
  readyState = 4;
  waiting = [];
  get videoWidth() {
    return turn % 180 ? HEIGHT : WIDTH;
  }
  get videoHeight() {
    return turn % 180 ? WIDTH : HEIGHT;
  }
  requestVideoFrameCallback(callback) {
    this.waiting.push(callback);
  }
  /** The next frame; resolves when it has been copied. */
  async show() {
    light++;
    const callbacks = this.waiting;
    this.waiting = [];
    for (const callback of callbacks) callback();
    await new Promise((done) => setImmediate(done));
  }
}

class FakeFrame {
  constructor() {
    if (copies === 'none') throw new DOMException('no frame yet', 'InvalidStateError');
    Object.assign(this, { format: copies === 'odd' ? null : 'NV12', codedWidth: WIDTH, codedHeight: HEIGHT, colorSpace: { matrix: 'bt709', fullRange: true }, isClosed: false });
    frames.push(this);
  }
  allocationSize({ rect }) {
    return (rect.width * rect.height * 3) / 2;
  }
  async copyTo(buffer, { rect: { x, y, width, height } }) {
    assert.ok([x, y, width, height].every((n) => n % 2 === 0), 'the browser takes even numbers only');
    if (copies === 'refused') throw new TypeError('no');
    const data = new Uint8Array(buffer);
    for (let j = 0; j < height; j++) for (let i = 0; i < width; i++) data[j * width + i] = copies === 'garbage' ? (i * 7919 + j * 31 + light) % 251 : sceneAt(x + i, y + j);
    return [{ offset: 0, stride: width }, { offset: width * height, stride: width }];
  }
  close() {
    this.isClosed = true;
  }
}

/** A canvas that knows what the video shows: `seen` is the part of the video that has been drawn on it. */
function fakeCanvas() {
  let seen = null;
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({
      drawImage: (_, x, y, width, height, __, ___, w, h) => (seen = { x, y, width, height, w, h }),
      getImageData(_, __, w, h) {
        const data = new Uint8ClampedArray(4 * w * h).fill(255);
        const back = { 0: (x, y) => [x, y], 90: (x, y) => [y, HEIGHT - 1 - x], 180: (x, y) => [WIDTH - 1 - x, HEIGHT - 1 - y], 270: (x, y) => [WIDTH - 1 - y, x] }[turn];
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            data.fill(sceneAt(...back(seen.x + Math.floor((x * seen.width) / seen.w), seen.y + Math.floor((y * seen.height) / seen.h))), 4 * (y * w + x), 4 * (y * w + x) + 3);
          }
        }
        return { data, width: w, height: h };
      },
    }),
  };
  return canvas;
}

beforeEach(() => {
  marks = marksAt(110, 40);
  light = 0;
  frames = [];
  turn = 0;
  copies = 'right';
  globalThis.VideoFrame = FakeFrame;
  globalThis.window = { orientation: 0 };
  globalThis.document = { createElement: fakeCanvas };
});

function start() {
  const video = new FakeVideo();
  const sent = [];
  const pump = new FramePump({ video, view: fakeCanvas(), send: (id, picture) => sent.push({ id, ...picture }) });
  pump.start();
  /** Shows a frame and answers as the reader does; `sees` false: it finds no picture. Resolves with the outline in the finder. */
  const round = async (sees = true) => {
    await video.show();
    const { id } = sent.at(-1);
    const { area } = pump.current;
    const outline = pump.answered(id, sees ? marks.map(({ x, y }) => ({ x: x - area.x, y: y - area.y })) : null);
    pump.release(id);
    return outline;
  };
  return { video, sent, pump, round, size: () => `${sent.at(-1).width}x${sent.at(-1).height}` };
}

test('one photo at a time, always the newest frame, untouched', async () => {
  const { video, sent, pump } = start();
  await video.show();
  const upperLeft = sceneAt(50, 0);
  await video.show();
  await video.show();
  assert.equal(sent.length, 1, 'the reader has not answered yet');
  assert.equal(pump.frames, 3);
  const [{ id, width, height, frame, data }] = sent;
  assert.deepEqual([width, height], [300, 300], 'the middle square');
  assert.deepEqual(frame, { format: 'NV12', width: 300, height: 300, layout: [{ offset: 0, stride: 300 }, { offset: 90000, stride: 300 }], bt601: false, limited: false });
  assert.equal(new Uint8Array(data)[0], upperLeft);
  pump.answered(id, null);
  await video.show();
  assert.equal(sent.length, 1, 'it has answered, but it still tries for the content');
  pump.release(id);
  await video.show();
  assert.equal(sent.length, 2);
  assert.ok(frames.every(({ isClosed }) => isClosed), 'every frame is given back');
  pump.stop();
  pump.release(sent[1].id);
  await video.show();
  assert.equal(sent.length, 2, 'nothing is taken after stop()');
});

test('once the picture is found only the part around it is read, and all of the finder again after a miss', async () => {
  const { pump, round, size, video } = start();
  await round();
  assert.equal(size(), '300x300');
  await round();
  // from mark to mark 200, so 210 from edge to edge, and a tenth more on each side
  const [width, height] = size().split('x').map(Number);
  assert.ok(Math.abs(width - 252) <= 6 && Math.abs(height - 252) <= 6, size());
  await video.show();
  assert.equal(pump.current.isPart, true, 'a miss would only mean that the picture is somewhere else');
  pump.answered(pump.current.id, null);
  pump.release(pump.current.id);
  await video.show();
  assert.equal(size(), '300x300');
  assert.equal(pump.current.isPart, false);
});

test('while the zoom changes no photo is taken, and then the picture may be anywhere', async () => {
  const { video, sent, pump, round, size } = start();
  await round();
  await round();
  await video.show();
  assert.notEqual(size(), '300x300');
  let isSet;
  const held = pump.holdUntil(new Promise((resolve) => (isSet = resolve)));
  isSet();
  await held;
  assert.equal(pump.answered(sent.at(-1).id, marksAt(60, 40)), null, 'the photo that was under way says nothing any more');
  pump.release(sent.at(-1).id);
  await round();
  assert.equal(size(), '300x300');

  const count = sent.length;
  const again = pump.holdUntil(new Promise((resolve) => (isSet = resolve)));
  await video.show();
  await video.show();
  assert.equal(sent.length, count);
  isSet();
  await again;
  await video.show();
  assert.equal(sent.length, count + 1);
});

test('the turn stays open while the picture is in the middle, where it looks the same at every turn', async () => {
  turn = 180;
  marks = marksAt(100, 50);
  const { round, pump } = start();
  assert.ok(await round());
  assert.equal(pump.turn, null);
  marks = marksAt(70, 60);
  await round();
  assert.equal(pump.turn, 180);
});

test('the outline is where the finder shows the picture, whichever way the phone is held', async () => {
  for (turn of [0, 90, 180, 270]) {
    marks = marksAt(60, 30);
    const { round } = start();
    const outline = await round();
    const k = (9 / 362) * 200;
    const expected = [[60 - k, 30 - k], [260 + k, 30 - k], [260 + k, 230 + k], [60 - k, 230 + k]].map(([x, y]) => inFinder({ x, y }, WIDTH, HEIGHT, turn));
    outline.forEach(({ x, y }, i) => assert.ok(Math.hypot(x - expected[i].x, y - expected[i].y) < 1e-6, `turned by ${turn}: ${x}, ${y}`));
  }
});

test('turning the phone starts the search anew', async () => {
  const { round, size, pump } = start();
  await round();
  await round();
  assert.notEqual(size(), '300x300');
  turn = 90;
  await round();
  assert.equal(size(), '300x300');
  assert.equal(pump.turn, 90);
});

for (const [name, how] of [['refuses to copy frames', 'refused'], ['has frames of an unknown format', 'odd'], ['copies something else than the video shows', 'garbage']]) {
  test(`a browser that ${name} gets the canvas after three tries`, async () => {
    copies = how;
    const { video, sent, pump, round, size } = start();
    for (let i = 0; i < 3; i++) await video.show();
    assert.equal(sent.length, 0);
    assert.equal(pump.way, 'canvas');
    const outline = await round();
    assert.equal(sent[0].frame, undefined);
    assert.equal(sent[0].data.byteLength, 4 * 300 * 300);
    assert.ok(Math.abs(outline[0].x - (110 - 50 - 5) / 300) < 0.01, JSON.stringify(outline));
    await round();
    assert.notEqual(size(), '300x300');
    assert.ok(frames.every(({ isClosed }) => isClosed));
  });
}

test('a video without a frame at the moment is no reason to give up the better way', async () => {
  const { video, sent, pump } = start();
  copies = 'none';
  for (let i = 0; i < 10; i++) await video.show();
  assert.equal(pump.way, 'planes');
  copies = 'right';
  await video.show();
  assert.equal(sent.length, 1);
});

test('the same picture is not read twice, and it is known for how long nothing has moved', async () => {
  const { video, sent, pump, round } = start();
  await round();
  await round();
  light--; // show() will make it what it was
  await video.show();
  assert.equal(sent.length, 2);
  assert.equal(pump.current, null);
  pump.movedAt -= 3000;
  assert.ok(pump.watch() >= 3);
  await pump.holdUntil(Promise.resolve()); // the camera is started anew
  assert.ok(pump.watch() >= 3, 'an attempt to wake it is not movement');
  await round();
  assert.ok(pump.watch() < 1);
});

test('a reader that says it is still at work does not owe its answer for long, whichever photo keeps it busy', async () => {
  const { video, sent, pump } = start();
  assert.equal(pump.unansweredFor, 0);
  pump.stillAtWork();
  assert.equal(pump.unansweredFor, 0, 'no photo waits');
  await video.show();
  const [{ id }] = sent;
  pump.current.at -= 50000;
  assert.ok(pump.unansweredFor >= 50);
  pump.stillAtWork(); // it may be a try from before the last stop: the photo that waits here comes after it, and the reader is alive
  assert.ok(pump.unansweredFor < 1);
  pump.release(id);
  assert.equal(pump.unansweredFor, 0);
});

test('buffers are used again', () => {
  const buffers = new Buffers();
  const first = buffers.take(100, 400);
  assert.equal(first.byteLength, 400);
  buffers.give(first);
  assert.equal(buffers.take(300), first);
  buffers.give(first);
  assert.equal(buffers.take(500).byteLength, 500);
});

test('colours that the browser says nothing about are those of an iPhone', () => {
  assert.deepEqual(coloursOf(null), { bt601: true, limited: false });
  assert.deepEqual(coloursOf({ matrix: null, fullRange: null }), { bt601: true, limited: false });
  assert.deepEqual(coloursOf({ matrix: 'smpte170m', fullRange: true }), { bt601: true, limited: false });
  assert.deepEqual(coloursOf({ matrix: 'bt709', fullRange: false }), { bt601: false, limited: true });
});
