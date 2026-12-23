// ---- 4. a filter that learns what this camera does to this screen, and undoes it ------------------------------------------
#define FMAX 400
static int F0, F1;  // numbers the filter looks at: light around the middle of a module; and with what its neighbours most probably show
// Numbers found by trying them on many simulated photos. In a test library (LUX_TEST) they can be changed: ../sim/measure.py.
enum {
  ROUNDS_FIRST,      // rounds of learning and guessing without the neighbours
  ROUNDS_MOST,       // rounds with them, at most
  WORTHWHILE,        // another round, if the last one has gained this many bits
  HOPELESS,          // no error correction, if this many bits are missing
  REPAIRS,           // rounds of error correction before the filter learns again
  REACH,             // the filter looks this far (squared, in thirds of a module): at the light,
  REACH_SQUARES,     // at its square,
  REACH_NEIGHBOURS,  // and at guessed neighbours (squared, in modules)
  RIDGE,             // keeps the filter's weights small
  RIDGE_FIRST,       // the same when it learns from the reference modules alone
  TRUST,             // how much a guessed module counts for the filter, next to a reference module
  TRUST_HINTED,      // the same with hints from the error correction
  CURVE_WEIGHT,      // the curve through the reference modules counts like this many data modules
  LEAN_LIGHT,        // so many modules speak against a region being brighter than the others,
  LEAN_CONTRAST,     // or having more contrast
  REGION_WHOLE,      // scatter of a region: so many modules of the whole picture count,
  REGION_NEXT,       // and this share of the regions next to it
  SETTINGS
};
#ifndef LUX_TEST
static const
#else
static
#endif
    float set[SETTINGS] = {
        [ROUNDS_FIRST] = 2,  [ROUNDS_MOST] = 10,     [WORTHWHILE] = .08f,    [HOPELESS] = .45f, [REPAIRS] = 12,
        [REACH] = 13,        [REACH_SQUARES] = 5,    [REACH_NEIGHBOURS] = 8, [RIDGE] = 5e-4f,   [RIDGE_FIRST] = 2e-3f,
        [TRUST] = .05f,      [TRUST_HINTED] = .005f, [CURVE_WEIGHT] = 2000,  [LEAN_LIGHT] = 40, [LEAN_CONTRAST] = 8,
        [REGION_WHOLE] = 20, [REGION_NEXT] = .25f,
};
#define BATCH 128
#define ZONES 9
static float out[3][CELLS], guess[3][CELLS];  // light of each module: measured, and the most probable one
static float X[FMAX + 1][BATCH] __attribute__((aligned(64)));
static int where[FMAX];
static const float *plane[FMAX];
static int nextTo[80];
static const float *whose[80];
#define EVERY 3  // a third of the modules is enough to learn from
static double cov[(FMAX + 1) * (FMAX + 1)], M[(FMAX + 1) * (FMAX + 1)], V[(FMAX + 1) * 3];
static double Vt[3][FMAX + 1];  // products with the three colours to learn
#define FOLDS 8                 // see learn
static double Mfold[FOLDS][(FMAX + 1) * (FMAX + 1)], Vfold[FOLDS][3][FMAX + 1], work[(FMAX + 1) * (FMAX + 1)];
static int32_t foldCell[FOLDS][4000 / FOLDS + 1], foldPilot[FOLDS][4000 / FOLDS + 1];
static int foldSize[FOLDS];
static int32_t useCell[CELLS], learnCell[CELLS / EVERY + 1];
static int uses, learns;
static const float *light;  // the levels of the class that is being read, and their mean
static float centreOf;
static int bitsPer;
static float total;  // what the light has to be divided by: the weight of all photos that it is the sum of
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
static void plan(float (*sum)[GRID * GRID], float weight) {  // for reading this light
  bitsPer = codeOf(theClass)->bits;
  light = lights[bitsPer];
  centreOf = 0;
  for (int k = 0; k < 8; k++) centreOf += light[k] / 8;
  total = weight;
  int n = 0, far = (int)set[REACH], farSquare = (int)set[REACH_SQUARES], ring = (int)set[REACH_NEIGHBOURS];
  for (int p = 0; p < 6; p++)
    for (int b = -5; b <= 5; b++)
      for (int a = -5; a <= 5; a++)
        if (a * a + b * b <= (p < 3 ? far : farSquare) && n < FMAX) {
          where[n] = b * GRID + a;
          plane[n++] = sum[p];
        }
  F0 = n;
  n = 0;
  for (int c = 0; c < 3; c++)
    for (int b = -2; b <= 2; b++)
      for (int a = -2; a <= 2; a++)
        if ((a || b) && a * a + b * b <= ring && F0 + n < FMAX) {
          nextTo[n] = b * SIDE + a;
          whose[n++] = guess[c];
        }
  F1 = F0 + n;
  memset(foldSize, 0, sizeof foldSize);
  for (int k = 0; k < pilots; k++) {
    int f = k % FOLDS;
    foldPilot[f][foldSize[f]] = k;
    foldCell[f][foldSize[f]++] = pilotCell[k];
  }
  uses = learns = 0;
  for (int i = 0; i < CELLS; i++)
    if (kind[i] != IS_FIXED) {
      if (kind[i] == IS_DATA && (i % SIDE + i / SIDE) % EVERY == 0) learnCell[learns++] = i;
      useCell[uses++] = i;
    }
}
KERNEL void gather(const int32_t *cells, int n, int neighbours) {  // one batch of modules, a row for each number
  float iw = 1 / total;
  int at[BATCH];
  for (int k = 0; k < n; k++) at[k] = fineIndex(cells[k]);
  for (int f = 0; f < F0; f++) {
    const float *p = plane[f] + where[f];
    float *x = X[f];
    for (int k = 0; k < n; k++) x[k] = p[at[k]] * iw;
    for (int k = n; k < BATCH; k++) x[k] = 0;
  }
  int f = F0;
  if (neighbours)
    for (int j = 0; j < F1 - F0; j++, f++) {
      const float *g = whose[j];
      int o = nextTo[j];
      for (int k = 0; k < n; k++) {
        int i = cells[k] + o;
        X[f][k] = i < 0 || i >= CELLS ? 0 : 3 * (g[i] - centreOf);
      }
      for (int k = n; k < BATCH; k++) X[f][k] = 0;
    }
  for (int k = 0; k < BATCH; k++) X[f][k] = k < n ? 1 : 0;
}
static void covariance(void) {
  memset(cov, 0, sizeof cov);
  for (int s = 0; s < learns; s += BATCH) {
    gather(learnCell + s, mini(BATCH, learns - s), 0);
    for (int i = 0; i <= F0; i++) against(X[i], i + 1, cov + i * (F0 + 1));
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
static void apply(const int32_t *cells, int count, int nf, int neighbours) {  // the filter V on these modules
  static float y[3][BATCH] __attribute__((aligned(64)));
  for (int s = 0; s < count; s += BATCH) {
    int n = mini(BATCH, count - s);
    gather(cells + s, n, neighbours);
    memset(y, 0, sizeof y);
    for (int i = 0; i <= nf; i++) add3(X[i], (float)V[i * 3], (float)V[i * 3 + 1], (float)V[i * 3 + 2], y[0], y[1], y[2]);
    for (int c = 0; c < 3; c++)
      for (int k = 0; k < n; k++) out[c][cells[s + k]] = y[c][k] + centreOf;
  }
}
static int fitted(int nf, float ridge, int without) {  // solves for V, with all reference modules or without one fold of them
  int w = nf + 1;
  for (int i = 0; i < w * w; i++) work[i] = M[i] - (without < 0 ? 0 : Mfold[without][i]);
  for (int c = 0; c < 3; c++)
    for (int i = 0; i < w; i++) V[i * 3 + c] = Vt[c][i] - (without < 0 ? 0 : Vfold[without][c][i]);
  for (int i = 0; i < nf; i++) work[i * w + i] += ridge;
  return cholesky(work, w, V, 3);
}
// Least squares. The reference modules show known levels: they alone keep the filter honest. All other modules are only guessed;
// they count with the weight `trust`, because a filter that learns from its own guesses drifts away when many of them are wrong.
// The light of a reference module itself comes from a filter that has learned without it (and without the rest of its fold). Otherwise it
// would come out better than that of other modules, its neighbours would be guessed with this knowledge, and in the next round they would
// give the answer away: the filter would trust neighbours more than they deserve, a little more in every round.
static int learn(int neighbours, float ridge, float trust) {
  int nf = neighbours ? F1 : F0, w = nf + 1;
  memset(M, 0, sizeof M);
  memset(Vt, 0, sizeof Vt);
  if (trust > 0) {
    for (int s = 0; s < learns; s += BATCH) {
      int n = mini(BATCH, learns - s);
      gather(learnCell + s, n, neighbours);
      float t[BATCH] __attribute__((aligned(64)));
      if (neighbours)
        for (int i = F0; i <= F1; i++) against(X[i], i + 1, M + i * w);
      for (int c = 0; c < 3; c++) {
        for (int k = 0; k < BATCH; k++) t[k] = k < n ? guess[c][learnCell[s + k]] - centreOf : 0;
        against(t, nf + 1, Vt[c]);
      }
    }
    for (int i = 0; i < F0; i++)
      for (int j = 0; j <= i; j++) M[i * w + j] = cov[i * (F0 + 1) + j];
    if (!neighbours)
      for (int j = 0; j <= F0; j++) M[F0 * w + j] = cov[F0 * (F0 + 1) + j];
    for (int i = 0; i < w * w; i++) M[i] *= trust;
    for (int c = 0; c < 3; c++)
      for (int i = 0; i <= nf; i++) Vt[c][i] *= trust;
  }
  for (int f = 0; f < FOLDS; f++) {
    memset(Mfold[f], 0, (size_t)(w * w) * sizeof *M);
    memset(Vfold[f], 0, sizeof Vfold[f]);
    for (int s = 0; s < foldSize[f]; s += BATCH) {
      int n = mini(BATCH, foldSize[f] - s);
      gather(foldCell[f] + s, n, neighbours);
      float t[BATCH] __attribute__((aligned(64)));
      for (int i = 0; i <= nf; i++) against(X[i], i + 1, Mfold[f] + i * w);
      for (int c = 0; c < 3; c++) {
        for (int k = 0; k < BATCH; k++) t[k] = k < n ? lights[3][pilotLevel[theClass][foldPilot[f][s + k]][c]] - centreOf : 0;
        against(t, nf + 1, Vfold[f][c]);
      }
    }
    for (int i = 0; i < w * w; i++) M[i] += Mfold[f][i];
    for (int c = 0; c < 3; c++)
      for (int i = 0; i < w; i++) Vt[c][i] += Vfold[f][c][i];
  }
  ridge *= pilots + trust * learns;
  if (!fitted(nf, ridge, -1)) return 0;
  apply(useCell, uses, nf, neighbours);
  for (int f = 0; f < FOLDS; f++) {
    if (!fitted(nf, ridge, f)) return 0;
    apply(foldCell[f], foldSize[f], nf, neighbours);
  }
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
static float quality(float (*sum)[GRID * GRID], float weight) {
  plan(sum, weight);
  uses = 0;  // the other modules do not matter here
  if (!learn(0, set[RIDGE_FIRST], 0)) return 0;
  float spread = 0, bits = 0;
  for (int k = 0; k < 8; k++) spread += (light[k] - centreOf) * (light[k] - centreOf) / 8;
  for (int c = 0; c < 3; c++) {
    float err[REGIONS * REGIONS] = {0}, n[REGIONS * REGIONS] = {0};
    for (int k = 0; k < pilots; k++) {
      float d = out[c][pilotCell[k]] - lights[3][pilotLevel[theClass][k][c]];
      int r = regionOf(pilotCell[k]);
      err[r] += d * d;
      n[r]++;
    }
    for (int r = 0; r < REGIONS * REGIONS; r++) bits += minf(maxf(.7213f * flog(spread * n[r] / err[r]), 0), bitsPer);  // log2(..) / 2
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
static float tie[6];             // the errors' correlations, inverted: red, green, blue; red-green, green-blue, red-blue
static float hint[3 * DATA][3];  // what the error correction thinks of each bit (log of the odds for 0), or 0
#define FEW 3                    // a third of the modules is enough to see where the levels lie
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
static inline void judge(const look *l, float y0, float y1, float y2, const float (*hints)[3], vf *p) {
  const float y[3] = {y0, y1, y2};
  vf u[3], h[3], alone[3];
  float low[3], from = 0;
  int k0 = 0, k1 = 0, k2 = 0;
  vf none = {0};
  for (int c = 0; c < 3; c++) {
    u[c] = __builtin_elementwise_max(__builtin_elementwise_min((y[c] - l[c].at) * l[c].grip, none + FAR), none - FAR);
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
    float top0 = from + LEAST - low[1] - low[2], top1 = from + LEAST - low[0] - low[2];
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
    judge(looks[z], y0, y1, y2, hinted ? hint + 3 * i : 0, p);
    seen[z][0] += p[0];
    seen[z][1] += p[1];
    seen[z][2] += p[2];
    sums[z][0] += p[0] * y0;
    sums[z][1] += p[1] * y1;
    sums[z][2] += p[2] * y2;
  }
}
static const int measured[4] = {0, 2, 5, 7};  // the levels that the reference modules show
static inline int kindOf(int lv) { return lv < 2 ? 0 : lv < 5 ? 1 : lv < 7 ? 2 : 3; }
static void study(int hinted) {
  // 1. The reference modules show four of the levels. A smooth curve through them tells roughly where all eight lie.
  float at4[4], curve[3][8];
  for (int q = 0; q < 4; q++) at4[q] = lights[3][measured[q]];
  for (int c = 0; c < 3; c++) {
    double s[4] = {0}, n[4] = {0};
    for (int k = 0; k < pilots; k++) {
      int cell = pilotCell[k], q = kindOf(pilotLevel[theClass][k][c]);
      const float *w = lean[zoneOf(cell)][c];
      s[q] += out[c][cell] - w[0] - w[1] * (at4[q] - centreOf);
      n[q]++;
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
  // 3. The scatter comes from the reference modules, because what they show is known. Judged by its own guesses, the reader would think too
  // well of itself. Middle levels scatter more than black and white.
  float var[3][4], worst = 0;
  double part[ZONES * ZONES] = {0}, times[ZONES * ZONES] = {0}, cross[6] = {0};
  static float error[3][4000];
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
      e[q] += d * d;
      w[q]++;
    }
    for (int q = 0; q < 4; q++) var[c][q] = (float)(e[q] / w[q]) + 1e-6f;
    for (int k = 0; k < pilots; k++) {
      int q = kindOf(pilotLevel[theClass][k][c]), z = zoneOf(pilotCell[k]);
      error[c][k] /= rootf(var[c][q]);
      part[z] += error[c][k] * error[c][k];
      times[z]++;
    }
    worst = maxf(worst, (var[c][0] + var[c][1] + var[c][2] + var[c][3]) / 4);
  }
  for (int k = 0; k < pilots; k++) {
    float r = error[0][k], g = error[1][k], b = error[2][k];
    cross[0] += r * r;
    cross[1] += g * g;
    cross[2] += b * b;
    cross[3] += r * g;
    cross[4] += g * b;
    cross[5] += r * b;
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
      double s = set[REGION_WHOLE], w = set[REGION_WHOLE];
      for (int j = maxi(0, zy - 1); j <= mini(ZONES - 1, zy + 1); j++)
        for (int i = maxi(0, zx - 1); i <= mini(ZONES - 1, zx + 1); i++) {
          double share = i == zx && j == zy ? 1 : set[REGION_NEXT];
          s += share * part[j * ZONES + i];
          w += share * times[j * ZONES + i];
        }
      float more = (float)(s / w);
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
}
// The reference modules are guessed like all others, although their level is known. Otherwise their neighbours, estimated with that
// knowledge, would give the answer away, and the filter would learn from hints that it does not get anywhere else.
static void known(void) {
  for (int i = 0; i < CELLS; i++)
    if (kind[i] == IS_FIXED)
      for (int c = 0; c < 3; c++) guess[c][i] = lights[3][fixedLevel[i]];
}
KERNEL float reckonPart(const int32_t *cells, int from, int to, const float (*hints)[3]) {
  vf all, doubt = {0};
  memcpy(&all, light, sizeof all);
  for (int i = from; i < to; i++) {
    int cell = cells[i];
    vf p[3];
    judge(looks[zoneOf(cell)], out[0][cell], out[1][cell], out[2][cell], hints ? hints + 3 * i : 0, p);
    for (int c = 0; c < 3; c++) {
      guess[c][cell] = sum8(p[c] * all);
      doubt -= p[c] * vlog(p[c] + 1e-9f);
    }
  }
  return sum8(doubt) * 1.44269504f;
}
static float reckon(int hinted) {  // returns how much is known about a data module, in bits: 9 is everything
  float doubt = 0;
  for (int i = 0; i < DATA; i += 512) doubt += reckonPart(dataCell, i, mini(DATA, i + 512), hinted ? hint : 0);
  for (int i = 0; i < pilots; i += 512) reckonPart(pilotCell, i, mini(pilots, i + 512), 0);
  return 9 - doubt / DATA;
}

// ---- 6. error correction
static float chan[COLS * Z], post[COLS * Z], msg[(8000 + 2 * COLS) / 2 * Z];
static float bitl[3 * DATA][3];
KERNEL float bitsPart(int from, int to, int hinted) {
  float got = 0;
  for (int i = from; i < to; i++) {
    int cell = dataCell[i];
    vf p[3];
    judge(looks[zoneOf(cell)], out[0][cell], out[1][cell], out[2][cell], hinted ? hint + 3 * i : 0, p);
    for (int c = 0; c < 3; c++)
      for (int w = 0; w < bitsPer; w++) {
        float s1 = sum8(p[c] * bitOf[w]), s0 = 1 - s1, l = flog((maxf(s0, 0) + 2e-5f) / (s1 + 2e-5f));
        if (hinted) l -= hint[3 * i + c][w];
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
KERNEL void boxplus(const float *restrict a, const float *restrict b, float *restrict o) {  // the check rule, with a two-piece correction
  for (int i = 0; i < Z; i++) {
    float x = a[i], y = b[i], ax = absf(x), ay = absf(y), m = ax < ay ? ax : ay, s = absf(x + y), d = absf(x - y);
    m = (x < 0) != (y < 0) ? -m : m;
    float e = .6931f - .375f * s, f = .3f - .1f * s;
    e = e > f ? e : f;
    e = e > 0 ? e : 0;
    float g = .6931f - .375f * d, h = .3f - .1f * d;
    g = g > h ? g : h;
    g = g > 0 ? g : 0;
    o[i] = m + e - g;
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
static int repair(const graph *g, int rounds, int restart) {  // layer after layer; returns the number of checks that still fail
  static float x[40][Z], f[40][Z], b[40][Z];
  int K = g->kb, q = g->q, bad = 1;
  if (restart) memset(msg, 0, (size_t)(g->edges + 2 * q) * Z * 4);
  if (restart) memcpy(post, chan, sizeof post);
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
      memcpy(f[0], x[0], Z * 4);
      for (int e = 1; e < d - 1; e++) boxplus(f[e - 1], x[e], f[e]);
      memcpy(b[d - 1], x[d - 1], Z * 4);
      for (int e = d - 2; e > 0; e--) boxplus(b[e + 1], x[e], b[e]);
      for (int e = 0; e < d; e++) {
        float *r = m + e * Z, *y = x[e];
        if (!e)
          memcpy(r, b[1], Z * 4);
        else if (e == d - 1)
          memcpy(r, f[d - 2], Z * 4);
        else
          boxplus(f[e - 1], b[e + 1], r);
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
int lux_solve(int loops) {
  if (!added) return 0;
  const graph *g = codeOf(theClass);
  plan(acc, weightSum);
  covariance();
  float var[3];
  info[LUX_ROUNDS] = 0;
  if (!learn(0, set[RIDGE_FIRST], 0)) return 0;
  scatter(var);
  freshLooks(var);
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
  int bad = 1;
  for (int l = 0; l < loops; l++) {
    bad = repair(g, set[REPAIRS], !l);
    info[LUX_FAILING] = bad;
    if (!bad) break;
    if (l + 1 == loops) break;
    takeHints(g);
    reckon(1);
    if (!learn(1, set[RIDGE], set[TRUST_HINTED])) return 0;
    study(1);
    toBits(g, 1);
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
