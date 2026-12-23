import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { packPayload } from '../../js/payload.js';
import { photo, planes } from '../../test/pictures.mjs';
import { Album, planesOf, testPictures, zipOf } from '../src/album.js';

const square = (x, y, side) => [{ x, y }, { x: x + side, y }, { x: x + side, y: y + side }, { x, y: y + side }];

/** Unpacks a zip whose files are stored as they are. */
function unzip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = bytes.length - 22;
  assert.equal(view.getUint32(end, true), 0x06054b50);
  const files = {};
  for (let n = view.getUint16(end + 10, true), at = view.getUint32(end + 16, true); n > 0; n--) {
    assert.equal(view.getUint32(at, true), 0x02014b50);
    const length = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const start = view.getUint32(at + 42, true);
    assert.equal(view.getUint32(start, true), 0x04034b50);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
    files[name] = bytes.slice(start + 30 + nameLength, start + 30 + nameLength + length);
    at += 46 + nameLength;
  }
  return files;
}

test('a saved scan can be read again by still/sim/read-shots.mjs', () => {
  const { classIndex, payload } = packPayload({ content: new Uint8Array(500).fill(7), name: 'x.bin' });
  const scale = 3;
  const margin = 160;
  const shots = ['I420', 'NV12'].map((format, i) => {
    const { data, frame } = planes(photo(classIndex, { payload, scale, margin }), { format, bt601: true });
    return { data: data.buffer, frame, marks: square(margin + 9 * scale, margin + 9 * scale, 362 * scale), origin: { x: 1000 * i, y: 40 }, facts: { state: 'added', scale } };
  });
  const { name, bytes } = testPictures(shots, { page: 'test' }, { now: new Date(2026, 11, 23, 9, 5) });
  assert.equal(name, 'lux-test-2026-12-23-0905.zip');

  const files = unzip(bytes);
  assert.deepEqual(Object.keys(files), ['shot-1.nv12', 'shot-2.nv12', 'shots.json', 'report.json']);
  const list = JSON.parse(new TextDecoder().decode(files['shots.json']));
  assert.deepEqual([list.format, list.bt601, list.limited, list.shots.length], ['NV12', true, false, 2]);
  const around = 1.1 * 380 * scale; // the picture, and a twentieth of it on every side
  assert.ok(Math.abs(list.shots[0].width - around) <= 4, `only the picture and a little around it: ${list.shots[0].width}`);
  assert.equal(list.shots[1].state, 'added');
  assert.deepEqual(JSON.parse(new TextDecoder().decode(files['report.json'])), { page: 'test' });

  // the second one was NV12 already: the same bytes, without what is around them
  const { data, frame } = shots[1];
  const { width, height } = list.shots[1];
  const [x, y] = [list.shots[1].x - shots[1].origin.x, list.shots[1].y - shots[1].origin.y]; // where the list says that it was
  const row = (n) => Buffer.from(data, (y + n) * frame.width + x, width);
  const colours = (n) => Buffer.from(data, frame.layout[1].offset + (y / 2 + n) * frame.layout[1].stride + x, width);
  const saved = Buffer.from(files['shot-2.nv12']);
  assert.ok(saved.equals(files['shot-1.nv12']), 'the same photo in the other format is saved in the same way');
  assert.deepEqual(list.shots[1].marks[2], [margin + 371 * scale - x, margin + 371 * scale - y]);
  for (const n of [0, 100, height - 1]) assert.ok(saved.subarray(n * width, (n + 1) * width).equals(row(n)), `row ${n}`);
  for (const n of [0, 100, height / 2 - 1]) assert.ok(saved.subarray((height + n) * width, (height + n + 1) * width).equals(colours(n)), `colours of row ${n}`);

  const folder = mkdtempSync(join(tmpdir(), 'lux-album-'));
  try {
    for (const [file, content] of Object.entries(files)) writeFileSync(join(folder, file), content);
    writeFileSync(join(folder, 'payload'), payload);
    const script = fileURLToPath(new URL('../../sim/read-shots.mjs', import.meta.url));
    assert.match(execFileSync(process.execPath, [script, folder, join(folder, 'payload')], { encoding: 'utf8' }), /^shot-1\.nv12: .*, read/);
  } finally {
    rmSync(folder, { recursive: true });
  }
});

test('the newest photos are saved, as many as a phone can send on', () => {
  const shots = [1, 2, 3, 4].map((n) => {
    const frame = { format: 'NV12', width: 400, height: 400, layout: [{ offset: 0, stride: 400 }, { offset: 160000, stride: 400 }], bt601: true, limited: false };
    return { data: new Uint8Array(240000).fill(n).buffer, frame, marks: square(100, 100, 181), origin: { x: 0, y: 0 }, facts: { n } };
  });
  const saved = (largest) => {
    const files = unzip(testPictures(shots, {}, { largest }).bytes);
    const list = JSON.parse(new TextDecoder().decode(files['shots.json'])).shots;
    for (const { file, n, width, height } of list) assert.deepEqual([files[file].length, files[file][0]], [(width * height * 3) / 2, n]);
    return list.map(({ n }) => n);
  };
  const one = unzip(testPictures(shots, {}).bytes)['shot-1.nv12'].length;
  assert.deepEqual(saved(4 * one), [1, 2, 3, 4]);
  assert.deepEqual(saved(4 * one - 1), [2, 3, 4]);
  assert.deepEqual(saved(2 * one), [3, 4]);
  assert.deepEqual(saved(10), [4], 'one is always there');
});

test('a photo that went through a canvas is saved as a camera would have delivered it', () => {
  const rgba = new Uint8ClampedArray(4 * 5 * 4); // 5 x 4: one column too many
  for (let i = 0; i < 20; i++) rgba.set([200, 100, 50, 255], 4 * i);
  const { data, frame } = planesOf(rgba, 5, 4);
  assert.deepEqual([frame.width, frame.height, data.byteLength], [4, 4, 24]);
  const light = 0.299 * 200 + 0.587 * 100 + 0.114 * 50;
  const bytes = new Uint8Array(data);
  assert.equal(bytes[0], Math.round(light));
  assert.equal(bytes[16], Math.round(128 + (50 - light) / 1.772));
  assert.equal(bytes[17], Math.round(128 + (200 - light) / 1.402));
});

test('the last four photos that helped are kept, and refused ones only as long as there is nothing better', () => {
  const album = new Album();
  const shot = (name) => ({ data: name });
  assert.deepEqual(album.keep(shot('r1'), false), []);
  assert.deepEqual(album.keep(shot('r2'), false), []);
  assert.deepEqual(album.keep(shot('r3'), false), ['r1']);
  assert.deepEqual(album.keep(shot('a1'), true), ['r2', 'r3']);
  assert.deepEqual(album.keep(shot('r4'), false), ['r4']);
  for (const name of ['a2', 'a3', 'a4']) assert.deepEqual(album.keep(shot(name), true), []);
  assert.deepEqual(album.keep(shot('a5'), true), ['a1']);
  assert.deepEqual(album.shots.map(({ data }) => data), ['a2', 'a3', 'a4', 'a5']);
});

test('a zip with nothing in it is still one', () => {
  assert.deepEqual(unzip(zipOf([])), {});
});
