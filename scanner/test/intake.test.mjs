import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildEnvelope, Transmission } from '../../sender/src/core/index.js';
import { Intake } from '../src/intake.js';

const position = { topLeft: { x: 0, y: 0 }, topRight: { x: 585, y: 0 }, bottomRight: { x: 585, y: 585 }, bottomLeft: { x: 0, y: 585 } };
/** A code as the QR reader returns it. */
const seen = (text) => ({ isValid: true, text, version: '25', position });
const unreadable = { isValid: false, text: '', version: '3', position };
const sticker = seen('https://example.com');

/** A sender: `code(n)` is what its code number n looks like. */
function sender(name, size) {
  const content = Uint8Array.from({ length: size }, (_, i) => (Math.imul(i + size, 2654435761) >>> 24) ^ name.length);
  const transmission = new Transmission(buildEnvelope({ content, name, mime: 'application/octet-stream' }).blob, 25);
  return { name, content, pieces: transmission.blockCount, code: (n) => seen(transmission.frameDigits(n)) };
}

const mine = sender('mine.bin', 9000);
const other = sender('other.bin', 12000);

/** Shows ten pictures a second until a file arrives, for six seconds at most. `picture(n)` returns the codes in it. */
function watch(intake, picture, since = 0) {
  const sights = [];
  for (let n = 0; n < 60; n++) {
    const answer = intake.look(picture(n), since + n * 100);
    sights.push(answer.sight);
    if (answer.file) return { ...answer.file, pictures: n + 1, sights };
  }
  return { name: null, sights };
}

test('puts a file together, and says how large its code is', () => {
  const intake = new Intake();
  const first = intake.look([mine.code(0)], 0);
  assert.equal(first.sight, 'piece');
  assert.equal(first.isNew, true);
  assert.equal(first.progress.rank, 1);
  assert.equal(first.side / first.modules, 5);
  const file = watch(intake, (n) => [mine.code(n + 1)]);
  assert.equal(file.name, 'mine.bin');
  assert.deepEqual(new Uint8Array(file.bytes), mine.content);
  assert.equal(file.pictures, mine.pieces - 1);
});

test('a code beside the moving one does not matter, whether it can be read or not and whichever is found first', () => {
  for (const beside of [unreadable, sticker]) {
    assert.equal(watch(new Intake(), (n) => [beside, beside, mine.code(n)]).pictures, mine.pieces);
    assert.equal(watch(new Intake(), (n) => [mine.code(n), beside]).pictures, mine.pieces);
  }
});

test('a still code of another sender does not hold up the one running next to it', () => {
  const file = watch(new Intake(), (n) => [other.code(0), mine.code(n)]);
  assert.equal(file.name, 'mine.bin');
  assert.ok(file.pictures <= mine.pieces + 6, `${file.pictures} pictures`);
  // also when it comes into view later
  assert.equal(watch(new Intake(), (n) => (n < 3 ? [mine.code(n)] : [other.code(0), mine.code(n)])).pictures, mine.pieces);
});

test('a second running sender does not take over', () => {
  const file = watch(new Intake(), (n) => (n < 2 ? [mine.code(n)] : [other.code(n), mine.code(n)]));
  assert.equal(file.name, 'mine.bin');
  assert.equal(file.pictures, mine.pieces);
});

test('a missing piece counts, even when a known one of the same file was found first', () => {
  const file = watch(new Intake(), (n) => (n ? [mine.code(0), mine.code(n)] : [mine.code(0)]));
  assert.equal(file.name, 'mine.bin');
  assert.equal(file.pictures, mine.pieces);
});

test('the file that has just arrived is held back while its code stays in view, and no longer', () => {
  const intake = new Intake();
  watch(intake, (n) => [mine.code(n)]);
  intake.next(true, 10000);
  assert.deepEqual([...new Set(watch(intake, (n) => [mine.code(20 + n)], 10000).sights)], ['finished']);
  // the next one arrives beside it
  assert.equal(watch(intake, (n) => [mine.code(80 + n), other.code(n)], 16000).name, 'other.bin');

  // it comes back into view, or is seen for the first time only after a while
  intake.next(true, 20000);
  assert.equal(intake.look([other.code(90)], 21000).sight, 'finished');
  assert.equal(watch(intake, (n) => [other.code(n)], 24000).name, 'other.bin');
  intake.next(true, 30000);
  assert.equal(watch(intake, (n) => [other.code(n)], 36000).name, 'other.bin');

  // a recording of it was chosen on purpose
  intake.next(true, 40000);
  intake.release();
  assert.equal(watch(intake, (n) => [other.code(n)], 40000).name, 'other.bin');
  intake.next(false, 50000);
  assert.equal(watch(intake, (n) => [other.code(n)], 50000).name, 'other.bin');
});

test('a file cannot choose where it is saved, or look like another kind', () => {
  const sly = sender('../../Library/evil\u202Etxt.sh', 3000);
  const { name } = watch(new Intake(), (n) => [sly.code(n)]);
  assert.match(name, /eviltxt\.sh$/);
  assert.doesNotMatch(name, /^\.|[/\\\u202E]/);
});

test('tells the same code again from the next one', () => {
  const intake = new Intake();
  const repeats = [[mine.code(0)], [mine.code(0)], [sticker], [unreadable], [mine.code(0)], [mine.code(1)], [mine.code(0)]].map((codes) => intake.look(codes, 0).isRepeat);
  assert.deepEqual(repeats, [false, true, false, false, true, false, false]);
});

test('says what is in view when no piece is', () => {
  const intake = new Intake();
  assert.deepEqual(intake.look([], 0), { sight: 'nothing' });
  assert.equal(intake.look([sticker], 0).sight, 'other');
  assert.equal(intake.look([sticker, unreadable], 0).sight, 'unreadable');
  assert.equal(intake.look([unreadable, sticker], 0).sight, 'unreadable');
});
