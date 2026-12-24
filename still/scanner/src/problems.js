// What the page says when something does not work, in words that say what to do.

import { EASY, NIGHT, distance, isNightLight } from './advice.js';

/** iOS 18 and 26 have them behind one more button than iOS 17 and 27. */
const WEBSITE_SETTINGS = 'In Safari, tap the button beside the address, then the three dots if you see them, and under Website Settings';

/** This works wherever the page is open. */
const USE_PHOTO = 'Or take a photo with the Camera app and choose it here.';

/**
 * Why the camera did not start.
 * @param {Error} error
 * @param {object} where
 * @param {boolean} where.inApp    the page is open inside another app, not in a browser
 * @param {boolean} where.inFrame  the page is part of another page, which has a say in this
 * @param {boolean} where.atOnce   the answer came so fast that nobody can have been asked
 */
export function cameraProblem(error, { inApp, inFrame, atOnce }) {
  const name = (error && error.name) || '';
  if (inApp) return { title: 'The camera is not available here', detail: `This page is open inside another app. Open it in Safari. ${USE_PHOTO}` };
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    if (inFrame) {
      return {
        title: 'The camera was not allowed',
        detail: `If you have just allowed it, start the camera again. If you said no to Claude's question, allow it in the Permissions menu of this artifact. The Claude app has no camera for pages: open this one in Safari. ${USE_PHOTO}`,
      };
    }
    if (atOnce) return { title: 'The camera is blocked for this page', detail: `${WEBSITE_SETTINGS} set Camera to Ask. Then start it again.` };
    return { title: 'The camera was not allowed', detail: `Start the camera again and choose Allow. ${USE_PHOTO}` };
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return { title: 'No camera was found', detail: 'Take a photo with another device and choose it here.' };
  if (name === 'NotReadableError' || name === 'AbortError') return { title: 'The camera is busy', detail: 'Close other apps or pages that use it, then start it again.' };
  return { title: 'The camera did not start', detail: `Open this page over https in Safari. ${USE_PHOTO}` };
}

/**
 * Why no picture can be read on this page at all.
 * @param {{hasWebAssembly: boolean, hasVectors: boolean}} browser  hasVectors: it has the fast arithmetic that the reader needs
 */
export function readerProblem({ hasWebAssembly, hasVectors }) {
  if (!hasWebAssembly) return { title: 'Lockdown Mode blocks this page', detail: `${WEBSITE_SETTINGS} turn Lockdown Mode off. Then reload the page.` };
  if (!hasVectors) return { title: 'This browser is too old', detail: 'The scanner needs iOS 16.4 or newer. Update the iPhone in Settings, under General, Software Update.' };
  return { title: 'The reader has stopped', detail: 'Close other apps and pages, then reload this page. If that does not help, restart the iPhone.' };
}

/** What a photo that cannot be opened is called by PhotoReader, and what to do then. */
export function fileProblem(code) {
  if (code === 'broken') return { title: 'That photo did not arrive', detail: 'Choose it again. If it is still in iCloud, open it in the Photos app first.' };
  return { title: 'That photo cannot be opened', detail: 'Choose a photo or a screenshot from the library.' };
}

/** Why what came out of the picture is not a file, by the code of the EnvelopeError. */
export function contentProblem(code) {
  if (code === 'version') return { title: 'This page is too old for that picture', detail: 'The sender uses a newer format. Open the scanner page that came with it.' };
  // Seldom it is the photo and not the picture: two pictures of the largest size can differ in a dozen colour values only, and from a poor
  // photo the reader can take one for the other. The check tells. So first once more, and only then a new picture.
  return {
    title: 'What came out is not a file',
    detail: 'The picture was read, but what came out did not pass the check. Try once more. If it ends the same way, make the picture again with the Lux sender.',
  };
}

/** Pixels of the photo for each pixel of the picture: with fewer, the person has to come closer. */
const WANTED = 4;
/** When so many photos are not enough, there may be an easier way than still more of them. */
const MANY = 5;
/** The Camera app changes to a softer lens at about 15 cm, and the main lens of some iPhones needs 20. */
const NEAREST = distance(0.2);

/**
 * Why the photos did not bring the file.
 * @param {{state: string, scale: number, kind: string, light?: object, classIndex?: number} | null} last  what became of the last photo in
 *        which there was a picture, see Reading.add(), and what kind of file it was; null when there was no picture in any
 * @param {object} how
 * @param {string} how.kind        what kind of file the last one was that could be opened. A screenshot is a PNG
 * @param {number} how.photos      how many were chosen
 * @param {number} how.count       how many have been added up so far
 * @param {boolean} how.hasCamera  this page can use the camera
 */
export function photoProblem(last, { kind, photos, count, hasCamera }) {
  const kept = count ? ' What has been read so far is kept.' : '';
  if (!last) {
    const isScreenshot = kind === 'PNG';
    const [it, them] = isScreenshot ? ['that screenshot', 'these screenshots'] : ['that photo', 'these photos'];
    const advice = isScreenshot
      ? 'All of the picture must be in it, with its four corners. Scroll until you see the whole picture, and take the screenshot again.'
      : 'Go closer, so that the picture fills most of the photo. All four corners must be in it, sharp and without reflections. In the Camera app, tap 2× first.';
    return { title: `No picture was found in ${photos === 1 ? it : them}`, detail: `${advice}${kept}` };
  }
  if (last.kind === 'PNG') {
    return {
      title: last.scale < 1 ? 'The picture is too small in the screenshot' : 'The screenshot is not sharp enough',
      detail: `Show the picture with the Lux sender, with the zoom of that page at 100 %, and take the screenshot again.${kept}`,
    };
  }
  if (last.scale < WANTED) {
    return { title: 'The picture is too small in the photo', detail: `Go closer, so that it fills most of the photo, but not closer than ${NEAREST}. In the Camera app, tap 2× first.${kept}` };
  }
  if (last.light && isNightLight(last.light)) return { title: NIGHT.title, detail: `${NIGHT.detail} Then take the photo again.${kept}` };
  if (last.state !== 'added') return { title: 'The photo is not sharp enough', detail: `Hold the phone still, not closer than ${NEAREST}, and take it again.${kept}` };
  return {
    title: count === 1 ? 'One photo is not enough' : 'These photos are not enough yet',
    detail: count < MANY || last.classIndex >= EASY
      ? `Take another one: as close as it stays sharp, with the other screen at full brightness and without reflections.${hasCamera ? ' Or go on with the camera.' : ''}${kept}`
      : `Take more of them, ${hasCamera ? 'go on with the camera, ' : ''}or show less on the other screen: a file of up to 32 KB is much easier to read.${kept}`,
  };
}
