// ---- 4. a filter that learns what this camera does to this screen, and undoes it ------------------------------------------
#define FMAX 528
// The numbers the filter looks at, for each module: first the light around its middle (L0 numbers), then PLACE_LIGHT for each colour that
// say how this light counts on each side of the picture; from F0 on what its neighbours most probably show (N0 numbers), and PLACE_NEXT for
// each colour that say the same about them; and one that is always 1, number F1. See gather.
enum { PLACE_LIGHT = 16, PLACE_NEXT = 14 };
static int F0, F1, L0, N0;
static int lightAt[3][13], nextAt[3][8];  // which numbers are the light at the middle and around it, and the eight nearest neighbours
// Numbers found by trying them on many simulated photos. In a test library (LUX_TEST) they can be changed: ../sim/measure.py.
enum {
  ROUNDS_FIRST,      // rounds of learning and guessing without the neighbours
  ROUNDS_MOST,       // rounds with them, at most
  WORTHWHILE,        // another round, if the last one has gained this many bits
  HOPELESS,          // no error correction, if this many bits are missing
  REPAIRS,           // rounds of error correction before the filter learns again
  PATIENCE,          // so many times light and error correction help each other before it is asked whether they still get anywhere:
  STUCK,             // two times later, this share of the failing checks must be gone
  PATIENCE_LIVE,     // the same when more photos will follow: a try that will not get there should end soon,
  STUCK_LIVE,        // and those that do get there lose a fifth of the failing checks and more every two times
  REACH,             // the filter looks this far (squared, in thirds of a module): at the light,
  REACH_SQUARES,     // at its square,
  REACH_NEIGHBOURS,  // and at guessed neighbours (squared, in modules)
  RIDGE,             // keeps the filter's weights small
  TRUST,             // how much a guessed module counts for the filter, next to a reference module
  TRUST_HINTED,      // the same with hints from the error correction
  ECHO,              // how much of what a module's own hint brings back from its neighbours is taken out again
  CURVE_WEIGHT,      // the curve through the reference modules counts like this many data modules
  LEAN_LIGHT,        // so many modules speak against a region being brighter than the others,
  LEAN_CONTRAST,     // or having more contrast
  REGION_WHOLE,      // scatter of a region: so many modules of the whole picture count,
  REGION_NEXT,       // and this share of the regions next to it
  ODDS,              // how likely it is, before anything is seen, that something is in front of a module
  AROUND,            // where a reference module is hidden, those within about this many modules are likely to be hidden, too
  LEAK,              // how readily a module counts as hidden when those around it do
  RARE,              // "hidden" explains a module's light no better than "seen" explains light so many times rarer than its likeliest
  SETTINGS
};
#ifndef LUX_TEST
static const
#else
static
#endif
    float set[SETTINGS] = {
        [ROUNDS_FIRST] = 2,  [ROUNDS_MOST] = 10,  [WORTHWHILE] = .04f,     [HOPELESS] = 1.3f,       [REPAIRS] = 12,
        [PATIENCE] = 5,      [STUCK] = .05f,      [PATIENCE_LIVE] = 2,     [STUCK_LIVE] = .1f,      [REACH] = 25,
        [REACH_SQUARES] = 9, [REACH_NEIGHBOURS] = 10, [RIDGE] = 1e-2f,     [TRUST] = .117f,         [TRUST_HINTED] = .2f,
        [ECHO] = .7f,        [CURVE_WEIGHT] = 2000,   [LEAN_LIGHT] = 40,       [LEAN_CONTRAST] = 8,     [REGION_WHOLE] = 20,
        [REGION_NEXT] = .25f, [ODDS] = 1e-4f,     [AROUND] = 3.5f,         [LEAK] = .1f,            [RARE] = 5e-3f,
};
#define BATCH 128
#define ZONES 9
static float out[3][CELLS], guess[3][CELLS];  // light of each module: measured, and the most probable one
static float X[FMAX + 1][BATCH] __attribute__((aligned(64)));
static int where[FMAX];
static const float *plane[FMAX];
static int nextTo[200], nextAside[200];  // where each neighbour is: as a step from module to module, and how many columns to the right
static const float *whose[200];
#define EVERY 7  // a seventh of the modules is enough to learn from
#define HALF(n) ((n) * ((n) + 1) / 2)  // of a table of products, row i from its start up to the diagonal: where row n begins
static double cov[HALF(FMAX + 1)], M[HALF(FMAX + 1)], V[(FMAX + 1) * 3];
static double Vt[3][FMAX + 1];  // products with the three colours to learn
#define FOLDS 8                 // see learn
static double Mfold[FOLDS][HALF(FMAX + 1)], Vfold[FOLDS][3][FMAX + 1], work[HALF(FMAX + 1)];
static int32_t foldCell[FOLDS][4000 / FOLDS + 1], foldPilot[FOLDS][4000 / FOLDS + 1];
static int foldSize[FOLDS];
static int32_t useCell[CELLS], learnCell[CELLS / EVERY + 1];
static int uses, learns;
static const float *light;  // the levels of the class that is being read, and their mean
static float centreOf;
static int bitsPer;
KERNEL void against(const float *x, int m, double *out) {  // products of one row with the first m rows of X, over a batch
  int j = 0;
  for (; j + 4 <= m; j += 4) {
    const float *a = X[j], *b = X[j + 1], *c = X[j + 2], *d = X[j + 3];
    v4 p = {0}, q = {0}, r = {0}, s = {0};
    for (int i = 0; i < BATCH; i += 4) {
      v4 y = *(const v4 *)(x + i);
      p += y * *(const v4 *)(a + i);
      q += y * *(const v4 *)(b + i);
      r += y * *(const v4 *)(c + i);
      s += y * *(const v4 *)(d + i);
    }
    out[j] += p[0] + p[1] + p[2] + p[3];
    out[j + 1] += q[0] + q[1] + q[2] + q[3];
    out[j + 2] += r[0] + r[1] + r[2] + r[3];
    out[j + 3] += s[0] + s[1] + s[2] + s[3];
  }
  for (; j < m; j++) {
    const float *a = X[j];
    v4 p = {0};
    for (int i = 0; i < BATCH; i += 4) p += *(const v4 *)(x + i) * *(const v4 *)(a + i);
    out[j] += p[0] + p[1] + p[2] + p[3];
  }
}
static int32_t besideCell[CELLS], besideFrom[FOLDS + 1];  // the data modules, sorted by the fold of the reference module next to them
static void plan(float (*sum)[GRID * GRID]) {  // for reading this light
  bitsPer = codeOf(theClass)->bits;
  light = lights[bitsPer];
  centreOf = 0;
  for (int k = 0; k < 8; k++) centreOf += light[k] / 8;
  int n = 0, far = (int)set[REACH], farSquare = (int)set[REACH_SQUARES], ring = (int)set[REACH_NEIGHBOURS];
  for (int p = 0; p < 6; p++)
    for (int b = -5; b <= 5; b++)
      for (int a = -5; a <= 5; a++)
        if (a * a + b * b <= (p < 3 ? far : farSquare) && n + 3 * PLACE_LIGHT < FMAX) {
          where[n] = b * GRID + a;
          plane[n++] = sum[p];
        }
  L0 = n;
  for (int c = 0; c < 3; c++) {
    static const int to[13] = {0, 2, -2, 2 * GRID, -2 * GRID, 3, -3, 3 * GRID, -3 * GRID, 2 + 2 * GRID, 2 - 2 * GRID, -2 + 2 * GRID, -2 - 2 * GRID};
    for (int i = 0; i < L0; i++)
      for (int q = 0; q < 13; q++)
        if (plane[i] == sum[c] && where[i] == to[q]) lightAt[c][q] = i;
  }
  F0 = L0 + 3 * PLACE_LIGHT;
  n = 0;
  for (int c = 0; c < 3; c++)
    for (int b = -4; b <= 4; b++)
      for (int a = -4; a <= 4; a++)
        if ((a || b) && a * a + b * b <= ring && F0 + n + 3 * PLACE_NEXT < FMAX) {
          nextTo[n] = b * SIDE + a;
          nextAside[n] = a;
          whose[n++] = guess[c];
        }
  N0 = n;
  for (int c = 0; c < 3; c++) {
    static const int to[8] = {1, -1, SIDE, -SIDE, SIDE + 1, -SIDE - 1, SIDE - 1, -SIDE + 1};
    for (int i = 0; i < N0; i++)
      for (int q = 0; q < 8; q++)
        if (whose[i] == guess[c] && nextTo[i] == to[q]) nextAt[c][q] = F0 + i;
  }
  F1 = F0 + N0 + 3 * PLACE_NEXT;
  memset(foldSize, 0, sizeof foldSize);
  for (int k = 0; k < pilots; k++) {
    int f = k % FOLDS;
    foldPilot[f][foldSize[f]] = k;
    foldCell[f][foldSize[f]++] = pilotCell[k];
  }
  static uint8_t near1[CELLS], far1[CELLS];
  memset(far1, 255, sizeof far1);
  memset(near1, 0, sizeof near1);
  for (int k = 0; k < pilots; k++) {
    int px = pilotCell[k] % SIDE, py = pilotCell[k] / SIDE;
    for (int y = maxi(0, py - 9); y <= mini(SIDE - 1, py + 9); y++)
      for (int x = maxi(0, px - 9); x <= mini(SIDE - 1, px + 9); x++) {
        int d = (x - px) * (x - px) + (y - py) * (y - py), i = y * SIDE + x;
        if (d < far1[i]) far1[i] = (uint8_t)d, near1[i] = (uint8_t)(k % FOLDS);
      }
  }
  uses = learns = 0;
  int count[FOLDS + 1] = {0};
  for (int i = 0; i < CELLS; i++)
    if (kind[i] != IS_FIXED) {
      if (kind[i] == IS_DATA && (i % SIDE + 3 * (i / SIDE)) % EVERY == 0) learnCell[learns++] = i;
      useCell[uses++] = i;
      if (kind[i] == IS_DATA) count[near1[i] + 1]++;
    }
  for (int f = 0; f < FOLDS; f++) besideFrom[f + 1] = count[f + 1] += count[f];
  for (int i = 0; i < CELLS; i++)
    if (kind[i] == IS_DATA) besideCell[count[near1[i]]++] = i;
}
KERNEL void gather(const int32_t *cells, int n, int neighbours) {  // one batch of modules, a row for each number
  int at[BATCH];
  for (int k = 0; k < n; k++) at[k] = fineIndex(cells[k]);
  for (int f = 0; f < L0; f++) {
    const float *p = plane[f] + where[f];
    float *x = X[f];
    for (int k = 0; k < n; k++) x[k] = p[at[k]];
    for (int k = n; k < BATCH; k++) x[k] = 0;
  }
  float px[BATCH], py[BATCH];  // where each module is, from -1 to 1
  int column[BATCH];
  for (int k = 0; k < BATCH; k++) {
    column[k] = k < n ? cells[k] % SIDE : 0;
    px[k] = k < n ? column[k] * (2.f / SIDE) - 1 : 0;
    py[k] = k < n ? cells[k] / SIDE * (2.f / SIDE) - 1 : 0;
  }
  int o = L0;
  for (int c = 0; c < 3; c++, o += PLACE_LIGHT) {
    const float *q[13];
    for (int i = 0; i < 13; i++) q[i] = X[lightAt[c][i]];
    for (int k = 0; k < BATCH; k++) {
      float gx = q[1][k] - q[2][k], gy = q[3][k] - q[4][k], lap = q[1][k] + q[2][k] + q[3][k] + q[4][k] - 4 * q[0][k], x = px[k], y = py[k];
      float l3 = q[5][k] + q[6][k] + q[7][k] + q[8][k] - 4 * q[0][k], d2 = q[9][k] + q[10][k] + q[11][k] + q[12][k] - 4 * q[0][k];
      float g3 = q[5][k] - q[6][k], h3 = q[7][k] - q[8][k];
      X[o][k] = x * gx;
      X[o + 1][k] = y * gy;
      X[o + 2][k] = x * gy;
      X[o + 3][k] = y * gx;
      X[o + 4][k] = x * lap;
      X[o + 5][k] = y * lap;
      X[o + 6][k] = x * x * lap;
      X[o + 7][k] = y * y * lap;
      X[o + 8][k] = x * y * lap;
      X[o + 9][k] = x * l3;
      X[o + 10][k] = y * l3;
      X[o + 11][k] = x * d2;
      X[o + 12][k] = y * d2;
      X[o + 13][k] = x * g3;
      X[o + 14][k] = y * h3;
      X[o + 15][k] = (x * x + y * y) * l3;
    }
  }
  int f = F0;
  if (neighbours)
    for (int j = 0; j < N0; j++, f++) {
      const float *g = whose[j];
      int o = nextTo[j], a = nextAside[j];
      for (int k = 0; k < n; k++) {  // around the picture the screen is white, like the picture's outermost modules
        int i = cells[k] + o;
        X[f][k] = 3 * ((unsigned)(column[k] + a) < SIDE && i >= 0 && i < CELLS ? g[i] - centreOf : lights[3][7] - centreOf);
      }
      for (int k = n; k < BATCH; k++) X[f][k] = 0;
    }
  if (neighbours)
    for (int c = 0; c < 3; c++, f += PLACE_NEXT) {
      const float *q[8];
      for (int i = 0; i < 8; i++) q[i] = X[nextAt[c][i]];
      for (int k = 0; k < BATCH; k++) {
        float gx = q[0][k] - q[1][k], gy = q[2][k] - q[3][k], near4 = q[0][k] + q[1][k] + q[2][k] + q[3][k], x = px[k], y = py[k];
        float far4 = q[4][k] + q[5][k] + q[6][k] + q[7][k];
        X[f][k] = x * gx;
        X[f + 1][k] = y * gy;
        X[f + 2][k] = x * gy;
        X[f + 3][k] = y * gx;
        X[f + 4][k] = x * near4;
        X[f + 5][k] = y * near4;
        X[f + 6][k] = x * far4;
        X[f + 7][k] = y * far4;
        X[f + 8][k] = x * x * near4;
        X[f + 9][k] = y * y * near4;
        X[f + 10][k] = x * y * near4;
        X[f + 11][k] = x * x * far4;
        X[f + 12][k] = y * y * far4;
        X[f + 13][k] = x * y * far4;
      }
    }
  for (int k = 0; k < BATCH; k++) X[f][k] = k < n ? 1 : 0;
}
// How surely each reference module can be seen, and how likely something is in front of each module: a finger, a cable, the glare of a lamp
static float sure[4000], veil[CELLS], near[CELLS];
static void nothingHidden(void) {
  info[LUX_HIDDEN] = 0;
  memset(near, 0, sizeof near);
  for (int k = 0; k < pilots; k++) sure[k] = 1;
  memset(veil, 0, sizeof veil);
}
static void covariance(void) {
  memset(cov, 0, sizeof cov);
  for (int s = 0; s < learns; s += BATCH) {
    gather(learnCell + s, mini(BATCH, learns - s), 0);
    for (int i = 0; i <= F0; i++) against(X[i], i + 1, cov + HALF(i));
  }
}
KERNEL void add3(const float *x, float a, float b, float c, float *restrict p, float *restrict q, float *restrict r) {
  v4 u = {a, a, a, a}, v = {b, b, b, b}, w = {c, c, c, c};
  for (int i = 0; i < BATCH; i += 4) {
    v4 y = *(const v4 *)(x + i);
    *(v4 *)(p + i) += u * y;
    *(v4 *)(q + i) += v * y;
    *(v4 *)(r + i) += w * y;
  }
}
static float fuzz[3][CELLS];  // how unsure each guess is: the variance of what it could be
static float haze[3][CELLS];  // how much of that ends up in the light of each module, when the filter subtracts its neighbours
static float hazy[3], thick[3];
static inline float grain(int c, int cell) { return hazy[c] > 0 ? maxf(1 + thick[c] * (haze[c][cell] / hazy[c] - 1), .1f) : 1; }
static inline float unsure(const float *f, int cell, int j) {  // how unsure neighbour j of a module is; what lies around the picture is known
  int i = cell + nextTo[j];
  return (unsigned)(cell % SIDE + nextAside[j]) < SIDE && i >= 0 && i < CELLS ? f[i] : 0;
}
static void apply(const int32_t *cells, int count, int nf, int neighbours) {  // the filter V on these modules
  static float y[3][BATCH] __attribute__((aligned(64)));
  for (int s = 0; s < count; s += BATCH) {
    int n = mini(BATCH, count - s);
    gather(cells + s, n, neighbours);
    memset(y, 0, sizeof y);
    for (int i = 0; i <= nf; i++) add3(X[i], (float)V[i * 3], (float)V[i * 3 + 1], (float)V[i * 3 + 2], y[0], y[1], y[2]);
    for (int c = 0; c < 3; c++)
      for (int k = 0; k < n; k++) out[c][cells[s + k]] = y[c][k] + centreOf;
    memset(y, 0, sizeof y);
    if (neighbours)
      for (int j = 0; j < N0; j++) {
        static float x[BATCH] __attribute__((aligned(64)));
        const float *f = fuzz[(whose[j] - guess[0]) / CELLS];
        const double *v = V + (F0 + j) * 3;
        for (int k = 0; k < BATCH; k++) x[k] = k < n ? unsure(f, cells[s + k], j) : 0;
        add3(x, (float)(9 * v[0] * v[0]), (float)(9 * v[1] * v[1]), (float)(9 * v[2] * v[2]), y[0], y[1], y[2]);
      }
    for (int c = 0; c < 3; c++)
      for (int k = 0; k < n; k++) haze[c][cells[s + k]] = y[c][k];
  }
}
// Solves a * x = b in place, for three columns b. a: the lower half of a table of products, n rows
static int solved(double *a, int n, double *b) {
  for (int i = 0; i < n; i++) {
    double *row = a + HALF(i);
    for (int j = 0; j <= i; j++) {
      const double *other = a + HALF(j);
      double s = row[j];
      for (int k = 0; k < j; k++) s -= row[k] * other[k];
      if (i == j) {
        if (s <= 1e-12) return 0;
        row[i] = __builtin_sqrt(s);
      } else
        row[j] = s / other[j];
    }
  }
  for (int c = 0; c < 3; c++) {
    for (int i = 0; i < n; i++) {
      const double *row = a + HALF(i);
      double s = b[i * 3 + c];
      for (int k = 0; k < i; k++) s -= row[k] * b[k * 3 + c];
      b[i * 3 + c] = s / row[i];
    }
    for (int i = n - 1; i >= 0; i--) {
      double s = b[i * 3 + c];
      for (int k = i + 1; k < n; k++) s -= a[HALF(k) + i] * b[k * 3 + c];
      b[i * 3 + c] = s / a[HALF(i) + i];
    }
  }
  return 1;
}
static int fitted(int nf, float ridge, int without) {  // solves for V, without one fold of the reference modules
  int w = nf + 1;
  for (int i = 0; i < HALF(w); i++) work[i] = M[i] - Mfold[without][i];
  for (int c = 0; c < 3; c++)
    for (int i = 0; i < w; i++) V[i * 3 + c] = Vt[c][i] - Vfold[without][c][i];
  for (int i = 0; i < nf; i++) work[HALF(i) + i] += ridge;
  return solved(work, w, V);
}
// Least squares. The reference modules show known levels: they alone keep the filter honest. All other modules are only guessed;
// they count with the weight `trust`, because a filter that learns from its own guesses drifts away when many of them are wrong.
// The light of a reference module itself comes from a filter that has learned without it (and without the rest of its fold). Otherwise it
// would come out better than that of other modules, its neighbours would be guessed with this knowledge, and in the next round they would
// give the answer away: the filter would trust neighbours more than they deserve, a little more in every round.
static float own[3][CELLS], ownBefore[3][CELLS];  // what a module's own hint changes in its guess: now, and one step before
static double Vbefore[200 * 3];
static int hadNeighbours;
static float noise[3], tie[6];
// A module's guess changes the light of its neighbours, their guesses, and so, two steps later, its own light. What the error correction said
// about the module would come back as if the light had said it. This takes it out again.
static void echo(void) {
  int n = N0;
  if (hadNeighbours && set[ECHO] > 0) {
    static float x[BATCH] __attribute__((aligned(64))), y[9][BATCH] __attribute__((aligned(64)));
    float inverse[3][3] = {{tie[0], tie[3], tie[5]}, {tie[3], tie[1], tie[4]}, {tie[5], tie[4], tie[2]}};
    for (int a = 0; a < 3; a++)
      for (int b = 0; b < 3; b++) inverse[a][b] /= rootf(noise[a] * noise[b]);
    static float K[200][9];  // neighbour and its colour; colour of the light, colour of the guess that comes back
    int third = n / 3;
    for (int j = 0; j < n; j++) {
      int c1 = j / third, o = j % third, opposite = third - 1 - o;
      for (int c = 0; c < 3; c++)
        for (int c3 = 0; c3 < 3; c3++) {
          float sum = 0;
          for (int c2 = 0; c2 < 3; c2++) sum += inverse[c1][c2] * 3 * (float)Vbefore[(c3 * third + opposite) * 3 + c2];
          K[j][c * 3 + c3] = 3 * (float)V[(F0 + j) * 3 + c] * sum * set[ECHO];
        }
    }
    for (int s = 0; s < uses; s += BATCH) {
      int m = mini(BATCH, uses - s);
      memset(y, 0, sizeof y);
      for (int j = 0; j < n; j++) {
        const float *f = fuzz[j / third];
        for (int k = 0; k < BATCH; k++) x[k] = k < m ? unsure(f, useCell[s + k], j) : 0;
        for (int q = 0; q < 9; q += 3) add3(x, K[j][q], K[j][q + 1], K[j][q + 2], y[q], y[q + 1], y[q + 2]);
      }
      for (int k = 0; k < m; k++) {
        int i = useCell[s + k];
        const float r = ownBefore[0][i], g = ownBefore[1][i], b = ownBefore[2][i];
        for (int c = 0; c < 3; c++) out[c][i] -= y[c * 3][k] * r + y[c * 3 + 1][k] * g + y[c * 3 + 2][k] * b;
      }
    }
  }
  memcpy(Vbefore, V + F0 * 3, (size_t)n * 3 * sizeof *V);
  hadNeighbours = 1;
}
static float outBefore[3][CELLS];
static int mayMix;  // outBefore holds the light of the round before
static float share[3];
// Each round learns a new filter. When it brings nothing new any more, the light would get worse from round to round: the filter fits chance
// ever better. So the new light is mixed with that of the round before, in the shares that leave the smallest errors at the reference modules.
static void mix(void) {
  for (int c = 0; c < 3; c++) {
    double aa = 0, bb = 0, ab = 0, ma = 0, mb = 0, n = 0;
    for (int k = 0; k < pilots; k++) {
      int i = pilotCell[k];
      float truth = lights[3][pilotLevel[theClass][k][c]], a = outBefore[c][i] - truth, b = out[c][i] - truth, w = sure[k];
      aa += w * a * a;
      bb += w * b * b;
      ab += w * a * b;
      ma += w * a;
      mb += w * b;
      n += w;
    }
    aa -= ma * ma / n, bb -= mb * mb / n, ab -= ma * mb / n;
    double below = aa + bb - 2 * ab;
    share[c] = below > 1e-9 * aa ? (float)((aa - ab) / below) : 1;
    share[c] = minf(maxf(share[c], .1f), 1);
    for (int i = 0; i < CELLS; i++) out[c][i] = share[c] * out[c][i] + (1 - share[c]) * outBefore[c][i];
  }
}
// Next to the edge the light around the picture runs into the modules, for each colour a little differently. All modules of a row along the
// edge get the same from it. So what is too much is the mean of the whole row over what its modules were guessed to show.
static void sides(void) {
  enum { INSIDE = 20 };
  for (int s = 0; s < 4; s++)
    for (int c = 0; c < 3; c++) {
      float e[INSIDE + 1];  // how much brighter than guessed each row is, counted from the edge
      for (int d = 1; d <= INSIDE; d++) {
        int from = (s & 1 ? SIDE - 1 - d : d) * (s & 2 ? SIDE : 1), step = s & 2 ? 1 : SIDE;
        double sum = 0;
        for (int i = 18; i < SIDE - 18; i++) sum += out[c][from + i * step] - guess[c][from + i * step];
        e[d] = (float)(sum / (SIDE - 36));
      }
      float inside = 0;
      for (int d = 7; d <= INSIDE; d++) inside += e[d] / (INSIDE - 6);
      for (int d = 1; d <= 3; d++) {
        int from = (s & 1 ? SIDE - 1 - d : d) * (s & 2 ? SIDE : 1), step = s & 2 ? 1 : SIDE;
        for (int i = 18; i < SIDE - 18; i++) out[c][from + i * step] -= e[d] - inside;
      }
    }
}
static int learn(int neighbours, float ridge, float trust) {
  int nf = neighbours ? F1 : F0, w = nf + 1;
  memset(M, 0, sizeof M);
  memset(Vt, 0, sizeof Vt);
  if (trust > 0) {  // the products of the light with itself stay the same from round to round: see covariance
    for (int s = 0; s < learns; s += BATCH) {
      int n = mini(BATCH, learns - s);
      gather(learnCell + s, n, neighbours);
      float t[BATCH] __attribute__((aligned(64)));
      if (neighbours)
        for (int i = F0; i <= F1; i++) against(X[i], i + 1, M + HALF(i));
      for (int c = 0; c < 3; c++) {
        for (int k = 0; k < BATCH; k++) t[k] = k < n ? guess[c][learnCell[s + k]] - centreOf : 0;
        against(t, nf + 1, Vt[c]);
      }
    }
    memcpy(M, cov, (size_t)HALF(neighbours ? F0 : F0 + 1) * sizeof *M);
    for (int i = 0; i < HALF(w); i++) M[i] *= trust;
    for (int c = 0; c < 3; c++)
      for (int i = 0; i <= nf; i++) Vt[c][i] *= trust;
  }
  for (int f = 0; f < FOLDS; f++) {
    memset(Mfold[f], 0, (size_t)HALF(w) * sizeof *M);
    memset(Vfold[f], 0, sizeof Vfold[f]);
    for (int s = 0; s < foldSize[f]; s += BATCH) {
      int n = mini(BATCH, foldSize[f] - s);
      gather(foldCell[f] + s, n, neighbours);
      float t[BATCH] __attribute__((aligned(64))), by[BATCH] __attribute__((aligned(64)));
      for (int k = 0; k < BATCH; k++) by[k] = k < n ? rootf(sure[foldPilot[f][s + k]]) : 0;
      for (int i = 0; i <= nf; i++)
        for (int k = 0; k < BATCH; k++) X[i][k] *= by[k];
      for (int i = 0; i <= nf; i++) against(X[i], i + 1, Mfold[f] + HALF(i));
      for (int c = 0; c < 3; c++) {
        for (int k = 0; k < BATCH; k++) t[k] = k < n ? by[k] * (lights[3][pilotLevel[theClass][foldPilot[f][s + k]][c]] - centreOf) : 0;
        against(t, nf + 1, Vfold[f][c]);
      }
    }
    for (int i = 0; i < HALF(w); i++) M[i] += Mfold[f][i];
    for (int c = 0; c < 3; c++)
      for (int i = 0; i < w; i++) Vt[c][i] += Vfold[f][c][i];
  }
  ridge *= pilots + trust * learns;
  for (int f = 0; f < FOLDS; f++) {
    if (!fitted(nf, ridge, f)) return 0;
    if (uses) apply(besideCell + besideFrom[f], besideFrom[f + 1] - besideFrom[f], nf, neighbours);
    apply(foldCell[f], foldSize[f], nf, neighbours);
  }
  if (neighbours && uses) echo();
  if (uses) sides();
  if (neighbours && uses) {
    share[0] = share[1] = share[2] = 1;
    if (mayMix) mix();
    for (int c = 0; c < 3; c++)
      for (int i = 0; i < CELLS; i++) ownBefore[c][i] = share[c] * own[c][i] + (1 - share[c]) * ownBefore[c][i];  // what the next echo brings back
    memcpy(outBefore, out, sizeof out);
    mayMix = 1;
  } else hadNeighbours = mayMix = 0;
  return 1;
}
static void scatter(float *err) {  // how far the reference modules end up from what they show
  for (int c = 0; c < 3; c++) {
    double e = 0;
    for (int k = 0; k < pilots; k++) {
      float d = out[c][pilotCell[k]] - lights[3][pilotLevel[theClass][k][c]];
      e += d * d;
    }
    err[c] = (float)(e / pilots);
  }
}
// About how many bits of each data module can be read, without trying it. The filter learns from seven eighths of the reference modules at a
// time and is tried on the others: how far they end up from what they show tells how many levels can be told apart. Region by region, because
// some may be hidden. Blurred photos turn out better than this in the end, by up to 2 bits, because the filter goes on learning.
static float quality(float (*sum)[GRID * GRID]) {
  plan(sum);
  uses = 0;  // the other modules do not matter here
  nothingHidden();
  if (!learn(0, set[RIDGE], 0)) return 0;
  float spread = 0, bits = 0;
  memset(bitsIn, 0, sizeof bitsIn);
  for (int k = 0; k < 8; k++) spread += (light[k] - centreOf) * (light[k] - centreOf) / 8;
  for (int c = 0; c < 3; c++) {
    float err[REGIONS * REGIONS] = {0}, n[REGIONS * REGIONS] = {0};
    for (int k = 0; k < pilots; k++) {
      float d = out[c][pilotCell[k]] - lights[3][pilotLevel[theClass][k][c]];
      int r = regionOf(pilotCell[k]);
      err[r] += d * d;
      n[r]++;
    }
    for (int r = 0; r < REGIONS * REGIONS; r++) {
      float b = minf(maxf(.7213f * flog(spread * n[r] / err[r]), 0), bitsPer);  // log2(..) / 2
      bitsIn[r] += b;
      bits += b;
    }
  }
  return bits / (REGIONS * REGIONS);
}

// ---- 5. from light to probabilities: where each level lies in this region, how much it scatters, and how the errors of the colours hang
// together. A phone keeps brightness better than colour. So when red comes out too dark, green is often too bright, and only the three
// together tell which of the 512 colours it was.
typedef struct {
  vf at, grip, cost;  // for each of the 8 levels: its light, 1 / scatter, log of the scatter
} look;
static look looks[ZONES * ZONES][3];
static float level[3][8], lean[ZONES * ZONES][3][2];  // the levels in the whole picture, and how a region differs: brighter, more contrast
static float hint[3 * DATA][3];  // what the error correction thinks of each bit (log of the odds for 0), or 0
#define FEW 3                    // a third of the modules is enough to see where the levels lie
#define SUREST 10.8f              // no light says more about a bit
#define LEAST 11.f               // what is less likely than e^-11 is not looked at
#define FAR 60.f                 // light that is so many times the scatter away from every level could be any of them
static const vf bitOf[3] = {{0, 0, 0, 0, 1, 1, 1, 1}, {0, 0, 1, 1, 1, 1, 0, 0}, {0, 1, 1, 0, 0, 1, 1, 0}};
static inline int zoneOf(int cell) { return (cell / SIDE * ZONES / SIDE) * ZONES + cell % SIDE * ZONES / SIDE; }
static inline vf vexp(vf x) {  // e^x, for x between -80 and 80
  vf t = x * 1.44269504f, f = __builtin_elementwise_floor(t), r = (t - f) * 0.69314718f;
  vi e = (__builtin_convertvector(f, vi) + 127) << 23;
  vf y = 1 + r * (1 + r * (0.5f + r * (0.16666667f + r * (0.0416667f + r * 0.0085f))));
  return (vf)e * y;
}
static inline vf vlog(vf x) {  // the natural logarithm, for x > 0
  vi b = (vi)x, e = (b >> 23) - 127;
  vf m = (vf)((b & 0x7fffff) | 0x3f800000);
  vf t = (m - 1) / (m + 1), q = t * t;  // m: 1 .. 2
  return 2 * t * (1 + q * (0.33333333f + q * (0.2f + q * (0.14285714f + q * 0.1111f)))) + __builtin_convertvector(e, vf) * 0.69314718f;
}
static inline float sum8(vf x) {
  v4 a = __builtin_shufflevector(x, x, 0, 1, 2, 3) + __builtin_shufflevector(x, x, 4, 5, 6, 7);
  return a[0] + a[1] + a[2] + a[3];
}
static inline float least8(vf x) {
  v4 a = __builtin_elementwise_min(__builtin_shufflevector(x, x, 0, 1, 2, 3), __builtin_shufflevector(x, x, 4, 5, 6, 7));
  return minf(minf(a[0], a[1]), minf(a[2], a[3]));
}
// How likely each level of each colour is, given the light of all three colours, and hints about the bits (or 0)
static inline void judge(const look *l, int cell, const float (*hints)[3], vf *p) {
  const float y[3] = {out[0][cell], out[1][cell], out[2][cell]};
  vf u[3], h[3], alone[3];
  float low[3], from = 0;
  int k0 = 0, k1 = 0, k2 = 0;
  vf none = {0};
  for (int c = 0; c < 3; c++) {
    u[c] = __builtin_elementwise_max(__builtin_elementwise_min((y[c] - l[c].at) * (l[c].grip * (1 / rootf(grain(c, cell)))), none + FAR), none - FAR);
    h[c] = l[c].cost;
    if (hints) h[c] += hints[c][0] * bitOf[0] + hints[c][1] * bitOf[1] + hints[c][2] * bitOf[2];
    alone[c] = .5f * u[c] * u[c] + h[c];
    low[c] = least8(h[c]);
  }
  for (int k = 1; k < 8; k++) {
    k0 = alone[0][k] < alone[0][k0] ? k : k0;
    k1 = alone[1][k] < alone[1][k1] ? k : k1;
    k2 = alone[2][k] < alone[2][k2] ? k : k2;
  }
  vf own[3];
  for (int c = 0; c < 3; c++) own[c] = .5f * tie[c] * u[c] * u[c] + h[c];
  // The combination of the best single colours sets the scale. A level whose cost alone is far above it cannot be part of the answer:
  // the errors of the other two colours never make up for more than that.
  from = own[0][k0] + own[1][k1] + own[2][k2] + tie[3] * u[0][k0] * u[1][k1] + tie[4] * u[1][k1] * u[2][k2] + tie[5] * u[0][k0] * u[2][k2];
  vf q0, q1, q2;
  for (int again = 0; again < 3; again++) {
    float far = LEAST + (hints ? 9 : 0), top0 = from + far - low[1] - low[2], top1 = from + far - low[0] - low[2];
    vf nearest = none;
    q0 = q1 = q2 = none;
    for (int g = 0; g < 8; g++) {
      if (alone[1][g] > top1) continue;
      float ug = u[1][g], cg = own[1][g] - from;
      float sg = 0;
      for (int r = 0; r < 8; r++) {
        if (alone[0][r] > top0) continue;
        float ur = u[0][r];
        vf away = own[2] + (cg + own[0][r] + tie[3] * ur * ug) + (tie[4] * ug + tie[5] * ur) * u[2];
        nearest = __builtin_elementwise_min(nearest, away);
        vf e = vexp(__builtin_elementwise_max(__builtin_elementwise_min(-away, none + 80), none - 80));
        float s = sum8(e);
        q2 += e;
        q0[r] += s;
        sg += s;
      }
      q1[g] = sg;
    }
    float better = least8(nearest);
    if (better > -60) break;
    from += better;  // rarely, another combination is likelier by far than numbers can hold: then that one sets the scale
  }
  float all = 1 / maxf(sum8(q1), 1e-30f);
  p[0] = q0 * all;
  p[1] = q1 * all;
  p[2] = q2 * all;
}
// The same for one module, whose light may be that of something in front of it: then it says nothing
static inline void judgeModule(int cell, const float (*hints)[3], vf *p) {
  judge(looks[zoneOf(cell)], cell, hints, p);
  float v = veil[cell];
  for (int c = 0; c < 3; c++) {
    vf prior = {.125f, .125f, .125f, .125f, .125f, .125f, .125f, .125f};
    if (hints && v > 1e-9f) {
      prior = vexp(-(hints[c][0] * bitOf[0] + hints[c][1] * bitOf[1] + hints[c][2] * bitOf[2]));
      prior *= 1 / sum8(prior);
    }
    p[c] = p[c] * (1 - v) + prior * v;
  }
}
static void freshLooks(const float *var) {  // before anything is known: the levels lie where the screen shows them
  memset(lean, 0, sizeof lean);
  memset(tie, 0, sizeof tie);
  tie[0] = tie[1] = tie[2] = 1;
  for (int c = 0; c < 3; c++) memcpy(level[c], light, sizeof level[c]);
  for (int z = 0; z < ZONES * ZONES; z++)
    for (int c = 0; c < 3; c++)
      for (int k = 0; k < 8; k++) {
        looks[z][c].at[k] = light[k];
        looks[z][c].grip[k] = 1 / rootf(var[c]);
        looks[z][c].cost[k] = 0;
      }
}
static vf seen[ZONES * ZONES][3], sums[ZONES * ZONES][3];  // how often each level was seen, and the sum of its light
KERNEL void count(int from, int to, int hinted) {
  for (int i = from; i < to; i += FEW) {
    int cell = dataCell[i], z = zoneOf(cell);
    float y0 = out[0][cell], y1 = out[1][cell], y2 = out[2][cell];
    vf p[3];
    judge(looks[z], cell, hinted ? hint + 3 * i : 0, p);
    float s = 1 - veil[cell];
    seen[z][0] += p[0] * s;
    seen[z][1] += p[1] * s;
    seen[z][2] += p[2] * s;
    sums[z][0] += p[0] * (s * y0);
    sums[z][1] += p[1] * (s * y1);
    sums[z][2] += p[2] * (s * y2);
  }
}
static const int measured[4] = {0, 2, 5, 7};  // the levels that the reference modules show
static inline int kindOf(int lv) { return lv < 2 ? 0 : lv < 5 ? 1 : lv < 7 ? 2 : 3; }
// How much the light of the modules scatters, and which of them something hides. It comes from the reference modules, because what they show
// is known. Judged by its own guesses, the reader would think too well of itself. Middle levels scatter more than black and white.
static void examine(void) {
  static float error[3][4000], h[4000], num[CELLS], den[CELLS];
  float at4[4], var[3][4], worst = 0, rough[ZONES * ZONES];
  double part[ZONES * ZONES] = {0}, most[ZONES * ZONES] = {0}, times[ZONES * ZONES] = {0}, cross[6] = {0};
  for (int q = 0; q < 4; q++) at4[q] = lights[3][measured[q]];
  for (int c = 0; c < 3; c++) {
    double e[4] = {0}, w[4] = {0};
    for (int k = 0; k < pilots; k++) {
      int cell = pilotCell[k], q = kindOf(pilotLevel[theClass][k][c]);
      const float *g = lean[zoneOf(cell)][c];
      float mid = 0;
      for (int j = 0; j < 8; j++) {  // the curve once more, at a level that the class may not use
        float x = light[j], y = at4[q];
        if (j < 7 && y >= x && y <= light[j + 1] && light[j + 1] > x)
          mid = level[c][j] + (level[c][j + 1] - level[c][j]) * (y - x) / (light[j + 1] - x);
      }
      float d = out[c][cell] - mid - g[0] - g[1] * (at4[q] - centreOf);
      error[c][k] = d;
      e[q] += sure[k] * d * d;
      w[q] += sure[k];
    }
    for (int q = 0; q < 4; q++) var[c][q] = (float)(e[q] / (w[q] + 1e-9)) + 1e-6f;
    double mean = 0, n = 1e-9, xy = 0, xx = 1e-9;
    for (int k = 0; k < pilots; k++) mean += sure[k] * haze[c][pilotCell[k]], n += sure[k];
    hazy[c] = (float)(mean / n);
    if (hazy[c] > 1e-9f) {
      for (int k = 0; k < pilots; k++) {
        float x = haze[c][pilotCell[k]] / hazy[c] - 1, d = error[c][k] * error[c][k] / var[c][kindOf(pilotLevel[theClass][k][c])];
        xy += sure[k] * x * (minf(d, 16) - 1);
        xx += sure[k] * x * x;
      }
      thick[c] = minf(maxf((float)(xy / xx), 0), 1);
      double e2[4] = {0};
      for (int k = 0; k < pilots; k++) {
        error[c][k] /= rootf(grain(c, pilotCell[k]));
        e2[kindOf(pilotLevel[theClass][k][c])] += sure[k] * error[c][k] * error[c][k];
      }
      for (int q = 0; q < 4; q++) var[c][q] = (float)(e2[q] / (w[q] + 1e-9)) + 1e-6f;
    }
    for (int k = 0; k < pilots; k++) {
      int q = kindOf(pilotLevel[theClass][k][c]), z = zoneOf(pilotCell[k]);
      error[c][k] /= rootf(var[c][q]);
      float d = error[c][k] * error[c][k];
      part[z] += sure[k] * d;
      most[z] += sure[k] * minf(d, 9);
      times[z] += sure[k];
    }
    worst = maxf(worst, (var[c][0] + var[c][1] + var[c][2] + var[c][3]) / 4);
  }
  for (int k = 0; k < pilots; k++) {
    float w = sure[k], r = error[0][k], g = error[1][k], b = error[2][k];
    cross[0] += w * r * r;
    cross[1] += w * g * g;
    cross[2] += w * b * b;
    cross[3] += w * r * g;
    cross[4] += w * g * b;
    cross[5] += w * r * b;
  }
  double rg = cross[3] / __builtin_sqrt(cross[0] * cross[1]), gb = cross[4] / __builtin_sqrt(cross[1] * cross[2]),
         rb = cross[5] / __builtin_sqrt(cross[0] * cross[2]), det = 1 + 2 * rg * gb * rb - rg * rg - gb * gb - rb * rb;
  if (det < .01) det = 1, rg = gb = rb = 0;
  tie[0] = (float)((1 - gb * gb) / det);
  tie[1] = (float)((1 - rb * rb) / det);
  tie[2] = (float)((1 - rg * rg) / det);
  tie[3] = (float)((rb * gb - rg) / det);
  tie[4] = (float)((rg * rb - gb) / det);
  tie[5] = (float)((rg * gb - rb) / det);
  for (int zy = 0; zy < ZONES; zy++)
    for (int zx = 0; zx < ZONES; zx++) {
      // regions differ in sharpness: a region and its neighbours, and a little of the whole
      double s = set[REGION_WHOLE], w = set[REGION_WHOLE], m = set[REGION_WHOLE];
      for (int j = maxi(0, zy - 1); j <= mini(ZONES - 1, zy + 1); j++)
        for (int i = maxi(0, zx - 1); i <= mini(ZONES - 1, zx + 1); i++) {
          double share = i == zx && j == zy ? 1 : set[REGION_NEXT];
          s += share * part[j * ZONES + i];
          m += share * most[j * ZONES + i];
          w += share * times[j * ZONES + i];
        }
      float more = (float)(s / w);
      rough[zy * ZONES + zx] = (float)(m / w);
      for (int c = 0; c < 3; c++) {
        look *l = &looks[zy * ZONES + zx][c];
        const float *g = lean[zy * ZONES + zx][c];
        for (int k = 0; k < 8; k++) {
          int q = 0;
          while (q < 2 && light[k] > at4[q + 1]) q++;
          float u = (light[k] - at4[q]) / (at4[q + 1] - at4[q]), v = (var[c][q] * (1 - u) + var[c][q + 1] * u) * more;
          l->at[k] = level[c][k] + g[0] + g[1] * (light[k] - centreOf);
          l->grip[k] = 1 / rootf(v);
          l->cost[k] = .5f * flog(v);
        }
      }
    }
  info[LUX_SCATTER] = worst;
  for (int c = 0; c < 3; c++) noise[c] = (var[c][0] + var[c][1] + var[c][2] + var[c][3]) / 4;
  // Whatever is in front of a reference module shows any light. Where one is hidden, those around it are likely to be hidden, too.
  // With much noise a module that is seen shows nearly any light as well. Its light must not speak for "hidden" then: every module that
  // is a little off would, and what it says of itself comes back to it at the next call, through those around it. So "any light" never
  // counts for more than light that is rare for a seen module, in a region as rough as most are: where something is in front, the region
  // is rough for that very reason.
  float inOrder[ZONES * ZONES];
  for (int z = 0; z < ZONES * ZONES; z++) {
    int i = z;
    for (; i > 0 && inOrder[i - 1] > rough[z]; i--) inOrder[i] = inOrder[i - 1];
    inOrder[i] = rough[z];
  }
  const float usual = inOrder[ZONES * ZONES / 2];
  float g[12], s2 = 2 * set[AROUND] * set[AROUND];
  for (int i = 0; i < 12; i++) g[i] = fexp(-i * i / s2);
  for (int k = 0; k < pilots; k++) {
    const float r = error[0][k], gr = error[1][k], b = error[2][k], m = rough[zoneOf(pilotCell[k])];
    float v = minf(maxf(near[pilotCell[k]], set[ODDS]), .9f), spread = (float)det;
    float e = .5f * (tie[0] * r * r + tie[1] * gr * gr + tie[2] * b * b) + tie[3] * r * gr + tie[4] * gr * b + tie[5] * r * b;
    for (int c = 0; c < 3; c++) spread *= var[c][kindOf(pilotLevel[theClass][k][c])];
    // how often a seen module shows its likeliest light, here and in a region as rough as most; .0635 = 1 / (2 pi)^1.5
    float top = .0635f / rootf(spread * m * m * m), topUsual = .0635f / rootf(spread * usual * usual * usual);
    float seenSo = (1 - v) * fexp(maxf(-e / m, -60)) * top, hiddenSo = v * minf(.58f, set[RARE] * topUsual);
    h[k] = hiddenSo / (seenSo + hiddenSo);
  }
  // from the reference modules to all modules, weighted by the distance
  memset(num, 0, sizeof num);
  memset(den, 0, sizeof den);
  for (int k = 0; k < pilots; k++) num[pilotCell[k]] = h[k], den[pilotCell[k]] = 1;
  static float a[CELLS], bb[CELLS];
  memset(a, 0, sizeof a);
  memset(bb, 0, sizeof bb);
  for (int y = 0; y < SIDE; y++)
    for (int i = -11; i <= 11; i++) {
      float t = g[i < 0 ? -i : i];
      int from = maxi(0, -i), to = mini(SIDE, SIDE - i);
      const float *u = num + y * SIDE + i, *v = den + y * SIDE + i;
      float *p = a + y * SIDE, *q = bb + y * SIDE;
      for (int x = from; x < to; x++) p[x] += t * u[x], q[x] += t * v[x];
    }
  for (int y = 0; y < SIDE; y++) {
    static float u[SIDE], v[SIDE];
    memset(u, 0, sizeof u);
    memset(v, 0, sizeof v);
    for (int i = maxi(-11, -y); i <= mini(11, SIDE - 1 - y); i++) {
      float t = g[i < 0 ? -i : i];
      const float *p = a + (y + i) * SIDE, *q = bb + (y + i) * SIDE;
      for (int x = 0; x < SIDE; x++) u[x] += t * p[x], v[x] += t * q[x];
    }
    for (int x = 0; x < SIDE; x++) near[y * SIDE + x] = u[x] / (v[x] + 1e-9f);
  }
  float hidden = 0;
  for (int k = 0; k < pilots; k++) sure[k] = 1 - h[k], hidden += h[k];
  info[LUX_HIDDEN] = hidden / pilots;
  for (int i = 0; i < CELLS; i++) veil[i] = near[i] * near[i] / (near[i] + set[LEAK]);
}
static void study(int hinted) {
  // 1. The reference modules show four of the levels. A smooth curve through them tells roughly where all eight lie.
  float at4[4], curve[3][8];
  for (int q = 0; q < 4; q++) at4[q] = lights[3][measured[q]];
  for (int c = 0; c < 3; c++) {
    double s[4] = {0}, n[4] = {0};
    for (int k = 0; k < pilots; k++) {
      int cell = pilotCell[k], q = kindOf(pilotLevel[theClass][k][c]);
      const float *w = lean[zoneOf(cell)][c];
      s[q] += sure[k] * (out[c][cell] - w[0] - w[1] * (at4[q] - centreOf));
      n[q] += sure[k];
    }
    for (int k = 0; k < 8; k++) {
      float v = 0;
      for (int q = 0; q < 4; q++) {
        float t = (float)(s[q] / n[q]);
        for (int j = 0; j < 4; j++)
          if (j != q) t *= (light[k] - at4[j]) / (at4[q] - at4[j]);
        v += t;
      }
      curve[c][k] = v;
    }
  }
  // 2. The data, guessed as well as they can be so far, tell it better: for the whole picture level by level, and for each region whether
  // it is brighter or has more contrast than the rest
  memset(seen, 0, sizeof seen);
  memset(sums, 0, sizeof sums);
  for (int i = 0; i < DATA; i += 512 * FEW) count(i, mini(DATA, i + 512 * FEW), hinted);
  for (int c = 0; c < 3; c++)
    for (int k = 0; k < 8; k++) {
      double n = set[CURVE_WEIGHT], s = n * curve[c][k];
      for (int z = 0; z < ZONES * ZONES; z++) {
        n += seen[z][c][k];
        s += sums[z][c][k] - seen[z][c][k] * (lean[z][c][0] + lean[z][c][1] * (light[k] - centreOf));
      }
      level[c][k] = (float)(s / n);
    }
  for (int z = 0; z < ZONES * ZONES; z++)
    for (int c = 0; c < 3; c++) {
      double a = set[LEAN_LIGHT], b = 0, d = set[LEAN_CONTRAST], e = 0, f = 0;  // a small tilt is likelier than a large one
      for (int k = 0; k < 8; k++) {
        double n = seen[z][c][k], x = light[k] - centreOf, r = sums[z][c][k] - n * level[c][k];
        a += n;
        b += n * x;
        d += n * x * x;
        e += r;
        f += r * x;
      }
      double det = a * d - b * b;
      lean[z][c][0] = (float)((d * e - b * f) / det);
      lean[z][c][1] = (float)((a * f - b * e) / det);
    }
  examine();
}
// The reference modules are guessed like all others, although their level is known. Otherwise their neighbours, estimated with that
// knowledge, would give the answer away, and the filter would learn from hints that it does not get anywhere else.
static void known(void) {
  for (int i = 0; i < CELLS; i++)
    if (kind[i] == IS_FIXED)
      for (int c = 0; c < 3; c++) guess[c][i] = lights[3][fixedLevel[i]], fuzz[c][i] = 0;
}
KERNEL float reckonPart(const int32_t *cells, int from, int to, const float (*hints)[3]) {
  vf all, doubt = {0};
  memcpy(&all, light, sizeof all);
  for (int i = from; i < to; i++) {
    int cell = cells[i];
    vf p[3];
    judgeModule(cell, hints ? hints + 3 * i : 0, p);
    for (int c = 0; c < 3; c++) {
      float g = sum8(p[c] * all);
      guess[c][cell] = g;
      fuzz[c][cell] = maxf(sum8(p[c] * all * all) - g * g, 0);
      doubt -= p[c] * vlog(p[c] + 1e-9f);
    }
  }
  return sum8(doubt) * 1.44269504f;
}
KERNEL void ownPart(int from, int to) {
  vf all;
  memcpy(&all, light, sizeof all);
  for (int i = from; i < to; i++) {
    int cell = dataCell[i];
    vf p[3];
    judgeModule(cell, 0, p);
    for (int c = 0; c < 3; c++) own[c][cell] = guess[c][cell] - sum8(p[c] * all);
  }
}
static float reckon(int hinted) {  // returns how much is known about a data module, in bits: 9 is everything
  memset(own, 0, sizeof own);
  float doubt = 0;
  for (int i = 0; i < DATA; i += 512) doubt += reckonPart(dataCell, i, mini(DATA, i + 512), hinted ? hint : 0);
  for (int i = 0; i < pilots; i += 512) reckonPart(pilotCell, i, mini(pilots, i + 512), 0);
  if (hinted)
    for (int i = 0; i < DATA; i += 512) ownPart(i, mini(DATA, i + 512));
  return 9 - doubt / DATA;
}

// ---- 6. error correction
static float chan[COLS * Z], post[COLS * Z], msg[LUX_PAIRS * Z] __attribute__((aligned(32)));
static float bitl[3 * DATA][3];
KERNEL float bitsPart(int from, int to, int hinted) {
  float got = 0;
  for (int i = from; i < to; i++) {
    int cell = dataCell[i];
    vf p[3];
    judge(looks[zoneOf(cell)], cell, hinted ? hint + 3 * i : 0, p);
    float v = .5f * veil[cell];
    for (int c = 0; c < 3; c++)
      for (int w = 0; w < bitsPer; w++) {
        float s1 = sum8(p[c] * bitOf[w]), s0 = sum8(p[c] * (1 - bitOf[w])), l = flog((s0 + 1e-12f) / (s1 + 1e-12f));
        if (hinted) l -= hint[3 * i + c][w];  // only what the light says
        l = minf(maxf(l, -SUREST), SUREST);
        if (v > 0) {  // light that may be that of something in front of the module says less, and the same whatever the hint was
          float r = fexp(l);
          l = flog((r * (1 - v) + v) / (1 - v + r * v));
        }
        bitl[3 * i + c][w] = l;
        float a = absf(l), q = 1 / (1 + fexp(-a));  // what this bit is worth: 1 - entropy
        got += 1 + (q * flog(q) + (1 - q) * flog(1 - q)) * 1.44269504f;
      }
  }
  return got;
}
static float toBits(const graph *g, int hinted) {  // log-likelihood ratios for all bits; returns how many bits per module come through
  double got = 0;
  for (int i = 0; i < DATA; i += 512) got += bitsPart(i, mini(DATA, i + 512), hinted);
  for (int i = 0; i < g->cols; i++) {
    int w = g->level[i];
    const int32_t *s = slotOf[w] + g->rank[i] * Z;
    for (int t = 0; t < Z; t++) {
      float l = bitl[s[t]][w], *c = &chan[i * Z + t];
      if (hinted) post[i * Z + t] += l - *c;  // the error correction goes on with what it knows
      *c = l;
    }
  }
  return (float)(got / DATA);
}
typedef float uf __attribute__((vector_size(32), aligned(4)));
KERNEL void tanhHalf(const float *restrict a, float *restrict o) {  // (e^x - 1) / (e^x + 1)
  for (int i = 0; i < Z; i += 8) {
    vf x = *(const uf *)(a + i);
    x = __builtin_elementwise_max(__builtin_elementwise_min(x, x * 0 + 40), x * 0 - 40);
    vf e = vexp(x);
    *(uf *)(o + i) = (e - 1) / (e + 1);
  }
}
KERNEL void times(const float *restrict a, const float *restrict b, float *restrict o) {
  for (int i = 0; i < Z; i++) o[i] = a[i] * b[i];
}
KERNEL void logOdds(const float *a, float *o) {  // log((1 + t) / (1 - t))
  const float most = 1 - 1.2e-7f;
  for (int i = 0; i < Z; i += 8) {
    vf t = *(const uf *)(a + i);
    t = __builtin_elementwise_max(__builtin_elementwise_min(t, t * 0 + most), t * 0 - most);
    *(uf *)(o + i) = vlog((1 + t) / (1 - t));
  }
}
static void turnL(const float *s, float *d, int k) {
  memcpy(d, s + k, (size_t)(Z - k) * 4);
  memcpy(d + Z - k, s, (size_t)k * 4);
}
static void turnR(const float *s, float *d, int k) {
  memcpy(d + k, s, (size_t)(Z - k) * 4);
  memcpy(d, s + Z - k, (size_t)k * 4);
}
static int unsatisfied(const graph *g) {
  int bad = 0, K = g->kb;
  static uint8_t s[Z];
  for (int l = 0; l < g->q; l++) {
    for (int t = 0; t < Z; t++) s[t] = post[(K + l) * Z + t] < 0;
    if (l)
      for (int t = 0; t < Z; t++) s[t] ^= post[(K + l - 1) * Z + t] < 0;
    else
      for (int t = 1; t < Z; t++) s[t] ^= post[(K + g->q - 1) * Z + t - 1] < 0;
    for (int e = g->rowStart[l]; e < g->rowStart[l + 1]; e++) {
      const float *p = post + g->group[e] * Z;
      int k = g->shift[e];
      for (int t = 0; t < Z; t++) s[t] ^= p[t + k < Z ? t + k : t + k - Z] < 0;
    }
    for (int t = 0; t < Z; t++) bad += s[t];
  }
  return bad;
}
static int repair(const graph *g, int rounds, int fresh) {  // layer after layer; returns the number of checks that still fail
  typedef float columns[LUX_WIDEST][Z];
  static columns x __attribute__((aligned(32))), f __attribute__((aligned(32))), b __attribute__((aligned(32))), h __attribute__((aligned(32)));
  int K = g->kb, q = g->q, bad = 1;
  if (fresh) {
    memset(msg, 0, (size_t)(g->edges + 2 * q) * Z * 4);
    memcpy(post, chan, sizeof post);
  }
  for (int it = 1; it <= rounds; it++) {
    float *m = msg;
    for (int l = 0; l < q; l++) {
      int s = g->rowStart[l], n = g->rowStart[l + 1] - s, d = n + 2;
      float *own = post + (K + l) * Z, *prev = l ? own - Z : 0, *last = post + (K + q - 1) * Z;
      for (int e = 0; e < n; e++) {
        turnL(post + g->group[s + e] * Z, x[e], g->shift[s + e]);
        float *r = m + e * Z, *y = x[e];
        for (int t = 0; t < Z; t++) y[t] -= r[t];
      }
      {
        float *r = m + n * Z, *y = x[n];
        for (int t = 0; t < Z; t++) y[t] = own[t] - r[t];
        r += Z;
        y = x[n + 1];
        if (l)
          for (int t = 0; t < Z; t++) y[t] = prev[t] - r[t];
        else {
          y[0] = 60;
          for (int t = 1; t < Z; t++) y[t] = last[t - 1] - r[t];
        }
      }
      for (int e = 0; e < d; e++) tanhHalf(x[e], h[e]);
      memcpy(f[0], h[0], Z * 4);
      for (int e = 1; e < d - 1; e++) times(f[e - 1], h[e], f[e]);
      memcpy(b[d - 1], h[d - 1], Z * 4);
      for (int e = d - 2; e > 0; e--) times(b[e + 1], h[e], b[e]);
      for (int e = 0; e < d; e++) {
        float *r = m + e * Z, *y = x[e];
        if (!e)
          logOdds(b[1], r);
        else if (e == d - 1)
          logOdds(f[d - 2], r);
        else {
          times(f[e - 1], b[e + 1], r);
          logOdds(r, r);
        }
        for (int t = 0; t < Z; t++) y[t] += r[t];
      }
      for (int e = 0; e < n; e++) turnR(x[e], post + g->group[s + e] * Z, g->shift[s + e]);
      memcpy(own, x[n], Z * 4);
      if (l)
        memcpy(prev, x[n + 1], Z * 4);
      else
        memcpy(last, x[n + 1] + 1, (Z - 1) * 4);
      m += d * Z;
    }
    info[LUX_ROUNDS]++;
    if (it % 4 == 0 || it == rounds) {
      bad = unsatisfied(g);
      if (!bad) break;
    }
  }
  return bad;
}
static void takeHints(const graph *g) {  // what the error correction has found out about each bit from all the others
  memset(hint, 0, sizeof hint);
  for (int i = 0; i < g->cols; i++) {
    int w = g->level[i];
    const int32_t *s = slotOf[w] + g->rank[i] * Z;
    for (int t = 0; t < Z; t++) {
      float l = post[i * Z + t] - chan[i * Z + t];
      hint[s[t]][w] = l > 9 ? 9 : l < -9 ? -9 : l;
    }
  }
}
static uint8_t payload[LUX_BYTES];
const uint8_t *lux_payload(void) { return payload; }
// A sign of life from lux_solve, which can take long: see include/lux.h.
#ifdef __wasm__
__attribute__((import_module("env"), import_name("lux_turn"))) void lux_turn(int turn);
#else
static inline void lux_turn(int turn) { (void)turn; }
#endif
int lux_solve(int effort) {
  if (!added) return 0;
  const graph *g = codeOf(theClass);
  plan(acc);
  covariance();
  float var[3];
  info[LUX_ROUNDS] = 0;
  nothingHidden();
  memset(own, 0, sizeof own);
  memset(ownBefore, 0, sizeof ownBefore);
  mayMix = 0;
  for (int c = 0; c < 3; c++)
    for (int i = 0; i < CELLS; i++) guess[c][i] = centreOf;
  if (!learn(0, set[RIDGE], 0)) return 0;
  scatter(var);
  freshLooks(var);
  examine();
  examine();
  known();
  reckon(0);
  for (int i = 0; i < set[ROUNDS_FIRST]; i++) {
    if (!learn(0, set[RIDGE], set[TRUST])) return 0;
    study(0);
    reckon(0);
  }
  float before = 0;
  for (int i = 0; i < set[ROUNDS_MOST]; i++) {  // the more the modules run into each other, the longer it pays to go on. But not too long:
    if (!learn(1, set[RIDGE], set[TRUST])) return 0;  // in the end the filter only confirms its own guesses
    study(0);
    float now = reckon(0);
    if (i && now < before + set[WORTHWHILE]) break;
    before = now;
  }
  info[LUX_BITS] = toBits(g, 0);
  info[LUX_NEED] = 3.f * bitsPer * g->kb / g->cols;
  if (info[LUX_BITS] < info[LUX_NEED] - set[HOPELESS]) return 0;  // hopeless so far: more photos help, not more thinking
  // Light and error correction take turns. What the error correction finds out about the bits lets the filter see the neighbours of each
  // module better, and so its light. Photos far out of focus start up to a bit below what is needed and get there in about fifteen turns.
  // A try that does not get there is given up: late when no more photos will follow, and early when they will, because then the next
  // photo helps more than more turns, and comes sooner.
  int turns = effort < 1 ? 1 : effort < 2 ? 4 : effort < 3 ? 8 : 32, bad = 1, was[2] = {0, 0};
  const float patience = set[effort < 4 ? PATIENCE_LIVE : PATIENCE], stuck = set[effort < 4 ? STUCK_LIVE : STUCK];
  lux_turn(0);
  for (int l = 0; l < turns; l++) {
    bad = repair(g, set[REPAIRS], !l);
    info[LUX_FAILING] = bad;
    if (!bad || l + 1 == turns) break;
    if (l >= patience && bad > (1 - stuck) * was[l & 1]) break;  // it does not get anywhere, or not fast enough
    was[l & 1] = bad;
    takeHints(g);
    reckon(1);
    if (!learn(1, set[RIDGE], set[TRUST_HINTED])) return 0;
    study(1);
    info[LUX_BITS] = toBits(g, 1);  // with what is known by now, more of the light can be read
    lux_turn(l + 1);
  }
  if (bad) return 0;
  int K = g->kb * Z;
  for (int i = 0; i < K / 8; i++) {
    uint8_t v = 0;
    for (int j = 0; j < 8; j++) v = (uint8_t)(v << 1 | (post[i * 8 + j] < 0));
    payload[i] = v;
  }
  scramble(payload, K / 8);
  return 1;
}
#ifdef LUX_TEST
// ---- for ../sim/measure.py: other settings; the light of each module; and what came through, given what the picture really shows
int lux_settings(void) { return SETTINGS; }
void lux_set(int i, float value) { set[i] = value; }
const float *lux_light(int colour) { return out[colour]; }
const float *lux_chances(void) { return chan; }    // log of the odds for 0, for each bit of the code
const uint8_t *lux_truth(void) { return bitsOf; }  // the bits of the picture that was drawn last
#endif
