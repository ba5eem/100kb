// Draws the picture of a file, as the sender page does.
//
//   node still/sim/draw.mjs file out            writes out.png, and out.bin with the payload that a reader must find in it
//   node still/sim/draw.mjs --test-file out     the same for the file that the sender page shows when it opens
//
// The second one draws the very picture that the page shows. It is also still/example.png.

import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { constants, deflateRawSync, deflateSync } from 'node:zlib';
import { SIDE, drawPicture } from '../js/lux.js';
import { MAX_PAYLOAD, packPayload } from '../js/payload.js';
import { encodePng } from '../sender/src/png.js';
import { TEST_FILE_NAME, testBytes } from '../sender/src/test-file.js';

const [file, out] = process.argv.slice(2);
if (!out) {
  console.error('usage: node still/sim/draw.mjs file|--test-file out');
  process.exit(2);
}
const [content, name] = file === '--test-file' ? [testBytes(), TEST_FILE_NAME] : [new Uint8Array(readFileSync(file)), basename(file)];
// The page has no better type for the test file, and a file from a disk has one only in a browser.
const { fits, needed, classIndex, payload } = packPayload({ content, name, mime: 'application/octet-stream', deflated: new Uint8Array(deflateRawSync(content, { level: 9 })) });
if (!fits) {
  console.error(`${file} needs ${needed} bytes, and the largest picture holds ${MAX_PAYLOAD}`);
  process.exit(1);
}
// There is nothing in it that repeats, so only the lengths of the codes can save something.
const compress = (rows) => deflateSync(rows, { level: 9, strategy: constants.Z_HUFFMAN_ONLY });
writeFileSync(`${out}.png`, encodePng(drawPicture(classIndex, payload), SIDE, SIDE, compress));
writeFileSync(`${out}.bin`, payload);
console.log(`${out}.png: class ${classIndex}, ${payload.length} bytes`);
