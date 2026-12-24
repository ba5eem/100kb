import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cameraProblem, contentProblem, fileProblem, photoProblem, readerProblem } from '../src/problems.js';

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
  for (const [state, scale, title] of [['seen', 0.8, /too small in the screenshot/], ['added', 1.25, /not sharp enough/]]) {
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
