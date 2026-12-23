import { test } from 'node:test';
import { CLASSES } from '../js/lux.js';
import { comesBack, newReader } from './pictures.mjs';

const reader = await newReader();
for (const index of [0, 1]) test(`class ${index}, ${CLASSES[index].bytes} bytes, comes back`, () => comesBack(reader, index));
