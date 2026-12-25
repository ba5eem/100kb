import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cameraProblem, describe, formatBytes, formatSeconds, formatTimeLeft, isTooSmall, readerProblem, recordingProblem,
} from '../src/describe.js';

const progress = (rank, blockCount = 83) => ({ rank, blockCount, fraction: rank / blockCount });
const scan = (changes) =>
  describe({ source: 'camera', paused: false, needsTap: false, starting: false, searchingFor: 10, sinceLastRead: null, sameCodeFor: 0, notice: '', isSmall: false, progress: null, rate: 0, ...changes });

test('first says where to point the camera, and after a while what to check', () => {
  assert.equal(scan({ searchingFor: 1 }).title, 'Point the camera at the code');
  const later = scan({ searchingFor: 5 });
  assert.equal(later.title, 'No code found yet');
  assert.equal(later.tips.length, 4);
});

test('says that it is starting until the first picture is there', () => {
  assert.equal(scan({ starting: true }).title, 'Starting the camera');
  assert.equal(scan({ starting: true, source: 'recording' }).title, 'Opening the recording');
  assert.equal(scan({ starting: true, source: 'recording', needsTap: true }).title, 'Ready to read the recording');
  assert.equal(scan({ starting: true, paused: true }).title, 'The camera is paused');
  // the pieces of an earlier scan stay on show
  assert.equal(scan({ starting: true, sinceLastRead: 60, progress: progress(61) }).percent, '73%');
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

test('a code that is in view but unreadable is not lost, also when pieces have arrived', () => {
  const status = scan({ notice: 'unreadable', sinceLastRead: 2, progress: progress(61), rate: 3 });
  assert.equal(status.title, 'The code is not sharp enough');
  assert.match(status.detail, /Move back.*inside the square/);
  assert.equal(status.pieces, '61 of 83 pieces');
  assert.equal(status.pace, '');
  assert.match(scan({ notice: 'unreadable', isSmall: true, sinceLastRead: 2, progress: progress(61) }).detail, /Move closer/);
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

test('a code that does not change belongs to a sender that is paused', () => {
  assert.equal(scan({ sinceLastRead: 0, sameCodeFor: 0.25, progress: progress(5) }).title, 'Receiving');
  const status = scan({ sinceLastRead: 0, sameCodeFor: 3, progress: progress(1), rate: 0 });
  assert.equal(status.title, 'The code stands still');
  assert.match(status.detail, /Tap Play/);
  assert.equal(status.pieces, '1 of 83 pieces');
  // also when it is the code of another transfer than the one in progress
  assert.equal(scan({ sinceLastRead: 60, sameCodeFor: 3, progress: progress(5) }).title, 'The code stands still');
});

test('asks to move closer when the code is small in the picture', () => {
  assert.match(scan({ sinceLastRead: 0, progress: progress(5), isSmall: true }).detail, /Move closer/);
  assert.equal(scan({ sinceLastRead: 0, progress: progress(5) }).detail, '');
  assert.match(scan({ source: 'recording', sinceLastRead: 0, progress: progress(5), isSmall: true }).detail, /Keep this page open/);
  // the code cannot be read from too far away, and from too close: the way is not the same
  assert.match(scan({ notice: 'unreadable', isSmall: true }).detail, /Move closer/);
  assert.match(scan({ notice: 'unreadable' }).detail, /Move back/);
});

test('a code that is read needs three pixels per module, and one that is not has to fill the square', () => {
  assert.equal(isTooSmall({ isRead: true, pixelsPerModule: 2.9, fill: 0.9 }, false), true);
  assert.equal(isTooSmall({ isRead: true, pixelsPerModule: 3.1, fill: 0.5 }, false), false);
  // the default code from 37 cm away, and from 25
  assert.equal(isTooSmall({ isRead: false, pixelsPerModule: 3.2, fill: 0.53 }, false), true);
  assert.equal(isTooSmall({ isRead: false, pixelsPerModule: 4.8, fill: 0.8 }, false), false);
  // the densest from 25 cm away: closer by it would not be sharp
  assert.equal(isTooSmall({ isRead: false, pixelsPerModule: 2.9, fill: 0.86 }, false), false);
});

test('the advice to move closer does not come and go at the limit', () => {
  assert.equal(isTooSmall({ isRead: true, pixelsPerModule: 3.1, fill: 0.5 }, true), true);
  assert.equal(isTooSmall({ isRead: true, pixelsPerModule: 3.4, fill: 0.5 }, true), false);
  assert.equal(isTooSmall({ isRead: false, pixelsPerModule: 5, fill: 0.72 }, true), true);
  assert.equal(isTooSmall({ isRead: false, pixelsPerModule: 5, fill: 0.8 }, true), false);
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
  assert.match(cameraProblem(refused, { ...safari, inFrame: true, atOnce: true }).detail, /start the camera again.*Permissions menu of this artifact.*open this one in Safari/);
  assert.match(cameraProblem(refused, { ...safari, inApp: true }).detail, /Open it in Safari/);
  for (const name of ['NotFoundError', 'NotReadableError', 'OverconstrainedError', 'TypeError', '']) {
    const { title, detail } = cameraProblem({ name }, safari);
    assert.ok(title && detail);
  }
});

test('says why a recording did not bring the whole file', () => {
  const counts = (changes) => ({ nothing: 0, unreadable: 0, other: 0, newer: 0, finished: 0, piece: 0, ...changes });
  const after = (changes) => recordingProblem({ width: 1080, height: 1920, counts: counts({ piece: 90 }), standsStill: false, progress: progress(61), ...changes });
  assert.match(after({}).title, /ended too early/);
  assert.match(after({}).detail, /for longer.*twice the scan time.*22 pieces are missing; the ones you have are kept while this page stays open/);
  assert.match(after({ progress: progress(82) }).detail, /1 piece is missing/);
  assert.match(after({ width: 480, height: 360 }).title, /too small/);
  assert.match(after({ standsStill: true, progress: progress(1) }).detail, /Tap Play/);
  assert.match(after({ counts: counts({ piece: 5, unreadable: 90 }) }).detail, /Zoom to 2×.*22 pieces are missing/);
  assert.match(after({ counts: counts({ newer: 90 }), progress: null }).title, /too old/);
  // a recording of something else, whatever has arrived before
  assert.match(after({ counts: counts({ nothing: 90 }) }).title, /No code was found/);
  assert.match(after({ counts: counts({ unreadable: 90 }), progress: null }).detail, /record it again\.$/);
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
