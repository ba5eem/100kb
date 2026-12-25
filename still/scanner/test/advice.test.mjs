import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Advisor, LIMITS, distance } from '../src/advice.js';

const GOOD = { red: 0.8, green: 0.9, blue: 0.8 };
const WHITE = { red: 0.24, green: 0.25, blue: 0.24 };
const ORANGE = { red: 0.24, green: 0.18, blue: 0.11 };
const view = (changes = {}) => ({
  isPaused: false, isStarting: false, isBehind: false, hasFailed: false, missingFor: 0, scale: 5, sharpness: GOOD, light: WHITE, refused: 0, count: 2, signal: 0.9, sinceRise: 0, classIndex: 0,
  nearest: 0.15, zoom: 2, ...changes,
});
const kind = (changes) => new Advisor().advise(view(changes), 0).kind;

test('one advice for each situation', () => {
  assert.equal(kind({ isPaused: true, isStarting: true }), 'paused');
  assert.equal(kind({ isStarting: true, scale: 0 }), 'starting');
  assert.equal(kind({ isStarting: true, isBehind: true }), 'starting');
  assert.equal(kind({ isBehind: true, scale: 0, missingFor: 0 }), 'behind', 'the reader is busy with a try from before the last stop: not "point the camera at it again"');
  assert.equal(kind({ isBehind: true, hasFailed: true }), 'behind');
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
  assert.equal(kind({ light: { red: 0.24, green: 0.21, blue: 0.18 } }), 'reading', 'some screens are a little warm');
  assert.equal(kind({ light: null }), 'reading');
  assert.equal(kind({ sharpness: null }), 'reading', 'unknown is not blurred');
  assert.equal(kind({}), 'reading');
  assert.equal(kind({ sinceRise: 10 }), 'stuck');
  assert.equal(kind({ refused: 10 }), 'stuck');
});

test('when the signal does not rise any more, the tips fit what is wrong', () => {
  const tips = (changes) => new Advisor().advise(view({ sinceRise: 12, ...changes }), 0).tips.map((tip) => /^(Too much light|Come closer|Wipe the lens|Turn|Use a larger screen|Or show less)/.exec(tip)?.[0]);
  assert.deepEqual(tips({ scale: 7 }), ['Turn', 'Or show less']);
  assert.deepEqual(tips({ scale: 5.5 }), ['Come closer', 'Turn', 'Or show less']);
  assert.deepEqual(tips({ scale: 4.5 }), ['Come closer', 'Turn', 'Use a larger screen', 'Or show less']);
  assert.deepEqual(tips({ scale: 5.5, signal: 0.3 }), ['Come closer', 'Wipe the lens', 'Turn', 'Or show less']);
  assert.deepEqual(tips({ scale: 7, light: { red: 0.5, green: 0.5, blue: 0.5 } }), ['Too much light', 'Or show less']);
  assert.deepEqual(tips({ scale: 7, classIndex: 3 }), ['Turn', 'Or show less']);
  assert.deepEqual(tips({ scale: 7, classIndex: 4 }), ['Turn'], 'it is one of the easier ones already');
  const refused = (classIndex) => new Advisor().advise(view({ refused: 12, classIndex }), 0).tips.join(' ');
  for (const classIndex of [undefined, 0, 4]) assert.match(refused(classIndex), /If the file there is larger than 32 KB, show less/, 'the class is that of an earlier picture, or unknown');
});

test('another distance beats holding still while the signal is far from complete', () => {
  assert.equal(kind({ count: 3, signal: 0.5 }), 'distance');
  assert.equal(kind({ count: 2, signal: 0.5 }), 'reading', 'the first photos are often taken on the way');
  assert.equal(kind({ count: 3, signal: 0 }), 'reading', 'not known yet');
  assert.equal(kind({ count: 3, signal: 0.8 }), 'reading', 'a few more photos will do');
  assert.equal(kind({ count: 8, signal: 0.8 }), 'distance', 'they have not');
  assert.equal(kind({ count: 8, signal: 0.95 }), 'reading');
  assert.equal(kind({ count: 3, signal: 0.5, scale: 6.5 }), 'reading', 'it is close enough');
  assert.equal(kind({ count: 12, signal: 0.5, sinceRise: 10 }), 'stuck');
  // In small steps the signal could go on rising for minutes.
  for (const scale of [5, 6.5]) assert.equal(kind({ count: 20, signal: 0.8, scale }), 'stuck');
  assert.equal(kind({ count: 20, signal: 0.95 }), 'reading');
});

test('whoever cannot come closer is told to stay', () => {
  const advisor = new Advisor();
  const detail = (now) => advisor.advise(view({ scale: 3.9, nearest: 0.24 }), now).detail;
  assert.match(detail(0), /at least 24 cm \(9 inches\) away/);
  assert.match(detail(5.8), /at least 24 cm/);
  assert.match(detail(6.2), /as close as the picture stays sharp, then hold still/);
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

test('that the reader is still busy with the photos from before is said no longer than it is true', () => {
  const advisor = new Advisor();
  const unread = { scale: 0 }; // nothing of this scan has been read yet
  assert.equal(advisor.advise(view({ ...unread, isStarting: true, isBehind: true }), 10).kind, 'starting');
  assert.equal(advisor.advise(view({ ...unread, isBehind: true }), 10.1).kind, 'behind');
  assert.equal(advisor.advise(view(unread), 10.3).kind, 'lost', 'the reader has done with them, also when that took only a moment');
  assert.equal(advisor.advise(view(), 10.5).kind, 'lost', 'what comes next stays to be read like any other advice');
  assert.equal(advisor.advise(view(), 11.9).kind, 'reading');
});

test('at a limit the advice does not change back and forth', () => {
  const advisor = new Advisor();
  const said = [3.9, 4.1, 3.95, 4.3, 4.05, 4.2].map((scale, i) => advisor.advise(view({ scale }), 5 * i).kind);
  assert.deepEqual(new Set(said), new Set(['closer']));
  assert.equal(advisor.advise(view({ scale: 4.5 }), 40).kind, 'reading');
  assert.equal(advisor.advise(view({ scale: 4.1 }), 50).kind, 'reading');
  // the lists of tips do not either
  const lit = new Advisor();
  const first = [0.44, 0.46, 0.44, 0.46, 0.445].map((green, i) => lit.advise(view({ sinceRise: 12, light: { ...WHITE, green } }), 5 * i).tips.some((tip) => /^Too much light/.test(tip)));
  assert.deepEqual(first, [false, true, true, true, true]);
  assert.ok(!lit.advise(view({ sinceRise: 12, light: { ...WHITE, green: 0.41 } }), 40).tips.some((tip) => /^Too much light/.test(tip)));
  for (const [limit, changes] of [[6, { sinceRise: 12 }], [5, { sinceRise: 12 }], [6, { count: 4, signal: 0.5 }]]) {
    const other = new Advisor();
    const words = [-0.05, 0.05, -0.02, 0.1].map((step, i) => JSON.stringify(other.advise(view({ ...changes, scale: limit + step }), 5 * i)));
    assert.equal(new Set(words).size, 1, words.join('\n'));
  }
});

test('a picture that was in view already is not called one that was never found', () => {
  assert.equal(new Advisor().advise(view({ missingFor: 9, count: 3 }), 0).title, 'The picture is not found any more');
  assert.equal(new Advisor().advise(view({ missingFor: 9, count: 0 }), 0).title, 'No picture found yet');
});

test('the words are short, plain and calm', () => {
  const all = [
    { isPaused: true }, { isStarting: true }, { isBehind: true }, { hasFailed: true }, { scale: 0, count: 0, missingFor: 1 }, { scale: 0, missingFor: 9 }, { missingFor: 2 }, { scale: 3 }, { scale: 3, zoom: 1 },
    { refused: 3 }, { refused: 12 }, { sharpness: { red: 0.7, green: 0.8, blue: 0.2 } }, {}, { count: 5, signal: 0.4 }, { sinceRise: 12, scale: 4.5, signal: 0.3 }, { sinceRise: 12, scale: 8 },
    { count: 25, signal: 0.8 }, { sinceRise: 12, sharpness: { red: 0.5, green: 0.5, blue: 0.5 }, light: { red: 0.5, green: 0.5, blue: 0.5 } },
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
