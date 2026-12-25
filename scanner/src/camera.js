// The camera of the phone, through getUserMedia.

/**
 * 1080p and 30 pictures a second, written as for a phone held sideways: Safari turns the picture itself, and
 * picks a rescaled one for any other shape. Asking for 60 a second would silently undo the zoom.
 */
const SIZE = { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } };

/**
 * The main camera of an iPhone is not sharp closer than 12 to 24 cm, depending on the model. At this zoom a code
 * on a phone's screen, 6 cm wide, is large enough from 25 cm away. From 1.94 on the picture is only blown up,
 * and at 2 some models change to the telephoto lens, which needs even more distance.
 */
const ZOOM = 1.9;

export class Camera {
  /**
   * Opens the back camera. Call it directly from a tap: after a "Don't Allow", iOS asks again only then. Rejects
   * with the browser's own error.
   */
  static async open() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('this browser gives pages no camera');
    return new Camera(await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, ...SIZE } }));
  }

  constructor(stream) {
    this.stream = stream;
    this.track = stream.getVideoTracks()[0];
    this.video = null;
    /** Called when the browser or the system ends the stream, not after close(). */
    this.onEnded = null;
    this.track.addEventListener('ended', () => this.onEnded && this.onEnded());
  }

  /**
   * Shows the picture in `video`, zoomed in. There is nothing to wait for: the first picture may be late, and on
   * some iPhones it never comes, and then play() has no end.
   */
  showIn(video) {
    this.video = video;
    video.srcObject = null;
    video.srcObject = this.stream;
    video.play().then(() => this.zoomIn()).catch(() => {});
  }

  /** Not every camera can zoom. Without it the page still works, from closer by. */
  async zoomIn() {
    const { zoom } = capabilitiesOf(this.track);
    if (!zoom || !(zoom.max > 1)) return;
    try {
      // Replaces everything that was asked for before, so the size has to be said again.
      await this.track.applyConstraints({ ...SIZE, zoom: { ideal: Math.min(ZOOM, zoom.max) } });
    } catch {
      // The picture stays as it is.
    }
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
    return { label: this.track.label, width, height, frameRate, zoom };
  }
}

function capabilitiesOf(source) {
  return typeof source.getCapabilities === 'function' ? source.getCapabilities() : {};
}

/** Every camera of the phone, for the report: how close each can focus is nowhere to be read but here. */
export async function listCameras() {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter(({ kind }) => kind === 'videoinput')
      .map((device) => {
        const { facingMode, zoom, focusDistance, width, height } = capabilitiesOf(device);
        return { label: device.label, facingMode, zoom, focusDistance, largest: width && height ? `${width.max}x${height.max}` : undefined };
      });
  } catch {
    return [];
  }
}
