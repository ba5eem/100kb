// The built page: made from these sources, sufficient in itself, and written for people.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { transform } from 'esbuild';
import { sha256 } from '../../test/pictures.mjs';
import { packPayload } from '../../js/payload.js';
import { CLASSES } from '../../js/lux.js';
import { EASY_FILE_NAME, EASY_FILE_SIZE, TEST_FILE_NAME, testBytes } from '../src/test-file.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const page = read('../dist/lux-sender.html');
const template = read('../src/index.html');

/** What can be read in a piece of HTML. */
const words = (html) => html.replace(/<(style|script|title)[^]*?<\/\1>|<!--[^]*?-->|<[^>]*>/g, ' ').replace(/\s+/g, ' ');

test('the committed page is what the sources make', () => {
  execFileSync(process.execPath, [fileURLToPath(new URL('../build.mjs', import.meta.url)), '--check'], { stdio: 'pipe' });
});

test('the page needs nothing from anywhere', () => {
  const fetched = [...page.matchAll(/(?:\s(?:src|href|action)=["']?|url\(["']?|@import\s*["']?)([^"')\s>]{0,20})/g)];
  assert.ok(fetched.length > 3);
  for (const [, address] of fetched) assert.match(address, /^(data:|#)/);
  assert.doesNotMatch(page, /\bfetch\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|importScripts|\bimport\(/);
});

test('its script has nothing in it that a browser of 2017 cannot read', async () => {
  const [, script] = page.match(/<script>\s*([^]*?)<\/script>/);
  const [as2017, asItIs] = await Promise.all(['es2017', 'esnext'].map((target) => transform(script, { target })));
  assert.ok(as2017.code === asItIs.code, 'something had to be rewritten');
  assert.doesNotMatch(script, /new RegExp\(/); // what esbuild makes of patterns that older browsers do not know
});

test('it has its heading and one sentence that says what it is', () => {
  assert.match(page, /<h1[^>]*>Lux sender<\/h1>/);
  const [, lede] = page.match(/<p class="lede">([^<]*)<\/p>/);
  assert.match(lede, /file.*one still picture.*Lux scanner.*iPhone.*without any network\.$/);
});

test('people are not bothered with the inside of the machine', () => {
  const folded = /<details[^]*<\/details>/;
  assert.match(template, folded);
  const said = words(template.replace(folded, ''));
  assert.doesNotMatch(said, /module|class|LDPC|wasm|\bbits?\b|payload|encode|decode|DEFLATE/i);
  assert.doesNotMatch(said, /!|\p{Extended_Pictographic}/u);
});

test('the test file is the one of the animated code: 100 KiB that cannot be compressed', () => {
  const [source] = read('../../../sender/src/app.js').match(/function sampleBytes\(\) \{[^]*?\n\}/);
  const bytes = testBytes();
  assert.deepEqual(bytes, new Function(`${source} return sampleBytes();`)());
  assert.equal(bytes.length, 102400);
  assert.equal(sha256(bytes), 'a1a6877913a6d079a573252cc2e08ef282587c0a91c83f32f124024bf9ab3816');
  assert.equal(TEST_FILE_NAME, 'test-100KiB.bin');
});

test('the easy one is its beginning, and needs a third of the signal', () => {
  const bytes = testBytes(EASY_FILE_SIZE);
  assert.deepEqual(bytes, testBytes().slice(0, 32768));
  assert.equal(EASY_FILE_NAME, 'test-32KiB.bin');
  const { classIndex, compressed } = packPayload({ content: bytes, name: EASY_FILE_NAME, mime: 'application/octet-stream' });
  assert.equal(compressed, false);
  assert.ok(Math.abs(CLASSES[classIndex].bytes / CLASSES[0].bytes - 1 / 3) < 0.001);
});
