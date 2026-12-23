import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PREVIEW_CHARACTERS, textOf } from '../src/text.js';

const bytes = (text) => new TextEncoder().encode(text);

test('short text is shown whole', () => {
  assert.deepEqual(textOf(bytes('Grüße, 世界 👋')), { preview: 'Grüße, 世界 👋', partial: false });
});

test('content that is not text has no preview', () => {
  assert.equal(textOf(new Uint8Array(0)), null);
  assert.equal(textOf(Uint8Array.of(0x50, 0x4b, 3, 4, 0, 0)), null);
  assert.equal(textOf(Uint8Array.of(0x68, 0x69, 0xff)), null);
  assert.equal(textOf(bytes('looks like text\0but is not')), null);
});

test('long text is cut after a whole character', () => {
  const family = '👨‍👩‍👧‍👦'; // one character of seven code points
  const { preview, partial } = textOf(bytes(family.repeat(2000)));
  assert.equal(partial, true);
  assert.equal(preview.length % family.length, 0);
  assert.ok(preview.length > 0);
  const latin = textOf(bytes('a'.repeat(PREVIEW_CHARACTERS + 1)));
  assert.deepEqual(latin, { preview: 'a'.repeat(PREVIEW_CHARACTERS), partial: true });
  assert.equal(textOf(bytes('a'.repeat(PREVIEW_CHARACTERS))).partial, false);
});

test('one endless character does not make an endless preview', () => {
  const { preview } = textOf(bytes('a' + '\u0301'.repeat(100000)));
  assert.ok(preview.length <= 2400);
});
