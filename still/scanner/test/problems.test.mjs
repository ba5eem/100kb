import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cameraProblem, contentProblem, fileProblem, isClear, photoProblem, readerProblem } from '../src/problems.js';

const named = (name) => Object.assign(new Error('x'), { name });
const HERE = { inApp: false, inFrame: false, atOnce: false };

test('why the camera did not start', () => {
  assert.match(cameraProblem(named('NotAllowedError'), { ...HERE, inApp: true }).detail, /Open it in Safari/);
  assert.match(cameraProblem(named('NotAllowedError'), { ...HERE, inFrame: true }).detail, /Permissions menu/);
  assert.match(cameraProblem(named('NotAllowedError'), { ...HERE, atOnce: true }).detail, /set Camera to Ask/);
  assert.match(cameraProblem(named('NotAllowedError'), HERE).detail, /choose Allow/);
  assert.equal(cameraProblem(named('NotFoundError'), HERE).title, 'No camera was found');
  assert.equal(cameraProblem(named('NotReadableError'), HERE).title, 'The camera is busy');
  assert.match(cameraProblem(named('TypeError'), HERE).detail, /https/);
});

test('why nothing can be read at all', () => {
  assert.equal(readerProblem({ hasWebAssembly: false, hasVectors: false }).title, 'Lockdown Mode blocks this page');
  assert.match(readerProblem({ hasWebAssembly: true, hasVectors: false }).detail, /iOS 16\.4/);
  assert.match(readerProblem({ hasWebAssembly: true, hasVectors: true }).detail, /reload/);
});

test('what comes out and is no file', () => {
  assert.match(contentProblem('version').title, /too old/);
  assert.match(contentProblem('malformed').title, /not a file/);
  assert.match(contentProblem('checksum').detail, /did not pass the check\. Try once more\./, 'a poor photo can be the cause, so the picture is not blamed first');
  const chosen = contentProblem('checksum', true);
  assert.equal(chosen.title, 'What came out is not a file');
  assert.match(chosen.detail, /did not pass the check\. Take another photo or screenshot of the picture and choose that one\. If it ends the same way, make the picture again/);
  assert.doesNotMatch(chosen.detail, /Try once more/, 'the same photo would end the same way');
  assert.match(contentProblem('version', true).title, /too old/);
});

test('a picture that is clear and still gives no file', () => {
  const one = { photos: 1, count: 1, hasCamera: true };
  // What the try with all patience got through, of the most that a picture of that class shows: 9, 6 or 3 bits per module. Pictures of
  // another format, saved as they are; the last one on a screen that shows everything 1.5 times as large.
  for (const tried of [{ bits: 8.997, most: 9 }, { bits: 5.998, most: 6 }, { bits: 2.999, most: 3 }, { bits: 8.41, most: 9 }]) {
    assert.ok(isClear(tried), JSON.stringify(tried));
    for (const [kind, scale] of [['PNG', 1], ['PNG', 2], ['JPEG', 2], ['JPEG', 5]]) {
      const { title, detail } = photoProblem({ state: 'added', scale, kind }, { ...one, kind, tried });
      assert.equal(title, 'This picture cannot be read by this page');
      assert.match(detail, /^The picture is clear, and still no file comes out: it was made by another version of the Lux sender, or it was changed afterwards\./);
      assert.match(detail, /Make it again with the Lux sender that belongs to this page\.$/, 'nothing of it is kept, and nothing says so');
    }
  }
  // no try, one without figures, screenshots that are not sharp, and one with something in front of a quarter of the picture
  const others = [{ bits: 5.603, most: 9 }, { bits: 6.005, most: 9 }, { bits: 6.83, most: 9 }, { bits: 7.876, most: 9 }, { bits: 2.539, most: 6 }];
  for (const tried of [null, {}, { bits: 0, most: 0 }, ...others]) {
    assert.ok(!isClear(tried), JSON.stringify(tried));
    assert.equal(photoProblem({ state: 'added', scale: 1.1, kind: 'PNG' }, { ...one, kind: 'PNG', tried }).title, 'The screenshot is not sharp enough');
  }
  assert.equal(photoProblem(null, { ...one, kind: 'PNG', count: 0, tried: null }).title, 'No picture was found in that screenshot');
});

test('a reader that has failed says nothing about the photos', () => {
  const broken = { kind: 'PNG', photos: 1, count: 0, hasCamera: true, hasFailed: true };
  const seen = { state: 'added', scale: 2, kind: 'PNG' };
  for (const last of [null, seen]) {
    const { title, detail } = photoProblem(last, { ...broken, tried: { error: 'RuntimeError: unreachable' } });
    assert.equal(title, 'The reading broke off');
    assert.equal(detail, 'The reader failed, not the photo. Choose it again, or take another one.');
  }
  // it had failed at the first of them, and the others have been added since
  assert.match(photoProblem(seen, { ...broken, photos: 3, count: 2 }).detail, /not the photos\. Choose them again.*is kept/);
});

test('why the photos were not enough', () => {
  const one = { kind: 'JPEG', photos: 1, count: 1, hasCamera: true };
  assert.equal(photoProblem(null, { ...one, count: 0 }).title, 'No picture was found in that photo');
  assert.match(photoProblem(null, { ...one, count: 0 }).detail, /^Go closer.*2×/, 'most often it is too small to be found');
  assert.match(photoProblem(null, { ...one, photos: 3, count: 2 }).detail, /is kept/);
  const cut = photoProblem(null, { ...one, kind: 'PNG', count: 0 });
  assert.equal(cut.title, 'No picture was found in that screenshot');
  assert.match(cut.detail, /four corners.*Scroll/);
  assert.doesNotMatch(cut.detail, /closer|2×/, 'nobody holds a phone in front of a screenshot');
  assert.match(photoProblem({ state: 'added', scale: 2.2 }, one).detail, /Go closer/);
  // one at 100 % is measured as a hair less at times
  for (const [state, scale, title] of [['seen', 0.8, /too small in the screenshot/], ['added', 0.98, /too small in the screenshot/], ['added', 0.9999999, /not sharp enough/], ['added', 1.25, /not sharp enough/]]) {
    const problem = photoProblem({ state, scale, kind: 'PNG' }, one);
    assert.match(problem.title, title);
    assert.match(problem.detail, /zoom of that page at 100 %/);
  }
  for (const count of [0, 1]) assert.match(photoProblem({ state: 'poor', scale: 5 }, { ...one, count }).title, /not sharp/);
  for (const state of ['poor', 'added']) {
    assert.equal(photoProblem({ state, scale: 5, light: { red: 0.2, green: 0.15, blue: 0.08 } }, one).title, 'Turn off night mode');
    assert.notEqual(photoProblem({ state, scale: 5, light: { red: 0.2, green: 0.2, blue: 0.17 } }, one).title, 'Turn off night mode');
  }
  const { title, detail } = photoProblem({ state: 'added', scale: 5 }, one);
  assert.equal(title, 'One photo is not enough');
  assert.match(detail, /Take another one: as close as it stays sharp.*camera.*is kept/);
  assert.match(photoProblem({ state: 'added', scale: 5, classIndex: 0 }, { ...one, photos: 5, count: 5 }).detail, /^Take more of them.*camera, or show less.*is kept/);
  for (const classIndex of [4, 5]) {
    assert.doesNotMatch(photoProblem({ state: 'added', scale: 5, classIndex }, { ...one, photos: 5, count: 5 }).detail, /show less/, 'it is one of the easier ones already');
  }
  for (const count of [1, 5]) assert.doesNotMatch(photoProblem({ state: 'added', scale: 5 }, { photos: 5, count, hasCamera: false }).detail, /camera/);
  assert.match(fileProblem('broken').detail, /again/);
  assert.match(fileProblem('unknown').detail, /screenshot/);
});
