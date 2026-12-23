// Takes pictures from a playing <video>, the camera or a recording, shows them in the finder, and hands them to
// the reader, never more than it can keep up with.

/** Pictures handed over and not answered yet. Two keep the reader busy without a pause between them. */
const WAITING_LIMIT = 2;
/** A recording is stopped at that point, but it still delivers a few pictures until it stands still. */
const WAITING_LIMIT_OF_RECORDING = 5;

/**
 * The largest side of a picture for the reader. It lets everything through at full detail that an iPhone records
 * by default, because a code needs 3 pixels per module; a 4K recording is made smaller, to save time.
 */
const LARGEST_SIDE = 2000;

/** The share of the camera's picture that the finder shows: see ZOOM in camera.js. */
const FINDER_SHARE = 0.65;

/** So many pictures in a row without a code that can be read, and the pump looks at another part of the picture. */
const MISSES_BEFORE_MOVING = 5;

/** When the browser has announced no picture for this long, the pump looks at the video by itself. */
const SILENT_MS = 1000;
/** watch() is called more often than this, unless the page was in the background, where everything stands still. */
const ASLEEP_MS = 1000;

/** Every picture of this page has its own number, whichever pump took it. */
let nextId = 0;

/** A square in the middle of the picture; `share` of its shorter side. */
function squareOf(width, height, share) {
  const side = Math.round(Math.min(width, height) * share);
  return { x: (width - side) / 2, y: (height - side) / 2, width: side, height: side };
}

/** What the finder shows of the camera's picture. */
export const finderSquare = (width, height) => squareOf(width, height, FINDER_SHARE);

/** The largest square in the middle. */
export const middleSquare = (width, height) => squareOf(width, height, 1);

export const wholePicture = (width, height) => ({ x: 0, y: 0, width, height });

/** `print` changes when the picture does: a working camera never delivers the same picture twice, except in the dark. */
function sample(pixels) {
  let print = 0;
  let brightest = 0;
  for (let i = 0; i < pixels.length; i += 4 * 997) {
    print = (Math.imul(print, 31) + pixels[i]) | 0;
    if (pixels[i] > brightest) brightest = pixels[i];
  }
  return { print, isDark: brightest < 24 };
}

/** Gives a canvas a size, unless it has it already: setting it again would clear the canvas. */
function resize(canvas, width, height) {
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
}

export class FramePump {
  /**
   * @param {object} p
   * @param {HTMLVideoElement} p.video
   * @param {HTMLCanvasElement} p.view  the finder. It shows what the reader gets, which the <video> does not
   *        always do: Safari on iOS 27 may paint the camera's picture too small
   * @param {(picture: {id: number, width: number, height: number, pixels: ArrayBuffer}) => void} p.send
   * @param {Array<(width: number, height: number) => object>} p.areas  the parts of the picture to look at. The
   *        finder shows the first; the pump moves on to the next when a part brings nothing
   * @param {(() => void)|null} p.resume  for a recording: plays it on after the pump has stopped it, to wait for the
   *        reader. Of a camera, which has none, pictures are skipped instead
   */
  constructor({ video, view, send, areas, resume = null }) {
    this.video = video;
    this.view = view;
    this.viewContext = view.getContext('2d');
    this.send = send;
    this.areas = areas;
    this.resume = resume;
    this.canvas = document.createElement('canvas');
    this.context = this.canvas.getContext('2d', { alpha: false, willReadFrequently: true });
    this.area = 0;
    this.misses = 0; // pictures in a row that could not be read
    this.waiting = new Map(); // id of a picture -> which area it shows, and when it was sent
    this.held = false; // the recording stands still until the reader catches up
    this.frames = 0; // pictures the video has shown
    this.grabMs = 0; // recent average time to copy one picture out of the video
    this.lastPrint = null;
    this.lastTime = -1; // of the recording
    this.sawDark = false; // the last picture was black
    this.movedAt = 0; // when things last went on: a new picture, an answer
    this.frameAt = 0; // when the browser last announced a picture
    this.watchedAt = 0;
    this.listening = false; // the browser has been asked to announce the next picture
    this.polling = false; // the pump looks at every repaint of the page, because no announcements come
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
    this.held = false;
    this.poll(false);
  }

  /** Forgets how long nothing has moved or been answered: there was a reason for it. */
  allIsWell() {
    this.movedAt = this.frameAt = performance.now();
    for (const picture of this.waiting.values()) picture.at = this.movedAt;
  }

  /** The camera works, but it sees nothing at all, for example because it lies on the table. */
  get isDark() {
    return this.sawDark && !this.polling;
  }

  /** For how many seconds the reader has owed an answer. */
  get unansweredFor() {
    const [oldest] = this.waiting.values();
    return oldest ? (performance.now() - oldest.at) / 1000 : 0;
  }

  /** Call a few times a second. Returns for how many seconds nothing has moved. A black picture counts as nothing. */
  watch() {
    const now = performance.now();
    const wasAsleep = now - this.watchedAt > ASLEEP_MS;
    this.watchedAt = now;
    if (wasAsleep) this.allIsWell();
    // There is nothing to announce while a recording waits for the reader, or before the first picture has loaded.
    if (this.held || this.video.readyState < 2) this.frameAt = now;
    if (now - this.frameAt > SILENT_MS) this.poll(true);
    // While the reader has all it can take, no picture is looked at, and so it cannot be said whether they move.
    if (this.waiting.size >= WAITING_LIMIT) this.movedAt = now;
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

  /** Looks at the video whenever the page is painted, or stops doing so. */
  poll(on) {
    if (on === this.polling) return;
    this.polling = on;
    const next = () => {
      this.repaint = requestAnimationFrame(next);
      this.look();
    };
    if (on) this.repaint = requestAnimationFrame(next);
    else cancelAnimationFrame(this.repaint);
  }

  look() {
    const { videoWidth, videoHeight } = this.video;
    if (!videoWidth || !videoHeight) return;
    this.frames++;
    if (this.resume && this.video.currentTime !== this.lastTime) this.movedAt = performance.now();
    this.lastTime = this.video.currentTime;
    this.show(this.areas[0](videoWidth, videoHeight));
    if (this.waiting.size >= (this.resume ? WAITING_LIMIT_OF_RECORDING : WAITING_LIMIT)) return;
    this.grab(this.areas[this.area](videoWidth, videoHeight));
    if (this.resume && this.waiting.size >= WAITING_LIMIT && !this.held && !this.video.ended) {
      this.held = true;
      this.video.pause();
    }
  }

  show({ x, y, width, height }) {
    // twice the size on the page is as sharp as the finder needs to be
    const scale = Math.min(1, 800 / Math.max(width, height));
    resize(this.view, Math.round(width * scale), Math.round(height * scale));
    this.viewContext.drawImage(this.video, x, y, width, height, 0, 0, this.view.width, this.view.height);
  }

  grab({ x, y, width, height }) {
    const started = performance.now();
    const scale = Math.min(1, LARGEST_SIDE / Math.max(width, height));
    const { canvas, context } = this;
    resize(canvas, Math.round(width * scale), Math.round(height * scale));
    context.drawImage(this.video, x, y, width, height, 0, 0, canvas.width, canvas.height);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const now = performance.now();
    this.grabMs = this.grabMs ? this.grabMs * 0.9 + (now - started) * 0.1 : now - started;
    const { print, isDark } = sample(pixels);
    if (print === this.lastPrint) return; // the same picture, or still nothing
    if (!isDark) this.movedAt = now;
    this.lastPrint = print;
    this.sawDark = isDark;
    const id = nextId++;
    this.waiting.set(id, { area: this.area, at: now });
    this.send({ id, width: canvas.width, height: canvas.height, pixels: pixels.buffer });
  }

  /** Call with every answer of the reader. Answers to pictures of an earlier pump are ignored. */
  answered(id, wasRead) {
    if (!this.waiting.has(id)) return;
    const { area } = this.waiting.get(id);
    this.waiting.delete(id);
    if (this.resume) this.movedAt = performance.now();
    if (area === this.area) {
      this.misses = wasRead ? 0 : this.misses + 1;
      if (this.misses >= MISSES_BEFORE_MOVING) {
        this.area = (this.area + 1) % this.areas.length;
        this.misses = 0;
      }
    }
    if (this.held && this.running && this.waiting.size < WAITING_LIMIT) {
      this.held = false;
      if (!this.video.ended) this.resume(); // at the end, it would begin at the start again
    }
  }
}
