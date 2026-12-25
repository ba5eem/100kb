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
  /** Coming closer still helps below this, as far as the lens stays sharp. */
  large: 6,
  largeNoMore: 6.2,
  /** Whoever has not come close enough after so many seconds cannot. */
  asCloseAsItGets: 6,
  /** Another distance helps more than holding still when the signal has not reached this share after so many photos. */
  slow: [
    { after: 3, share: 0.75 },
    { after: 8, share: 0.9 },
  ],
  /** And after so many photos it needs something else. */
  slowForLong: 20,
  /** In focus, one photo gives half of the signal and more. Less than this, and the lens may be dirty. */
  faint: 0.4,
  /** Below this, even the closest look at a small screen may be too far away for a full picture. */
  tiny: 5,
  tinyNoMore: 5.2,
  /**
   * Share of the fine contrast that has arrived, in the best of the three colours. Below the first the photo is blurred for certain. Above
   * it nobody can tell: a picture that is small loses its contrast too.
   */
  blurred: 0.3,
  blurredNoMore: 0.36,
  /** So many photos in a row in which the picture was found, but which could not be used, are blurred too. */
  refused: 2,
  /** The other screen is in night mode when there is less blue light than this share of the red. A warm screen has about 0.75. */
  blueLight: 0.6,
  blueLightNoMore: 0.66,
  /** Or when less than this share of the blue contrast arrives, compared with the weaker one of red and green. */
  blueContrast: 0.45,
  blueContrastNoMore: 0.55,
  /** Mean light of the picture in a photo, see light.js. Usual is 0.2 to 0.3. Above this, its lightest steps have run together. */
  bright: 0.45,
  brightNoMore: 0.42,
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

/** A try for the content cannot be broken off. One that was under way at the last stop is finished first, and nothing new is read until then. */
export const BEHIND = { title: 'Still reading the photos from before', detail: 'That takes up to a minute.' };

/** Whether the light of a picture, see lightOf() in light.js, says that the other screen is in night mode. */
export const isNightLight = ({ red, blue }) => red > 0.01 && blue / red < LIMITS.blueLight;

const LATER = 'What has been read so far is kept.';

/**
 * @typedef {object} View
 * @property {boolean} isPaused      the system has taken the camera away for the moment
 * @property {boolean} isStarting    there has been no picture from the camera yet
 * @property {boolean} isBehind      the reader is still at work on photos from before this scan, and gets to the new ones after them
 * @property {boolean} hasFailed     what came out a moment ago did not pass the check
 * @property {number} missingFor     seconds since the last photo with the picture, or since the search began. 0: it is in the last one
 * @property {number} scale          camera pixels for each pixel of the picture, in the last photo with the picture; 0: there was none
 * @property {{red: number, green: number, blue: number} | null} sharpness  of the last photo added; null: not known
 * @property {{red: number, green: number, blue: number} | null} light  see lightOf() in light.js, of the last photo with the picture
 * @property {number} refused        photos in a row in which the picture was found, but which could not be used
 * @property {number} count          photos added
 * @property {number} signal         the share of what the content takes that has got through, 0 … 1; 0: not known
 * @property {number} sinceRise      photos added since the signal last rose
 * @property {number | undefined} classIndex  of the picture that is being read: 0 is the fullest, and each one after it holds a sixth less
 * @property {number} nearest        how close the lens can focus, in metres; 0: not known
 * @property {number} zoom           what is chosen on the finder: 1 or 2; 0: there is no choice
 */

/** The eye finds the best place faster than any number that the page has: it lies where the lens is just sharp. */
const BEST_DISTANCE = 'Come closer until the picture looks blurred, then go back until it is sharp.';
const STEADY = 'Wipe the lens, and hold the phone still, straight over the picture.';
const BRIGHT_SCREEN = 'Turn the other screen to full brightness, and so that no lamp shows in it.';
const LESS_DATA = 'Or show less there: a file of up to 32 KB is much easier to read.';
/** The same when nobody knows yet how much the picture holds: that comes out with the first photo that is added. */
const LESS_DATA_IF = 'If the file there is larger than 32 KB, show less: that is much easier to read.';
/** Pictures of this class and those after it hold no more than that. */
export const EASY = 4;
const lessData = (classIndex) => (classIndex >= EASY ? [] : [LESS_DATA]);

/**
 * What a person can do about a signal that does not rise any more, or too slowly, the most helpful first.
 * @param {View} view
 * @param {{isLarge: boolean, isTiny: boolean, isTooBright: boolean}} looks  the picture in the photos, see LIMITS
 */
function remedies({ signal, classIndex }, { isLarge, isTiny, isTooBright }) {
  const tips = [];
  // The camera makes up for dark surroundings, however bright the screen is.
  if (isTooBright) tips.push('Too much light arrives. Switch on a lamp, or let the other screen fill the view.');
  if (!isLarge) tips.push(BEST_DISTANCE);
  if (signal < LIMITS.faint) tips.push(STEADY);
  if (!isTooBright) tips.push(BRIGHT_SCREEN);
  if (isTiny) tips.push('Use a larger screen for the picture, such as a tablet or a computer.');
  return [...tips, ...lessData(classIndex)];
}

/** The kinds of advice that say what the page itself is busy with. */
const NOW = ['paused', 'starting', 'behind'];

export class Advisor {
  #shown = null;
  #since = 0;
  #is = { small: false, large: false, tiny: false, blurred: false, blueLight: false, blueContrast: false, bright: false };

  /**
   * @param {View} view
   * @param {number} now  in seconds
   * @returns {{kind: string, title: string, detail?: string, tips?: string[]}}
   */
  advise(view, now) {
    const shown = this.#shown;
    const next = this.#choose(view, shown && shown.kind === 'closer' ? now - this.#since : 0);
    // What the camera and the reader themselves are doing is said at once. Everything else waits until the last advice has been read.
    const isUrgent = !shown || NOW.includes(next.kind) || NOW.includes(shown.kind);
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

  #isAbove(name, value) {
    this.#is[name] = value > LIMITS[this.#is[name] ? `${name}NoMore` : name];
    return this.#is[name];
  }

  /** @param {number} comingFor  for how many seconds the person has been asked to come closer */
  #choose(view, comingFor) {
    const { isPaused, isStarting, isBehind, hasFailed, missingFor, scale, sharpness, light, refused, count, signal, sinceRise, nearest, zoom } = view;
    if (isPaused) {
      return {
        kind: 'paused',
        title: 'The camera is paused',
        detail: 'Something else is using it. If it does not come back, tap Stop and start it again.',
      };
    }
    if (isStarting) return { kind: 'starting', title: 'Starting the camera' };
    if (isBehind) return { kind: 'behind', title: BEHIND.title, detail: `${BEHIND.detail} Keep the camera on the picture.` };
    if (hasFailed) return { kind: 'failed', title: 'Once more, hold still', detail: 'What came out did not pass the check. Reading starts over by itself.' };

    if (!scale || missingFor > LIMITS.lostAfter) {
      if (count && missingFor <= LIMITS.tipsAfter) return { kind: 'lost', title: 'Point the camera at the picture again', detail: LATER };
      if (missingFor <= LIMITS.tipsAfter) {
        return { kind: 'searching', title: 'Point the camera at the picture', detail: 'Begin 30 cm (12 inches) away, all four corners in the square. Then come closer slowly.' };
      }
      return {
        kind: 'tips',
        title: count ? 'The picture is not found any more' : 'No picture found yet',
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
      return {
        kind: 'closer',
        title: 'Move closer',
        detail: comingFor < LIMITS.asCloseAsItGets
          ? `Fill the square with the picture, but stay at least ${distance(nearest)} away.`
          : 'Come as close as the picture stays sharp, then hold still. A larger screen helps too.',
      };
    }
    if (light && light.red > 0.01 && this.#isBelow('blueLight', light.blue / light.red)) return NIGHT;
    if (refused >= LIMITS.stuckAfter) {
      const tips = [STEADY, 'Move back until the picture looks sharp.', BRIGHT_SCREEN, LESS_DATA_IF];
      return { kind: 'stuck', title: 'The picture cannot be read yet', tips };
    }
    if (sharpness) {
      const { red, green, blue } = sharpness;
      if (this.#isBelow('blurred', Math.max(red, green, blue))) return BLURRED;
      if (this.#isBelow('blueContrast', blue / Math.max(Math.min(red, green), 0.01))) return NIGHT;
    }
    if (refused >= LIMITS.refused) return BLURRED;
    const looks = {
      isLarge: !this.#isBelow('large', scale),
      isTiny: this.#isBelow('tiny', scale),
      isTooBright: this.#isAbove('bright', light ? Math.max(light.red, light.green, light.blue) : 0),
    };
    if (sinceRise >= LIMITS.stuckAfter) return { kind: 'stuck', title: 'The signal has stopped rising', tips: remedies(view, looks) };
    const isSlow = signal > 0 && LIMITS.slow.some(({ after, share }) => count >= after && signal < share);
    if (isSlow && count >= LIMITS.slowForLong) return { kind: 'stuck', title: 'The signal rises slowly', tips: remedies(view, looks) };
    if (isSlow && !looks.isLarge) return { kind: 'distance', title: 'Find the best distance', detail: BEST_DISTANCE };
    return { kind: 'reading', title: 'Hold still', detail: 'The picture is being read. Every photo adds to the signal.' };
  }
}

export const NIGHT = {
  kind: 'night',
  title: 'Turn off night mode',
  detail: 'Night Shift, Night Light or f.lux takes away the blue light of the other screen.',
};
const BLURRED = { kind: 'blurred', title: 'Hold still', detail: 'The picture is not sharp. If it stays like this, wipe the lens or move back a little.' };
