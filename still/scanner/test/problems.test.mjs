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
  assert.match(contentProblem('malformed').title, /no file/);
  assert.match(contentProblem('checksum').detail, /did not pass the check/);
});

test('why the photos were not enough', () => {
  const one = { photos: 1, count: 1 };
  assert.equal(photoProblem(null, { ...one, count: 0 }).title, 'No picture was found in that photo');
  assert.match(photoProblem(null, { ...one, photos: 3, count: 2 }).detail, /is kept/);
  assert.match(photoProblem({ state: 'added', scale: 2.2 }, one).detail, /Go closer/);
  for (const [state, scale, title] of [['seen', 0.8, /too small in the screenshot/], ['added', 1.25, /not sharp enough/]]) {
    const problem = photoProblem({ state, scale, kind: 'PNG' }, one);
    assert.match(problem.title, title);
    assert.match(problem.detail, /zoom of that page at 100 %/);
  }
  assert.match(photoProblem({ state: 'seen', scale: 5, kind: 'JPEG' }, one).detail, /another picture, tap Start over/);
  assert.match(photoProblem({ state: 'poor', scale: 5 }, { ...one, count: 0 }).title, /not sharp/);
  const { title, detail } = photoProblem({ state: 'added', scale: 5 }, one);
  assert.equal(title, 'One photo is not enough');
  assert.match(detail, /more photos.*camera.*is kept/);
  assert.match(photoProblem({ state: 'added', scale: 5 }, { photos: 5, count: 5 }).detail, /show less.*is kept/);
  assert.match(fileProblem('broken').detail, /again/);
  assert.match(fileProblem('unknown').detail, /screenshot/);
});
