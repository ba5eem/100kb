// QR symbol arithmetic needed to size AGQR frames. Error-correction level L only: the screen-to-camera
// channel loses whole frames (blur, two frames blended in one exposure), not parts of a symbol, and
// whole-frame loss is what the fountain code is for. Level L leaves the most room for data.

// Data codewords per version at level L (ISO/IEC 18004:2015, table 7). Index = version, 1..40.
const DATA_CODEWORDS_L = [
  0, 19, 34, 55, 80, 108, 136, 156, 194, 232, 274, 324, 370, 428, 461, 523, 589, 647, 721, 795, 861,
  932, 1006, 1094, 1174, 1276, 1370, 1468, 1531, 1631, 1735, 1843, 1955, 2071, 2191, 2306, 2434, 2566,
  2702, 2812, 2956,
];

export const MIN_VERSION = 1;
export const MAX_VERSION = 40;
export const QUIET_ZONE_MODULES = 4;

function assertVersion(version) {
  if (!Number.isInteger(version) || version < MIN_VERSION || version > MAX_VERSION) {
    throw new RangeError(`QR version must be an integer 1..40, got ${version}`);
  }
}

/** Modules along one side of the symbol, without the quiet zone. */
export function modulesPerSide(version) {
  assertVersion(version);
  return 17 + 4 * version;
}

/** Modules along one side including the 4-module quiet zone on both sides. */
export function modulesWithQuietZone(version) {
  return modulesPerSide(version) + 2 * QUIET_ZONE_MODULES;
}

/** How many decimal digits one numeric-mode segment can hold at level L. */
export function numericCapacity(version) {
  assertVersion(version);
  const countBits = version <= 9 ? 10 : version <= 26 ? 12 : 14;
  const bits = DATA_CODEWORDS_L[version] * 8 - 4 - countBits; // minus mode indicator and character count
  const spare = bits % 10;
  return Math.floor(bits / 10) * 3 + (spare >= 7 ? 2 : spare >= 4 ? 1 : 0);
}
