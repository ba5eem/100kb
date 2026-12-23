import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Advisor, LIMITS, distance } from '../src/advice.js';

const GOOD = { red: 0.8, green: 0.9, blue: 0.8 };
const WHITE = { red: 0.4, green: 0.41, blue: 0.4 };
const ORANGE = { red: 0.4, green: 0.3, blue: 0.18 };
const view = (changes = {}) => ({
  isPaused: false, isStarting: false, hasFailed: false, missingFor: 0, scale: 5, sharpness: GOOD, light: WHITE, refused: 0, count: 2, sinceRise: 0, nearest: 0.15, zoom: 2, ...changes,
});
const kind = (changes) => new Advisor().advise(view(changes), 0).kind;

test('one advice for each situation', () => {
  assert.equal(kind({ isPaused: true, isStarting: true }), 'paused');
  assert.equal(kind({ isStarting: true, scale: 0 }), 'starting');
  assert.equal(kind({ hasFailed: true, count: 0 }), 'failed');
  assert.equal(kind({ scale: 0, count: 0, missingFor: 1 }), 'searching');
  assert.equal(kind({ scale: 0, count: 0, missingFor: 5 }), 'tips');
  assert.equal(kind({ missingFor: 1 }), 'reading');
  assert.equal(kind({ missingFor: 2 }), 'lost');
  assert.equal(kind({ missingFor: 2, count: 0 }), 'searching');
  assert.equal(kind({ missingFor: 9 }), 'tips');
  assert.equal(kind({ scale: 3 }), 'closer');
  assert.equal(kind({ scale: 3, zoom: 1 }), 'zoom');
  assert.equal(kind({ scale: 3, zoom: 0 }), 'closer');
  assert.equal(kind({ sharpness: { red: 0.2, green: 0.25, blue: 0.1 } }), 'blurred');
  assert.equal(kind({ sharpness: null, refused: 3 }), 'blurred');
  assert.equal(kind({ sharpness: null, refused: 1 }), 'reading');
  assert.equal(kind({ sharpness: { red: 0.7, green: 0.8, blue: 0.2 } }), 'night');
  assert.equal(kind({ light: ORANGE }), 'night');
  assert.equal(kind({ light: ORANGE, sharpness: null, refused: 12 }), 'night', 'that may be why they are refused');
  assert.equal(kind({ light: { red: 0.4, green: 0.36, blue: 0.3 } }), 'reading', 'some screens are a little warm');
  assert.equal(kind({ light: null }), 'reading');
  assert.equal(kind({ sharpness: null }), 'reading', 'unknown is not blurred');
  assert.equal(kind({}), 'reading');
  assert.equal(kind({ sinceRise: 10 }), 'stuck');
  assert.equal(kind({ refused: 10 }), 'stuck');
});

test('photos that are refused may show another picture, but only when there are others', () => {
  const tips = (count) => new Advisor().advise(view({ refused: 10, count }), 0).tips.join('\n');
  assert.doesNotMatch(tips(0), /another picture/);
  assert.match(tips(3), /^If this is another picture, tap Stop, then Start over\.$/m);
});

test('when the signal does not rise any more, the advice fits what is wrong', () => {
  const advice = (changes) => new Advisor().advise(view({ sinceRise: 12, ...changes }), 0).title;
  assert.equal(advice({ sharpness: { red: 0.4, green: 0.5, blue: 0.4 } }), 'Move back a little');
  assert.equal(advice({ scale: 4.5 }), 'Move a little closer');
  assert.equal(advice({ scale: 7 }), 'Change the light');
  assert.equal(advice({ scale: 4.5, sharpness: null }), 'Move a little closer');
});

test('how close the phone may come', () => {
  assert.equal(distance(0.15), '15 cm (6 inches)');
  assert.equal(distance(0.2), '20 cm (8 inches)');
  assert.equal(distance(0.12), '12 cm (5 inches)');
  assert.equal(distance(0.1499999), '15 cm (6 inches)');
  assert.equal(distance(0), '15 to 20 cm (6 to 8 inches)');
  const { detail } = new Advisor().advise(view({ scale: 2, nearest: 0.2 }), 0);
  assert.match(detail, /at least 20 cm \(8 inches\) away/);
});

test('an advice stays long enough to be read, except when the camera itself stops or starts', () => {
  const advisor = new Advisor();
  assert.equal(advisor.advise(view(), 10).kind, 'reading');
  assert.equal(advisor.advise(view({ scale: 3 }), 10.2).kind, 'reading');
  assert.equal(advisor.advise(view({ scale: 3 }), 11.4).kind, 'reading');
  assert.equal(advisor.advise(view({ scale: 3 }), 11.6).kind, 'closer');
  assert.equal(advisor.advise(view(), 12).kind, 'closer');
  assert.equal(advisor.advise(view({ isPaused: true }), 12.1).kind, 'paused');
  assert.equal(advisor.advise(view(), 12.2).kind, 'reading');
});

test('at a limit the advice does not change back and forth', () => {
  const advisor = new Advisor();
  const said = [3.9, 4.1, 3.95, 4.3, 4.05, 4.2].map((scale, i) => advisor.advise(view({ scale }), 5 * i).kind);
  assert.deepEqual(new Set(said), new Set(['closer']));
  assert.equal(advisor.advise(view({ scale: 4.5 }), 40).kind, 'reading');
  assert.equal(advisor.advise(view({ scale: 4.1 }), 50).kind, 'reading');
});

test('the words are short, plain and calm', () => {
  const all = [
    { isPaused: true }, { isStarting: true }, { hasFailed: true }, { scale: 0, count: 0, missingFor: 1 }, { scale: 0, missingFor: 9 }, { missingFor: 2 }, { scale: 3 }, { scale: 3, zoom: 1 },
    { refused: 3 }, { refused: 12 }, { sharpness: { red: 0.7, green: 0.8, blue: 0.2 } }, {}, { sinceRise: 12, scale: 4.5 }, { sinceRise: 12, scale: 8 }, { sinceRise: 12, sharpness: { red: 0.5, green: 0.5, blue: 0.5 } },
  ];
  for (const changes of all) {
    const { title, detail = '', tips = [] } = new Advisor().advise(view(changes), 0);
    assert.ok(title.length <= 40, title);
    for (const text of [title, detail, ...tips]) {
      assert.ok(text.length <= 90, text); // two lines on a phone
      assert.doesNotMatch(text, /!|module|pixel|wasm|LDPC|bit/i);
    }
  }
  assert.ok(LIMITS.holds >= 1.5);
});
