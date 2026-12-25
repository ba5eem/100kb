#include "include/lux.h"
#include <stddef.h>
#ifdef __wasm__  // no C library in the browser
#define memcpy __builtin_memcpy
#define memset __builtin_memset
#else
#include <string.h>
#endif
#include "tables.h"

#define SIDE LUX_SIDE
#define CELLS (SIDE * SIDE)
#define FINE 3  // samples per module in each direction
#define PAD 1   // modules sampled outside the code
#define GRID ((SIDE + 2 * PAD) * FINE)
#define DATA 137823     // modules that carry data
#define Z 1520          // size of a circulant of the error-correcting code
#define PER 272         // columns of the code for each bit that a colour shows
#define COLS (3 * PER)  // at most

#define KERNEL __attribute__((noinline)) static  // small and called often: browsers then switch to their fast version early

typedef float v4 __attribute__((vector_size(16), aligned(4)));
typedef uint8_t b4 __attribute__((vector_size(4), aligned(1)));
typedef uint8_t b8 __attribute__((vector_size(8), aligned(1)));
#define VF 8
typedef float vf __attribute__((vector_size(4 * VF), aligned(4)));
typedef int32_t vi __attribute__((vector_size(4 * VF), aligned(4)));

static inline float absf(float x) { return __builtin_fabsf(x); }
static inline float minf(float a, float b) { return a < b ? a : b; }
static inline float maxf(float a, float b) { return a > b ? a : b; }
static inline float rootf(float x) { return __builtin_sqrtf(x > 0 ? x : 0); }
static inline int mini(int a, int b) { return a < b ? a : b; }
static inline int maxi(int a, int b) { return a > b ? a : b; }
static inline float fexp(float x) {  // e^x, good to 0.01 %, 0 for very small x
  if (x < -80) return 0;
  if (x > 80) x = 80;
  float t = x * 1.44269504f, f = __builtin_floorf(t), r = (t - f) * 0.69314718f;
  union {
    int32_t i;
    float f;
  } u;
  u.i = ((int32_t)f + 127) << 23;
  return u.f * (1 + r * (1 + r * (0.5f + r * (0.16666667f + r * (0.0416667f + r * 0.0085f)))));
}
static inline float flog(float x) {
  union {
    float f;
    int32_t i;
  } u;
  u.f = x > 1e-30f ? x : 1e-30f;
  int e = (u.i >> 23) - 127;
  u.i = (u.i & 0x7fffff) | 0x3f800000;
  float m = u.f;
  if (m > 1.41421356f) {
    m *= 0.5f;
    e++;
  }
  float s = (m - 1) / (m + 1), q = s * s;
  return 2 * s * (1 + q * (0.33333333f + q * (0.2f + q * 0.142857f))) + e * 0.69314718f;
}

// ---- pseudo-random numbers: SplitMix32, easy to write in any language
typedef struct {
  uint32_t s;
} prng;
static uint32_t next(prng *p) {
  uint32_t z = (p->s += 0x9E3779B9u);
  z = (z ^ (z >> 16)) * 0x21F0AAADu;
  z = (z ^ (z >> 15)) * 0x735A2D97u;
  return z ^ (z >> 15);
}

// ---- the layout
enum { IS_DATA, IS_PILOT, IS_FIXED };
static uint8_t kind[CELLS], fixedLevel[CELLS];  // what a module is; the level of the fixed ones
static int32_t dataCell[DATA], pilotCell[4000];
static int pilots;
static uint8_t pilotLevel[LUX_CLASSES][4000][3];
static int32_t slotOf[3][PER * Z];  // which place (module * 3 + colour) a bit goes to, for each strength of bit
// What a level is on the screen, and how much light that is, for 1, 2 and 3 bits per colour. With fewer than 8 levels each one is listed
// two or four times: then the same sums work for all.
static const uint8_t codes[4][8] = {
    {0}, {0, 0, 0, 0, 255, 255, 255, 255}, {0, 0, 149, 149, 209, 209, 255, 255}, {0, 88, 130, 162, 189, 213, 235, 255}};
static const float lights[4][8] = {
    {0}, {0, 0, 0, 0, 1, 1, 1, 1}, {0, 0, .3005f, .3005f, .6376f, .6376f, 1, 1}, {0, .0968f, .2224f, .3618f, .5110f, .6678f, .8311f, 1}};
static const uint8_t ungray8[8] = {0, 1, 3, 2, 7, 6, 4, 5};
static uint8_t ready;

static void layout(void) {
  if (ready) return;
  ready = 1;
  int n = 0;
  pilots = 0;
  for (int y = 0; y < SIDE; y++)
    for (int x = 0; x < SIDE; x++) {
      int i = y * SIDE + x, u = mini(x, SIDE - 1 - x), v = mini(y, SIDE - 1 - y);
      if (u < 18 && v < 18) {
        int a = 2 * u - 17, b = 2 * v - 17;
        a = maxi(a < 0 ? -a : a, b < 0 ? -b : b);
        kind[i] = IS_FIXED;
        fixedLevel[i] = (a < 6 || (a > 10 && a < 14)) ? 0 : 7;
      } else if (!u || !v) {
        kind[i] = IS_FIXED;
        fixedLevel[i] = 7;
      } else if (x % 6 == 3 + y / 6 % 2 && y % 6 == 3 + x / 6 % 2 && !(u < 24 && v < 24)) {  // odd and even places equally often
        kind[i] = IS_PILOT;
        pilotCell[pilots++] = i;
      } else {
        kind[i] = IS_DATA;
        dataCell[n++] = i;
      }
    }
  static const uint8_t mix[8] = {0, 7, 0, 7, 0, 7, 2, 5};
  for (int c = 0; c < LUX_CLASSES; c++) {
    prng r = {0x4C555831u + (uint32_t)c};
    for (int k = 0; k < pilots; k++)
      for (int j = 0; j < 3; j++) pilotLevel[c][k][j] = mix[next(&r) >> 29];
  }
  static int32_t all[3 * DATA];
  for (int w = 0; w < 3; w++) {
    prng r = {0x51A7u + (uint32_t)w};
    for (int i = 0; i < 3 * DATA; i++) all[i] = i;
    for (int i = 3 * DATA - 1; i > 0; i--) {
      int j = (int)(((uint64_t)next(&r) * (uint32_t)(i + 1)) >> 32), t = all[i];
      all[i] = all[j];
      all[j] = t;
    }
    memcpy(slotOf[w], all, sizeof slotOf[w]);
  }
}

// ---- the error-correcting code: Z x Z circulants, checks in q layers, check bits chained one to the next
typedef struct {
  int bits, cols, kb, q, edges;
  uint8_t level[COLS];
  uint16_t rowStart[COLS + 1];
  uint16_t group[LUX_PAIRS], shift[LUX_PAIRS];
  uint16_t rank[COLS];
} graph;
static graph G[LUX_CLASSES];
static uint8_t graphReady[LUX_CLASSES];
static const graph *codeOf(int c) {
  graph *g = &G[c];
  if (graphReady[c]) return g;
  graphReady[c] = 1;
  const uint16_t *t = lux_tables[c];
  g->bits = t[0];
  g->cols = PER * g->bits;
  g->kb = t[1];
  g->q = g->cols - g->kb;
  t += 2;
  for (int i = 0; i < g->cols; i++) g->level[i] = (uint8_t)(t[i / 8] >> (2 * (i % 8)) & 3);
  t += g->cols / 8;
  for (int w = 0; w < g->bits; w++) {
    int n = 0;
    for (int i = 0; i < g->cols; i++)
      if (g->level[i] == w) g->rank[i] = (uint16_t)n++;
  }  // (clang 18 miscompiles the shorter way, with a counter per level)
  // the table lists, layer by layer, how many columns meet there and which, with their shifts
  int n = 0;
  for (int r = 0; r < g->q; r++) {
    g->rowStart[r] = (uint16_t)n;
    int k = *t++;
    for (int i = 0; i < k; i++) {
      g->group[n] = *t++;
      g->shift[n++] = *t++;
    }
  }
  g->rowStart[g->q] = (uint16_t)n;
  g->edges = n;
  return g;
}
int lux_class_count(void) { return LUX_CLASSES; }
int lux_class_bytes(int c) { return codeOf(c)->kb * Z / 8; }

static uint8_t bitsOf[COLS * Z], cellBits[3 * DATA];
static void scramble(uint8_t *p, int n) {
  prng r = {0x7E57AB1Eu};
  for (int i = 0; i < n; i++) p[i] ^= (uint8_t)(next(&r) >> 24);
}

int lux_encode(int c, const uint8_t *payload, uint8_t *rgb) {
  if (c < 0 || c >= LUX_CLASSES) return 0;
  layout();
  const graph *g = codeOf(c);
  int K = g->kb * Z, m = g->bits;
  prng r = {0x7E57AB1Eu};
  for (int i = 0; i < K / 8; i++) {
    uint8_t b = payload[i] ^ (uint8_t)(next(&r) >> 24);
    for (int j = 0; j < 8; j++) bitsOf[i * 8 + j] = b >> (7 - j) & 1;
  }
  uint8_t acc = 0;
  for (int t = 0; t < Z; t++)
    for (int l = 0; l < g->q; l++) {
      for (int e = g->rowStart[l]; e < g->rowStart[l + 1]; e++) acc ^= bitsOf[g->group[e] * Z + (t + g->shift[e]) % Z];
      bitsOf[K + l * Z + t] = acc;
    }
  prng f = {0xF111u};
  for (int i = 0; i < 3 * DATA; i++) cellBits[i] = (uint8_t)(next(&f) >> (32 - m));  // places that no bit uses
  for (int i = 0; i < g->cols; i++) {
    int w = m - 1 - g->level[i];
    const int32_t *s = slotOf[g->level[i]] + g->rank[i] * Z;
    for (int t = 0; t < Z; t++) {
      uint8_t *p = cellBits + s[t];
      *p = (uint8_t)((*p & ~(1 << w)) | bitsOf[i * Z + t] << w);
    }
  }
  for (int i = 0; i < CELLS; i++)
    if (kind[i] == IS_FIXED) memset(rgb + 3 * i, codes[3][fixedLevel[i]], 3);
  for (int k = 0; k < pilots; k++)
    for (int j = 0; j < 3; j++) rgb[3 * pilotCell[k] + j] = codes[3][pilotLevel[c][k][j]];
  for (int i = 0; i < DATA; i++)
    for (int j = 0; j < 3; j++) rgb[3 * dataCell[i] + j] = codes[m][ungray8[cellBits[3 * i + j]] << (3 - m)];
  return 1;
}
#include "read.h"
