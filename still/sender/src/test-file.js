// The file that the page shows when it opens is the hardest case: 100 KiB that cannot be compressed. The other one, a third of its size,
// tells whether a phone and a screen get along at all when that does not get through.

export const TEST_FILE_NAME = 'test-100KiB.bin';
export const EASY_FILE_NAME = 'test-32KiB.bin';
export const EASY_FILE_SIZE = 32768;

/** The same bytes on every machine, and the same as in the sender of the animated code, so their SHA-256 is known. */
export function testBytes(size = 102400) {
  const out = new Uint8Array(size);
  let x = 2026;
  for (let i = 0; i < out.length; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    out[i] = x >>> 24;
  }
  return out;
}
