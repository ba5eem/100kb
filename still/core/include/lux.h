// One still picture, 380 x 380 pixels, that holds up to 102,600 bytes. Every pixel shows one of 8 (or 4, or 2) levels of light in
// red, green and blue. The format is described in ../FORMAT.md. There is one reader per process: call it from one thread at a time.
#ifndef LUX_H
#define LUX_H
#include <stdint.h>
#define LUX_SIDE 380
#define LUX_BYTES 102600  // the most a picture holds
#ifdef __cplusplus
extern "C" {
#endif

// ---- writing: pictures come in several sizes of content ("classes"), 0 holds the most
int lux_class_count(void);
int lux_class_bytes(int cls);
int lux_encode(int cls, const uint8_t *payload, uint8_t *rgb);  // payload: lux_class_bytes(cls) bytes; rgb: 380 x 380 x 3 bytes; 1: drawn

// ---- reading: photos, screenshots or camera frames of ONE picture are added up until its content comes out. With the first good photo of
// another picture the sum starts over: LUX_COUNT goes back to 1. So it does with a photo of the same picture that shows more than the sum,
// but cannot be fitted to it, because the photos so far are too blurred
void lux_reset(void);  // forget everything that has been added
enum {
  LUX_NOTHING = 0,  // no picture found
  LUX_SEEN = 1,     // the corner marks are there, but the rest cannot be made out: too small or too blurred
  LUX_ADDED = 2,    // added: try lux_solve
  LUX_POOR = 3,     // the picture is there, but this photo is too poor to help: not added
};
int lux_add(const uint8_t *rgba, int width, int height, int stride);  // 8 bits per colour, stride in bytes

// The same for a camera frame in planes, 4:2:0: brightness, and Cb and Cr at half the width and height. This reads better than the same
// frame converted to RGB. cstep: bytes from one Cb to the next, 2 where Cb and Cr take turns (NV12), 1 where they are planes of their own.
enum { LUX_BT601 = 1, LUX_LIMITED = 2 };  // flags: colour matrix (otherwise BT.709), 16..235 instead of 0..255
int lux_add_planes(const uint8_t *y, int width, int height, int stride, const uint8_t *cb, const uint8_t *cr, int cstride, int cstep,
                   int flags);

// 1: done, the content is there. 0: add more. The filter and the error correction take turns: none to 4 for most photos, about fifteen for
// one far out of focus that can just be read. effort 1, 2, 3: more photos will follow, so a try ends as soon as it is not getting there fast, and
// after 3, 7 or 31 turns at the latest. 4: nothing else will come, so it goes on for as long as it gets anywhere at all, up to 31 turns.
int lux_solve(int effort);
// The WebAssembly build imports a function env.lux_turn(turn) and calls it from lux_solve as a sign of life: with 0 when it has found
// that there is a chance, and after each turn with the number of turns so far. LUX_BITS is up to date then.
const uint8_t *lux_payload(void);  // the content, lux_class_bytes(info[LUX_CLASS]) bytes

// What the reader has seen, for the screen and for tests
enum {
  LUX_STATE,  // result of the last lux_add
  LUX_SCALE,  // camera pixels per module of the picture
  LUX_MATCH,  // how well the last photo fits the known colours of the reference modules, 0..1. Low when it is blurred or taken from afar
  LUX_BITS,   // how many bits per module got through at the last lux_solve; the content takes LUX_NEED of them. A blurred photo starts up
              // to a bit below that, and gets there turn by turn. A try can end a little above without the content: the error correction
              // takes some percent more than the least. And well above, when much of the picture is hidden
  LUX_COUNT,  // photos added
  LUX_ROUNDS,
  LUX_CLASS,
  LUX_TURN,
  LUX_MARKS,
  LUX_SCATTER,
  LUX_CORNERS,  // 8 numbers: x, y of the middles of the four corner marks in the last photo, clockwise from the upper left
  LUX_NEED = 18,
  LUX_FAILING,
  LUX_DRIFT,
  LUX_SHARPNESS,  // 3 numbers, for red, green and blue: how much of the contrast between modules has arrived, 0..1
  LUX_HIDDEN = 24,  // the share of the reference modules that the last lux_solve took for hidden behind something, 0..1
  LUX_NUMBERS = 32
};
const float *lux_info(void);

#ifdef __cplusplus
}
#endif
#endif
