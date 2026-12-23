import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildFrame, frameToDigits } from '../../sender/src/core/frame.js';
import { FIRST_SIGHT_MS, FinishedTransfer, HOLD_MS } from '../src/finished.js';

const code = (sessionId, seq = 0) => frameToDigits(buildFrame({ sessionId, blobLength: 5000, seq, payload: new Uint8Array(100) }));

test('the file that has just arrived stays ignored while its code is in view, and comes back after a pause', () => {
  const finished = new FinishedTransfer({ sessionId: 7, blobLength: 5000 }, 0);
  let now = 100;
  for (let i = 0; i < 50; i++, now += HOLD_MS / 2) assert.equal(finished.isStillShown(code(7, i), now), true);
  assert.equal(finished.isOver, false);
  now += HOLD_MS + 1;
  assert.equal(finished.isStillShown(code(7, 60), now), false);
  assert.equal(finished.isOver, true);
  assert.equal(finished.isStillShown(code(7, 61), now + 1), false, 'from here on nothing is held back');
});

test('when its code was not in view for a while from the beginning, somebody wants it again', () => {
  const at = (now) => new FinishedTransfer({ sessionId: 7, blobLength: 5000 }, 1000).isStillShown(code(7), now);
  assert.equal(at(1000 + FIRST_SIGHT_MS), true);
  assert.equal(at(1001 + FIRST_SIGHT_MS), false);
});

test('another file is never held back, and ends the wait', () => {
  const finished = new FinishedTransfer({ sessionId: 7, blobLength: 5000 }, 0);
  assert.equal(finished.isStillShown(code(8), 0), false);
  assert.equal(finished.isOver, true);
  assert.equal(finished.isStillShown(code(7), 1), false);
});

test('codes that are not ours change nothing', () => {
  const finished = new FinishedTransfer({ sessionId: 7, blobLength: 5000 }, 0);
  assert.equal(finished.isStillShown('12345', 0), false);
  assert.equal(finished.isOver, false);
  assert.equal(finished.isStillShown(code(7), FIRST_SIGHT_MS - 1), true);
});
