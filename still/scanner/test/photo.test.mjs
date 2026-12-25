import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MOST_PIXELS, kindOf, scaleFor, viewsOf } from '../src/photo.js';

test('wherever a picture is in a screenshot, one of the views shows all of it, large enough to be found', () => {
  for (const [width, height] of [[3440, 1440], [3840, 2160], [2752, 2064], [1290, 9000], [8064, 6048], [12000, 4000]]) {
    const views = viewsOf(width, height);
    for (const { x, y, width: w, height: h, scale } of views) {
      assert.ok(x >= 0 && y >= 0 && x + w <= width && y + h <= height, 'views stay inside of the photo');
      assert.ok(w * scale <= 2048.5 && h * scale <= 2048.5);
    }
    for (const size of [1, 1.5, 2, 3, 5, 9]) {
      const side = 380 * size;
      if (side > Math.min(width, height)) continue;
      for (let i = 0; i <= 20; i++) {
        for (let j = 0; j <= 20; j++) {
          const x = (i / 20) * (width - side);
          const y = (j / 20) * (height - side);
          const isSeen = views.some((v) => x >= v.x && y >= v.y && x + side <= v.x + v.width && y + side <= v.y + v.height && (size * v.scale >= 1.2 || v.scale === 1));
          assert.ok(isSeen, `${width}x${height}: a picture at ${size} pixels, ${Math.round(x)}, ${Math.round(y)}`);
        }
      }
    }
  }
});

test('the first view is the whole photo, and a photo of a camera is not searched for hopelessly small pictures', () => {
  const [first] = viewsOf(8064, 6048);
  assert.deepEqual([first.x, first.y, first.width, first.height], [0, 0, 8064, 6048]);
  assert.equal(viewsOf(4032, 3024, { isPhoto: true }).length, 1);
  assert.ok(viewsOf(5712, 4284, { isPhoto: true }).length <= 13);
  assert.ok(viewsOf(8064, 6048, { isPhoto: true }).length <= 13);
});

test('in a photo of a camera the picture may lie at any angle, also across the seams of the views', () => {
  for (const [width, height] of [[4032, 3024], [5712, 4284], [8064, 6048], [4284, 5712]]) {
    const views = viewsOf(width, height, { isPhoto: true });
    for (const size of [2.4, 3, 3.3, 3.8, 4.4, 4.7, 6]) {
      const side = 380 * size * Math.SQRT2; // turned by 45 degrees
      if (side > Math.min(width, height)) continue;
      for (let i = 0; i <= 40; i++) {
        for (let j = 0; j <= 40; j++) {
          const x = (i / 40) * (width - side);
          const y = (j / 40) * (height - side);
          const isSeen = views.some((v) => x >= v.x && y >= v.y && x + side <= v.x + v.width && y + side <= v.y + v.height && size * v.scale >= 1.19);
          assert.ok(isSeen, `${width}x${height}: a picture at ${size} pixels, ${Math.round(x)}, ${Math.round(y)}`);
        }
      }
    }
  }
});

test('the search has an end, however large the photo is', () => {
  for (const [width, height] of [[20000, 20000], [60000, 60000], [200000, 300]]) {
    const views = viewsOf(width, height);
    assert.ok(views.length >= 1 && views.length <= 120, `${width}x${height}: ${views.length}`);
  }
});

test('the area of the picture keeps all detail unless there is more than helps, or more than fits', () => {
  assert.equal(scaleFor({ width: 3024, height: 3024 }, 7.3), 1);
  assert.equal(scaleFor({ width: 800, height: 800 }, 2), 1);
  assert.equal(scaleFor({ width: 4500, height: 2000 }, 10), 0.8);
  const scale = scaleFor({ width: 6000, height: 6000 }, 7.9);
  assert.ok(6000 * scale * 6000 * scale <= MOST_PIXELS * 1.0001);
});

test('what a file is, by its first bytes', () => {
  const bytes = (...parts) => Uint8Array.from(parts.flatMap((part) => (typeof part === 'string' ? Array.from(part, (c) => c.charCodeAt(0)) : part)));
  assert.equal(kindOf(bytes([0xff, 0xd8, 0xff, 0xe0, 0, 16], 'JFIF')), 'JPEG');
  assert.equal(kindOf(bytes([0x89], 'PNG\r\n', [0x1a, 0x0a], [0, 0, 0, 13])), 'PNG');
  assert.equal(kindOf(bytes([0, 0, 0, 36], 'ftypheic')), 'HEIC');
  assert.equal(kindOf(bytes([0, 0, 0, 36], 'ftypmif1')), 'HEIC');
  assert.equal(kindOf(bytes('MM', [0, 42, 0, 0])), 'TIFF');
  assert.equal(kindOf(bytes('RIFF', [1, 2, 3, 4], 'WEBPVP8 ')), 'WebP');
  assert.equal(kindOf(bytes('%PDF-1.7')), '');
  assert.equal(kindOf(new Uint8Array(0)), '');
});
