// What the scanner says while it works, as plain values: app.js only puts them on the page. The words are those
// of the iPhone app (ios/AirGapQR/Scanner/ScanPanel.swift).

/** Seconds without any read before the tips appear. */
export const TIPS_AFTER = 4;
/** Seconds without a read of the transfer in progress before the page says so. */
export const LOST_SIGHT_AFTER = 1.5;
/** Fewer picture pixels per module than this, and the phone is too far away to rely on. */
export const PIXELS_PER_MODULE_WANTED = 3;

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

/** Closer than this the main camera of some iPhones is not sharp. See ZOOM in camera.js. */
const DISTANCE = 'about 25 cm (10 inches)';

const KEEP_OPEN = 'Keep this page open while the recording plays.';

const TIPS = [
  'Check that the code is moving.',
  `Hold the phone ${DISTANCE} away. Closer is not sharp.`,
  'Brighten that screen and avoid reflections.',
  'Choose Steady on the sender page.',
];

/**
 * @param {object} s
 * @param {'camera'|'recording'} s.source
 * @param {boolean} s.paused             the system has taken the camera away for the moment
 * @param {boolean} s.needsTap           the browser plays the recording only after a tap
 * @param {number} s.searchingFor        seconds since scanning began or was taken up again
 * @param {number|null} s.sinceLastRead  seconds since a piece of the transfer in progress was read; null if there is none
 * @param {string} s.notice              what else has just been seen: 'newer' is a code of a sender this page is too
 *        old for, 'finished' the code of the file that arrived last, 'unreadable' a code that is not sharp or not whole
 * @param {number} s.pixelsPerModule     how large the code is in the picture; 0 when unknown
 * @param {{rank: number, blockCount: number, fraction: number}|null} s.progress
 * @param {number} s.rate                new pieces per second
 * @returns {{kind: string, title: string, detail: string, tips: string[], percent: string, pieces: string, pace: string, fraction: number}}
 */
export function describe({ source, paused, needsTap, searchingFor, sinceLastRead, notice, pixelsPerModule, progress, rate }) {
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
    status.detail = 'Something else is using it. Scanning goes on by itself.';
  } else if (notice === 'newer' && !inSight) {
    status.kind = 'newer';
    status.title = 'This page is too old for that code';
    status.detail = 'The sender uses a newer format. Open the scanner page that came with it.';
  } else if (notice === 'finished' && !inSight) {
    status.kind = 'finished';
    status.title = 'This file has already arrived';
    status.detail = 'Start the next transfer on the sender page. To receive this file again, point the camera away for a moment.';
  } else if (!progress) {
    if (!camera) {
      status.title = 'Looking for the code in the recording';
      status.detail = KEEP_OPEN;
    } else if (notice === 'unreadable' && searchingFor > LOST_SIGHT_AFTER) {
      status.kind = 'unreadable';
      status.title = 'The code is not sharp enough';
      status.detail = 'Move back a little and hold still. The whole code must be inside the square.';
    } else if (searchingFor < TIPS_AFTER) {
      status.title = 'Point the camera at the code';
      status.detail = `Hold the phone ${DISTANCE} away, with the whole code inside the square.`;
    } else {
      status.kind = 'tips';
      status.title = 'No code found yet';
      status.tips = TIPS;
    }
  } else if (inSight || !camera) {
    status.kind = 'receiving';
    status.title = 'Receiving';
    if (!camera) status.detail = KEEP_OPEN;
    else if (pixelsPerModule > 0 && pixelsPerModule < PIXELS_PER_MODULE_WANTED) status.detail = 'The code is small in the picture. Move closer.';
  } else {
    status.kind = 'lost';
    status.title = 'Lost sight of the code';
    status.detail = 'Point the camera at it again. The pieces you have are kept.';
  }

  if (progress) {
    status.fraction = progress.fraction;
    status.percent = `${Math.floor(progress.fraction * 100)}%`; // rounded down: 100% only when every piece is in
    status.pieces = `${grouped(progress.rank)} of ${grouped(progress.blockCount)} ${progress.blockCount === 1 ? 'piece' : 'pieces'}`;
    if (status.kind === 'receiving' && rate >= 0.5) status.pace = formatTimeLeft((progress.blockCount - progress.rank) / rate);
  }
  return status;
}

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
        detail: 'If you have just allowed it, start the camera again. The Claude app has no camera for pages: open this one in Safari, or use a recording.',
      };
    }
    if (atOnce) {
      return {
        title: 'The camera is blocked for this page',
        detail: 'In Safari, tap the button beside the address, then Website Settings, and set Camera to Ask. Then start it again.',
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

/** Why no code can be read on this page at all. */
export function readerProblem({ hasWebAssembly }) {
  if (!hasWebAssembly) {
    return {
      title: 'Lockdown Mode blocks this page',
      detail: 'In Safari, tap the button beside the address, then Website Settings, and turn Lockdown Mode off for this website. Then reload the page.',
    };
  }
  return { title: 'The QR reader does not work', detail: 'Reload this page. If that does not help, open it in Safari.' };
}
