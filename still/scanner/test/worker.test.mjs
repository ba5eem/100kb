// The worker as the page runs it, with the reader itself in WebAssembly: what it does with each message, and what it answers. It runs
// in this thread. Of a browser it needs only `self`, its end of the line to the page, and that is the stand-in here.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { before, beforeEach, test } from 'node:test';
import { packPayload } from '../../js/payload.js';
import { StillReader } from '../../js/reader.js';
import { photo, planes } from '../../test/pictures.mjs';

const content = new TextEncoder().encode('One still picture, read in a test. Grüße.\n'.repeat(20));
const { classIndex, payload } = packPayload({ content, name: 'note.txt', mime: 'text/plain' });

const answers = []; // all that the worker has said, in its order
const waiting = new Set();
globalThis.self = {
  onmessage: null,
  /** As in a browser: the page gets a copy, and a buffer that is handed over is gone on the worker's side. */
  postMessage(message, handedOver = []) {
    answers.push(structuredClone(message, { transfer: handedOver }));
    for (const look of waiting) look();
  },
};
await import('../src/worker.js');

/** Sends the worker a message as the page does, see RemoteReader: the reader and the pixels of a photo are handed over. */
function tell(message) {
  const handedOver = [message.wasm, message.picture && message.picture.data].filter(Boolean);
  self.onmessage({ data: structuredClone(message, { transfer: handedOver }) });
}

/** The answer of that type to the message with that number, once it is there. */
function answer(type, id) {
  return new Promise((resolve) => {
    const look = () => {
      const found = answers.find((said) => said.type === type && said.id === id);
      if (!found) return;
      waiting.delete(look);
      resolve(found);
    };
    waiting.add(look);
    look();
  });
}

/** What has been said, in short: 'added 1, solved 1, measured'. */
const said = () => answers.map(({ type, id }) => (id ? `${type} ${id}` : type)).join(', ');

/** The efforts that the reader has been asked for, one for each try: see StillReader.solve(). */
const effortsOf = (tried) => tried.mock.calls.map(({ arguments: [effort] }) => effort);

/** A photo of the picture from the library, 428 pixels wide. */
function fromLibrary() {
  const { data, width, height } = photo(classIndex, { payload, scale: 1 });
  return { data: data.buffer, width, height };
}

/** A frame of the camera with the picture in it, `scale` pixels for each pixel of the picture. */
function fromCamera(scale) {
  const { data, frame } = planes(photo(classIndex, { payload, scale }), { bt601: true });
  return { data: data.buffer, width: frame.width, height: frame.height, frame, isLive: true };
}

before(async () => {
  tell({ type: 'load', wasm: new Uint8Array(readFileSync(new URL('../../core/lux.wasm', import.meta.url))).buffer });
  const { type, message } = await Promise.race([answer('loaded'), answer('broken')]);
  assert.equal(type, 'loaded', message);
});

beforeEach(() => {
  tell({ type: 'over' });
  answers.length = 0;
});

test('the last photo that was chosen is only added: the try with all patience comes next, and says that it is still at work', async (t) => {
  const tried = t.mock.method(StillReader.prototype, 'solve');
  tell({ type: 'add', id: 1, picture: { ...fromLibrary(), isLast: true } });
  const added = await answer('added', 1);
  assert.deepEqual([added.state, added.count, added.isSolving], ['added', 1, false]);
  assert.deepEqual(effortsOf(tried), [], 'a try here would be the same work twice');

  tell({ type: 'solve', id: 2 });
  const solved = await answer('solved', 2);
  await answer('measured');
  assert.match(said(), /^added 1, (working 2, )+solved 2, measured$/, 'signs of life while it works, then the answer');
  for (const [i, sign] of answers.filter(({ type }) => type === 'working').entries()) {
    // The page takes the reader for busy with this photo until an answer comes that does not say isSolving: see RemoteReader.
    assert.deepEqual([sign.isSolving, sign.turn, sign.count], [true, i, 1], 'each sign says that the answer is still to come');
    assert.ok(sign.signal > 0, 'and how far the try has come');
  }
  assert.ok(solved.isDone && !solved.isSolving);
  assert.equal(solved.file.name, 'note.txt');
  assert.deepEqual(new Uint8Array(solved.file.bytes), content);
  assert.deepEqual(effortsOf(tried), [4], 'no other photo follows by itself, so the reader is to go on for as long as it gets anywhere');
});

test('a camera frame is tried for as soon as it is large enough, and not with all patience: more of them follow', async (t) => {
  // What a try is like is seen above, and it takes seconds. Here the reader gives up at once: what counts is when it is asked, and for what.
  const tried = t.mock.method(StillReader.prototype, 'solve', (effort, onTurn) => {
    for (let turn = 0; turn < 3; turn++) onTurn(turn); // a sign of life after each turn, as the reader gives them while it sees a chance
    return false;
  });
  tell({ type: 'add', id: 1, picture: fromCamera(1) });
  const far = await answer('added', 1);
  assert.deepEqual([far.state, far.count, far.isSolving], ['added', 1, false], 'the phone is still on its way to the picture');

  tell({ type: 'add', id: 2, picture: fromCamera(2) });
  const near = await answer('added', 2);
  assert.deepEqual([near.state, near.count, near.isSolving], ['added', 2, true]);
  const solved = await answer('solved', 2);
  assert.ok(!solved.isDone && !solved.isSolving);
  // Each of them goes on to the page: one that was held back would leave a slow phone silent for longer than the page waits for a reader.
  assert.equal(said(), 'added 1, added 2, working 2, working 2, working 2, solved 2', 'a try for a camera frame says that it is at work as well');
  const signs = answers.filter(({ type }) => type === 'working');
  assert.deepEqual(signs.map(({ isSolving, turn }) => [isSolving, turn]), [[true, 0], [true, 1], [true, 2]]);
  assert.deepEqual(effortsOf(tried), [3], 'a try that does not get there fast is to be given up: the next frame helps more');
});

test('a chosen photo that is not the last is tried for at once, whatever its size, and not with all patience', async (t) => {
  const tried = t.mock.method(StillReader.prototype, 'solve', () => false);
  tell({ type: 'add', id: 1, picture: fromLibrary() });
  const added = await answer('added', 1);
  assert.deepEqual([added.state, added.count, added.isSolving], ['added', 1, true]);
  await answer('solved', 1);
  assert.equal(said(), 'added 1, solved 1');
  assert.deepEqual(effortsOf(tried), [3], 'another photo follows, and all patience is for the end');
});
