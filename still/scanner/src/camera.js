// The camera of the phone, through getUserMedia, set up for the largest and sharpest picture that a page can get.

/**
 * 12 megapixels, written as for a phone held sideways: Safari turns the picture itself, and picks a rescaled one for any
 * other shape. Asking for 60 pictures a second would silently undo the size and the zoom.
 */
const SIZE = { width: { ideal: 4032 }, height: { ideal: 3024 }, frameRate: { ideal: 30 } };

/** What the switch on the finder offers. Cameras with 48 megapixels read their middle in full at exactly 2, and only there. */
export const ZOOMS = [1, 2];

const ask = (which) => navigator.mediaDevices.getUserMedia({ audio: false, video: { ...which, ...SIZE } });

function capabilitiesOf(source) {
  try {
    return (typeof source.getCapabilities === 'function' && source.getCapabilities()) || {};
  } catch {
    return {};
  }
}

/** Every camera of the phone. How close each can focus is nowhere to be read but here. Their names are known only after a permission. */
export async function listCameras() {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter(({ kind }) => kind === 'videoinput')
      .map((device) => {
        const { facingMode, zoom, focusDistance, width, height } = capabilitiesOf(device);
        return { deviceId: device.deviceId, label: device.label, facingMode, zoom, focusDistance, largest: width && height ? `${width.max}x${height.max}` : undefined };
      });
  } catch {
    return [];
  }
}

/**
 * The single main lens on the back. Safari opens the camera that joins all lenses where there is one, and that one changes to
 * the ultra-wide by itself when the phone comes close. Names are translated, so only the numbers tell the lenses apart.
 * @param {Array<{deviceId: string, facingMode?: string[], zoom?: {min: number}, focusDistance?: {min: number}}>} cameras
 */
export function mainLens(cameras) {
  const fitting = cameras.filter(
    ({ facingMode, zoom, focusDistance }) =>
      facingMode && facingMode.includes('environment') && zoom && zoom.min === 1 && focusDistance && focusDistance.min >= 0.1 && focusDistance.min <= 0.3,
  );
  return fitting.length ? fitting[fitting.length - 1].deviceId : null;
}

export class Camera {
  /**
   * Opens the main camera on the back. Call it directly from a tap: after a "Don't Allow", iOS asks again only then. Rejects
   * with the browser's own error.
   */
  static async open() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('this browser gives pages no camera');
    const back = { facingMode: { ideal: 'environment' } };
    const camera = new Camera(await ask(back));
    camera.others = await listCameras();
    const lens = mainLens(camera.others);
    if (!lens || lens === camera.track.getSettings().deviceId) return camera;
    camera.close(); // an iPhone runs one camera at a time
    const stream = await ask({ deviceId: { exact: lens } }).catch(() => ask(back));
    return Object.assign(new Camera(stream), { others: camera.others });
  }

  constructor(stream) {
    this.stream = stream;
    this.track = stream.getVideoTracks()[0];
    this.video = null;
    this.zoom = 1; // what the person has chosen
    this.others = []; // all cameras of this phone
    /** Resolves when the zoom has been set, after showIn(). */
    this.isSet = Promise.resolve();
    /** Called when the browser or the system ends the stream, not after close(). */
    this.onEnded = null;
    this.track.addEventListener('ended', () => this.onEnded && this.onEnded());
  }

  /**
   * Shows the picture in `video`. There is nothing to wait for: the first picture may be late, and on some iPhones it never
   * comes, and then play() has no end.
   */
  showIn(video) {
    this.video = video;
    video.srcObject = null;
    video.srcObject = this.stream;
    this.isSet = video.play().then(() => this.zoomTo(this.zoom)).catch(() => {});
  }

  /** The zooms this camera has, of those the page offers. Fewer than two, and there is nothing to choose. */
  get zooms() {
    const { zoom } = capabilitiesOf(this.track);
    return zoom ? ZOOMS.filter((factor) => factor >= zoom.min && factor <= zoom.max) : [];
  }

  /** Not every camera can zoom. Without it the page still works, from closer by. */
  async zoomTo(factor) {
    if (!this.zooms.includes(factor)) return; // a value outside of what the camera can do has crashed Safari 17.4
    this.zoom = factor;
    try {
      // Replaces everything that was asked for before, so the size has to be said again.
      await this.track.applyConstraints({ ...SIZE, zoom: { ideal: factor } });
    } catch {
      // The picture stays as it is.
    }
  }

  /** The closest this lens can focus, in metres; 0 when the browser does not say. */
  get nearest() {
    const { focusDistance } = capabilitiesOf(this.track);
    return focusDistance && focusDistance.min > 0 ? focusDistance.min : 0;
  }

  /** Safari may leave the picture black or frozen after the page was in the background. This gets it going again. */
  revive() {
    this.showIn(this.video);
  }

  /** True while the system lends the camera to something else, a call for example. Mostly, the stream goes on by itself. */
  get isPaused() {
    return this.track.muted;
  }

  close() {
    this.onEnded = null;
    for (const track of this.stream.getTracks()) track.stop();
    if (this.video && this.video.srcObject === this.stream) this.video.srcObject = null;
  }

  /** What the camera is doing, for the details on the page. */
  describe() {
    const { width, height, frameRate, zoom } = this.track.getSettings();
    return { label: this.track.label, width, height, frameRate, zoom, nearest: this.nearest };
  }
}
