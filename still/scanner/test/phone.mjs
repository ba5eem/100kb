// A phone for the browser checks: its camera looks at a screen with a picture. phone() runs in the page before its own script, so it
// may use nothing from outside but its argument.

import { SIDE, drawPicture } from '../../js/lux.js';
import { packPayload } from '../../js/payload.js';
import { testPayload } from '../../test/pictures.mjs';
import { planesOf } from '../src/album.js';

/** The pixels of a picture that holds `content`, as text that can be handed to the page. */
export function pictureOf(content, name, mime = '') {
  const { classIndex, payload } = packPayload({ content, name, mime });
  return Buffer.from(drawPicture(classIndex, payload)).toString('base64');
}

/** A picture that is found and added up like any other, but no reader can complete it: two fifths of it belong to another one. */
export function endlessPicture() {
  const picture = drawPicture(0, testPayload(0));
  const other = drawPicture(0, testPayload(0).reverse());
  const [from, to] = [0.3, 0.7].map((share) => 4 * SIDE * SIDE * share);
  picture.set(other.subarray(from, to), from);
  return Buffer.from(picture).toString('base64');
}

/** A phone that shows `pictures`, by their names. For `options` see phone(). */
export const withPhone = (pictures, options = {}) => [phone, { pictures, planesOf: planesOf.toString(), width: 1800, height: 2400, turn: 90, size: 2.1, ...options }];

/**
 * @param {object} p
 * @param {Record<string, string>} p.pictures  from pictureOf(). The first one is on the screen
 * @param {number} p.width, p.height           the camera's picture as the phone is held
 * @param {number | null} p.turn               how its frames have to be turned to be upright. null: this browser cannot copy frames
 * @param {number} p.size                      camera pixels for each pixel of the picture, without zoom
 */
function phone({ pictures, planesOf: source, width, height, turn, size }) {
  const planes = new Function(`return ${source}`)();
  /** What a check can change at any time. */
  const scene = (window.scene = { picture: Object.keys(pictures)[0], size, x: 0, y: 0, angle: 0, blur: 0, blue: 1, covered: 0, isMirrored: false, isMoving: true, isDark: false, side: Math.min(width, height) });
  /** What the page has asked for. */
  const asked = (window.asked = { cameras: [], zooms: [], tracks: [], locks: 0, openFrames: 0 });
  let zoom = 1;

  const images = Object.fromEntries(
    Object.entries(pictures).map(([name, pixels]) => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 380, height: 380 });
      canvas.getContext('2d').putImageData(new ImageData(Uint8ClampedArray.from(atob(pixels), (c) => c.charCodeAt(0)), 380, 380), 0, 0);
      return [name, canvas];
    }),
  );
  const view = Object.assign(document.createElement('canvas'), { width, height });
  const context = view.getContext('2d', { willReadFrequently: true });
  let ticks = 0;
  const paint = () => {
    if (!scene.isMoving) return;
    ticks++;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.filter = 'none';
    context.fillStyle = scene.isDark ? '#000' : '#777';
    context.fillRect(0, 0, width, height);
    if (scene.isDark) return;
    context.fillStyle = '#555'; // something that is not the same in every corner
    context.fillRect(0, 0, width / 3, height / 2);
    if (scene.picture) {
      const side = 380 * scene.size * zoom;
      context.translate(width / 2 + scene.x * zoom, height / 2 + scene.y * zoom);
      context.rotate((scene.angle * Math.PI) / 180);
      if (scene.isMirrored) context.scale(-1, 1); // its corner marks are found, and nothing else fits
      context.imageSmoothingEnabled = scene.angle !== 0;
      if (scene.blur) context.filter = `blur(${scene.blur * zoom}px)`;
      context.drawImage(images[scene.picture], -side / 2, -side / 2, side, side);
      context.filter = 'none';
      context.fillStyle = '#999'; // a reflection, over this share of the picture
      context.fillRect(-side / 2, -side * scene.covered * 0.5, side, side * scene.covered);
      if (scene.blue < 1) {
        context.globalCompositeOperation = 'multiply';
        context.fillStyle = `rgb(255 255 ${255 * scene.blue})`;
        context.fillRect(-side / 2, -side / 2, side, side);
        context.globalCompositeOperation = 'source-over';
      }
      context.setTransform(1, 0, 0, 1, 0, 0);
    }
    // no two pictures of a camera are the same
    context.fillStyle = `rgb(0 0 0 / ${0.4 + (ticks % 7) * 0.8}%)`;
    context.fillRect(0, 0, width, height);
  };
  paint();
  setInterval(paint, 80);

  // ---------- the camera ----------

  const both = { zoom: { min: 1, max: 10 }, facingMode: ['environment'], width: { max: 4032 }, height: { max: 3024 } };
  const cameras = [
    { deviceId: 'front', label: 'Frontkamera', capabilities: { ...both, facingMode: ['user'], focusDistance: { min: 0.2 } } },
    { deviceId: 'all', label: 'Rückkamera (dreifach)', capabilities: { ...both, zoom: { min: 0.5, max: 10 }, focusDistance: { min: 0.02 } } },
    { deviceId: 'main', label: 'Rückkamera', capabilities: { ...both, focusDistance: { min: 0.15 } } },
    { deviceId: 'far', label: 'Rückkamera (Tele)', capabilities: { ...both, focusDistance: { min: 0.6 } } },
  ];
  MediaDevices.prototype.enumerateDevices = async () => cameras.map(({ deviceId, label, capabilities }) => ({ kind: 'videoinput', deviceId, label, getCapabilities: () => capabilities }));
  MediaDevices.prototype.getUserMedia = async (wishes) => {
    asked.cameras.push(wishes);
    await new Promise((done) => setTimeout(done, 200)); // the person allows it
    if (window.refuse) throw new DOMException('refused for this check', window.refuse);
    const { deviceId, label, capabilities } = cameras.find((camera) => camera.deviceId === (wishes.video.deviceId ? wishes.video.deviceId.exact : 'all'));
    const stream = view.captureStream(12);
    const [track] = stream.getVideoTracks();
    zoom = 1;
    Object.defineProperties(track, {
      label: { value: label },
      muted: { get: () => !!window.isCalled },
      getCapabilities: { value: () => (window.cannotZoom ? {} : capabilities) },
      getSettings: { value: () => ({ deviceId, width: 4032, height: 3024, frameRate: 30, zoom }) },
      applyConstraints: {
        value: async (changes) => {
          asked.zooms.push(changes);
          zoom = changes.zoom.ideal;
        },
      },
    });
    asked.tracks.push(track);
    return stream;
  };

  // ---------- its frames, as an iPhone hands them over: as the sensor lies in the phone ----------

  if (turn === null) {
    delete window.VideoFrame;
  } else {
    const [codedWidth, codedHeight] = turn % 180 ? [height, width] : [width, height];
    const lying = document.createElement('canvas');
    window.VideoFrame = class {
      constructor() {
        asked.openFrames++;
        Object.assign(this, { format: 'NV12', codedWidth, codedHeight, colorSpace: { matrix: null, fullRange: null } });
      }
      allocationSize({ rect }) {
        return (rect.width * rect.height * 3) / 2;
      }
      async copyTo(buffer, { rect }) {
        Object.assign(lying, { width: rect.width, height: rect.height });
        const area = lying.getContext('2d', { willReadFrequently: true });
        const { a, b, c, d, e, f } = { 0: new DOMMatrix(), 90: new DOMMatrix([0, -1, 1, 0, 0, width]), 180: new DOMMatrix([-1, 0, 0, -1, width, height]), 270: new DOMMatrix([0, 1, -1, 0, height, 0]) }[turn];
        area.setTransform(a, b, c, d, e - rect.x, f - rect.y);
        area.drawImage(view, 0, 0);
        const { data, frame } = planes(area.getImageData(0, 0, rect.width, rect.height).data, rect.width, rect.height);
        new Uint8Array(buffer).set(new Uint8Array(data));
        return frame.layout;
      }
      close() {
        asked.openFrames--;
      }
    };
  }

  // ---------- its screen ----------

  Object.defineProperty(navigator, 'wakeLock', {
    value: {
      request: async () => {
        const lock = { released: false, release: async () => !lock.released && ((lock.released = true), asked.locks--) };
        asked.locks++;
        return lock;
      },
    },
  });
  /** The person goes to another app and comes back. */
  window.leave = (isAway) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (isAway ? 'hidden' : 'visible') });
    document.dispatchEvent(new Event('visibilitychange'));
  };
}
