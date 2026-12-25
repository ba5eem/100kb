// What the scanner says while it works, as plain values: app.js only puts them on the page. The words are those
// of the iPhone app (ios/AirGapQR/Scanner/ScanPanel.swift).

/** Seconds without any read before the tips appear. */
export const TIPS_AFTER = 4;
/** Seconds without a read of the transfer in progress before the page says so. */
export const LOST_SIGHT_AFTER = 1.5;
/** The slowest sender shows four codes a second. One that has not changed for so many seconds is paused. */
export const STANDS_STILL_AFTER = 2;
/** Fewer picture pixels per module than this, and the phone is too far away to rely on, even if it reads the code. */
const PIXELS_PER_MODULE_WANTED = 3;
/** A code that cannot be read, and fills less than this of the square's width, can come closer and stays sharp. */
const FILL_WANTED = 0.7;

/**
 * Whether the person should move closer. At the limit, every other picture would say something else, so a code that
 * `wasSmall` has to become clearly larger.
 * @param {{isRead: boolean, pixelsPerModule: number, fill: number}} code  `fill`: how much of the square's width it takes
 */
export function isTooSmall({ isRead, pixelsPerModule, fill }, wasSmall) {
  const slack = wasSmall ? 1.1 : 1;
  return isRead ? pixelsPerModule < PIXELS_PER_MODULE_WANTED * slack : fill < FILL_WANTED * slack;
}

export function grouped(number) {
  return number.toLocaleString('en-US');
}

function trim(number, digits) {
  return String(Number(number.toFixed(digits)));
}

/** "97.66 KiB", as the sender page writes it. */
export function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${trim(n / 1024, 2)} KiB`;
  return `${trim(n / (1024 * 1024), 2)} MiB`;
}

/** "7.2 s", "2 min 5 s" */
export function formatSeconds(s) {
  if (s < 59.95) return `${trim(s, 1)} s`;
  const whole = Math.round(s);
  return `${Math.floor(whole / 60)} min ${whole % 60} s`;
}

/** "about 3 seconds left" */
export function formatTimeLeft(s) {
  if (s < 1.5) return 'about a second left';
  if (s < 59.5) return `about ${Math.round(s)} seconds left`;
  const minutes = Math.round(s / 60);
  return minutes === 1 ? 'about a minute left' : `about ${grouped(minutes)} minutes left`;
}

const TOO_OLD = {
  title: 'This page is too old for that code',
  detail: 'The sender uses a newer format. Open the scanner page that came with it.',
};

/** From closer by, the picture is not sharp, and the reader does not even notice that there is a code. */
const DISTANCE = 'from at least 25 cm (10 inches) away';

const KEEP_OPEN = 'Keep this page open while the recording plays.';

/**
 * Closer than 25 cm, the main camera of some iPhones is not sharp: see ZOOM in camera.js. Short, because Stop has
 * to stay in view below them.
 */
const TIPS = [
  'Check that the code is moving.',
  'Fit all of it inside the square, from 25 cm (10 inches) away or more.',
  'Brighten the screen, avoid glare.',
  'Choose Steady on the sender page.',
];

/**
 * @param {object} s
 * @param {'camera'|'recording'} s.source
 * @param {boolean} s.paused             the system has taken the camera away for the moment
 * @param {boolean} s.needsTap           the browser plays the recording only after a tap
 * @param {boolean} s.starting           there has been no picture yet
 * @param {number} s.searchingFor        seconds since scanning began or was taken up again
 * @param {number|null} s.sinceLastRead  seconds since a piece of the transfer in progress was read; null if there is none
 * @param {number} s.sameCodeFor         for how many seconds the same code has been in view; 0 when none is
 * @param {string} s.notice              what else has just been seen: 'newer' is a code of a sender this page is too
 *        old for, 'finished' the code of the file that arrived last, 'unreadable' a code that is not sharp or not whole
 * @param {boolean} s.isSmall            the code is too small in the picture
 * @param {{rank: number, blockCount: number, fraction: number}|null} s.progress
 * @param {number} s.rate                new pieces per second
 * @returns {{kind: string, title: string, detail: string, tips: string[], percent: string, pieces: string, pace: string, fraction: number}}
 */
export function describe({ source, paused, needsTap, starting, searchingFor, sinceLastRead, sameCodeFor, notice, isSmall, progress, rate }) {
  const camera = source === 'camera';
  const status = { kind: 'searching', title: '', detail: '', tips: [], percent: '', pieces: '', pace: '', fraction: 0 };
  const inSight = sinceLastRead !== null && Math.min(sinceLastRead, searchingFor) <= LOST_SIGHT_AFTER;

  if (needsTap) {
    status.kind = 'tap';
    status.title = 'Ready to read the recording';
    status.detail = 'In Low Power Mode the iPhone plays a video only after a tap.';
  } else if (paused) {
    status.kind = 'paused';
    status.title = 'The camera is paused';
    status.detail = 'Something else is using it. If scanning does not go on by itself, tap Stop and start the camera again.';
  } else if (starting) {
    status.kind = 'starting';
    status.title = camera ? 'Starting the camera' : 'Opening the recording';
  } else if (camera && sameCodeFor > STANDS_STILL_AFTER) {
    status.kind = 'still';
    status.title = 'The code stands still';
    status.detail = 'Tap Play on the sender page.';
  } else if (notice === 'newer' && !inSight) {
    Object.assign(status, { kind: 'newer', ...TOO_OLD });
  } else if (notice === 'finished' && !inSight) {
    status.kind = 'finished';
    status.title = 'This file has already arrived';
    status.detail = 'Start the next transfer on the sender page. To receive this file again, point the camera away for a moment.';
  } else if (camera && notice === 'unreadable' && !inSight && searchingFor > LOST_SIGHT_AFTER) {
    status.kind = 'unreadable';
    status.title = isSmall ? 'The code is too small in the picture' : 'The code is not sharp enough';
    status.detail = isSmall ? 'Move closer and hold still.' : 'Move back a little and hold still. The whole code must be inside the square.';
  } else if (!progress) {
    if (!camera) {
      status.title = 'Looking for the code in the recording';
      status.detail = KEEP_OPEN;
    } else if (searchingFor < TIPS_AFTER) {
      status.title = 'Point the camera at the code';
      status.detail = `Fit the whole code inside the square, ${DISTANCE}.`;
    } else {
      status.kind = 'tips';
      status.title = 'No code found yet';
      status.tips = TIPS;
    }
  } else if (inSight || !camera) {
    status.kind = 'receiving';
    status.title = 'Receiving';
    if (!camera) status.detail = KEEP_OPEN;
    else if (isSmall) status.detail = 'The code is small in the picture. Move closer.';
  } else {
    status.kind = 'lost';
    status.title = 'Lost sight of the code';
    status.detail = `Point the camera at it again, ${DISTANCE}. The pieces you have are kept.`;
  }

  if (progress) {
    status.fraction = progress.fraction;
    status.percent = `${Math.floor(progress.fraction * 100)}%`; // rounded down: 100% only when every piece is in
    status.pieces = `${grouped(progress.rank)} of ${grouped(progress.blockCount)} ${progress.blockCount === 1 ? 'piece' : 'pieces'}`;
    if (status.kind === 'receiving' && rate >= 0.5) status.pace = formatTimeLeft((progress.blockCount - progress.rank) / rate);
  }
  return status;
}

/** iOS 18 and 26 have them behind one more button than iOS 17 and 27. */
const WEBSITE_SETTINGS = 'In Safari, tap the button beside the address, then the three dots if you see them, and under Website Settings';

/**
 * Why the camera did not start, in words that say what to do.
 * @param {Error} error
 * @param {object} where
 * @param {boolean} where.inApp    the page is open inside another app, not in a browser
 * @param {boolean} where.inFrame  the page is part of another page, which has a say in this
 * @param {boolean} where.atOnce   the answer came so fast that nobody can have been asked
 */
export function cameraProblem(error, { inApp, inFrame, atOnce }) {
  const name = (error && error.name) || '';
  if (inApp) {
    return {
      title: 'The camera is not available here',
      detail: 'This page is open inside another app. Open it in Safari, or use a recording.',
    };
  }
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    if (inFrame) {
      return {
        title: 'The camera was not allowed',
        detail: `If you have just allowed it, start the camera again. If you said no to Claude's question, allow it in the Permissions menu of this artifact. The Claude app has no camera for pages: open this one in Safari, or use a recording.`,
      };
    }
    if (atOnce) {
      return {
        title: 'The camera is blocked for this page',
        detail: `${WEBSITE_SETTINGS} set Camera to Ask. Then start it again.`,
      };
    }
    return { title: 'The camera was not allowed', detail: 'Start the camera again and choose Allow, or use a recording.' };
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') {
    return { title: 'No camera was found', detail: 'Record the code with another device and choose the recording here.' };
  }
  if (name === 'NotReadableError' || name === 'AbortError') {
    return { title: 'The camera is busy', detail: 'Close other apps or pages that use it, then start it again.' };
  }
  return { title: 'The camera did not start', detail: 'Open this page over https in Safari, or use a recording.' };
}

/** A recording with a shorter side than this, in pixels, was not made by the Camera app. */
const SMALL_RECORDING = 700;

/**
 * Why a recording did not bring the whole file, in words that say what to do.
 * @param {object} r
 * @param {number} r.width
 * @param {number} r.height
 * @param {{unreadable: number, newer: number, piece: number}} r.counts  what its pictures showed
 * @param {boolean} r.standsStill  it shows one and the same code all the time
 * @param {{rank: number, blockCount: number}|null} r.progress  what has arrived so far, also from earlier scans
 */
export function recordingProblem({ width, height, counts, standsStill, progress }) {
  let kept = '';
  if (progress) {
    const missing = progress.blockCount - progress.rank;
    kept = ` ${grouped(missing)} ${missing === 1 ? 'piece is' : 'pieces are'} missing; the ones you have are kept while this page stays open.`;
  }
  if (Math.min(width, height) < SMALL_RECORDING) {
    return {
      title: 'This recording is too small',
      detail: `Its picture has only ${width} × ${height} pixels. Record with the Camera app, then choose it from the Photo Library. Take Video makes small ones.`,
    };
  }
  if (counts.newer > counts.piece) return TOO_OLD;
  if (standsStill) {
    return { title: 'The code stands still in this recording', detail: 'Tap Play on the sender page, then record it again.' };
  }
  if (counts.unreadable > counts.piece) {
    return {
      title: 'The code is not sharp enough in this recording',
      detail: `Zoom to 2×, let the whole code fill most of the width, hold still, and record it again.${kept}`,
    };
  }
  if (!counts.piece) {
    return {
      title: 'No code was found in the recording',
      detail: 'Film the moving code so that it fills most of the width, hold still, and record for 20 seconds.',
    };
  }
  return {
    title: 'The recording ended too early',
    detail: `Record the code for longer, best for twice the scan time below it, and choose that recording too.${kept}`,
  };
}

/** Why no code can be read on this page at all. */
export function readerProblem({ hasWebAssembly }) {
  if (!hasWebAssembly) {
    return {
      title: 'Lockdown Mode blocks this page',
      detail: `${WEBSITE_SETTINGS} turn Lockdown Mode off. Then reload the page.`,
    };
  }
  return { title: 'The QR reader does not work', detail: 'Reload this page. If that does not help, open it in Safari.' };
}
