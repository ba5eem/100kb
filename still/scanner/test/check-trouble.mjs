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
const BEHIND = 'Still reading the photos from before';
const STOPPED = 'The reader has stopped';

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
  async steps({ frame, says, detail, check, choose, receives }) {
    const isOn = () => frame.evaluate(() => window.asked.tracks.some(({ readyState }) => readyState === 'live'));
    await frame.evaluate(() => (window.scene.picture = 'noise'));
    await frame.click('#camera');
    await frame.waitForFunction(() => window.luxScanner.report().photos.added === 1);
    await frame.evaluate(() => (window.scene.isMoving = false)); // so that the second photo waits
    await says('Once more, hold still');
    check(await isOn(), 'it does not go on by itself');
    await frame.evaluate(() => (window.scene.isMoving = true));
    await says('What came out is not a file');
    check(/Try once more\./.test(await detail()), `after the camera it says "${await detail()}"`);
    check(!(await isOn()) && !(await frame.isVisible('#signal')), 'it has not started over');
    // the same photo again would end the same way, so here another one is asked for
    await choose(pngFile('noise', photo(5, { scale: 2 })));
    await says('What came out is not a file');
    check(/Take another photo or screenshot of the picture and choose that one\./.test(await detail()), `after a chosen photo it says "${await detail()}"`);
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

// A try for the content cannot be broken off. Here the reader never hears of a photo, as in 'silent', so one of a first scan stays
// unanswered: when the camera is started again, the reader counts as busy with a photo from before. The check speaks in its place.
const deafReader = [
  () => {
    window.sent = []; // the numbers of what the page has sent: camera frames, chosen photos, views of a large one, and the tries with all patience
    window.Worker = class extends Worker {
      constructor(...rest) {
        super(...rest);
        window.reader = this;
      }
      postMessage(message, ...rest) {
        if (message.id) window.sent.push(message.id);
        else super.postMessage(message, ...rest);
      }
    };
    const say = (data) => window.reader.dispatchEvent(new MessageEvent('message', { data }));
    /** The reader says that it is still at work on the photo with that number. */
    window.signOfLife = (id) => say({ type: 'working', id, isSolving: true, turn: 1, count: 1, signal: 0.5, sinceRise: 0 });
    /** The reader's try with the photo with that number has ended without the content. */
    window.inVain = (id) => say({ type: 'solved', id, isDone: false, ms: 9000, bits: 0.5, need: 1, most: 3, count: 1, signal: 0.5, sinceRise: 1 });
    /** It has ended with something that did not pass the check, and the reader has started over. */
    window.noFile = (id, failure = 'checksum') => say({ type: 'solved', id, isDone: false, ms: 900, bits: 1.1, need: 1, most: 3, count: 0, signal: 0, sinceRise: 0, failure });
    /** The reader has found the picture in the photo with that number and has added it. `more`: what is not as in a good photo. */
    window.added = (id, more = {}) =>
      say({
        type: 'added', id, isSolving: false, state: 'added', ms: 100, kept: null, count: 1, signal: 0, sinceRise: 0, classIndex: 0,
        marks: [{ x: 100, y: 100 }, { x: 900, y: 100 }, { x: 900, y: 900 }, { x: 100, y: 900 }],
        scale: 4.6, match: 0.9, light: { red: 0.25, green: 0.25, blue: 0.25 }, sharpness: { red: 0.9, green: 0.9, blue: 0.9 }, ...more,
      });
    /** It has ended with a file. */
    window.fileOut = (id) =>
      say({
        type: 'solved', id, isDone: true, ms: 900, bits: 1.1, need: 1, most: 3, count: 1, signal: 1, sinceRise: 0,
        file: { name: 'a.txt', type: 'text/plain', bytes: new TextEncoder().encode('abc').buffer, sha256: '00'.repeat(32), compressed: false, text: { preview: 'abc', partial: false } },
      });
    /** There is no picture in the view with that number. */
    window.foundNothing = (id) => say({ type: 'found', id, marks: null });
    /** The reader has failed at the photo with that number: when it searched it ('found'), when it added it ('added'), or in its try ('solved'). */
    window.failed = (id, type) => say({ type, id, isSolving: false, state: 'nothing', isDone: false, kept: null, ms: 5, error: 'RuntimeError: unreachable' });
    /** The reader's report for the details has arrived: it says nothing about any photo. */
    window.measured = () => say({ type: 'measured', report: null });
    /** What the page says now. Asked for together with what the reader says, so that no time passes in between. */
    window.said = () => {
      const [title, detail] = ['title', 'detail'].map((id) => document.getElementById(id).textContent);
      return { title, detail, isWorking: !document.getElementById('stop').hidden };
    };
  },
];

await run('behind', {
  before: [withPhone(pictures), deafReader],
  hasClock: true,
  async steps({ page, frame, says, loaded, check, title }) {
    await loaded();
    await frame.click('#camera');
    await page.clock.runFor(3000);
    await says(SEARCHING);
    await frame.waitForFunction(() => window.sent.length === 1, null, { timeout: 10000 });
    await frame.click('#stop');
    await frame.click('#camera');
    await page.clock.runFor(3000);
    await says(BEHIND);
    await frame.waitForFunction(() => window.sent.length === 2, null, { timeout: 10000 }); // the frame of this scan waits for its turn
    // the reader says that it is at work, on the photo from before: it is not given up while it does
    await page.clock.runFor(50000);
    await frame.evaluate(() => window.signOfLife(window.sent[0]));
    await page.clock.runFor(50000);
    check((await title()) === BEHIND && (await frame.isVisible('#stop')), `a reader that had said 50 s before that it is at work was given up: "${await title()}"`);
    // The end of that try ends the wait for it, and what is said from then on is about this scan. "again": the reader holds a photo of
    // the picture, as it has said.
    await frame.evaluate(() => window.inVain(window.sent[0]));
    if (!(await says('Point the camera at the picture again'))) return;
    // The frame of this scan is still unanswered. The person has its picture forgotten and starts again: the reader is as busy with a photo
    // of a picture from before as with any other, and its signs of life count just the same.
    await frame.click('#stop');
    await says('Stopped');
    await frame.click('#forget');
    await says('Scan the picture');
    await frame.click('#camera');
    await page.clock.runFor(3000);
    await says(BEHIND);
    await frame.waitForFunction(() => window.sent.length === 3, null, { timeout: 10000 });
    await page.clock.runFor(50000);
    await frame.evaluate(() => window.signOfLife(window.sent[1]));
    await page.clock.runFor(50000);
    check((await title()) === BEHIND && (await frame.isVisible('#stop')), `a reader at work on a photo of the picture before was given up: "${await title()}"`);
    // and a reader that says nothing any more is given up
    await page.clock.runFor(15000);
    await says(STOPPED);
  },
});

// The reader gets to the frame of the scan before only when the camera has been started again, with nothing in front of it. The picture
// was in that frame, far too small: that tells how far the reading is, and nothing about what the camera sees now.
await run('late', {
  before: [withPhone(pictures), deafReader],
  hasClock: true,
  async steps({ page, frame, says, loaded, check }) {
    await loaded();
    await frame.evaluate(() => (window.scene.size = 1.3));
    await frame.click('#camera');
    await page.clock.runFor(3000);
    await frame.waitForFunction(() => window.sent.length === 1, null, { timeout: 10000 });
    await frame.click('#stop');
    await frame.evaluate(() => (window.scene.picture = ''));
    await frame.click('#camera');
    await page.clock.runFor(3000);
    await says(BEHIND);
    await frame.waitForFunction(() => window.sent.length === 2, null, { timeout: 10000 });
    // what the page says is read together with the answer, so that no time passes in between
    const { said, last } = await frame.evaluate(() => {
      window.added(window.sent[0], { scale: 2.6 });
      return { said: document.getElementById('title').textContent, last: window.luxScanner.report().last };
    });
    check(said === 'Point the camera at the picture again', `after the answer to a frame from before the camera was started again it says "${said}"`);
    check(last === null, `that frame is taken for what is in view now: ${JSON.stringify(last)}`);
  },
});

// When the reader has been given up, only loading the page anew helps, and the page says so. Here a photo had been added before, so
// the signal is on the page: nothing beside it may lead away to words that offer no way on. Neither may a photo that is chosen now: the
// library can have been open all the time.
await run('stopped', {
  before: [withPhone(pictures), deafReader],
  hasClock: true,
  async steps({ page, frame, says, loaded, check, choose, title }) {
    await loaded();
    await frame.click('#camera');
    await page.clock.runFor(3000);
    await frame.waitForFunction(() => window.sent.length === 1, null, { timeout: 10000 });
    await frame.evaluate(() => window.added(window.sent[0]));
    check(await frame.isVisible('#signal'), 'the page does not show that a photo was added');
    await frame.waitForFunction(() => window.sent.length === 2, null, { timeout: 10000 }); // this one is never answered
    await page.clock.runFor(65000);
    if (!(await says(STOPPED))) return;
    if (await frame.isVisible('#forget')) {
      await frame.click('#forget');
      check(false, `"Start over" is offered, and leads to "${await title()}" with ${(await frame.isVisible('#start')) ? 'a' : 'no'} button to go on`);
    }
    await choose(pngFile('too-late', photo(5, { scale: 2 })));
    await page.clock.runFor(1000);
    check((await title()) === STOPPED, `a photo that was chosen afterwards leads to "${await title()}"`);
  },
});

// A reader that fails again and again has no use: after three photos in a row at which it fails, and after three tries for the content
// in a row that end in an error. Before each try a photo is added without an error, so the tries are counted by themselves. Here all goes
// well once after two failures: the count begins anew, and the reader is given up at the sixth frame.
for (const [name, failsAt] of [['failing-photos', 'added'], ['failing-tries', 'solved']]) {
  await run(name, {
    before: [withPhone(pictures), deafReader],
    async steps({ frame, loaded, check, title }) {
      await loaded();
      await frame.click('#camera');
      let givenUpAt = 0;
      for (let n = 1; n <= 10 && !givenUpAt; n++) {
        const isSent = await frame.waitForFunction((count) => window.sent.length === count, n, { timeout: 10000 }).then(() => true, () => false);
        if (!check(isSent, `frame ${n} was not sent, the page says "${await title()}"`)) return;
        const said = await frame.evaluate(
          ([type, isWell]) => {
            const id = window.sent.at(-1);
            if (isWell || type === 'solved') window.added(id, { isSolving: type === 'solved' });
            if (!isWell) window.failed(id, type);
            else if (type === 'solved') window.inVain(id);
            return document.getElementById('title').textContent;
          },
          [failsAt, n === 3],
        );
        if (said === STOPPED) givenUpAt = n;
      }
      const instead = givenUpAt ? `the reader was given up at frame ${givenUpAt}, and not at the sixth` : 'a reader that failed 7 times in a row was not given up';
      check(givenUpAt === 6, `${instead}, the page says "${await title()}"`);
      await pause(500);
      const sent = await frame.evaluate(() => window.sent.length);
      check(sent === 6, `${sent} frames were sent to a reader that was to be given up at the sixth`);
    },
  });
}

// The reader fails at a photo that was chosen: when it adds it, in a try for the content, or when it looks for the picture in a large one. It
// has forgotten everything then. That says nothing about the photo, and so the page says nothing about it either.
await run('broken-off', {
  before: [withPhone(pictures), deafReader],
  async steps({ frame, loaded, check, choose, settled, title, detail }) {
    await loaded();
    let count = 0;
    /** Waits until the page has sent the next photo, or asked the next question, and lets the reader answer it. */
    const answers = async (speak) => {
      count++;
      await frame.waitForFunction((wanted) => window.sent.length === wanted, count, { timeout: 15000 });
      await frame.evaluate(speak);
    };
    const saysSo = async (when, words) => {
      await settled();
      check((await title()) === 'The reading broke off' && words.test(await detail()), `after the reader has failed ${when} the page says "${await title()}": "${await detail()}"`);
    };
    const chosen = pngFile('chosen', photo(5, { scale: 2 }));

    await choose(chosen);
    await answers(() => window.failed(window.sent.at(-1), 'added'));
    await saysSo('at a photo', /^The reader failed, not the photo\./);

    await choose(chosen);
    await answers(() => window.added(window.sent.at(-1), { scale: 2 }));
    await answers(() => window.failed(window.sent.at(-1), 'solved'));
    await saysSo('in the try with all patience', /^The reader failed, not the photo\./);

    await choose(chosen, chosen);
    await answers(() => {
      window.added(window.sent.at(-1), { isSolving: true });
      window.failed(window.sent.at(-1), 'solved');
    });
    await answers(() => window.added(window.sent.at(-1), { state: 'nothing', marks: null, count: 0 }));
    await answers(() => window.inVain(window.sent.at(-1)));
    await saysSo('in the try after the first of two photos', /^The reader failed, not the photos\./);

    await choose(pngFile('large', photo(5, { scale: 2, margin: 700 })));
    await answers(() => window.failed(window.sent.at(-1), 'found'));
    while (await frame.isVisible('#stop')) await answers(() => window.foundNothing(window.sent.at(-1)));
    check(count > 8, `the large photo was searched in ${count - 6} views`);
    await saysSo('at the first view of a large photo', /^The reader failed, not the photo\./);
  },
});

// A chosen photo that the reader never answers. The wait for its answer goes on while the reader gives signs of life, and what else
// the reader says does not end it: neither the end of a try with a camera frame from before the Stop, nor its report for the details.
await run('owed', {
  before: [withPhone(pictures), deafReader],
  hasClock: true,
  async steps({ page, frame, says, loaded, check, choose, title }) {
    await loaded();
    await frame.click('#camera');
    await page.clock.runFor(3000);
    await frame.waitForFunction(() => window.sent.length === 1, null, { timeout: 10000 });
    await frame.click('#stop');
    await choose(pngFile('owed', photo(5, { scale: 2 })));
    await frame.waitForFunction(() => window.sent.length === 2, null, { timeout: 15000 }); // the photo is with the reader now
    await page.clock.runFor(50000);
    await frame.evaluate(() => window.signOfLife(window.sent[0]));
    await page.clock.runFor(50000);
    check((await title()) === BEHIND && (await frame.isVisible('#stop')), `a reader that had said 50 s before that it is at work was given up: "${await title()}"`);
    await frame.evaluate(() => window.inVain(window.sent[0]));
    await page.clock.runFor(65000);
    await says(STOPPED);
  },
});

await run('owed-report', {
  before: [withPhone(pictures), deafReader],
  hasClock: true,
  async steps({ page, frame, says, loaded, choose }) {
    await loaded();
    await choose(pngFile('owed', photo(5, { scale: 2 })));
    await frame.waitForFunction(() => window.sent.length === 1, null, { timeout: 15000 });
    await page.clock.runFor(30000);
    await frame.evaluate(() => window.measured());
    await page.clock.runFor(45000);
    await says(STOPPED);
  },
});

// Here it says that it has added the photo and tries for the content, and nothing more: the end of that try is owed as well.
await run('owed-content', {
  before: [withPhone(pictures), deafReader],
  hasClock: true,
  async steps({ page, frame, says, loaded, check, choose, title }) {
    await loaded();
    await choose(pngFile('owed', photo(5, { scale: 2 })));
    await frame.waitForFunction(() => window.sent.length === 1, null, { timeout: 15000 });
    await page.clock.runFor(30000);
    await frame.evaluate(() => window.added(window.sent[0], { isSolving: true }));
    await page.clock.runFor(45000);
    check((await title()) === 'Reading the photo' && (await frame.isVisible('#stop')), `45 s after the photo was added the page says "${await title()}"`);
    await page.clock.runFor(20000);
    await says(STOPPED);
  },
});

// A photo is chosen while the reader is still trying with a camera frame from before the Stop. It finishes that first, and the page says
// so. Neither how long that takes nor what comes of it is said of the photo, which is read after it all the same.
await run('from-before', {
  before: [withPhone(pictures), deafReader],
  hasClock: true,
  async steps({ page, frame, loaded, check, choose }) {
    const scanned = async (count) => {
      await frame.click('#camera');
      await page.clock.runFor(3000);
      await frame.waitForFunction((wanted) => window.sent.length === wanted, count, { timeout: 10000 });
      await frame.evaluate(() => window.added(window.sent.at(-1), { isSolving: true }));
      await frame.click('#stop');
    };
    await loaded();
    await scanned(1);
    await choose(pngFile('chosen', photo(5, { scale: 2 })));
    await frame.waitForFunction(() => window.sent.length === 2, null, { timeout: 15000 });
    await frame.evaluate(() => window.signOfLife(window.sent[0]));
    await page.clock.runFor(5000);
    const busy = await frame.evaluate(() => {
      window.signOfLife(window.sent[0]);
      return window.said();
    });
    check(busy.title === BEHIND && busy.isWorking, `while the reader is busy with the frame from before the page says "${busy.title}": "${busy.detail}"`);
    const next = await frame.evaluate(() => {
      window.noFile(window.sent[0]);
      return window.said();
    });
    check(next.title === 'Reading the photo' && next.isWorking, `when nothing has come of that frame the page says of the photo "${next.title}": "${next.detail}"`);
    const own = await frame.evaluate(() => {
      window.added(window.sent[1], { isSolving: true });
      window.noFile(window.sent[1]);
      return window.said();
    });
    check(own.title === 'What came out is not a file' && /Take another photo or screenshot/.test(own.detail), `after the photo itself it says "${own.title}": "${own.detail}"`);
    // When no photo was chosen, it is the camera that can try once more. That is said also when it was started and stopped again since.
    await scanned(3);
    await frame.click('#camera');
    await frame.click('#stop');
    const idle = await frame.evaluate(() => {
      window.noFile(window.sent[2]);
      return window.said();
    });
    check(idle.title === 'What came out is not a file' && /Try once more\./.test(idle.detail), `when nothing has come of a frame after the Stop it says "${idle.title}": "${idle.detail}"`);
    // And when the camera has been started again, it goes on. This is the second failure of one kind already, but of the picture from before:
    // the one that is in view now may be another, and has its turn next.
    await scanned(4);
    const opening = await frame.evaluate(() => {
      document.getElementById('camera').click();
      window.noFile(window.sent[3]);
      return window.said();
    });
    check(opening.title === 'Starting the camera' && opening.isWorking, `when nothing has come of it while the camera starts it says "${opening.title}": "${opening.detail}"`);
    await page.clock.runFor(3000);
    await frame.waitForFunction(() => window.sent.length === 5, null, { timeout: 10000 });
    await frame.evaluate(() => window.added(window.sent[4], { isSolving: true }));
    await frame.click('#stop');
    await frame.click('#camera');
    await page.clock.runFor(3000);
    await frame.waitForFunction(() => window.sent.length === 6, null, { timeout: 10000 });
    const scanning = await frame.evaluate(() => {
      window.noFile(window.sent[4]);
      return window.said();
    });
    check(scanning.title === 'Once more, hold still' && scanning.isWorking, `when nothing has come of it while the camera runs it says "${scanning.title}": "${scanning.detail}"`);
    await frame.evaluate(() => {
      window.added(window.sent[5], { isSolving: true });
      window.fileOut(window.sent[5]);
    });
    check(await frame.isVisible('#result'), 'what is in view now does not come through any more');
  },
});

// While somebody looks for a photo in the library, the try from before the Stop brings the file. What is chosen there does not take it away.
await run('library', {
  before: [withPhone(pictures), deafReader],
  async steps({ frame, loaded, check, choose, title }) {
    await loaded();
    await frame.click('#camera');
    await frame.waitForFunction(() => window.sent.length === 1, null, { timeout: 10000 });
    await frame.evaluate(() => window.added(window.sent[0], { isSolving: true }));
    await frame.click('#stop');
    await frame.evaluate(() => window.fileOut(window.sent[0]));
    check(await frame.isVisible('#result'), `the file is not on the page, which says "${await title()}"`);
    await choose(pngFile('chosen', photo(5, { scale: 2 })));
    await pause(500);
    check((await frame.isVisible('#result')) && (await frame.textContent('#r-name')) === 'a.txt', `the photo has taken the file away, and the page says "${await title()}"`);
  },
});

finished();
