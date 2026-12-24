// Takes photos from the playing <video> of the camera for the reader, always the newest one when the reader is free, and shows
// in the finder what the camera sees.
//
// The reader wants a frame as the camera delivers it: brightness, and colour at half the size (VideoFrame.copyTo). Converted to
// RGB in a canvas it reads clearly worse, so that is only the way out when a browser cannot do the other.

import { areaAround, inFinder, likeness, middleSquare, outlineOf, thumbnail, turnOf } from './geometry.js';

/** How many planes a frame has in the formats that the reader takes. */
const PLANES = { NV12: 2, I420: 3 };

/** The room around the picture that is read too, as a share of its width: the hand moves until the next frame. */
const ROOM_AROUND = 0.1;
/** After so many frames in a row that could not be copied, or that do not show what the finder shows, the canvas takes over. */
const FAILURES_BEFORE_CANVAS = 3;
/** A copy takes some 20 ms. One that takes longer than this has failed. */
const COPY_LIMIT_MS = 3000;
/** The zoom is set in a moment, or never. The pictures that come right after that may still be older. */
const HOLD_LIMIT_MS = 1500;
const HOLD_AFTER_MS = 200;
/** Less than this in common with the finder, and a frame has been copied wrongly. See likeness() in geometry.js. */
const LIKE_ENOUGH = 0.5;

/** The finder is painted this often at most, in milliseconds. Every frame of 12 megapixels would make the phone hot. */
const PAINT_MS = 40;
/** The sides of what is painted. Twice the size on the page is as sharp as the finder needs to be. */
const FINDER_SIDE = 800;

/** When the browser has announced no picture for this long, the pump looks at the video by itself. */
const SILENT_MS = 1000;
/** And then not more often than this. */
const POLL_MS = 100;
/** watch() is called more often than this, unless the page was in the background, where everything stands still. */
const ASLEEP_MS = 1000;

let numbers = 0;

/** Every photo of this page has its own number, whoever took it. Later ones have higher ones. */
export const newNumber = () => ++numbers;

/** Buffers for photos, used again and again: thrown away, they would pile up until the browser finds the time to clear them. */
export class Buffers {
  #free = [];

  /** One with room for `bytes`. New ones get `usual` bytes, so that any of them fits for any photo of this camera. */
  take(bytes, usual = bytes) {
    const at = this.#free.findIndex(({ byteLength }) => byteLength >= bytes);
    if (at >= 0) return this.#free.splice(at, 1)[0];
    this.#free = []; // they are too small, and will stay so
    return new ArrayBuffer(Math.max(bytes, usual));
  }

  give(buffer) {
    if (buffer.byteLength && this.#free.length < 2) this.#free.push(buffer);
  }
}

/** Resolves like `promise`, or fails after `ms`. */
function within(ms, promise) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('it takes too long')), ms);
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/**
 * How the colours of a frame are meant. Where the browser does not say, they are those of an iPhone's camera.
 * @param {{matrix?: string | null, fullRange?: boolean | null} | null | undefined} space
 */
export function coloursOf(space) {
  const { matrix, fullRange } = space || {};
  return { bt601: !matrix || matrix === 'smpte170m' || matrix === 'bt470bg', limited: fullRange === false };
}

/** `print` changes when the picture does: a working camera never delivers the same picture twice, except in the dark. */
function sample(brightness, stride, step) {
  let print = 0;
  let brightest = 0;
  for (let i = 0; i < brightness.length; i += step * ((stride >> 1) + 61)) {
    print = (Math.imul(print, 31) + brightness[i]) | 0;
    if (brightness[i] > brightest) brightest = brightness[i];
  }
  return { print, isDark: brightest < 24 };
}

/**
 * For a canvas whose pixels are read. It keeps the strong colours of an iPhone's camera, where the browser can do that. Safari throws an
 * error where the system cannot, as in the iOS Simulator.
 */
export function contextFor(canvas) {
  const settings = { alpha: false, willReadFrequently: true };
  try {
    return canvas.getContext('2d', { ...settings, colorSpace: 'display-p3' });
  } catch {
    return canvas.getContext('2d', settings);
  }
}

export class FramePump {
  /**
   * @param {object} p
   * @param {HTMLVideoElement} p.video
   * @param {HTMLCanvasElement} p.view  the finder. The <video> itself is no use for that: Safari on iOS 27 may paint it too small
   * @param {(id: number, picture: {data: ArrayBuffer, width: number, height: number, frame?: object}) => void} p.send
   */
  constructor({ video, view, send }) {
    this.video = video;
    this.view = view;
    this.viewContext = view.getContext('2d');
    this.send = send;
    this.buffers = new Buffers();
    this.canvas = null; // for the way out
    this.context = null;
    this.way = typeof VideoFrame === 'function' ? 'planes' : 'canvas';
    this.failures = 0; // in a row
    this.lastFailure = '';
    this.format = null; // what the last frame was like, for the details

    this.shape = ''; // the size of frame and video. When it changes, the phone has been turned
    this.turn = null; // how a frame lies in the finder, once that is known
    this.isRight = false; // a frame has been seen to show what the finder shows
    this.area = null; // the part of the frame to read; null: all that the finder shows

    this.current = null; // the photo that is being copied, or that the reader has
    this.holds = 0; // reasons to take none for the moment
    this.frames = 0; // pictures the video has shown
    this.copyMs = []; // how long copying took, for the last photos
    this.lastPrint = null;
    this.sawDark = false; // the last picture was black
    this.paintedAt = -Infinity;
    this.lookedAt = 0;
    this.movedAt = 0; // when the video last went on
    this.frameAt = 0; // when the browser last announced a picture
    this.watchedAt = 0;
    this.listening = false; // the browser has been asked to announce the next picture
    this.polling = false; // the pump looks at the video by itself, because no announcements come
    this.repaint = 0;
    this.running = false;
  }

  start() {
    this.running = true;
    this.allIsWell();
    this.watchedAt = performance.now();
    if (typeof this.video.requestVideoFrameCallback === 'function') this.listen();
    else this.poll(true);
  }

  stop() {
    this.running = false;
    this.poll(false);
  }

  /** Forgets how long nothing has moved or been answered: there was a reason for it. */
  allIsWell() {
    this.movedAt = this.frameAt = performance.now();
    if (this.current) this.current.at = this.movedAt;
  }

  /** The camera works, but it sees nothing at all, for example because it lies on the table. */
  get isDark() {
    return this.sawDark && !this.polling;
  }

  /** For how many seconds the reader has owed an answer. */
  get unansweredFor() {
    return this.current ? (performance.now() - this.current.at) / 1000 : 0;
  }

  /** Call a few times a second. Returns for how many seconds nothing has moved. A black picture counts as nothing. */
  watch() {
    const now = performance.now();
    const wasAsleep = now - this.watchedAt > ASLEEP_MS;
    this.watchedAt = now;
    if (wasAsleep) this.allIsWell();
    if (this.video.readyState < 2) this.frameAt = now; // there is nothing to announce before the first picture has loaded
    if (now - this.frameAt > SILENT_MS) this.poll(true);
    // While the reader is busy, which can take seconds, no picture is looked at. Then it cannot be said whether they move.
    if (this.current) this.movedAt = now;
    return (now - this.movedAt) / 1000;
  }

  /** Has the browser announce every picture of the video. */
  listen() {
    if (this.listening) return;
    this.listening = true;
    this.video.requestVideoFrameCallback(() => {
      this.listening = false;
      if (!this.running) return;
      this.listen(); // first: Safari holds on to the frame being drawn only while the next one has been asked for
      this.poll(false);
      this.frameAt = performance.now();
      this.look();
    });
  }

  /** Looks at the video by itself, or stops doing so. */
  poll(on) {
    if (on === this.polling) return;
    this.polling = on;
    const next = () => {
      this.repaint = requestAnimationFrame(next);
      if (performance.now() - this.lookedAt >= POLL_MS) this.look();
    };
    if (on) this.repaint = requestAnimationFrame(next);
    else cancelAnimationFrame(this.repaint);
  }

  look() {
    if (!this.video.videoWidth || !this.video.videoHeight) return;
    this.lookedAt = performance.now();
    this.frames++;
    if (this.lookedAt - this.paintedAt >= PAINT_MS) this.paint();
    if (!this.current && !this.holds) this.take();
  }

  /**
   * Takes no photos until `ready`, because the zoom is being changed. After that the picture may be anywhere, and the photo that
   * is under way says nothing about it any more.
   */
  async holdUntil(ready) {
    this.holds++;
    if (this.current) this.current.isOutdated = true;
    await within(HOLD_LIMIT_MS, ready).catch(() => {}); // it stays as it is
    await new Promise((resolve) => setTimeout(resolve, HOLD_AFTER_MS));
    this.holds--;
    this.area = null;
  }

  paint() {
    const { x, y, width, height } = middleSquare(this.video.videoWidth, this.video.videoHeight);
    const side = Math.min(FINDER_SIDE, width);
    if (this.view.width !== side) this.view.width = side; // setting it again would clear the canvas
    if (this.view.height !== side) this.view.height = side;
    this.viewContext.drawImage(this.video, x, y, width, height, 0, 0, side, side);
    this.paintedAt = performance.now();
  }

  /** Copies the frame that the video shows now, and hands it to the reader. */
  async take() {
    const mine = { id: newNumber(), at: performance.now() };
    this.current = mine;
    let photo = null;
    try {
      photo = this.way === 'planes' ? await this.planes() : this.pixels();
      this.failures = 0;
    } catch (error) {
      this.failed(error);
    }
    if (!photo || !this.running || !this.isNew(photo)) {
      if (photo) this.takeBack(photo);
      this.current = null;
      return;
    }
    const { data, frame, area, isPart, whole, finder } = photo;
    const now = performance.now();
    this.copyMs.push(now - mine.at);
    if (this.copyMs.length > 50) this.copyMs.shift();
    Object.assign(mine, { at: now, area, isPart, whole, finder });
    this.send(mine.id, { data, width: area.width, height: area.height, frame });
  }

  /** The buffer of a photo is no longer needed. */
  takeBack({ data, frame }) {
    if (frame) this.buffers.give(data);
  }

  failed(error) {
    // The video has no frame to give at the moment. That says nothing about this way of reading.
    if (error.name === 'InvalidStateError') return;
    this.lastFailure = `${this.way}: ${error.message}`;
    this.failures++;
    if (this.way === 'planes' && this.failures >= FAILURES_BEFORE_CANVAS) {
      this.way = 'canvas';
      this.shape = '';
      this.failures = 0;
    }
  }

  /** Starts from the beginning when frame or video have another shape than before: with all that the finder shows. */
  adapt(width, height) {
    const { videoWidth, videoHeight } = this.video;
    const heldAs = window.orientation ?? (screen.orientation ? screen.orientation.angle : 0);
    const shape = [width, height, videoWidth, videoHeight, heldAs].join(' ');
    if (shape === this.shape) return;
    this.shape = shape;
    this.turn = null;
    this.isRight = false;
    this.area = null;
  }

  /** The brightness and the colours of a frame, untouched. */
  async planes() {
    const frame = new VideoFrame(this.video);
    let data = null;
    try {
      const { format, codedWidth, codedHeight, rotation } = frame;
      if (!PLANES[format]) throw new Error(`the frames come as ${format}`);
      const { x, y, width, height } = frame.visibleRect || { x: 0, y: 0, width: codedWidth, height: codedHeight };
      const { matrix = null, fullRange = null } = frame.colorSpace || {};
      this.format = { format, width, height, matrix, fullRange, rotation };
      this.adapt(width, height);
      const all = middleSquare(width, height);
      const area = this.area || all;
      const rect = { ...area, x: x + area.x, y: y + area.y };
      const finder = this.turn === null || !this.isRight ? this.finderNow() : null; // before anything is waited for: of this very frame

      data = this.buffers.take(frame.allocationSize({ rect }), (3 * all.width * all.height) / 2);
      const copied = await within(COPY_LIMIT_MS, frame.copyTo(data, { rect })).catch((error) => {
        data = null; // it may still be written to
        throw error;
      });
      if (copied.length !== PLANES[format]) throw new Error(`${format} in ${copied.length} planes`);
      const layout = copied.map(({ offset, stride }) => ({ offset, stride }));
      const brightness = new Uint8Array(data, layout[0].offset, layout[0].stride * area.height);
      if (!this.isRight && area.width === area.height) this.recognise(thumbnail(brightness, area.width, layout[0]), finder);
      return {
        data,
        area,
        isPart: area !== all,
        finder,
        whole: { width, height },
        frame: { format, width: area.width, height: area.height, layout, ...coloursOf({ matrix, fullRange }) },
        ...sample(brightness, layout[0].stride, 1),
      };
    } catch (error) {
      if (data) this.buffers.give(data);
      throw error;
    } finally {
      frame.close();
    }
  }

  /** What the finder shows, painted anew. */
  finderNow() {
    this.paint();
    return this.viewContext.getImageData(0, 0, this.view.width, this.view.height);
  }

  /**
   * Old Safaris also call formats I420 that are something else. Then what has been copied is not what the finder shows.
   * @param {Float32Array} copy  a thumbnail
   */
  recognise(copy, finder) {
    const alike = likeness(copy, thumbnail(finder.data, finder.width, { offset: 1, stride: 4 * finder.width, step: 4 }));
    if (alike === null) return; // too dark or too plain to tell
    if (alike < LIKE_ENOUGH) throw new Error(`the copy is not what the video shows (${alike.toFixed(2)})`);
    this.isRight = true;
  }

  /** The way out: the frame painted into a canvas. */
  pixels() {
    const { videoWidth: width, videoHeight: height } = this.video;
    this.format = { format: 'canvas', width, height };
    this.adapt(width, height);
    this.turn = 0;
    const all = middleSquare(width, height);
    const area = this.area || all;
    if (!this.canvas) {
      this.canvas = document.createElement('canvas');
      this.context = contextFor(this.canvas);
    }
    if (this.canvas.width < area.width) this.canvas.width = area.width;
    if (this.canvas.height < area.height) this.canvas.height = area.height;
    this.context.drawImage(this.video, area.x, area.y, area.width, area.height, 0, 0, area.width, area.height);
    const { data } = this.context.getImageData(0, 0, area.width, area.height);
    return { data: data.buffer, area, isPart: area !== all, whole: { width, height }, ...sample(data, area.width, 4) };
  }

  /** Whether this photo shows something that the last one did not. */
  isNew({ print, isDark }) {
    if (print === this.lastPrint) return false; // the same picture, or still nothing
    if (!isDark) this.movedAt = performance.now();
    this.lastPrint = print;
    this.sawDark = isDark;
    return true;
  }

  /**
   * Call with the reader's first answer to a photo.
   * @param {{x: number, y: number}[] | null} marks  the middles of the corner marks in that photo; null: there is no picture in it
   * @returns {{x: number, y: number}[] | null}  the corners of the picture in the finder, whose sides are 1 long
   */
  answered(id, marks) {
    const photo = this.current;
    if (!photo || photo.id !== id) return null; // it was taken by an earlier pump
    photo.at = performance.now();
    if (photo.isOutdated) return null;
    if (!marks) {
      this.area = null; // the next photo shows all of the finder
      return null;
    }
    const { area, whole, finder } = photo;
    const { width, height } = whole;
    const inFrame = marks.map(({ x, y }) => ({ x: x + area.x, y: y + area.y }));
    this.isRight = true;
    this.area = areaAround(inFrame, width, height, ROOM_AROUND);
    if (this.turn === null && finder) this.turn = turnOf(inFrame, width, height, finder);
    // Until it is known: an iPhone that is held upright turns the frames of its back camera clockwise.
    const { videoWidth, videoHeight } = this.video;
    const turn = this.turn ?? (width > height === videoWidth > videoHeight ? 0 : 90);
    return outlineOf(inFrame).map((corner) => inFinder(corner, width, height, turn));
  }

  /**
   * Call when the reader says that it is still at work. On which photo does not matter: a try that was begun before the last stop keeps
   * it busy just as well, and the answer to the photo that waits here comes after it.
   */
  stillAtWork() {
    if (this.current) this.current.at = performance.now();
  }

  /** Call when the reader has done all it wants to do with a photo: the next one may come. */
  release(id) {
    if (this.current && this.current.id === id) this.current = null;
  }
}
