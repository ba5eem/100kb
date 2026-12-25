// Writes the graphs of the error-correcting codes (the .json files here) as tables for the C core and for the JavaScript encoder.
//
//   node still/graphs/build-tables.mjs           writes core/tables.h and js/tables.js
//   node still/graphs/build-tables.mjs --check   fails if the committed files are not what the graphs give

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const NAMES = ['3-540', '3-450', '2-360', '2-270', '1-180', '1-90']; // bits per colour, columns of content; largest class first
const CIRCULANT = 1520;
const COLUMNS_PER_BIT = 272;

const tables = NAMES.map((name) => {
  const { Z, kb, q, level, edges } = JSON.parse(readFileSync(join(here, `${name}.json`), 'utf8'));
  const bits = level.length / COLUMNS_PER_BIT;
  if (Z !== CIRCULANT || kb + q !== level.length || edges.length !== kb) throw new Error(`${name}: not a graph of this format`);
  for (let w = 0; w < bits; w++) if (level.filter((l) => l === w).length !== COLUMNS_PER_BIT) throw new Error(`${name}: strengths are uneven`);
  const isWithin = (value, count) => Number.isInteger(value) && value >= 0 && value < count;
  if (!edges.flat().every(([layer, shift]) => isWithin(layer, q) && isWithin(shift, Z))) throw new Error(`${name}: a layer or a shift is out of range`);
  const layers = Array.from({ length: q }, () => []);
  edges.forEach((list, column) => list.forEach(([layer, shift]) => layers[layer].push(column, shift)));
  for (const layer of layers) if (new Set(layer.filter((_, i) => i % 2 === 0)).size !== layer.length / 2) throw new Error(`${name}: a column meets a layer twice`);
  // numbers of 16 bits: bits, content columns, strengths (8 to a number), then for each layer its length and its pairs
  const numbers = [bits, kb];
  for (let i = 0; i < level.length; i += 8) numbers.push(level.slice(i, i + 8).reduce((sum, w, j) => sum + (w << (2 * j)), 0));
  for (const layer of layers) numbers.push(layer.length / 2, ...layer);
  return { numbers, pairs: edges.flat().length + 2 * q, widest: Math.max(...layers.map((layer) => layer.length / 2)) + 2 };
});
// What the reader needs room for. Each check bit meets two layers, its own and the next.
const PAIRS = Math.max(...tables.map(({ pairs }) => pairs));
const WIDEST = Math.max(...tables.map(({ widest }) => widest));

const wrap = (text, width = 150) => text.replace(new RegExp(`(.{1,${width}})(,|$)`, 'g'), '$1$2\n').trimEnd();
const NOTE = 'Made by still/graphs/build-tables.mjs from the graphs next to it. Do not edit.';

const header = `// ${NOTE}
#define LUX_CLASSES ${tables.length}
#define LUX_PAIRS ${PAIRS}  // the most pairs of a column and a layer that a code has, check bits included
#define LUX_WIDEST ${WIDEST}  // the most columns that meet in a layer, its two check bits included
${tables
  .map(({ numbers }, i) => `static const uint16_t lux_table${i}[${numbers.length}] = {\n${wrap(numbers.join(','))}};\n`)
  .join('')}static const uint16_t *const lux_tables[LUX_CLASSES] = {${tables.map((_, i) => `lux_table${i}`).join(', ')}};\n`;

const base64 = (numbers) => Buffer.from(Uint16Array.from(numbers).buffer).toString('base64');
const script = `// ${NOTE}
// Each text is a list of 16-bit numbers (little-endian, base64): bits per colour, columns of content, the strength of every
// column (2 bits each, 8 to a number), then for each layer how many pairs it has, and the pairs: column, shift.

const TEXTS = [
${tables.map(({ numbers }) => `  '${base64(numbers)}',`).join('\n')}
];

function unpack(text) {
  const raw = atob(text);
  const numbers = [];
  for (let i = 0; i < raw.length; i += 2) numbers.push(raw.charCodeAt(i) | (raw.charCodeAt(i + 1) << 8));
  const [bits, info] = numbers;
  const columns = ${COLUMNS_PER_BIT} * bits;
  const strength = [];
  for (let i = 0; i < columns; i++) strength.push((numbers[2 + (i >> 3)] >> (2 * (i & 7))) & 3);
  const layers = [];
  for (let at = 2 + columns / 8; at < numbers.length; at += 1 + 2 * numbers[at]) layers.push(numbers.slice(at + 1, at + 1 + 2 * numbers[at]));
  return { bits, info, strength, layers };
}

/** The error-correcting codes, largest content first. */
export const GRAPHS = TEXTS.map(unpack);
`;

for (const [path, text] of [[join(here, '../core/tables.h'), header], [join(here, '../js/tables.js'), script]]) {
  if (process.argv.includes('--check')) {
    if (readFileSync(path, 'utf8') !== text) throw new Error(`${path} is out of date: run node still/graphs/build-tables.mjs`);
  } else writeFileSync(path, text);
}
console.log(process.argv.includes('--check') ? 'tables are up to date' : `wrote ${tables.length} tables`);
