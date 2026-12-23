import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PNG } from 'pngjs';
import { drawPicture } from '../js/lux.js';
import { packPayload, unpackPayload } from '../js/payload.js';
import { TEST_FILE_NAME, testBytes } from '../sender/src/test-file.js';
import { newReader, sha256 } from './pictures.mjs';

test('the picture in the README is 380 x 380 pixels and holds 100 KiB', async () => {
  const { width, height, data } = PNG.sync.read(readFileSync(new URL('../example.png', import.meta.url)));
  assert.deepEqual([width, height], [380, 380]);
  const reader = await newReader();
  reader.addRgba(data, width, height);
  assert.equal(reader.solve(), true);
  const { name, content } = unpackPayload(reader.payload());
  assert.equal(name, TEST_FILE_NAME);
  assert.equal(content.length, 102400);
  assert.equal(sha256(content), sha256(testBytes()));
});

test('it is the picture that the sender page opens with', () => {
  const { data } = PNG.sync.read(readFileSync(new URL('../example.png', import.meta.url)));
  const { classIndex, payload } = packPayload({ content: testBytes(), name: TEST_FILE_NAME, mime: 'application/octet-stream' });
  assert.equal(sha256(data), sha256(drawPicture(classIndex, payload)), 'draw it again: node still/sim/draw.mjs --test-file');
});
