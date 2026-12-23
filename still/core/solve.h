// ---- 4. a filter that learns what this camera does to this screen, and undoes it ------------------------------------------
#define FMAX 420
static int F0, F1;                               // numbers the filter looks at: light around the middle of a module; and with what its neighbours most probably show
#ifdef LUX_TEST
static float tuned[16] = {4, 4, 1e-4f, 2e-3f, 24, .1f, 13, 5, 8, 0, 0, 0, 0, 0, 0, 0}; void lux_tune(int i, float v) { tuned[i] = v; }
#define TUNE(i, v) tuned[i]
#else
#define TUNE(i, v) (v)
#endif
#define BATCH 128
#define ZONES 9
static float out[3][CELLS], guess[3][CELLS];     // light of each module: measured, and the most probable one
static float X[FMAX + 1][BATCH] __attribute__((aligned(64))); static int where[FMAX]; static const float *plane[FMAX]; static int nextTo[80]; static const float *whose[80];
#define EVERY 3                                  // a third of the modules is enough to learn from
static double cov[(FMAX + 1) * (FMAX + 1)], M[(FMAX + 1) * (FMAX + 1)], V[(FMAX + 1) * 3]; static int32_t useCell[CELLS], learnCell[CELLS / EVERY + 1]; static int uses, learns;
static const float *light;                        // the levels of the class that is being read, and their mean
static float centreOf; static int bitsPer;
#define KERNEL __attribute__((noinline)) static    // small and called often: browsers then switch to their fast version early
KERNEL void against(const float *x, int m, double *out) {   // products of one row with the first m rows of X, over a batch
  int j = 0; for (; j + 4 <= m; j += 4) { const float *a = X[j], *b = X[j + 1], *c = X[j + 2], *d = X[j + 3]; v4 p = {0}, q = {0}, r = {0}, s = {0};
    for (int i = 0; i < BATCH; i += 4) { v4 y = *(const v4 *)(x + i); p += y * *(const v4 *)(a + i); q += y * *(const v4 *)(b + i); r += y * *(const v4 *)(c + i); s += y * *(const v4 *)(d + i); }
    out[j] += p[0] + p[1] + p[2] + p[3]; out[j + 1] += q[0] + q[1] + q[2] + q[3]; out[j + 2] += r[0] + r[1] + r[2] + r[3]; out[j + 3] += s[0] + s[1] + s[2] + s[3]; }
  for (; j < m; j++) { const float *a = X[j]; v4 p = {0}; for (int i = 0; i < BATCH; i += 4) p += *(const v4 *)(x + i) * *(const v4 *)(a + i); out[j] += p[0] + p[1] + p[2] + p[3]; }
}
static double Vt[3][FMAX + 1];                      // products with the three colours to learn
static void plan(void) {
  int n = 0, far = (int)TUNE(6, 13), farSquare = (int)TUNE(7, 5), ring = (int)TUNE(8, 8); for (int p = 0; p < 6; p++) for (int b = -5; b <= 5; b++) for (int a = -5; a <= 5; a++) if (a * a + b * b <= (p < 3 ? far : farSquare)) { where[n] = b * GRID + a; plane[n++] = acc[p]; }
  F0 = n; n = 0; for (int c = 0; c < 3; c++) for (int b = -2; b <= 2; b++) for (int a = -2; a <= 2; a++) if ((a || b) && a * a + b * b <= ring) { nextTo[n] = b * SIDE + a; whose[n++] = guess[c]; } F1 = F0 + n;
  uses = learns = 0; for (int i = 0; i < CELLS; i++) if (kind[i] != IS_FIXED) { if (kind[i] == IS_DATA && (i % SIDE + i / SIDE) % EVERY == 0) learnCell[learns++] = i; useCell[uses++] = i; }
}
KERNEL void gather(const int32_t *cells, int n, int neighbours) {   // one batch of modules, a row for each number
  float iw = 1 / weightSum; int at[BATCH]; for (int k = 0; k < n; k++) at[k] = fineIndex(cells[k]);
  for (int f = 0; f < F0; f++) { const float *p = plane[f] + where[f]; float *x = X[f]; for (int k = 0; k < n; k++) x[k] = p[at[k]] * iw; for (int k = n; k < BATCH; k++) x[k] = 0; }
  int f = F0; if (neighbours) for (int j = 0; j < F1 - F0; j++, f++) { const float *g = whose[j]; int o = nextTo[j]; for (int k = 0; k < n; k++) { int i = cells[k] + o; X[f][k] = i < 0 || i >= CELLS ? 0 : 3 * (g[i] - centreOf); } for (int k = n; k < BATCH; k++) X[f][k] = 0; }
  for (int k = 0; k < BATCH; k++) X[f][k] = k < n ? 1 : 0;
}
static void covariance(void) { memset(cov, 0, sizeof cov); for (int s = 0; s < learns; s += BATCH) { gather(learnCell + s, mini(BATCH, learns - s), 0); for (int i = 0; i <= F0; i++) against(X[i], i + 1, cov + i * (F0 + 1)); } }
KERNEL void add3(const float *x, float a, float b, float c, float *restrict p, float *restrict q, float *restrict r) { v4 u = {a, a, a, a}, v = {b, b, b, b}, w = {c, c, c, c}; for (int i = 0; i < BATCH; i += 4) { v4 y = *(const v4 *)(x + i); *(v4 *)(p + i) += u * y; *(v4 *)(q + i) += v * y; *(v4 *)(r + i) += w * y; } }
static void apply(int nf, int neighbours) {      // the filter V on every module
  static float y[3][BATCH] __attribute__((aligned(64))); for (int s = 0; s < uses; s += BATCH) { int n = mini(BATCH, uses - s); gather(useCell + s, n, neighbours); memset(y, 0, sizeof y);
    for (int i = 0; i <= nf; i++) add3(X[i], (float)V[i * 3], (float)V[i * 3 + 1], (float)V[i * 3 + 2], y[0], y[1], y[2]); for (int c = 0; c < 3; c++) for (int k = 0; k < n; k++) out[c][useCell[s + k]] = y[c][k] + centreOf; }
}
// Least squares. The reference modules show known levels: they alone keep the filter honest. All other modules are only guessed;
// they count with the weight `trust`, because a filter that learns from its own guesses drifts away when many of them are wrong.
static int learn(int neighbours, float ridge, float trust) {
  int nf = neighbours ? F1 : F0, w = nf + 1; memset(M, 0, sizeof M); memset(Vt, 0, sizeof Vt); 
  if (trust > 0) { for (int s = 0; s < learns; s += BATCH) { int n = mini(BATCH, learns - s); gather(learnCell + s, n, neighbours); float t[BATCH] __attribute__((aligned(64)));
      if (neighbours) for (int i = F0; i <= F1; i++) against(X[i], i + 1, M + i * w);
      for (int c = 0; c < 3; c++) { for (int k = 0; k < BATCH; k++) t[k] = k < n ? guess[c][learnCell[s + k]] - centreOf : 0; against(t, nf + 1, Vt[c]); } }
    for (int i = 0; i < F0; i++) for (int j = 0; j <= i; j++) M[i * w + j] = cov[i * (F0 + 1) + j]; if (!neighbours) for (int j = 0; j <= F0; j++) M[F0 * w + j] = cov[F0 * (F0 + 1) + j];
    for (int i = 0; i < w * w; i++) M[i] *= trust; for (int c = 0; c < 3; c++) for (int i = 0; i <= nf; i++) Vt[c][i] *= trust; }
  for (int s = 0; s < pilots; s += BATCH) { int n = mini(BATCH, pilots - s); gather(pilotCell + s, n, neighbours); float t[BATCH] __attribute__((aligned(64))); for (int i = 0; i <= nf; i++) against(X[i], i + 1, M + i * w);
    for (int c = 0; c < 3; c++) { for (int k = 0; k < BATCH; k++) t[k] = k < n ? lights[3][pilotLevel[theClass][s + k][c]] - centreOf : 0; against(t, nf + 1, Vt[c]); } }
  for (int c = 0; c < 3; c++) for (int i = 0; i <= nf; i++) V[i * 3 + c] = Vt[c][i]; float all = pilots + trust * learns;
  for (int i = 0; i < nf; i++) M[i * w + i] += ridge * all; if (!cholesky(M, w, V, 3)) return 0; apply(nf, neighbours); return 1;
}
static void scatter(float *err) {                 // how far the reference modules end up from what they show
  for (int c = 0; c < 3; c++) { double e = 0; for (int k = 0; k < pilots; k++) { float d = out[c][pilotCell[k]] - lights[3][pilotLevel[theClass][k][c]]; e += d * d; } float s = 1 - .7f * F0 / (float)pilots; err[c] = (float)(e / pilots) / (s * s); }
}

// ---- 5. from light to probabilities: where each level lies in this region, and how much it scatters
typedef struct { vf at, slope, base; float var[8]; } look; static look looks[ZONES * ZONES][3]; static inline int zoneOf(int cell) { return (cell / SIDE * ZONES / SIDE) * ZONES + cell % SIDE * ZONES / SIDE; }
static inline vf vexp(vf x) {                    // e^x for x <= 0
  vf t = x * 1.44269504f, f = __builtin_elementwise_floor(t), r = (t - f) * 0.69314718f; vi e = (__builtin_convertvector(f, vi) + 127) << 23; vf y = 1 + r * (1 + r * (0.5f + r * (0.16666667f + r * (0.0416667f + r * 0.0085f)))); return (vf)e * y;
}
static inline void ready8(look *l) { for (int k = 0; k < 8; k++) { l->slope[k] = -.5f / l->var[k]; l->base[k] = -.5f * flog(l->var[k]); } }
static inline vf chances(const look *l, float y) {   // how likely each of the 8 levels is
  vf d = y - l->at, q = d * d * l->slope + l->base; float top = q[0]; for (int k = 1; k < 8; k++) top = maxf(top, q[k]); q -= top; vf low = {0}; low -= 80; q = __builtin_elementwise_max(q, low); q = vexp(q); float s = 0; for (int k = 0; k < 8; k++) s += q[k]; return q * (1 / s);
}
static void flat(const float *var) { for (int z = 0; z < ZONES * ZONES; z++) for (int c = 0; c < 3; c++) for (int k = 0; k < 8; k++) { looks[z][c].at[k] = light[k]; looks[z][c].var[k] = var[c]; } for (int z = 0; z < ZONES * ZONES; z++) for (int c = 0; c < 3; c++) ready8(&looks[z][c]); }
KERNEL void weigh(int from, int to, vf (*n)[3], vf (*a)[3], vf (*b)[3]) { for (int i = from; i < to; i++) { int cell = dataCell[i], z = zoneOf(cell); for (int c = 0; c < 3; c++) { float y = out[c][cell]; vf p = chances(&looks[z][c], y); n[z][c] += p; a[z][c] += p * y; b[z][c] += p * y * y; } } }
static void study(void) {                        // measures the levels of each region, softly, and checks the scatter on the reference modules
  static vf n[ZONES * ZONES][3], a[ZONES * ZONES][3], b[ZONES * ZONES][3]; memset(n, 0, sizeof n); memset(a, 0, sizeof a); memset(b, 0, sizeof b);
  for (int i = 0; i < DATA; i += 512) weigh(i, mini(DATA, i + 512), n, a, b);
  for (int z = 0; z < ZONES * ZONES; z++) for (int c = 0; c < 3; c++) { double A[9] = {0}, B[3] = {0}; look *l = &looks[z][c];
    for (int k = 0; k < 8; k++) { double t[3] = {1, light[k], light[k] * light[k]}; for (int i = 0; i < 3; i++) { for (int j = 0; j < 3; j++) A[i * 3 + j] += n[z][c][k] * t[i] * t[j]; B[i] += a[z][c][k] * t[i]; } } double prior[3] = {0, 1, 0}; for (int i = 0; i < 3; i++) { A[i * 3 + i] += 12; B[i] += 12 * prior[i]; } if (!cholesky(A, 3, B, 1)) continue;
    double s0 = 0, s1 = 0, s2 = 0, r0 = 0, r1 = 0, all = 0, sum = 0; float at[8]; for (int k = 0; k < 8; k++) { at[k] = (float)(B[0] + B[1] * light[k] + B[2] * light[k] * light[k]); double v = b[z][c][k] - 2 * at[k] * a[z][c][k] + at[k] * at[k] * n[z][c][k], w = n[z][c][k]; s0 += w; s1 += w * light[k]; s2 += w * light[k] * light[k]; r0 += v; r1 += v * light[k]; all += v; sum += w; }
    double v = all / sum, d = s0 * s2 - s1 * s1, g = d > 1e-9 ? (s0 * r1 - s1 * r0) / d : 0, o = d > 1e-9 ? (s2 * r0 - s1 * r1) / d : v; for (int k = 0; k < 8; k++) { l->at[k] = at[k]; double q = o + g * light[k]; l->var[k] = (float)(q > .4 * v ? q : .4 * v) + 1e-6f; } }
  float worst = 0; for (int c = 0; c < 3; c++) { double e = 0, w = 0; for (int k = 0; k < pilots; k++) { int cell = pilotCell[k], lv = pilotLevel[theClass][k][c]; const look *l = &looks[zoneOf(cell)][c]; float d = out[c][cell] - l->at[lv]; e += d * d / l->var[lv]; w++; } float r = (float)(e / w); worst = maxf(worst, r); r = r < .8f ? .8f : r > 3 ? 3 : r; for (int z = 0; z < ZONES * ZONES; z++) for (int k = 0; k < 8; k++) looks[z][c].var[k] *= r; } for (int z = 0; z < ZONES * ZONES; z++) for (int c = 0; c < 3; c++) ready8(&looks[z][c]); info[LUX_SCATTER] = worst;
}
// The reference modules are guessed like all others, although their level is known. Otherwise their neighbours, estimated with that
// knowledge, would give the answer away, and the filter would learn from hints that it does not get anywhere else.
static void known(void) { for (int i = 0; i < CELLS; i++) if (kind[i] == IS_FIXED) for (int c = 0; c < 3; c++) guess[c][i] = lights[3][fixedLevel[i]]; }
KERNEL void reckonPart(int from, int to) { vf all; memcpy(&all, light, sizeof all); for (int i = from; i < to; i++) { int cell = useCell[i], z = zoneOf(cell); for (int c = 0; c < 3; c++) { vf p = chances(&looks[z][c], out[c][cell]) * all; float m = 0; for (int k = 0; k < 8; k++) m += p[k]; guess[c][cell] = m; } } }
static void reckon(void) { for (int i = 0; i < uses; i += 512) reckonPart(i, mini(uses, i + 512)); }

// ---- 6. error correction
static float chan[COLS * Z], post[COLS * Z], msg[(8000 + 2 * COLS) / 2 * Z]; static float bitl[3 * DATA][3];
static float toBits(const graph *g) {            // log-likelihood ratios for all bits; returns how many bits per module come through
  double got = 0; for (int i = 0; i < DATA; i++) { int cell = dataCell[i], z = zoneOf(cell); for (int c = 0; c < 3; c++) { vf p = chances(&looks[z][c], out[c][cell]); float s1w[3] = {p[4] + p[5] + p[6] + p[7], p[2] + p[3] + p[4] + p[5], p[1] + p[2] + p[5] + p[6]}; for (int w = 0; w < bitsPer; w++) { float s1 = s1w[w] + 1e-12f, s0 = 1 - s1w[w]; s0 = s0 > 1e-7f ? s0 : 1e-7f; float l = flog(s0 / s1); bitl[i * 3 + c][w] = l; float q = s1 / (s0 + s1); got += 1 + (q * flog(q) + (1 - q) * flog(1 - q)) * 1.44269504f; } } }
  for (int i = 0; i < g->cols; i++) { int w = g->level[i]; const int32_t *s = slotOf[w] + g->rank[i] * Z; for (int t = 0; t < Z; t++) { float l = bitl[s[t]][w]; chan[i * Z + t] = l > 25 ? 25 : l < -25 ? -25 : l; } } return (float)(got / DATA);
}
KERNEL void boxplus(const float *restrict a, const float *restrict b, float *restrict o) {   // the check rule, with a two-piece correction
  for (int i = 0; i < Z; i++) { float x = a[i], y = b[i], ax = absf(x), ay = absf(y), m = ax < ay ? ax : ay, s = absf(x + y), d = absf(x - y); m = (x < 0) != (y < 0) ? -m : m;
    float e = .6931f - .375f * s, f = .3f - .1f * s; e = e > f ? e : f; e = e > 0 ? e : 0; float g = .6931f - .375f * d, h = .3f - .1f * d; g = g > h ? g : h; g = g > 0 ? g : 0; o[i] = m + e - g; }
}
static void turnL(const float *s, float *d, int k) { memcpy(d, s + k, (size_t)(Z - k) * 4); memcpy(d + Z - k, s, (size_t)k * 4); }
static void turnR(const float *s, float *d, int k) { memcpy(d + k, s, (size_t)(Z - k) * 4); memcpy(d, s + Z - k, (size_t)k * 4); }
static int unsatisfied(const graph *g) {
  int bad = 0, K = g->kb; static uint8_t s[Z]; for (int l = 0; l < g->q; l++) { for (int t = 0; t < Z; t++) s[t] = post[(K + l) * Z + t] < 0; if (l) for (int t = 0; t < Z; t++) s[t] ^= post[(K + l - 1) * Z + t] < 0; else for (int t = 1; t < Z; t++) s[t] ^= post[(K + g->q - 1) * Z + t - 1] < 0;
    for (int e = g->rowStart[l]; e < g->rowStart[l + 1]; e++) { const float *p = post + g->group[e] * Z; int k = g->shift[e]; for (int t = 0; t < Z; t++) s[t] ^= p[t + k < Z ? t + k : t + k - Z] < 0; } for (int t = 0; t < Z; t++) bad += s[t]; } return bad;
}
static int repair(const graph *g, int rounds, int restart) {   // layer after layer; returns the number of checks that still fail
  static float x[40][Z], f[40][Z], b[40][Z]; int K = g->kb, q = g->q, bad = 1; if (restart) memset(msg, 0, (size_t)(g->edges + 2 * q) * Z * 4); 
  if (restart) memcpy(post, chan, sizeof post);
  for (int it = 1; it <= rounds; it++) { float *m = msg;
    for (int l = 0; l < q; l++) { int s = g->rowStart[l], n = g->rowStart[l + 1] - s, d = n + 2; float *own = post + (K + l) * Z, *prev = l ? own - Z : 0, *last = post + (K + q - 1) * Z;
      for (int e = 0; e < n; e++) { turnL(post + g->group[s + e] * Z, x[e], g->shift[s + e]); float *r = m + e * Z, *y = x[e]; for (int t = 0; t < Z; t++) y[t] -= r[t]; }
      { float *r = m + n * Z, *y = x[n]; for (int t = 0; t < Z; t++) y[t] = own[t] - r[t]; r += Z; y = x[n + 1]; if (l) for (int t = 0; t < Z; t++) y[t] = prev[t] - r[t]; else { y[0] = 60; for (int t = 1; t < Z; t++) y[t] = last[t - 1] - r[t]; } }
      memcpy(f[0], x[0], Z * 4); for (int e = 1; e < d - 1; e++) boxplus(f[e - 1], x[e], f[e]); memcpy(b[d - 1], x[d - 1], Z * 4); for (int e = d - 2; e > 0; e--) boxplus(b[e + 1], x[e], b[e]);
      for (int e = 0; e < d; e++) { float *r = m + e * Z, *y = x[e]; if (!e) memcpy(r, b[1], Z * 4); else if (e == d - 1) memcpy(r, f[d - 2], Z * 4); else boxplus(f[e - 1], b[e + 1], r); for (int t = 0; t < Z; t++) y[t] += r[t]; }
      for (int e = 0; e < n; e++) turnR(x[e], post + g->group[s + e] * Z, g->shift[s + e]); memcpy(own, x[n], Z * 4); if (l) memcpy(prev, x[n + 1], Z * 4); else memcpy(last, x[n + 1] + 1, (Z - 1) * 4); m += d * Z; }
    info[LUX_ROUNDS]++; if (it % 4 == 0 || it == rounds) { bad = unsatisfied(g); if (!bad) break; } }
  return bad;
}
static void reckonFromCode(const graph *g) {     // the error correction knows more than the light alone: use it for the next guess
  for (int i = 0; i < g->cols; i++) { int w = g->level[i]; const int32_t *s = slotOf[w] + g->rank[i] * Z; for (int t = 0; t < Z; t++) bitl[s[t]][w] = post[i * Z + t]; }
  for (int i = 0; i < DATA; i++) for (int c = 0; c < 3; c++) { float p1[3]; for (int w = 0; w < bitsPer; w++) p1[w] = 1 / (1 + fexp(bitl[i * 3 + c][w])); float m = 0, s = 0; for (int k = 0; k < 8; k += 8 >> bitsPer) { float q = 1; for (int w = 0; w < bitsPer; w++) q *= gray8[k] >> (2 - w) & 1 ? p1[w] : 1 - p1[w]; m += q * light[k]; s += q; } guess[c][dataCell[i]] = m / s; }
}
static uint8_t payload[LUX_BYTES]; const uint8_t *lux_payload(void) { return payload; }
int lux_solve(int loops) {
  if (!added) return 0; const graph *g = codeOf(theClass); bitsPer = g->bits; light = lights[bitsPer]; centreOf = 0; for (int k = 0; k < 8; k++) centreOf += light[k] / 8; plan(); covariance(); float var[3]; info[LUX_ROUNDS] = 0; if (!learn(0, TUNE(3, 2e-3f), 0)) return 0; scatter(var); flat(var); known(); reckon();
  for (int i = 0; i < TUNE(0, 4); i++) { if (!learn(0, TUNE(2, 1e-4f), TUNE(5, .1f))) return 0; study(); reckon(); }
  for (int i = 0; i < TUNE(1, 4); i++) { if (!learn(1, TUNE(2, 1e-4f), TUNE(5, .1f))) return 0; study(); reckon(); }
  info[LUX_BITS] = toBits(g); info[LUX_NEED] = 3.f * bitsPer * g->kb / g->cols; int bad = 1;
  for (int l = 0; l < loops; l++) { bad = repair(g, TUNE(4, 24), 1); info[LUX_FAILING] = bad; if (!bad) break; if (l + 1 == loops) break; reckonFromCode(g); known(); if (!learn(1, TUNE(2, 1e-4f), TUNE(5, .1f))) return 0; study(); info[LUX_BITS] = toBits(g); }
  if (bad) return 0; int K = g->kb * Z; for (int i = 0; i < K / 8; i++) { uint8_t v = 0; for (int j = 0; j < 8; j++) v = (uint8_t)(v << 1 | (post[i * 8 + j] < 0)); payload[i] = v; } scramble(payload, K / 8); return 1;
}
// for tests: what was measured
#ifdef LUX_TEST
const float *lux_debug(int what) { return what < 3 ? out[what] : what < 6 ? guess[what - 3] : what == 6 ? raw[1] : what == 7 ? chan : what == 8 ? post : acc[0]; }
const uint8_t *lux_truth(void) { return bitsOf; }   // the bits of the picture drawn last
const uint8_t *lux_strength(void) { return codeOf(theClass < 0 ? 0 : theClass)->level; }
#endif
#ifdef LUX_TEST
static float testCut = 1; void lux_cut(float c) { testCut = c; }
int lux_marks(const uint8_t *rgba, int w, int h, int stride, int d, float *outMarks) { photo im = {.p = rgba, .w = w, .h = h, .stride = stride}; if (!shrink(&im, d)) return -1; cutAt(testCut); scan(); for (int i = 0; i < nmarks; i++) { outMarks[4 * i] = marks[i].x * d; outMarks[4 * i + 1] = marks[i].y * d; outMarks[4 * i + 2] = marks[i].e * d; outMarks[4 * i + 3] = marks[i].n; } return nmarks; }
#endif
