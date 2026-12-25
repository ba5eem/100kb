// What stands in for TextEncoder in browsers that have none, compared with the real one.

import assert from 'node:assert/strict';
import { test } from 'node:test';

const Real = globalThis.TextEncoder;
delete globalThis.TextEncoder;
globalThis.window = globalThis;
await import('../src/old-browsers.js');
const Ours = globalThis.TextEncoder;
globalThis.TextEncoder = Real;

test('text becomes the same bytes as in other browsers', () => {
  assert.notEqual(Ours, Real);
  const everyCharacter = Array.from({ length: 0x110000 >> 5 }, (_, i) => String.fromCodePoint(i << 5)).join('');
  const halves = '\ud83d a \udce6\ud83d\udce6 \udce6\ud83d';
  const edges = '\u0000\u007f\u0080\u07ff\u0800\uffff';
  for (const text of ['', 'plain', 'Größe 5 €', '数据', '📦👩‍🚀', '100 % %41 +', edges, halves, everyCharacter]) {
    assert.deepEqual(new Ours().encode(text), new Real().encode(text));
  }
});
