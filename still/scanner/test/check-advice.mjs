// The scanner page in Chromium, on a pretended phone (phone.mjs): what it tells the person while it looks for the picture and reads it,
// and what it offers when it cannot.
//
//   node still/scanner/test/check-advice.mjs [--only NAME[,NAME…]] [--shot DIR]
//
// Needs the built page.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { finished, pause, run, unzipped } from './browser.mjs';
import { endlessPicture, pictureOf, withPhone } from './phone.mjs';

const NOTE = Buffer.from('Grüße – ключ, 鍵, 🔑.\nThis is what was in the picture.\n');
const pictures = { note: pictureOf(NOTE, 'note ключ.txt', 'text/plain'), endless: endlessPicture() };

const READING = 'Hold still';
const SEARCHING = 'Point the camera at the picture';

await run('zoom', {
  before: [withPhone(pictures)],
  async steps({ frame, check, says }) {
    await frame.evaluate(() => (window.scene.picture = ''));
    await frame.click('#camera');
    await says(SEARCHING);
    const pressed = () => frame.evaluate(() => Array.from(document.querySelectorAll('#zoom [aria-pressed=true]'), ({ value }) => value).join());
    check((await pressed()) === '2', `${await pressed()} is chosen at first`);
    await frame.click('#zoom [value="1"]');
    check((await pressed()) === '1', `after a tap on 1, ${await pressed()} is chosen`);
    const last = await frame.evaluate(() => window.asked.zooms.at(-1));
    check(last.zoom.ideal === 1 && last.width.ideal === 4032 && last.height.ideal === 3024, `it zooms with ${JSON.stringify(last)}`);
    await frame.evaluate(() => Object.assign(window.scene, { picture: 'endless', size: 2.3 }));
    await says('Tap 2×');
    await frame.click('#zoom [value="2"]');
    await says(READING, 1);
  },
});

await run('advice', {
  before: [withPhone(pictures)],
  async steps({ frame, check, says, detail, listen, fits, shot }) {
    await frame.evaluate(() => (window.scene.picture = ''));
    await frame.click('#camera');
    await says(SEARCHING);
    check(/30 cm \(12 inches\)/.test(await detail()), `it says "${await detail()}"`);
    await says('No picture found yet');
    check(/15 cm \(6 inches\)/.test(await frame.textContent('#tips')), `the tips are "${await frame.textContent('#tips')}"`);
    await fits('tips');
    await shot('tips');
    await frame.evaluate(() => Object.assign(window.scene, { picture: 'endless', size: 1.3 }));
    await says('Move closer');
    await fits('closer');
    await shot('closer');
    // whoever does so quickly leaves the part of the finder that is being read, and has not lost the picture
    const heard = listen(2.5);
    for (let size = 1.3; size < 2.3; size += 0.1) {
      await frame.evaluate((n) => (window.scene.size = n), size);
      await pause(70);
    }
    const words = await heard;
    check(!words.some((title) => /Point|No picture/.test(title)), `it loses a picture that comes closer: ${words.join(' / ')}`);
    await frame.evaluate(() => (window.scene.size = 1.3));
    await says('Move closer');
    // at the limit it may not say one thing and then the other
    for (const size of [2.02, 1.98, 2.04, 1.99, 2.03]) {
      await frame.evaluate((n) => (window.scene.size = n), size);
      await pause(250);
    }
    const said = await listen(1);
    check(said.length === 1, `it changes its mind: ${said.join(' / ')}`);
    await frame.evaluate(() => Object.assign(window.scene, { size: 2.3, blue: 0.6 }));
    await says('Turn off night mode');
    await fits('night');
    await shot('night');
    await frame.evaluate(() => (window.scene.blue = 1));
    await frame.waitForFunction(() => !/night/.test(document.getElementById('title').textContent), null, { timeout: 15000 }).catch(() => check(false, 'it goes on about night mode'));
  },
});

await run('lost', {
  before: [withPhone(pictures)],
  async steps({ page, frame, check, says, listen, shot }) {
    await frame.evaluate(() => Object.assign(window.scene, { picture: 'endless', size: 2.3 }));
    await frame.click('#camera');
    await frame.waitForFunction(() => window.luxScanner.report().count >= 2, null, { timeout: 40000 }); // a try in between can take long
    await frame.evaluate(() => (window.scene.picture = ''));
    await says('The picture is not found any more', 40);
    // whoever tries the tips has to see whether the signal rises, also on a small phone
    for (const [width, height] of [[375, 548], [390, 664], [667, 331]]) {
      await page.setViewportSize({ width, height });
      const { bottom, top } = await frame.evaluate(() => ({ bottom: document.getElementById('progress').getBoundingClientRect().bottom, top: document.getElementById('title').getBoundingClientRect().top }));
      check(bottom <= height && bottom <= top, `at ${width} × ${height} the signal ends at ${Math.round(bottom)} px, and the advice begins at ${Math.round(top)} px`);
    }
    await page.setViewportSize({ width: 375, height: 548 });
    await shot('tips');
    // what was wrong with the last picture is not said about the next one
    await frame.evaluate(() => Object.assign(window.scene, { picture: 'endless', size: 1.3 }));
    await says('Move closer');
    await frame.click('#stop');
    await frame.evaluate(() => (window.scene.picture = ''));
    await frame.click('#camera');
    const words = await listen(3);
    // a try that was under way at the stop is finished first, and the page says so until then
    const isAtWork = (title) => title.startsWith(SEARCHING) || title === 'Still reading the photos from before';
    check(words.some(isAtWork) && !words.includes('Move closer'), `after a new start it says ${words.join(' / ')}`);
  },
});

await run('stuck', {
  before: [withPhone(pictures)],
  async steps({ frame, check, says, fits, saved, shot }) {
    await frame.evaluate(() => (window.scene.isMirrored = true)); // found in every photo, and never of any use
    await frame.click('#camera');
    await says('The picture cannot be read yet', 30);
    await fits('advice', { mayScroll: true });
    check(await frame.isVisible('#offer'), 'it does not offer to save test pictures');
    await shot('offer');
    await frame.click('#stop');
    const { name, bytes } = await saved('#offer .save-shots');
    check(/^lux-test-\d{4}-\d\d-\d\d-\d{4}\.zip$/.test(name), `saved as ${name}`);
    const folder = unzipped('stuck', bytes);
    const { shots } = JSON.parse(readFileSync(join(folder, 'shots.json'), 'utf8'));
    check(shots.length === 2 && shots.every(({ state, scale }) => ['seen', 'poor'].includes(state) && scale > 4), `the list says ${JSON.stringify(shots)}`);
    check(JSON.parse(readFileSync(join(folder, 'report.json'), 'utf8')).camera.label === 'Rückkamera', 'the report does not name the camera');
  },
});

await run('large-text', {
  before: [withPhone(pictures), [() => document.addEventListener('DOMContentLoaded', () => (document.documentElement.style.fontSize = '200%'))]],
  async steps({ frame, fits, says, receives, shot, page }) {
    await fits('start at 200 %', { mayScroll: true });
    await frame.evaluate(() => (window.scene.picture = ''));
    await frame.click('#camera');
    await says('No picture found yet');
    await fits('tips at 200 %', { mayScroll: true });
    await shot('tips');
    await frame.evaluate(() => (window.scene.picture = 'note'));
    await receives(NOTE, 'note ключ.txt');
    await fits('result at 200 %', { mayScroll: true });
    await page.setViewportSize({ width: 320, height: 568 });
    await shot('result');
  },
});

finished();
