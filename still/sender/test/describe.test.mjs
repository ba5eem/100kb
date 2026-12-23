// What the page says.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { CLASSES } from '../../js/lux.js';
import { MAX_PAYLOAD, packPayload } from '../../js/payload.js';
import { testBytes } from '../../test/pictures.mjs';
import { LIMIT, demand, drawingNote, inBytes, pictureName, shownName, tooLarge } from '../src/describe.js';

const fine = { isFull: true, isCut: false };

test('each class has words of its own, without its number', () => {
  const said = CLASSES.map(({ index }) => demand(index));
  assert.deepEqual(said[0], { grade: 'Full', needs: 'Needs a close, sharp look and a little patience.' });
  assert.deepEqual(said[5], { grade: 'Sturdy', needs: 'Easy to read, even from further away.' });
  assert.equal(new Set(said.map(({ grade }) => grade)).size, CLASSES.length);
  for (const { grade, needs } of said) assert.doesNotMatch(grade + needs, /\d|class|module|bit/i);
});

test('the sizes that the page promises hold, however long the name and the type are', () => {
  const page = readFileSync(new URL('../src/index.html', import.meta.url), 'utf8');
  const [, most, sturdy] = page.match(/At most ([\d,]+) bytes fit.* up to ([\d,]+) bytes, it is the easiest to read/);
  const pack = (length) => {
    return packPayload({ content: testBytes(length, 1), name: 'ü'.repeat(300), mime: `application/${'x'.repeat(300)}` });
  };
  assert.equal(most, LIMIT.toLocaleString('en-US'));
  assert.equal(pack(LIMIT).fits, true);
  assert.ok(pack(LIMIT).needed <= MAX_PAYLOAD);
  assert.equal(pack(Number(sturdy.replace(',', ''))).classIndex, CLASSES.length - 1);
});

test('what is too large is told with its size, its size after compression and the limit', () => {
  assert.equal(
    tooLarge('report.pdf', 250000, 180001),
    'Too large: report.pdf has 250,000 bytes, and 180,001 after compression. At most 102,400 fit into one picture.',
  );
  assert.equal(
    tooLarge('this text', 102401, null),
    'Too large: this text has 102,401 bytes, and compression does not make it smaller. At most 102,400 fit into one picture.',
  );
  assert.equal(
    tooLarge('film.mov', 70000000),
    'Too large: film.mov has 70,000,000 bytes. At most 102,400 fit into one picture, after compression.',
  );
});

test('sizes', () => {
  assert.deepEqual([0, 1, 2, 102400].map(inBytes), ['0 bytes', '1 byte', '2 bytes', '102,400 bytes']);
});

test('nothing is said about the drawing when it is as it should be, and one thing at a time otherwise', () => {
  const small = { isFull: false, isCut: false };
  const cut = { isFull: false, isCut: true };
  assert.equal(drawingNote(fine, {}), '');
  assert.equal(drawingNote(fine, { pinch: 1.001, isLow: true, isWholeScreen: true }), '');
  assert.match(drawingNote(fine, { isZoomed: true }), /browser zoom is not at 100\s%/);
  assert.match(drawingNote(small, {}), /^This window is too narrow .* smaller and harder to read\. Make it wider\.$/);
  assert.match(drawingNote(small, { isWholeScreen: true }), /^This screen is too narrow .* harder to read\. A larger one helps\.$/);
  assert.match(drawingNote(small, { isLow: true, isWholeScreen: true }), /too low .* harder to read\. .* hold the phone upright\.$/);
  assert.match(drawingNote(cut, {}), /cannot be read/);
  assert.match(drawingNote(cut, { isZoomed: true }), /browser zoom/, 'without the zoom, the window may be large enough');
  for (const pinch of [0.7, 1.5]) assert.match(drawingNote(cut, { isZoomed: true, pinch }), /^The page is zoomed\. Pinch it back/);
});

test('the name of the saved picture', () => {
  assert.equal(pictureName('report.pdf'), 'report.pdf.lux.png');
  assert.equal(pictureName('Über uns – 2026.docx'), 'Über uns – 2026.docx.lux.png');
  assert.equal(pictureName(''), 'picture.lux.png');
  assert.equal(pictureName('   '), 'picture.lux.png');
  assert.equal(pictureName('../..\\etc/pass\u0000wd'), '__.._etc_passwd.lux.png');
  assert.equal(pictureName('a:b*c?d"e<f>g|h'), 'a_b_c_d_e_f_g_h.lux.png');
  assert.equal(pictureName('.htaccess'), '_htaccess.lux.png');
});

test('a long name keeps its beginning and its ending, and no character is cut in two', () => {
  const long = pictureName(`${'📦'.repeat(100)}.tar.gz`);
  assert.equal(long, `${'📦'.repeat(57)}.gz.lux.png`);
  assert.ok(new TextEncoder().encode(long).length <= 255, 'most disks take no more');
  assert.equal(pictureName('x'.repeat(200)), `${'x'.repeat(60)}.lux.png`);
  assert.equal(pictureName(`a.${'x'.repeat(200)}`), `a.${'x'.repeat(58)}.lux.png`);
  assert.equal(shownName(`${'x'.repeat(200)}.pdf`), `${'x'.repeat(56)}….pdf`);
});

test('a name cannot hide or turn round what stands beside it', () => {
  assert.equal(shownName('invoice\u202Efdp.exe'), 'invoicefdp.exe');
  assert.equal(shownName('two\r\nlines\u0007.txt'), 'twolines.txt');
  assert.equal(shownName('\u200b \u2066'), '');
  assert.equal(shownName('می\u200cخواهم.txt'), 'می\u200cخواهم.txt');
});
