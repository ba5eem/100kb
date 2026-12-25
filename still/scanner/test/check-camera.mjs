// The scanner page in Chromium with photos as a real camera takes them. still/sim/shoot.py films a picture that holds 100 KiB:
//
//   - the film is what Chromium's camera shows. The page finds the picture, adds up its photos and hands back the same file, which is
//     saved unchanged. The photos that "Save test pictures" saves can be read by still/sim/read-shots.mjs;
//   - the same shots as JPEG files of 12 megapixels, chosen from the library. The first one alone is not enough, and is kept.
//
//   node still/scanner/test/check-camera.mjs [--only NAME[,NAME…]] [--shot DIR] [--work DIR]
//
// Needs the built page, and Python with still/sim/requirements.txt (AGQR_PYTHON, default python3). With --work DIR the film stays there,
// and is used again the next time.

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SIDE, drawPicture } from '../../js/lux.js';
import { packPayload } from '../../js/payload.js';
import { testBytes } from '../../test/pictures.mjs';
import { finished, pngFile, run, unzipped, work } from './browser.mjs';

const FULL = Buffer.from(testBytes(102400, 77));
const NAME = 'sample-100KiB.bin';
const sim = (name) => fileURLToPath(new URL(`../../sim/${name}`, import.meta.url));

const { classIndex, payload } = packPayload({ content: FULL, name: NAME });
const picture = pngFile('picture', { data: drawPicture(classIndex, payload), width: SIDE, height: SIDE });
writeFileSync(join(work, 'payload'), payload);

const film = join(work, 'film');
if (!existsSync(join(film, 'shots.json'))) {
  const options = ['--preset', 'quad', '--shots', '3', '--frame', '4032x3024', '--jpeg', '92', '--y4m'];
  const { status, stderr } = spawnSync(process.env.AGQR_PYTHON || 'python3', [sim('shoot.py'), picture, film, ...options], {
    encoding: 'utf8',
    env: { ...process.env, OPENBLAS_NUM_THREADS: '1' },
  });
  if (status !== 0) throw new Error(`shoot.py failed: ${stderr}`);
}

await run('film', {
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${join(film, 'shots.y4m')}`],
  async steps({ frame, check, receives, report, saved, shot }) {
    await frame.click('#camera');
    await frame.waitForFunction(() => document.getElementById('found').classList.contains('in-view'), null, { timeout: 10000 });
    await shot('reading');
    const got = await receives(FULL, NAME, 30);
    if (!got) return '';
    await shot('result');
    const { pixels, last, ms, count } = await report();
    check(pixels.way === 'planes', `it reads the pixels as ${JSON.stringify(pixels)}`);
    check(last.scale > 4, `${last.scale} camera pixels for each pixel of the picture`);
    const file = await saved('#save');
    check(file.name === NAME && file.bytes.equals(FULL), 'the saved file is not the one that was sent');

    await frame.evaluate(() => (document.getElementById('details').open = true));
    const folder = unzipped('saved', (await saved('#shots .save-shots')).bytes);
    const { status, stdout, stderr } = spawnSync(process.execPath, [sim('read-shots.mjs'), folder, join(work, 'payload')], { encoding: 'utf8' });
    check(status === 0, `read-shots.mjs cannot read what was saved: ${stdout}${stderr}`);
    await shot('details');
    return `${count} photos, ${got.took.toFixed(1)} s, adding ${Math.round(ms.add)} ms, trying ${Math.round(ms.solve)} ms`;
  },
});

await run('photos', {
  async steps({ frame, choose, check, receives, settled, title, detail, report, shot }) {
    const [first, ...others] = [1, 2, 3].map((n) => join(film, `shot-${n}.jpg`));
    await choose(first);
    await settled();
    const isEnough = await frame.isVisible('#result'); // for a better reader than today's
    const { progress, photo, solveMs } = await report();
    if (!isEnough) {
      check((await title()) === 'One photo is not enough' && /kept/.test(await detail()), `after one photo it says "${await title()}": "${await detail()}"`);
      // the last photo is only added, and the try with all patience follows: a try before it would be the same work twice
      check(solveMs.length === 1, `the only photo was tried for ${solveMs.length} times`);
      // a little more than is needed can have got through, and still not the content: the error correction takes some percent more
      check(progress.count === 1 && progress.signal > 0.5 && progress.signal < 1.15, `it has ${JSON.stringify(progress)}`);
      await shot('one');
      await choose(...others);
    }
    const file = await receives(FULL, NAME, 30);
    return file ? `${file.photos} photos of ${photo.size.width} × ${photo.size.height}, the first one gave ${isEnough ? 'all' : `${Math.round(100 * progress.signal)} %`}` : '';
  },
});

finished();
