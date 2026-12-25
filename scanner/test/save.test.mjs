import { test } from 'node:test';
import assert from 'node:assert/strict';

/** A browser as far as save.js looks at one. The module decides some things when it loads, so each test loads its own. */
let copies = 0;
async function load({ claude, share, standalone = false }) {
  const define = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  define('window', { claude });
  define('navigator', share ? { standalone, canShare: () => true, share } : { standalone });
  define('matchMedia', () => ({ matches: false }));
  const module = await import(`../src/save.js?copy=${++copies}`);
  await new Promise((done) => setTimeout(done));
  return module;
}

const file = (name, size = 3, type = 'text/plain') => ({ name, type, bytes: new Uint8Array(size).fill(65).buffer });
const refuse = (name) => async () => {
  throw new DOMException('no', name);
};

test('the share sheet comes first; a download would lead out of a Home Screen app', async () => {
  const share = async () => {};
  assert.deepEqual((await load({ share })).waysToSave(file('a.txt')), ['share', 'download']);
  assert.deepEqual((await load({ share, standalone: true })).waysToSave(file('a.txt')), ['share']);
  assert.deepEqual((await load({})).waysToSave(file('a.txt')), ['download']);
});

test('the share sheet gets the file alone, as plain bytes', async () => {
  let shared;
  const { saveFile } = await load({ share: async (data) => (shared = data) });
  const { isSaved, note } = await saveFile(file('a.txt'), 'share');
  assert.equal(isSaved, true);
  assert.match(note, /^Done/);
  assert.deepEqual(Object.keys(shared), ['files']);
  assert.equal(shared.files[0].type, 'application/octet-stream');
  assert.equal(await shared.files[0].text(), 'AAA');
});

test('closing the share sheet, or tapping twice while it opens, is no failure and no success', async () => {
  for (const name of ['AbortError', 'InvalidStateError']) {
    const { saveFile } = await load({ share: refuse(name) });
    assert.deepEqual(await saveFile(file('a.txt'), 'share'), { isSaved: false, note: '' });
  }
  const { saveFile } = await load({ share: refuse('NotAllowedError') });
  const { isSaved, note } = await saveFile(file('a.txt'), 'share');
  assert.equal(isSaved, false);
  assert.match(note, /did not open/);
});

/** claude.ai, whose save function does what `save` does. */
const claudeWith = (save) => ({ use: async () => (save ? { save } : null) });

test('on claude.ai a file goes out as it is when its extension is allowed, and in a zip otherwise', async () => {
  const saved = [];
  const { saveFile, waysToSave } = await load({ claude: claudeWith(async (what) => saved.push(what)) });
  assert.deepEqual(waysToSave(file('a.txt')), ['claude']);
  assert.deepEqual(await saveFile(file('a.TXT'), 'claude'), { isSaved: true, note: 'Saved as a.TXT.' });
  assert.match((await saveFile(file('a.bin'), 'claude')).note, /^Saved as a\.bin\.zip\. Tap it/);
  await saveFile(file('txt'), 'claude'); // a name without an extension
  await saveFile(file('empty.txt', 0), 'claude'); // claude.ai refuses empty files
  assert.deepEqual(saved.map(({ filename }) => filename), ['a.TXT', 'a.bin.zip', 'txt.zip', 'empty.txt.zip']);
  assert.equal(await saved[0].data.text(), 'AAA');
  assert.ok(saved.every(({ data }) => data.size > 0));
});

test('on claude.ai the page says why a file was not saved', async () => {
  const noteOf = async (claude) => {
    const { isSaved, note } = await (await load({ claude })).saveFile(file('a.txt'), 'claude');
    assert.equal(isSaved, false);
    return note;
  };
  const failsWith = (code) => claudeWith(async () => Promise.reject(Object.assign(new Error('no'), { code })));
  assert.match(await noteOf(claudeWith(null)), /Open this page in Safari/);
  assert.match(await noteOf({ use: () => Promise.reject(new Error('no')) }), /Open this page in Safari/);
  assert.match(await noteOf({ use: () => new Promise(() => {}) }), /not ready/);
  assert.equal(await noteOf(failsWith('declined')), 'Not saved.');
  assert.match(await noteOf(failsWith('rate_limited')), /in a moment/);
  assert.match(await noteOf(failsWith('too_large')), /size/);
  assert.match(await noteOf(failsWith('something else')), /Open this page in Safari/);
});
