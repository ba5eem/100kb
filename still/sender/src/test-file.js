// The file that the page shows when it opens. It is the hardest case: 100 KiB that cannot be compressed.

export const TEST_FILE_NAME = 'test-100KiB.bin';

/** The same bytes on every machine, and the same as in the sender of the animated code, so their SHA-256 is known. */
export function testBytes() {
  const out = new Uint8Array(102400);
  let x = 2026;
  for (let i = 0; i < out.length; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    out[i] = x >>> 24;
  }
  return out;
}
