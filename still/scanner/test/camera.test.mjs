import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { Camera, mainLens } from '../src/camera.js';

// What Safari says about the cameras of an iPhone with three lenses, with German names.
const lens = (deviceId, zoomMin, nearest, facing = 'environment') => ({
  deviceId, kind: 'videoinput', label: deviceId, capabilities: { facingMode: [facing], zoom: { min: zoomMin, max: 10 }, focusDistance: { min: nearest } },
});
const iPhone = [
  lens('Frontkamera', 1, 0.15, 'user'), lens('Rückkamera (triple)', 0.5, 0.02), lens('Rückkamera (dual, Weitwinkel)', 0.5, 0.02),
  lens('Rückkamera (Ultraweitwinkel)', 0.5, 0.02), lens('Rückkamera', 1, 0.2), lens('Rückkamera (Tele)', 1, 1.2),
];

test('the main lens is told from the others by its numbers', () => {
  const cameras = iPhone.map(({ deviceId, capabilities }) => ({ deviceId, ...capabilities }));
  assert.equal(mainLens(cameras), 'Rückkamera');
  assert.equal(mainLens(cameras.slice(0, 4)), null);
  assert.equal(mainLens([{ deviceId: 'x', facingMode: undefined }, { deviceId: 'y', facingMode: ['environment'] }]), null);
  assert.equal(mainLens([]), null);
});

/** A phone whose getUserMedia opens `first` unless it is asked for a certain camera. */
function phone(devices, first, { refuse = '' } = {}) {
  const log = { asked: [], stopped: [], applied: [] };
  const open = (device) => {
    const track = Object.assign(new EventTarget(), {
      label: device.label, muted: false,
      getSettings: () => ({ deviceId: device.deviceId }),
      getCapabilities: () => device.capabilities,
      applyConstraints: async (constraints) => log.applied.push(constraints),
      stop: () => log.stopped.push(device.deviceId),
    });
    return { getVideoTracks: () => [track], getTracks: () => [track] };
  };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      mediaDevices: {
        async getUserMedia({ video }) {
          const wanted = video.deviceId ? video.deviceId.exact : first;
          log.asked.push({ wanted, ...video });
          if (wanted === refuse) throw new DOMException('no', 'NotReadableError');
          return open(devices.find(({ deviceId }) => deviceId === wanted));
        },
        enumerateDevices: async () => devices.map(({ capabilities, ...device }) => ({ ...device, getCapabilities: () => capabilities })),
      },
    },
  });
  return log;
}
const realNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
afterEach(() => Object.defineProperty(globalThis, 'navigator', realNavigator));

test('the camera with several lenses is exchanged for the main lens', async () => {
  const log = phone(iPhone, 'Rückkamera (triple)');
  const camera = await Camera.open();
  assert.equal(camera.track.label, 'Rückkamera');
  assert.deepEqual(log.stopped, ['Rückkamera (triple)'], 'the first one is given back');
  for (const { width, height, frameRate } of log.asked) assert.deepEqual([width.ideal, height.ideal, frameRate.ideal], [4032, 3024, 30]);
  assert.equal(camera.nearest, 0.2);
  assert.equal(camera.others.length, 6);
});

test('when the main lens cannot be opened, the first camera is opened again', async () => {
  const log = phone(iPhone, 'Rückkamera (triple)', { refuse: 'Rückkamera' });
  const camera = await Camera.open();
  assert.equal(camera.track.label, 'Rückkamera (triple)');
  assert.deepEqual(log.asked.map(({ wanted }) => wanted), ['Rückkamera (triple)', 'Rückkamera', 'Rückkamera (triple)']);
});

test('a phone with one lens is left as it is', async () => {
  const log = phone([iPhone[0], iPhone[4]], 'Rückkamera');
  await Camera.open();
  assert.equal(log.asked.length, 1);
  assert.deepEqual(log.stopped, []);
});

test('the zoom that was chosen is set as soon as the video plays, and nobody has to wait for ever', async () => {
  const log = phone(iPhone, 'Rückkamera');
  const camera = await Camera.open();
  camera.zoom = 2;
  camera.showIn({ play: async () => {} });
  await camera.isSet;
  assert.equal(log.applied[0].zoom.ideal, 2);
  camera.showIn({ play: () => Promise.reject(new DOMException('stopped', 'AbortError')) });
  await camera.isSet;
  assert.equal(log.applied.length, 1);
});

test('the zoom stays within what the camera can do, and says the size again', async () => {
  const log = phone(iPhone, 'Rückkamera');
  const camera = await Camera.open();
  assert.deepEqual(camera.zooms, [1, 2]);
  await camera.zoomTo(2);
  assert.deepEqual([log.applied[0].zoom.ideal, log.applied[0].width.ideal, log.applied[0].height.ideal], [2, 4032, 3024]);
  await camera.zoomTo(30);
  assert.equal(log.applied.length, 1);

  const plain = { deviceId: 'webcam', kind: 'videoinput', label: 'webcam', capabilities: {} };
  const other = phone([plain], 'webcam');
  const webcam = await Camera.open();
  assert.deepEqual([webcam.zooms, webcam.nearest], [[], 0]);
  await webcam.zoomTo(2);
  assert.equal(other.applied.length, 0);
});
