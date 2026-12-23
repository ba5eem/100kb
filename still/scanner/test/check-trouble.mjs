// The scanner page in Chromium, on a pretended phone (phone.mjs): what the page does when something goes wrong with the camera, the
// browser or the reader.
//
//   node still/scanner/test/check-trouble.mjs [--only NAME[,NAME…]] [--shot DIR]
//
// Needs the built page.

import { drawPicture } from '../../js/lux.js';
import { packPayload } from '../../js/payload.js';
import { photo, testPayload } from '../../test/pictures.mjs';
import { finished, pause, pngFile, run } from './browser.mjs';
import { pictureOf, withPhone } from './phone.mjs';

const NOTE = Buffer.from('Grüße – ключ, 鍵, 🔑.\nThis is what was in the picture.\n');
const pictures = { note: pictureOf(NOTE, 'note ключ.txt', 'text/plain'), noise: Buffer.from(drawPicture(5, testPayload(5))).toString('base64') };

const SEARCHING = 'Point the camera at the picture';

await run('interrupted', {
  before: [withPhone(pictures)],
  async steps({ frame, check, says, receives, detail }) {
    await frame.evaluate(() => (window.scene.picture = ''));
    await frame.click('#camera');
    await says(SEARCHING);
    // a call comes in, and ends
    await frame.evaluate(() => (window.isCalled = true));
    await says('The camera is paused');
    await frame.evaluate(() => (window.isCalled = false));
    await says(SEARCHING);
    // the page goes to the background, and the camera stands still there
    const zooms = await frame.evaluate(() => window.asked.zooms.length);
    await frame.evaluate(() => {
      window.scene.isMoving = false;
      window.leave(true);
    });
    await pause(600);
    await frame.evaluate(() => {
      window.scene.isMoving = true;
      window.leave(false);
    });
    await frame.waitForFunction((before) => window.asked.zooms.length > before, zooms, { timeout: 3000 }).catch(() => check(false, 'the zoom is not set again after a return'));
    // the picture stands still, and comes back when the video is started anew
    await frame.evaluate(() => {
      const video = document.getElementById('video');
      const { play } = video;
      video.play = function () {
        window.scene.isMoving = true;
        return play.call(this);
      };
      window.scene.isMoving = false;
    });
    await frame.waitForFunction(() => window.scene.isMoving, null, { timeout: 5000 }).catch(() => check(false, 'a picture that stands still is not started anew'));
    await frame.evaluate(() => (window.scene.picture = 'note'));
    await receives(NOTE, 'note ключ.txt');
    // the camera is taken away
    await frame.click('#again');
    await frame.click('#again');
    await frame.evaluate(() => (window.scene.picture = ''));
    await frame.click('#camera');
    await says(SEARCHING);
    await frame.evaluate(() => window.asked.tracks.at(-1).dispatchEvent(new Event('ended')));
    await says('The camera has stopped');
    check(/Start it again/.test(await detail()), `it says "${await detail()}"`);
    check(await frame.isVisible('#camera'), 'it cannot be started again');
  },
});

await run('frozen', {
  before: [withPhone(pictures)],
  hasClock: true,
  async steps({ page, frame, says }) {
    await frame.evaluate(() => (window.scene.picture = ''));
    await frame.click('#camera');
    await page.clock.runFor(3000);
    await says(SEARCHING);
    await frame.evaluate(() => (window.scene.isMoving = false));
    await page.clock.runFor(8000);
    await says('The camera shows nothing new');
  },
});

await run('twice', {
  before: [withPhone(pictures)],
  async steps({ frame, check, says, title }) {
    await frame.evaluate(() => {
      window.scene.picture = '';
      document.getElementById('camera').click();
      document.getElementById('camera').click();
    });
    await says(SEARCHING);
    await pause(500);
    const on = () => frame.evaluate(() => window.asked.tracks.filter(({ readyState }) => readyState === 'live').length);
    check((await on()) === 1, `${await on()} cameras are on`);
    check((await frame.evaluate(() => window.asked.cameras.length)) === 2, 'it has asked for more than a camera and its main lens');
    await frame.click('#stop');
    check((await on()) === 0, `${await on()} cameras are on after Stop`);
    // stopped while the phone still asks whether the camera is allowed
    await frame.click('#camera');
    await frame.click('#stop');
    await pause(700);
    check((await on()) === 0, `${await on()} cameras are on after Stop at the question`);
    check(!/Starting/.test(await title()), `it says "${await title()}"`);
  },
});

await run('refused', {
  before: [withPhone(pictures)],
  async steps({ frame, says, detail, check, shot }) {
    const tries = [
      ['NotAllowedError', 'The camera was not allowed', /choose Allow/],
      ['NotFoundError', 'No camera was found', /Take a photo/],
      ['NotReadableError', 'The camera is busy', /Close other apps/],
    ];
    for (const [name, title, advice] of tries) {
      await frame.evaluate((error) => (window.refuse = error), name);
      await frame.click('#camera');
      await says(title);
      check(advice.test(await detail()), `it says "${await detail()}"`);
      check(await frame.isVisible('#photos-label'), 'photos cannot be chosen any more');
    }
    await frame.evaluate(() => {
      MediaDevices.prototype.getUserMedia = async () => {
        throw new DOMException('blocked', 'NotAllowedError');
      };
    });
    await frame.click('#camera');
    await says('The camera is blocked for this page');
    await shot('blocked');
    await frame.evaluate(() => Object.defineProperty(navigator, 'mediaDevices', { value: undefined }));
    await frame.click('#camera');
    await says('The camera did not start');
  },
});

await run('no-file', {
  before: [withPhone(pictures)],
  async steps({ frame, says, check, choose, receives }) {
    const isOn = () => frame.evaluate(() => window.asked.tracks.some(({ readyState }) => readyState === 'live'));
    await frame.evaluate(() => (window.scene.picture = 'noise'));
    await frame.click('#camera');
    await frame.waitForFunction(() => window.luxScanner.report().photos.added === 1);
    await frame.evaluate(() => (window.scene.isMoving = false)); // so that the second photo waits
    await says('Once more, hold still');
    check(await isOn(), 'it does not go on by itself');
    await frame.evaluate(() => (window.scene.isMoving = true));
    await says('There is no file in that picture');
    check(!(await isOn()) && !(await frame.isVisible('#signal')), 'it has not started over');
    await choose(pngFile('noise', photo(5, { scale: 2 })));
    await says('There is no file in that picture');
    await frame.evaluate(() => (window.scene.picture = 'note'));
    await frame.click('#camera');
    await receives(NOTE, 'note ключ.txt');
  },
});

await run('app', {
  context: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148' },
  async steps({ frame, title, detail, check, shot, says, choose, receives }) {
    check(/photo/.test(await title()) && /Safari/.test(await detail()), `it says "${await title()}": "${await detail()}"`);
    check(await frame.evaluate(() => document.getElementById('photos-label').classList.contains('primary')), 'the photo is not what it offers first');
    await shot('start');
    await frame.click('#camera');
    await says('The camera is not available here');
    const { classIndex, payload } = packPayload({ content: NOTE, name: 'note ключ.txt', mime: 'text/plain' });
    await choose(pngFile('note', photo(classIndex, { payload, scale: 2, margin: 200 })));
    await receives(NOTE, 'note ключ.txt');
    await frame.click('#again');
    await frame.click('#again');
    await says('Scan the next picture');
    check(/choose a photo/.test(await detail()) && !/camera/.test(await detail()), `for the next picture it says "${await detail()}"`);
  },
});

/** Safari does this where the system has no canvas with these colours, as in the iOS Simulator. */
const withoutWideColours = [
  () => {
    const { getContext } = HTMLCanvasElement.prototype;
    HTMLCanvasElement.prototype.getContext = function (kind, settings) {
      if (settings && settings.colorSpace === 'display-p3') throw new TypeError('Type error');
      return getContext.call(this, kind, settings);
    };
  },
];

await run('plain-colours', {
  before: [withPhone(pictures, { turn: null }), withoutWideColours],
  async steps({ frame, check, choose, receives, report }) {
    await frame.click('#camera');
    await receives(NOTE, 'note ключ.txt');
    const { pixels } = await report();
    check(pixels.way === 'canvas', `the frames did not go through a canvas: ${JSON.stringify(pixels)}`);
    await frame.click('#again');
    await frame.click('#again');
    const { classIndex, payload } = packPayload({ content: NOTE, name: 'note ключ.txt', mime: 'text/plain' });
    await choose(pngFile('plain', photo(classIndex, { payload, scale: 2, margin: 200 })));
    await receives(NOTE, 'note ключ.txt');
  },
});

for (const [name, script, title] of [
  ['lockdown', () => delete window.WebAssembly, 'Lockdown Mode blocks this page'],
  ['old', () => (WebAssembly.validate = () => false), 'This browser is too old'],
  ['dead', () => (window.Worker = class extends Worker { constructor() { super(URL.createObjectURL(new Blob(['throw new Error("no")']))); } }), 'The reader has stopped'],
]) {
  await run(name, {
    before: [[script]],
    async steps({ frame, says, check, shot }) {
      await says(title);
      check(!(await frame.isVisible('#start')), 'it offers what cannot work');
      await shot('start');
    },
  });
}

await run('silent', {
  before: [withPhone(pictures), [() => (window.Worker = class extends Worker { postMessage(message, ...rest) { if (message.type !== 'add') super.postMessage(message, ...rest); } })]],
  hasClock: true,
  async steps({ page, frame, says, loaded, check }) {
    await loaded();
    await frame.click('#camera');
    await page.clock.runFor(3000);
    await says(SEARCHING);
    await page.clock.runFor(55000);
    check(await frame.isVisible('#stop'), 'it has given up too early');
    await page.clock.runFor(8000);
    await says('The reader has stopped');
    check((await frame.evaluate(() => window.asked.tracks.filter(({ readyState }) => readyState === 'live').length)) === 0, 'the camera is still on');
  },
});

finished();
