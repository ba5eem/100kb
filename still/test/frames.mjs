// Photos that are read twice: by reader.test.mjs, with the reader as the page has it, and by native/check.mjs, with a build of the same
// core that ends as soon as an index leaves its table. Both take them from here, so that one cannot change without the other.

import { covered, noisy, photo, planes } from './pictures.mjs';

/** Camera frames of a picture with a dark window over it, in several codings: the light of the window comes out below nothing. */
export const darkFrames = [
  ['black in a frame of limited range', [0, 0, 0], 2, { limited: true }],
  ['nearly black', [0, 0, 3], 5, {}],
  ['black in a frame as older cameras make it', [0, 0, 0], 3, { format: 'I420', bt601: true, limited: true }],
].map(([name, colour, scale, coding]) => ({ name, classIndex: 1, make: () => planes(covered(photo(1, { scale }), { share: 0.4, colour }), coding) }));

/** A screenshot of the largest picture with a grey window over a fifth of it. */
export const fifthHidden = {
  name: 'a fifth of the picture is hidden',
  classIndex: 0,
  make: () => covered(photo(0), { share: 0.45, colour: [128, 128, 128] }),
};

/** A small photo with noise as strong as the light itself. */
export const muchNoise = {
  name: 'noise as strong as the light',
  classIndex: 5,
  make: () => noisy(photo(5, { scale: 1.5 }), 150),
};
