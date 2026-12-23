// What the page tells the person while it reads: one thing at a time, and always something to do. Plain values, app.js puts them on
// the page.

/** All that decides which advice is given. Chosen with simulated photos; to be tuned when there are real ones. */
export const LIMITS = {
  /** Seconds without the picture before the page lists what may be wrong. */
  tipsAfter: 3.5,
  /** Seconds without the picture before one that was in view counts as lost. */
  lostAfter: 1.5,
  /** Camera pixels for each pixel of the picture. Below the first the person should come closer, until it is the second. */
  small: 4,
  smallNoMore: 4.4,
  /** Coming closer still helps below this, when nothing else does. */
  large: 6,
  /** Share of the fine contrast that has arrived, in the best of the three colours. Below the first the photo is blurred. */
  blurred: 0.3,
  blurredNoMore: 0.36,
  /** Moving back may help below this, when nothing else does. */
  sharp: 0.6,
  /** So many photos in a row in which the picture was found, but which could not be used, are blurred too. */
  refused: 2,
  /** The other screen is in night mode when there is less blue light than this share of the red. A warm screen has about 0.75. */
  blueLight: 0.6,
  blueLightNoMore: 0.66,
  /** Or when less than this share of the blue contrast arrives, compared with the weaker one of red and green. */
  blueContrast: 0.45,
  blueContrastNoMore: 0.55,
  /** Photos added without a rise of the signal, or refused in a row. */
  stuckAfter: 10,
  /** Every advice stays for at least so many seconds, so that it can be read. */
  holds: 1.5,
  /**
   * Trying for the content takes seconds, and until then nothing new is seen. The first photos are often taken while the phone still
   * comes closer. So it is tried only when a photo has this scale (for the fullest picture; others need less) and this sharpness,
   * or when there are so many photos.
   */
  tryScale: 3,
  trySharpness: 0.3,
  tryAnyway: 8,
};

const CM_PER_INCH = 2.54;

/** How close the phone may come: "15 cm (6 inches)". Lenses differ, and without a number from this one it is a range. */
export function distance(nearest) {
  if (!nearest) return '15 to 20 cm (6 to 8 inches)';
  const cm = Math.ceil(nearest * 100 - 0.001);
  return `${cm} cm (${Math.round(cm / CM_PER_INCH)} inches)`;
}

const LATER = 'What has been read so far is kept.';

/**
 * @typedef {object} View
 * @property {boolean} isPaused      the system has taken the camera away for the moment
 * @property {boolean} isStarting    there has been no picture from the camera yet
 * @property {boolean} hasFailed     what came out a moment ago did not pass the check
 * @property {number} missingFor     seconds since the last photo with the picture, or since the search began. 0: it is in the last one
 * @property {number} scale          camera pixels for each pixel of the picture, in the last photo with the picture; 0: there was none
 * @property {{red: number, green: number, blue: number} | null} sharpness  of the last photo added; null: not known
 * @property {{red: number, green: number, blue: number} | null} light  see lightOf() in light.js, of the last photo with the picture
 * @property {number} refused        photos in a row in which the picture was found, but which could not be used
 * @property {number} count          photos added
 * @property {number} sinceRise      photos added since the signal last rose
 * @property {number} nearest        how close the lens can focus, in metres; 0: not known
 * @property {number} zoom           what is chosen on the finder: 1 or 2; 0: there is no choice
 */

/** What a person can do about a signal that does not rise any more, the most helpful first. */
function remedy({ scale, sharpness, nearest }) {
  const best = sharpness && Math.max(sharpness.red, sharpness.green, sharpness.blue);
  if (best && best < LIMITS.sharp) return { title: 'Move back a little', detail: 'The signal has stopped rising. Go back until the picture looks sharp.' };
  if (scale < LIMITS.large) return { title: 'Move a little closer', detail: `The signal has stopped rising. Come closer, but stay at least ${distance(nearest)} away.` };
  return { title: 'Change the light', detail: 'The signal has stopped rising. Make the other screen brighter, and avoid reflections.' };
}

export class Advisor {
  #shown = null;
  #since = 0;
  #is = { small: false, blurred: false, blueLight: false, blueContrast: false };

  /**
   * @param {View} view
   * @param {number} now  in seconds
   * @returns {{kind: string, title: string, detail?: string, tips?: string[]}}
   */
  advise(view, now) {
    const next = this.#choose(view);
    const shown = this.#shown;
    // What the camera itself is doing is said at once. Everything else waits until the last advice has been read.
    const isUrgent = !shown || ['paused', 'starting'].includes(next.kind) || ['paused', 'starting'].includes(shown.kind);
    if (isUrgent || (next.kind !== shown.kind && now - this.#since >= LIMITS.holds)) {
      if (!shown || next.kind !== shown.kind) this.#since = now;
      this.#shown = next;
    } else if (next.kind === shown.kind && now - this.#since >= LIMITS.holds) {
      this.#shown = next; // the same advice, perhaps with other words
    }
    return this.#shown;
  }

  /** Whether something is below its limit. Near the limit every other photo would say something else, so it has to get clearly better. */
  #isBelow(name, value) {
    this.#is[name] = value < LIMITS[this.#is[name] ? `${name}NoMore` : name];
    return this.#is[name];
  }

  #choose(view) {
    const { isPaused, isStarting, hasFailed, missingFor, scale, sharpness, light, refused, count, sinceRise, nearest, zoom } = view;
    if (isPaused) {
      return {
        kind: 'paused',
        title: 'The camera is paused',
        detail: 'Something else is using it. If it does not come back, tap Stop and start it again.',
      };
    }
    if (isStarting) return { kind: 'starting', title: 'Starting the camera' };
    if (hasFailed) return { kind: 'failed', title: 'Once more, hold still', detail: 'What came out did not pass the check. Reading starts over by itself.' };

    if (!scale || missingFor > LIMITS.lostAfter) {
      if (count && missingFor <= LIMITS.tipsAfter) return { kind: 'lost', title: 'Point the camera at the picture again', detail: LATER };
      if (missingFor <= LIMITS.tipsAfter) {
        return { kind: 'searching', title: 'Point the camera at the picture', detail: `Fit all four corners into the square. Stay at least ${distance(nearest)} away.` };
      }
      return {
        kind: 'tips',
        title: 'No picture found yet',
        tips: [
          'Fit all four corners into the square.',
          `Stay at least ${distance(nearest)} away.`,
          'Turn the other screen to full brightness.',
          'Avoid reflections of lamps and windows.',
        ],
      };
    }

    if (this.#isBelow('small', scale)) {
      if (zoom === 1) return { kind: 'zoom', title: 'Tap 2×', detail: 'The picture is too small in the square.' };
      return { kind: 'closer', title: 'Move closer', detail: `Fill the square with the picture, but stay at least ${distance(nearest)} away.` };
    }
    if (light && light.red > 0.01 && this.#isBelow('blueLight', light.blue / light.red)) return NIGHT;
    if (refused >= LIMITS.stuckAfter) return refusal(count);
    if (sharpness) {
      const { red, green, blue } = sharpness;
      if (this.#isBelow('blurred', Math.max(red, green, blue))) return BLURRED;
      if (this.#isBelow('blueContrast', blue / Math.max(Math.min(red, green), 0.01))) return NIGHT;
    }
    if (refused >= LIMITS.refused) return BLURRED;
    if (sinceRise >= LIMITS.stuckAfter) return { kind: 'stuck', ...remedy(view) };
    return { kind: 'reading', title: 'Hold still', detail: 'The picture is being read. Every photo adds to the signal.' };
  }
}

/** @param {number} count  photos added before those that are refused now */
const refusal = (count) => ({
  kind: 'stuck',
  title: 'The picture cannot be read yet',
  tips: [
    ...(count ? ['If this is another picture, tap Stop, then Start over.'] : []),
    'Hold the phone still, straight over the picture.',
    'Move back until the picture looks sharp.',
    'Turn the other screen to full brightness.',
    'Avoid reflections of lamps and windows.',
  ],
});
const NIGHT = {
  kind: 'night',
  title: 'Turn off night mode',
  detail: 'Night Shift, Night Light or f.lux takes away the blue light of the other screen.',
};
const BLURRED = { kind: 'blurred', title: 'Hold still', detail: 'The picture is not sharp. If it stays like this, move back a little.' };
