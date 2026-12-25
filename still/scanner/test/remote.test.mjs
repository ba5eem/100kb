import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { RemoteReader } from '../src/remote.js';

const real = globalThis.Worker;
let worker;

beforeEach(() => {
  globalThis.Worker = class {
    sent = [];
    constructor() {
      worker = this;
    }
    postMessage(message, handedOver) {
      this.sent.push([message.type, handedOver.length]);
    }
    terminate() {
      this.hasEnded = true;
    }
  };
});
afterEach(() => (globalThis.Worker = real));

const answer = (data) => worker.onmessage({ data });

function newReader() {
  const said = [];
  const reader = new RemoteReader({ source: '', wasm: new ArrayBuffer(8), onAnswer: ({ type }) => said.push(type), onGone: (reason) => said.push(`gone: ${reason}`) });
  return { reader, said };
}

test('answers go to the page, and to whoever waits for one of them', async () => {
  const { reader, said } = newReader();
  answer({ type: 'loaded' });
  assert.equal(await reader.loaded, true);
  const waiting = reader.answer('solved', 2);
  reader.send({ type: 'add', id: 1, picture: { data: new ArrayBuffer(4) } });
  reader.send({ type: 'over' });
  assert.deepEqual(worker.sent, [['load', 1], ['add', 1], ['over', 0]]);
  answer({ type: 'solved', id: 1 });
  answer({ type: 'solved', id: 2, isDone: true });
  assert.equal((await waiting).isDone, true);
  assert.deepEqual(said, ['solved', 'solved']);
});

test('it is known whether the reader still works on an older photo', () => {
  const { reader } = newReader();
  answer({ type: 'loaded' });
  const add = (id) => reader.send({ type: 'add', id, picture: { data: new ArrayBuffer(4) } });
  assert.equal(reader.isBehind(100), false);
  add(1);
  add(3);
  answer({ type: 'added', id: 1, isSolving: true });
  assert.equal(reader.isBehind(2), true, 'it is trying for the content');
  answer({ type: 'working', id: 1, isSolving: true });
  assert.equal(reader.isBehind(2), true, 'and it still is');
  answer({ type: 'solved', id: 1 });
  assert.equal(reader.isBehind(2), false);
  assert.equal(reader.isBehind(4), true);
  answer({ type: 'added', id: 3, isSolving: false });
  assert.equal(reader.isBehind(4), false);
  reader.send({ type: 'measure' });
  assert.equal(reader.isBehind(100), false);
});

test('a reader that does not start, or breaks down, says why', async () => {
  const broken = newReader();
  answer({ type: 'broken', message: 'no memory' });
  assert.equal(await broken.reader.loaded, false);
  assert.deepEqual(broken.said, ['gone: no memory']);

  const crashed = newReader();
  worker.onerror({ message: 'x is not a function' });
  assert.equal(await crashed.reader.loaded, false);
  assert.deepEqual(crashed.said, ['gone: x is not a function']);
  crashed.reader.end();
  assert.ok(worker.hasEnded);

  globalThis.Worker = class {
    constructor() {
      throw new Error('blocked');
    }
  };
  const blocked = newReader();
  assert.equal(await blocked.reader.loaded, false);
  assert.deepEqual(blocked.said, ['gone: Error: blocked']);
});
