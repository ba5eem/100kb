// The smallest zip file there is: one file, not compressed. claude.ai saves only files with certain extensions;
// a zip is one of them, and it keeps the name and the bytes of the file inside. The Files app opens it with a tap.

import { crc32, utf8 } from '../../sender/src/core/bytes.js';

/** MS-DOS date and time, as zip files store them. */
function dosTime(date) {
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  const day = ((Math.max(1980, date.getFullYear()) - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return { time, day };
}

/**
 * @param {string} name
 * @param {Uint8Array} bytes
 * @param {Date} [modified]
 * @returns {Uint8Array}
 */
export function zipOf(name, bytes, modified = new Date()) {
  const nameBytes = utf8(name);
  const { time, day } = dosTime(modified);
  const crc = crc32(bytes);
  // The fields that the local header and the central directory have in common.
  const describe = (view, at) => {
    view.setUint16(at, 20, true); // version needed to extract: 2.0
    view.setUint16(at + 2, 0x0800, true); // the name is UTF-8
    view.setUint16(at + 4, 0, true); // method: stored
    view.setUint16(at + 6, time, true);
    view.setUint16(at + 8, day, true);
    view.setUint32(at + 10, crc, true);
    view.setUint32(at + 14, bytes.length, true);
    view.setUint32(at + 18, bytes.length, true);
    view.setUint16(at + 22, nameBytes.length, true);
  };
  const localLength = 30 + nameBytes.length;
  const directoryLength = 46 + nameBytes.length;
  const out = new Uint8Array(localLength + bytes.length + directoryLength + 22);

  const local = new DataView(out.buffer, 0, localLength);
  local.setUint32(0, 0x04034b50, true);
  describe(local, 4);
  out.set(nameBytes, 30);
  out.set(bytes, localLength);

  const directoryAt = localLength + bytes.length;
  const directory = new DataView(out.buffer, directoryAt, directoryLength);
  directory.setUint32(0, 0x02014b50, true);
  directory.setUint16(4, 0x031e, true); // made by: Unix, zip 3.0
  describe(directory, 6);
  directory.setUint32(38, 0o100644 * 0x10000, true); // an ordinary file
  out.set(nameBytes, directoryAt + 46);

  const end = new DataView(out.buffer, directoryAt + directoryLength);
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, 1, true); // one file on this disk
  end.setUint16(10, 1, true); // one in total
  end.setUint32(12, directoryLength, true);
  end.setUint32(16, directoryAt, true);
  return out;
}
