import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cameraProblem, describe, formatBytes, formatSeconds, formatTimeLeft, readerProblem } from '../src/describe.js';

const progress = (rank, blockCount = 83) => ({ rank, blockCount, fraction: rank / blockCount });
const scan = (changes) =>
  describe({ source: 'camera', paused: false, needsTap: false, searchingFor: 10, sinceLastRead: null, notice: '', pixelsPerModule: 0, progress: null, rate: 0, ...changes });

test('first says where to point the camera, and after a while what to check', () => {
  assert.equal(scan({ searchingFor: 1 }).title, 'Point the camera at the code');
  const later = scan({ searchingFor: 5 });
  assert.equal(later.title, 'No code found yet');
  assert.equal(later.tips.length, 4);
});

test('while pieces arrive: whole percent rounded down, pieces, and the time left', () => {
  const status = scan({ sinceLastRead: 0.1, progress: progress(61), rate: 10 });
  assert.equal(status.title, 'Receiving');
  assert.equal(status.percent, '73%');
  assert.equal(status.pieces, '61 of 83 pieces');
  assert.equal(status.pace, 'about 2 seconds left');
  assert.equal(scan({ sinceLastRead: 0, progress: progress(82), rate: 10 }).percent, '98%');
  assert.equal(scan({ sinceLastRead: 0, progress: progress(4095, 4096), rate: 10 }).percent, '99%');
});

test('a transfer of one piece is not "pieces"', () => {
  assert.equal(scan({ sinceLastRead: 0, progress: progress(1, 1) }).pieces, '1 of 1 piece');
});

test('says that it lost sight of the code and that the pieces are kept, and no longer predicts the end', () => {
  const status = scan({ sinceLastRead: 2, progress: progress(61), rate: 3 });
  assert.equal(status.title, 'Lost sight of the code');
  assert.match(status.detail, /pieces you have are kept/);
  assert.equal(status.pace, '');
});

test('gives the camera a moment after scanning was taken up again', () => {
  assert.equal(scan({ sinceLastRead: 60, searchingFor: 0.5, progress: progress(61) }).title, 'Receiving');
  assert.equal(scan({ sinceLastRead: 60, searchingFor: 3, progress: progress(61) }).title, 'Lost sight of the code');
});

test('a recording never loses sight of the code: there is nothing to point', () => {
  assert.equal(scan({ source: 'recording', sinceLastRead: 5, progress: progress(61) }).title, 'Receiving');
  assert.equal(scan({ source: 'recording' }).title, 'Looking for the code in the recording');
});

test('what else is in view matters only while the transfer in progress is not', () => {
  assert.equal(scan({ notice: 'newer' }).title, 'This page is too old for that code');
  assert.equal(scan({ notice: 'finished' }).title, 'This file has already arrived');
  assert.equal(scan({ notice: 'unreadable' }).title, 'The code is not sharp enough');
  for (const notice of ['newer', 'finished', 'unreadable']) {
    assert.equal(scan({ notice, sinceLastRead: 0.2, progress: progress(5) }).title, 'Receiving');
  }
});

test('asks to move closer when the code is small in the picture', () => {
  assert.match(scan({ sinceLastRead: 0, progress: progress(5), pixelsPerModule: 2.4 }).detail, /Move closer/);
  assert.equal(scan({ sinceLastRead: 0, progress: progress(5), pixelsPerModule: 5 }).detail, '');
  assert.match(scan({ source: 'recording', sinceLastRead: 0, progress: progress(5), pixelsPerModule: 2.4 }).detail, /Keep this page open/);
});

test('a camera that the system has taken away is paused, whatever else is going on', () => {
  assert.equal(scan({ paused: true, progress: progress(5), sinceLastRead: 0 }).title, 'The camera is paused');
});

test('a recording that the browser does not start by itself asks for a tap', () => {
  assert.equal(scan({ source: 'recording', needsTap: true }).title, 'Ready to read the recording');
});

test('every camera problem says what to do', () => {
  const safari = { inApp: false, inFrame: false, atOnce: false };
  const refused = { name: 'NotAllowedError' };
  assert.match(cameraProblem(refused, safari).detail, /choose Allow/);
  assert.match(cameraProblem(refused, { ...safari, atOnce: true }).detail, /Website Settings/);
  assert.match(cameraProblem(refused, { ...safari, inFrame: true, atOnce: true }).detail, /start the camera again.*open this one in Safari/);
  assert.match(cameraProblem(refused, { ...safari, inApp: true }).detail, /Open it in Safari/);
  for (const name of ['NotFoundError', 'NotReadableError', 'OverconstrainedError', 'TypeError', '']) {
    const { title, detail } = cameraProblem({ name }, safari);
    assert.ok(title && detail);
  }
});

test('says what to do when there is no QR reader', () => {
  assert.match(readerProblem({ hasWebAssembly: false }).title, /Lockdown Mode/);
  assert.match(readerProblem({ hasWebAssembly: true }).detail, /Reload/);
});

test('sizes and times read like those on the sender page', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(1023), '1023 B');
  assert.equal(formatBytes(102400), '100 KiB');
  assert.equal(formatBytes(100000), '97.66 KiB');
  assert.equal(formatBytes(5 * 1024 * 1024), '5 MiB');
  assert.equal(formatSeconds(6.84), '6.8 s');
  assert.equal(formatSeconds(59.96), '1 min 0 s');
  assert.equal(formatSeconds(125), '2 min 5 s');
  assert.equal(formatTimeLeft(0.4), 'about a second left');
  assert.equal(formatTimeLeft(59.6), 'about a minute left');
  assert.equal(formatTimeLeft(150), 'about 3 minutes left');
});
