// Reads simulated camera frames with the reader and says how far it got.
//
//   node still/sim/read-shots.mjs out/ [payload]     out/ comes from shoot.py; payload: the file that must come out
//
// Exits with 1 when the content does not come out, or is wrong.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ADDED, StillReader } from '../js/reader.js';

const [folder, expected] = process.argv.slice(2);
const { format, bt601, limited, shots } = JSON.parse(readFileSync(join(folder, 'shots.json'), 'utf8'));
const reader = await StillReader.create(readFileSync(new URL('../core/lux.wasm', import.meta.url)));
let done = false;
for (const { file, width, height } of shots) {
  const data = readFileSync(join(folder, file));
  const layout = [{ offset: 0, stride: width }, { offset: width * height, stride: width }];
  const started = performance.now();
  const state = reader.addPlanes(data, { format, width, height, layout, bt601, limited });
  const added = performance.now();
  done = state === ADDED && reader.solve();
  const { scale, match, bits, need, count, sharpness, classIndex } = reader.info;
  console.log(
    `${file}: state ${state}, ${scale.toFixed(2)} px per module, match ${match.toFixed(2)}, class ${classIndex}, photo ${count}, ${bits.toFixed(2)} of ${need.toFixed(2)} bits, ` +
    `sharpness ${Object.values(sharpness).map((v) => v.toFixed(2)).join(' ')}, add ${(added - started).toFixed(0)} ms, solve ${(performance.now() - added).toFixed(0)} ms${done ? ', read' : ''}`,
  );
  if (done) break;
}
if (done && expected && Buffer.compare(Buffer.from(reader.payload()), readFileSync(expected))) {
  console.log('but the content is wrong');
  done = false;
}
process.exit(done ? 0 : 1);
