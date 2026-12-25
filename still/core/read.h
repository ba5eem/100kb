// ---- reading a picture of the code ----------------------------------------------------------------------------------------
static float info[LUX_NUMBERS];
const float *lux_info(void) { return info; }
// A picture: 8-bit RGBA, or what a camera delivers: brightness, and colour (Cb, Cr) at half the size. Converted to RGB by others, colours
// that do not exist on a screen are cut off, and with them some of what the fine details say. Here nothing is cut off.
typedef struct {
  const uint8_t *p;
  int w, h, stride;
  const uint8_t *cb, *cr;
  int cstride, cstep;
  float black, gain, rv, gu, gv, bu;
} photo;

static inline v4 rgb(const photo *im, float y, float u, float v) {
  y = (y - im->black) * im->gain;
  return (v4){y + im->rv * v, y + im->gu * u + im->gv * v, y + im->bu * u, 0};
}
static inline float held(float x, float hi) { return x > 0 ? x < hi ? x : hi : 0; }
static inline v4 texel(const photo *im, int x, int y) {
  b4 b;
  memcpy(&b, im->p + y * im->stride + 4 * x, 4);
  return __builtin_convertvector(b, v4);
}
static inline v4 bilinear(const photo *im, float x, float y) {  // x, y: 0 is the left or upper edge of the picture
  x = held(x - .5f, im->w - 1.001f);
  y = held(y - .5f, im->h - 1.001f);
  int i = (int)x, j = (int)y;
  float u = x - i, v = y - j;
  if (!im->cb)
    return (texel(im, i, j) * (1 - u) + texel(im, i + 1, j) * u) * (1 - v) +
           (texel(im, i, j + 1) * (1 - u) + texel(im, i + 1, j + 1) * u) * v;
  const uint8_t *a = im->p + j * im->stride + i, *b = a + im->stride;
  float l = (a[0] * (1 - u) + a[1] * u) * (1 - v) + (b[0] * (1 - u) + b[1] * u) * v;
  x = held(x / 2 - .25f, (im->w >> 1) - 1.001f);
  y = held(y / 2 - .25f, (im->h >> 1) - 1.001f);
  i = (int)x;
  j = (int)y;
  u = x - i;
  v = y - j;
  int o = j * im->cstride + i * im->cstep, s = im->cstep, t = im->cstride;
  const uint8_t *c = im->cb + o, *d = im->cr + o;
  return rgb(im, l, (c[0] * (1 - u) + c[s] * u) * (1 - v) + (c[t] * (1 - u) + c[t + s] * u) * v - 128,
             (d[0] * (1 - u) + d[s] * u) * (1 - v) + (d[t] * (1 - u) + d[t + s] * u) * v - 128);
}
static inline float grey(const photo *im, float x, float y) {  // brightness, 0..1020
  if (!im->cb) {
    v4 p = bilinear(im, x, y);
    return p[0] + 2 * p[1] + p[2];
  }
  x = held(x - .5f, im->w - 1.001f);
  y = held(y - .5f, im->h - 1.001f);
  int i = (int)x, j = (int)y;
  float u = x - i, v = y - j;
  const uint8_t *a = im->p + j * im->stride + i, *b = a + im->stride;
  return 4 * ((a[0] * (1 - u) + a[1] * u) * (1 - v) + (b[0] * (1 - u) + b[1] * u) * v);
}
// Four neighbouring camera pixels, and how much each counts for the place x. Where the photo has few pixels for each place of the grid, a
// smooth curve goes through them; where it has plenty, each counts with its share of a window that is `wide` pixels wide.
typedef struct {
  int first;
  v4 weight;
} four;
static inline four around(float x, float wide) {
  if (wide < 1.5f) {
    x -= .5f;
    int i = (int)__builtin_floorf(x);
    float u = x - i;
    return (four){i - 1,
                  {u * (-.5f + u * (1 - .5f * u)), 1 + u * u * (1.5f * u - 2.5f), u * (.5f + u * (2 - 1.5f * u)), u * u * (.5f * u - .5f)}};
  }
  if (wide > 3) wide = 3;
  float a = x - wide / 2;
  int i = (int)__builtin_floorf(a);
  a -= i;
  const v4 from = {0, 1, 2, 3}, none = {0, 0, 0, 0};
  v4 share = __builtin_elementwise_min(from + 1, none + (a + wide)) - __builtin_elementwise_max(from, none + a);
  return (four){i, __builtin_elementwise_max(share, none) * (1 / wide)};
}
static inline v4 fine(const photo *im, float x, float y, float wide) {  // the light at a place, from 4 x 4 pixels
  four a = around(x, wide), b = around(y, wide);
  if (a.first < 0 || b.first < 0 || a.first > im->w - 4 || b.first > im->h - 4) return bilinear(im, x, y);
  v4 s = {0, 0, 0, 0};
  if (!im->cb) {
    const uint8_t *q = im->p + b.first * im->stride + 4 * a.first;
    for (int r = 0; r < 4; r++, q += im->stride) {
      b4 c[4];
      memcpy(c, q, 16);
      s += b.weight[r] * (a.weight[0] * __builtin_convertvector(c[0], v4) + a.weight[1] * __builtin_convertvector(c[1], v4) +
                          a.weight[2] * __builtin_convertvector(c[2], v4) + a.weight[3] * __builtin_convertvector(c[3], v4));
    }
    return s;
  }
  four c = around(x / 2, wide / 2), d = around(y / 2, wide / 2);
  if (c.first < 0 || d.first < 0 || c.first > (im->w >> 1) - 4 || d.first > (im->h >> 1) - 4) return bilinear(im, x, y);
  const uint8_t *q = im->p + b.first * im->stride + a.first;
  for (int r = 0; r < 4; r++, q += im->stride) {
    b4 t;
    memcpy(&t, q, 4);
    s += b.weight[r] * __builtin_convertvector(t, v4);
  }
  s *= a.weight;
  float light = s[0] + s[1] + s[2] + s[3], u, v;
  if (im->cstep == 2) {  // Cb and Cr take turns
    const uint8_t *o = (im->cb < im->cr ? im->cb : im->cr) + d.first * im->cstride + 2 * c.first;
    vf m = {0};
    for (int r = 0; r < 4; r++, o += im->cstride) {
      b8 t;
      memcpy(&t, o, 8);
      m += d.weight[r] * __builtin_convertvector(t, vf);
    }
    u = m[0] * c.weight[0] + m[2] * c.weight[1] + m[4] * c.weight[2] + m[6] * c.weight[3];
    v = m[1] * c.weight[0] + m[3] * c.weight[1] + m[5] * c.weight[2] + m[7] * c.weight[3];
    if (im->cb > im->cr) {
      float t = u;
      u = v;
      v = t;
    }
  } else {
    int o = d.first * im->cstride + c.first;
    v4 m = {0}, n = {0};
    for (int r = 0; r < 4; r++, o += im->cstride) {
      b4 t, e;
      memcpy(&t, im->cb + o, 4);
      memcpy(&e, im->cr + o, 4);
      m += d.weight[r] * __builtin_convertvector(t, v4);
      n += d.weight[r] * __builtin_convertvector(e, v4);
    }
    m *= c.weight;
    n *= c.weight;
    u = m[0] + m[1] + m[2] + m[3];
    v = n[0] + n[1] + n[2] + n[3];
  }
  return rgb(im, light, u - 128, v - 128);
}

// ---- 1. the four corner marks
#define DETN (2100 * 2100)              // pixels of the reduced photo
#define DETL 8400                       // and of its longer side: there are screenshots of whole pages
#define BLOCKS (DETN / 64 + DETL / 2)   // blocks of 8 x 8, also with incomplete ones at the edges and one more row and column
static uint8_t det[DETN];
static uint8_t thr[BLOCKS];
static int dw, dh, dd, tw;
typedef struct {
  float x, y, e;
  int n;
} mark;
static mark marks[600];
static int nmarks;
// The mean around each 8 x 8 block; and the highest and the lowest of these means nearby: next to a black or a white background, they tell
// what is usual inside the picture
static uint8_t local[3][BLOCKS];
static void nearby(int highest) {
  static uint8_t row[DETL / 8];
  uint8_t *o = local[highest ? 1 : 2];
  const int R = 5, th = (dh + 7) / 8, n = tw * th;
  memcpy(o, local[0], (size_t)n);
  for (int way = 0; way < 2; way++) {  // along the rows, then along the columns
    int len = way ? th : tw, step = way ? tw : 1;
    for (int k = 0; k < n / len; k++) {
      uint8_t *line = o + (way ? k : k * tw);
      for (int i = 0; i < len; i++) row[i] = line[i * step];
      for (int i = 0; i < len; i++) {
        int v = row[i];
        for (int j = maxi(0, i - R); j <= mini(len - 1, i + R); j++) v = highest ? maxi(v, row[j]) : mini(v, row[j]);
        line[i * step] = (uint8_t)v;
      }
    }
  }
}
static void cutAt(int which, float cut) {  // black is what is darker than this part of it
  int n = tw * ((dh + 7) / 8);
  for (int i = 0; i < n; i++) {
    float v = local[which][i] * cut;
    thr[i] = (uint8_t)(v > 254 ? 254 : v);
  }
}
static inline int dark(int x, int y) { return det[y * dw + x] < thr[(y >> 3) * tw + (x >> 3)]; }
static int shrink(const photo *im, int d) {  // grey, d x d pixels averaged, and a local threshold for each 8 x 8 block
  dd = d;
  dw = im->w / d;
  dh = im->h / d;
  if ((int64_t)dw * dh > DETN || mini(dw, dh) < 40 || maxi(dw, dh) > DETL) return 0;
  for (int y = 0; y < dh; y++) {
    uint8_t *o = det + y * dw;
    const uint8_t *q = im->p + y * d * im->stride;
    if (im->cb)
      for (int x = 0; x < dw; x++) {
        int s = 0;
        for (int j = 0; j < d; j++)
          for (int i = 0; i < d; i++) s += q[j * im->stride + x * d + i];
        o[x] = (uint8_t)(s / (d * d));
      }
    else if (d == 1)
      for (int x = 0; x < dw; x++) o[x] = (uint8_t)((q[4 * x] + 2 * q[4 * x + 1] + q[4 * x + 2]) >> 2);
    else if (d == 2)
      for (int x = 0; x < dw; x++) {
        const uint8_t *a = q + 8 * x, *b = a + im->stride;
        o[x] = (uint8_t)((a[0] + a[4] + b[0] + b[4] + 2 * (a[1] + a[5] + b[1] + b[5]) + a[2] + a[6] + b[2] + b[6]) >> 4);
      }
    else
      for (int x = 0; x < dw; x++) {
        int s = 0;
        for (int j = 0; j < d; j++)
          for (int i = 0; i < d; i++) {
            const uint8_t *a = q + j * im->stride + 4 * (x * d + i);
            s += a[0] + 2 * a[1] + a[2];
          }
        o[x] = (uint8_t)(s / (4 * d * d));
      }
  }
  tw = (dw + 7) / 8;
  int th = (dh + 7) / 8;
  static int32_t sum[BLOCKS];
  memset(sum, 0, sizeof(int32_t) * (size_t)(tw + 1) * (size_t)(th + 1));
  for (int j = 0; j < th; j++) {
    int row = 0;
    for (int i = 0; i < tw; i++) {
      int s = 0, n = 0;
      for (int y = j * 8; y < mini(dh, j * 8 + 8); y += 1)
        for (int x = i * 8; x < mini(dw, i * 8 + 8); x++) {
          s += det[y * dw + x];
          n++;
        }
      row += s * 16 / n;
      sum[(j + 1) * (tw + 1) + i + 1] = sum[j * (tw + 1) + i + 1] + row;
    }
  }
  int R = 5;
  for (int j = 0; j < th; j++)
    for (int i = 0; i < tw; i++) {
      int a = maxi(0, i - R), b = mini(tw, i + R + 1), c = maxi(0, j - R), e = mini(th, j + R + 1);
      int s = sum[e * (tw + 1) + b] - sum[c * (tw + 1) + b] - sum[e * (tw + 1) + a] + sum[c * (tw + 1) + a];
      local[0][j * tw + i] = (uint8_t)(s / ((b - a) * (e - c) * 16));
    }
  nearby(1);
  nearby(0);
  return 1;
}
static int five(const float *r) {
  float t = r[0] + r[1] + r[2] + r[3] + r[4];
  if (t < 8) return 0;
  float u = t / 7, v = u * .6f;
  return absf(r[0] - u) < v && absf(r[1] - u) < v && absf(r[2] - 3 * u) < 2.2f * v && absf(r[3] - u) < v && absf(r[4] - u) < v;
}
static float across(int x, int y, int sx, int sy, float want,
                    float *total) {  // the five runs through (x, y) in one direction; gives the middle
  float r[5] = {0};
  int i = x, j = y, lim = (int)(want * 1.5f) + 3;
  if (!dark(x, y)) return -1;
#define IN (i >= 0 && j >= 0 && i < dw && j < dh)
  while (IN && dark(i, j) && r[2] < lim) {
    r[2]++;
    i -= sx;
    j -= sy;
  }
  while (IN && !dark(i, j) && r[1] < lim) {
    r[1]++;
    i -= sx;
    j -= sy;
  }
  while (IN && dark(i, j) && r[0] < lim) {
    r[0]++;
    i -= sx;
    j -= sy;
  }
  float a = r[2];
  i = x + sx;
  j = y + sy;
  while (IN && dark(i, j) && r[2] < 2 * lim) {
    r[2]++;
    i += sx;
    j += sy;
  }
  float b = r[2] - a;
  while (IN && !dark(i, j) && r[3] < lim) {
    r[3]++;
    i += sx;
    j += sy;
  }
  while (IN && dark(i, j) && r[4] < lim) {
    r[4]++;
    i += sx;
    j += sy;
  }
  if (!five(r)) return -1;
  *total = r[0] + r[1] + r[2] + r[3] + r[4];
  if (absf(*total - want) > .45f * want) return -1;
  return (sx ? x : y) + (b - a + 1) / 2 + .5f;
}
static void note(float x, float y, float e) {
  for (int k = 0; k < nmarks; k++) {
    mark *m = &marks[k];
    if (absf(m->x - x) < 2.5f * e && absf(m->y - y) < 2.5f * e && absf(m->e - e) < .5f * e + .5f) {
      float n = m->n + 1;
      m->x += (x - m->x) / n;
      m->y += (y - m->y) / n;
      m->e += (e - m->e) / n;
      m->n++;
      return;
    }
  }
  if (nmarks < 600) marks[nmarks++] = (mark){x, y, e, 1};
}
static void scan(void) {  // adds the marks that show at the present threshold
  for (int y = 1; y < dh - 1; y++) {
    float r[5] = {0};
    int was = dark(0, y), start = 0;
    for (int x = 1; x <= dw; x++) {
      int d = x < dw ? dark(x, y) : !was;
      if (d == was) continue;
      r[0] = r[1];
      r[1] = r[2];
      r[2] = r[3];
      r[3] = r[4];
      r[4] = x - start;
      start = x;
      if (was && five(r)) {
        float t = r[0] + r[1] + r[2] + r[3] + r[4], tv, th2, cx = x - r[4] - r[3] - r[2] / 2;
        float cy = across((int)cx, y, 0, 1, t, &tv);
        if (cy >= 0) {
          float c2 = across((int)cx, (int)cy, 1, 0, t, &th2);
          if (c2 >= 0) note(c2, cy, (tv + th2) / 14);
        }
      }
      was = d;
    }
  }
}
static int homography(const float *from, const float *to, float *h) {  // four points to four points
  double a[8][9];
  for (int i = 0; i < 4; i++) {
    double x = from[2 * i], y = from[2 * i + 1], u = to[2 * i], v = to[2 * i + 1];
    double r1[9] = {x, y, 1, 0, 0, 0, -u * x, -u * y, u}, r2[9] = {0, 0, 0, x, y, 1, -v * x, -v * y, v};
    for (int k = 0; k < 9; k++) {
      a[2 * i][k] = r1[k];
      a[2 * i + 1][k] = r2[k];
    }
  }
  for (int c = 0; c < 8; c++) {
    int p = c;
    for (int r = c + 1; r < 8; r++)
      if (__builtin_fabs(a[r][c]) > __builtin_fabs(a[p][c])) p = r;
    if (__builtin_fabs(a[p][c]) < 1e-9) return 0;
    for (int k = 0; k < 9; k++) {
      double t = a[c][k];
      a[c][k] = a[p][k];
      a[p][k] = t;
    }
    for (int r = 0; r < 8; r++)
      if (r != c) {
        double f = a[r][c] / a[c][c];
        for (int k = c; k < 9; k++) a[r][k] -= f * a[c][k];
      }
  }
  for (int i = 0; i < 8; i++) h[i] = (float)(a[i][8] / a[i][i]);
  h[8] = 1;
  return 1;
}
static const float middles[8] = {9, 9, SIDE - 9, 9, SIDE - 9, SIDE - 9, 9, SIDE - 9};
static inline void project(const float *h, float x, float y, float *u, float *v) {
  float w = 1 / (h[6] * x + h[7] * y + h[8]);
  *u = (h[0] * x + h[1] * y + h[2]) * w;
  *v = (h[3] * x + h[4] * y + h[5]) * w;
}
// n times the variance. `least`: rounding makes it a little less than nothing where all is of one colour, as in a window over the picture or
// where a lamp is reflected.
static inline float spread(float s, float s2, int n, float least) { return maxf(s2 - s * s / n, least * n); }
// Do the four corners really look like the marks? 1 = perfectly. Given up when a corner does so no better than `least`.
static float likeMarks(const photo *im, const float *h, float least) {
  float worst = 1;
  for (int c = 0; c < 4 && worst > least; c++) {
    int x0 = c == 1 || c == 2 ? SIDE - 18 : 0, y0 = c >= 2 ? SIDE - 18 : 0;
    float s = 0, s2 = 0, t = 0, t2 = 0, st = 0;
    int n = 0;
    for (int y = 1; y < 17; y++)
      for (int x = 1; x < 17; x++) {
        float u, v;
        project(h, x0 + x + .5f, y0 + y + .5f, &u, &v);
        if (u < 0 || v < 0 || u > im->w || v > im->h) continue;
        float g = grey(im, u, v), w = fixedLevel[(y0 + y) * SIDE + x0 + x] ? 1 : 0;
        s += g;
        s2 += g * g;
        t += w;
        t2 += w * w;
        st += g * w;
        n++;
      }
    if (n < 180) return 0;
    float r = (st - s * t / n) / rootf(spread(s, s2, n, 4) * (t2 - t * t / n) + 1e-6f);
    worst = minf(worst, r);
  }
  return worst;
}
static void centre(const photo *im, const float *h, int c, float *out) {  // the middle of the black core, to a fraction of a pixel
  float cx = middles[2 * c], cy = middles[2 * c + 1], u0, v0, u1, v1, u2, v2;
  project(h, cx, cy, &u0, &v0);
  project(h, cx + 1, cy, &u1, &v1);
  project(h, cx, cy + 1, &u2, &v2);
  float step = maxf(.12f, .5f / maxf(absf(u1 - u0) + absf(v1 - v0), .5f)), lo = 1e9f, hi = 0, sw = 0, sx = 0, sy = 0;
  for (int pass = 0; pass < 2; pass++)
    for (float b = -4.6f; b <= 4.6f; b += step)
      for (float a = -4.6f; a <= 4.6f; a += step) {
        float g = grey(im, u0 + a * (u1 - u0) + b * (u2 - u0), v0 + a * (v1 - v0) + b * (v2 - v0));
        if (!pass) {
          lo = minf(lo, g);
          hi = maxf(hi, g);
        } else {
          float w = (lo + .85f * (hi - lo) - g) / (.7f * (hi - lo) + 1e-3f);
          w = w < 0 ? 0 : w > 1 ? 1 : w;
          sw += w;
          sx += w * a;
          sy += w * b;
        }
      }
  if (sw > 0) {
    sx /= sw;
    sy /= sw;
  } else
    sx = sy = 0;
  out[2 * c] = u0 + sx * (u1 - u0) + sy * (u2 - u0);
  out[2 * c + 1] = v0 + sx * (v1 - v0) + sy * (v2 - v0);
}
#define TRIED 40  // of all marks, these many that were seen most often
// Can two marks be neighbouring corners? From one to the next it is 181 times e, a seventh of a mark's width, and 160 to 250 times when the
// camera is tilted by up to 30 degrees. e was measured along level and upright lines, which are longer in a mark that is turned.
static int neighbours(const mark *a, const mark *b) {
  float dx = absf(b->x - a->x), dy = absf(b->y - a->y), n = (dx * dx + dy * dy) / (maxf(dx, dy) * rootf(a->e * b->e) + 1e-6f);
  return n > 136 && n < 250;
}
static int square(const mark *a, const mark *b, const mark *c) {  // is there a corner at b, clockwise, of 60 to 120 degrees?
  float dx = b->x - a->x, dy = b->y - a->y, ex = c->x - b->x, ey = c->y - b->y;
  return absf(dx * ex + dy * ey) < .58f * (dx * ey - dy * ex);
}
static int before(const mark *a, const mark *b) { return a->x + a->y < b->x + b->y; }
// The four marks that look most like the corners, if they do so more than `best`. Returns how much, and in h where the picture lies.
static float corners(const photo *im, float best, float *h) {
  for (int i = 1; i < nmarks; i++) {
    mark k = marks[i];
    int j = i - 1;
    for (; j >= 0 && marks[j].n < k.n; j--) marks[j + 1] = marks[j];
    marks[j + 1] = k;
  }
  const int n = mini(nmarks, TRIED);
  static uint8_t near[TRIED][TRIED];
  for (int a = 0; a < n; a++)
    for (int b = 0; b < n; b++) near[a][b] = a != b && neighbours(&marks[a], &marks[b]);
  for (int a = 0; a < n; a++)  // around the picture, from the mark that lies farthest to the left and up
    for (int b = 0; b < n; b++) {
      const mark *A = &marks[a], *B = &marks[b];
      if (!near[a][b] || before(B, A)) continue;
      for (int c = 0; c < n; c++) {
        const mark *C = &marks[c];
        if (!near[b][c] || before(C, A) || !square(A, B, C)) continue;
        for (int d = 0; d < n; d++) {
          const mark *D = &marks[d];
          if (!near[c][d] || !near[d][a] || before(D, A) || !square(B, C, D) || !square(C, D, A) || !square(D, A, B)) continue;
          const float to[8] = {A->x * dd, A->y * dd, B->x * dd, B->y * dd, C->x * dd, C->y * dd, D->x * dd, D->y * dd};
          float g[9];
          if (!homography(middles, to, g)) continue;
          float r = likeMarks(im, g, best);
          if (r <= best) continue;
          best = r;
          memcpy(h, g, 9 * sizeof(float));
        }
      }
    }
  return best;
}
#define ALIKE .45f   // so much they have to look like the corners at least,
#define SURELY .85f  // and with less than this, others may do so more
static float quad[8];
static int find(const photo *im, float *h) {
  // In a very sharp photo from nearby, the red, green and blue stripes of a monitor show, and cut the marks into pieces. In a coarser view
  // they run together again.
  const int first = maxi(1, mini(im->w, im->h) / 1400), views = 4;
  // Sharp marks show at most thresholds, blurred ones only close to the mean, and each corner has its own light: so the marks are collected
  // over several looks. A corner that does not show yet may do so at the next one, and until then the mark of a QR code beside the picture
  // may seem to be in its place.
  static const struct {
    int which;
    float cut;
  } looks[] = {{0, 1.2f}, {0, 1.02f}, {0, .95f}, {1, .95f}, {2, 1.02f}, {0, 1.1f}, {0, .8f}};
  const int all = sizeof looks / sizeof *looks;
  for (int view = first; view < first + views; view++) {
    if (!shrink(im, view)) continue;
    nmarks = 0;
    float best = ALIKE;
    for (int look = 0; look < all && best < SURELY; look++) {
      cutAt(looks[look].which, looks[look].cut);
      scan();
      best = corners(im, best, h);
    }
    info[LUX_MARKS] = nmarks;
    if (best <= ALIKE) continue;
    for (int c = 0; c < 4; c++) project(h, middles[2 * c], middles[2 * c + 1], &quad[2 * c], &quad[2 * c + 1]);
    for (int r = 0; r < 2; r++) {  // now exactly, unless something disturbs it
      float to[8];
      for (int c = 0; c < 4; c++) centre(im, h, c, to);
      float g[9];
      if (!homography(middles, to, g)) return 0;
      if (likeMarks(im, g, best - .1f) <= best - .1f) break;
      memcpy(h, g, 9 * sizeof(float));
      memcpy(quad, to, sizeof quad);
    }
    return 1;
  }
  return 0;
}

// ---- 2. an elastic grid: a view from the corners, and smooth bends on top (lens, hand, rolling shutter)
#define BEND 10
typedef struct {
  float h[9], bx[BEND], by[BEND];
} pose;
static float raw[3][GRID * GRID];  // what the picture shows at each place of the grid, 0..1
static float smooth3[3][GRID * GRID];
static inline void terms(float x, float y, float *t) {
  t[0] = 1;
  t[1] = x;
  t[2] = y;
  t[3] = x * x;
  t[4] = x * y;
  t[5] = y * y;
  t[6] = x * x * x;
  t[7] = x * x * y;
  t[8] = x * y * y;
  t[9] = y * y * y;
}
typedef struct {
  float cx[4], cy[4], v;
} bend;
static inline bend bendOf(const pose *p, float v) {  // the bends along one row
  bend o = {.v = v};
  const float *b = p->bx;
  float *c = o.cx;
  for (int k = 0; k < 2; k++, b = p->by, c = o.cy) {
    c[0] = b[0] + v * (b[2] + v * (b[5] + v * b[9]));
    c[1] = b[1] + v * (b[4] + v * b[8]);
    c[2] = b[3] + v * b[7];
    c[3] = b[6];
  }
  return o;
}
static inline void placeOf(const pose *p, const bend *b, float my, int i, float *x,
                           float *y) {  // where column i of that row lies in the photo
  float mx = (i + .5f) / FINE - PAD, u = mx / (SIDE / 2.f) - 1;
  project(p->h, mx + b->cx[0] + u * (b->cx[1] + u * (b->cx[2] + u * b->cx[3])),
          my + b->cy[0] + u * (b->cy[1] + u * (b->cy[2] + u * b->cy[3])), x, y);
}
KERNEL void takeRow(const photo *im, const pose *p, int j, int from, int to) {  // quickly, to find the way
  float my = (j + .5f) / FINE - PAD, x, y;
  bend b = bendOf(p, my / (SIDE / 2.f) - 1);
  for (int i = from; i < to; i++) {
    placeOf(p, &b, my, i, &x, &y);
    v4 s = bilinear(im, x, y);
    for (int c = 0; c < 3; c++) raw[c][j * GRID + i] = s[c] * (1 / 255.f);
  }
}
KERNEL void takeRowFine(const photo *im, const pose *p, int j, float wide) {  // as well as the photo allows
  float my = (j + .5f) / FINE - PAD, x, y;
  bend b = bendOf(p, my / (SIDE / 2.f) - 1);
  for (int i = 0; i < GRID; i++) {
    placeOf(p, &b, my, i, &x, &y);
    v4 s = fine(im, x, y, wide);
    for (int c = 0; c < 3; c++) raw[c][j * GRID + i] = s[c] * (1 / 255.f);
  }
}
static void take(const photo *im, const pose *p) {
  for (int j = 0; j < GRID; j++) takeRow(im, p, j, 0, GRID);
}
static void takeFine(const photo *im, const pose *p, float px) {  // px: camera pixels per module
  for (int j = 0; j < GRID; j++) takeRowFine(im, p, j, px / FINE);
}
static void average3(int from, int to) {  // rows from .. to: each place averaged with its eight neighbours, about one module wide
  static float row[GRID];
  for (int c = 0; c < 3; c++)
    for (int j = maxi(from, 1); j < mini(to, GRID - 1); j++) {
      const float *a = raw[c] + (j - 1) * GRID, *b = a + GRID, *d = b + GRID;
      float *o = smooth3[c] + j * GRID;
      for (int i = 0; i < GRID; i++) row[i] = a[i] + b[i] + d[i];
      for (int i = 1; i < GRID - 1; i++) {
        float s = row[i - 1] + row[i] + row[i + 1];
        o[i] = s * s * (1 / 81.f);
      }
    }
}
static inline int fineIndex(int cell) { return ((cell / SIDE + PAD) * FINE + 1) * GRID + (cell % SIDE + PAD) * FINE + 1; }
static int cholesky(double *a, int n, double *b, int m) {  // a: n x n (lower part used), b: n x m, solved in place
  for (int i = 0; i < n; i++) {
    for (int j = 0; j <= i; j++) {
      double s = a[i * n + j];
      for (int k = 0; k < j; k++) s -= a[i * n + k] * a[j * n + k];
      if (i == j) {
        if (s <= 1e-12) return 0;
        a[i * n + i] = __builtin_sqrt(s);
      } else
        a[i * n + j] = s / a[j * n + j];
    }
  }
  for (int c = 0; c < m; c++) {
    for (int i = 0; i < n; i++) {
      double s = b[i * m + c];
      for (int k = 0; k < i; k++) s -= a[i * n + k] * b[k * m + c];
      b[i * m + c] = s / a[i * n + i];
    }
    for (int i = n - 1; i >= 0; i--) {
      double s = b[i * m + c];
      for (int k = i + 1; k < n; k++) s -= a[k * n + i] * b[k * m + c];
      b[i * m + c] = s / a[i * n + i];
    }
  }
  return 1;
}
// How well the light in some of the reference modules fits what they show, 0..1: the mean correlation of the three colours. list: which ones,
// 0 for all of them. dx, dy: moves the grid by so many fine steps
static float fit(float (*light)[GRID * GRID], const int *list, int n, int cls, int dx, int dy) {
  int o = dy * GRID + dx;
  float total = 0;
  for (int c = 0; c < 3; c++) {
    float s = 0, s2 = 0, t = 0, t2 = 0, st = 0;
    const float *g = light[c];
    for (int k = 0; k < n; k++) {
      int i = list ? list[k] : k;
      float a = g[fineIndex(pilotCell[i]) + o], b = lights[3][pilotLevel[cls][i][c]];
      s += a;
      s2 += a * a;
      t += b;
      t2 += b * b;
      st += a * b;
    }
    total += (st - s * t / n) / rootf(spread(s, s2, n, 1e-5f) * (t2 - t * t / n) + 1e-9f);
  }
  return total / 3;
}
static float settle(pose *p, int cls, int zones, int reach, int order,
                    float *drift) {  // moves the zones to where they fit best, then bends the grid smoothly
  static int list[4000];
  static const int uses[4] = {1, 3, 6, 10};
  int m = uses[order];
  double A[BEND * BEND] = {0}, B[BEND * 2] = {0};
  float mean = 0, big = 0;
  int count = 0;
  for (int zy = 0; zy < zones; zy++)
    for (int zx = 0; zx < zones; zx++) {
      int n = 0;
      for (int k = 0; k < pilots; k++) {
        int x = pilotCell[k] % SIDE * zones / SIDE, y = pilotCell[k] / SIDE * zones / SIDE;
        if (x == zx && y == zy) list[n++] = k;
      }
      if (n < 12) continue;
      float best = -1;
      int bx = 0, by = 0;
      for (int dy = -reach; dy <= reach; dy++)
        for (int dx = -reach; dx <= reach; dx++) {
          float f = fit(smooth3, list, n, cls, dx, dy);
          if (f > best) {
            best = f;
            bx = dx;
            by = dy;
          }
        }
      float ox = 0, oy = 0;
      if (bx > -reach && bx < reach) {
        float a = fit(smooth3, list, n, cls, bx - 1, by), b = fit(smooth3, list, n, cls, bx + 1, by), q = a + b - 2 * best;
        if (q < 0) ox = .5f * (a - b) / q;
      }
      if (by > -reach && by < reach) {
        float a = fit(smooth3, list, n, cls, bx, by - 1), b = fit(smooth3, list, n, cls, bx, by + 1), q = a + b - 2 * best;
        if (q < 0) oy = .5f * (a - b) / q;
      }
      mean += best;
      count++;
      float w = best > .15f ? best * best : 0;
      float t[BEND];
      terms((zx + .5f) * 2 / zones - 1, (zy + .5f) * 2 / zones - 1, t);
      float ex = (bx + ox) / FINE, ey = (by + oy) / FINE;
      big = maxf(big, absf(ex) + absf(ey));
      for (int i = 0; i < m; i++) {
        for (int j = 0; j < m; j++) A[i * m + j] += w * t[i] * t[j];
        B[2 * i] += w * t[i] * ex;
        B[2 * i + 1] += w * t[i] * ey;
      }
    }
  for (int i = 0; i < m; i++) A[i * m + i] += 1e-4 * count;
  if (count >= m && cholesky(A, m, B, 2))
    for (int i = 0; i < m; i++) {
      p->bx[i] += (float)B[2 * i];
      p->by[i] += (float)B[2 * i + 1];
    }
  if (drift) *drift = big;
  return count ? mean / count : 0;
}

// ---- 3. adding up pictures
enum { REGIONS = 5 };
static float acc[6][GRID * GRID];            // the mean of the photos so far
static float weightSum[REGIONS * REGIONS];  // what they count together, region by region
static int added, theClass = -1;
static float unit[6][GRID * GRID];  // this picture: v and v squared for three colours, with local light and contrast evened out
static float contrast[3];           // spread of the light between the modules, as a share of its mean
static void even(void) {            // the data are random, so any region of 41 x 41 modules has the same mean and spread
  static double s1[(SIDE + 1) * (SIDE + 1)], s2[(SIDE + 1) * (SIDE + 1)], sn[(SIDE + 1) * (SIDE + 1)];
  static float mu[SIDE + 2], sg[SIDE + 2];
  const int R = 20;
  for (int pl = 0; pl < 6; pl++) {
    float *o = unit[pl];
    const float *g = raw[pl % 3];
    if (pl < 3)
      memcpy(o, g, sizeof raw[0]);
    else
      for (int i = 0; i < GRID * GRID; i++) o[i] = g[i] * g[i];
    for (int y = 0; y < SIDE; y++) {
      double a = 0, b = 0, n = 0;
      for (int x = 0; x < SIDE; x++) {
        int cell = y * SIDE + x;
        if (kind[cell] != IS_FIXED) {
          const float *q = o + fineIndex(cell) - GRID - 1;
          float s = 0, t = 0;
          for (int j = 0; j < 3; j++)
            for (int i = 0; i < 3; i++) {
              float v = q[j * GRID + i];
              s += v;
              t += v * v;
            }
          a += s / 9;
          b += t / 9;
          n++;
        }
        int k = (y + 1) * (SIDE + 1) + x + 1;
        s1[k] = s1[k - SIDE - 1] + a;
        s2[k] = s2[k - SIDE - 1] + b;
        sn[k] = sn[k - SIDE - 1] + n;
      }
    }
    enum { BINS = 512 };
    int bin[BINS] = {0};
    for (int y = -PAD; y < SIDE + PAD; y++) {
      int cy = y < 0 ? 0 : y > SIDE - 1 ? SIDE - 1 : y, a = maxi(0, cy - R), b = mini(SIDE, cy + R + 1);
      for (int x = -PAD; x < SIDE + PAD; x++) {
        int cx = x < 0 ? 0 : x > SIDE - 1 ? SIDE - 1 : x, c = maxi(0, cx - R), d = mini(SIDE, cx + R + 1);
#define BOX(S) (S[b * (SIDE + 1) + d] - S[a * (SIDE + 1) + d] - S[b * (SIDE + 1) + c] + S[a * (SIDE + 1) + c])
        double n = BOX(sn), m = BOX(s1) / n;
        float v = maxf((float)(BOX(s2) / n - m * m), 0);  // rounding can leave it below 0 where all is of one colour
        mu[x + PAD] = (float)m;
        sg[x + PAD] = 1 / rootf(v + 1e-7f);
        // only the squares are counted: their mean is never below 0. That of the light itself is, in a dark area.
        if (pl >= 3) bin[(int)minf(maxf(rootf(v) / ((float)m + 1e-6f) * (BINS / 2), 0), BINS - 1)]++;
      }
      for (int j = 0; j < FINE; j++) {
        float *q = o + ((y + PAD) * FINE + j) * GRID;
        for (int x = 0; x < SIDE + 2 * PAD; x++)
          for (int i = 0; i < FINE; i++) q[x * FINE + i] = (q[x * FINE + i] - mu[x]) * sg[x];
      }
    }
    if (pl >= 3) {  // the median: a dark window that is mirrored somewhere would look like a lot of contrast
      int k = 0, half = (SIDE + 2 * PAD) * (SIDE + 2 * PAD) / 2;
      while (half >= bin[k]) half -= bin[k++];
      contrast[pl - 3] = (k + (float)half / bin[k]) / (BINS / 2);
    }
  }
}
// Where one zone of the picture wants the grid to go, in modules, how much that counts, and the terms of the bend at its middle
typedef struct {
  float x, y, w, t[BEND];
} vote;
// The smooth bend that suits the zones best. The edge of a reflection stays where it is when the picture moves, and the zones that have it
// want to stay as well: so a zone counts the less, the further it is from what the others agree on.
static int agree(const vote *votes, int n, double *B) {
  const int m = BEND;
  int isSolved = 0;
  for (int round = 0; round < 4; round++) {
    double A[BEND * BEND] = {0}, next[BEND * 2] = {0};
    for (const vote *v = votes; v < votes + n; v++) {
      float x = v->x, y = v->y, w = v->w;
      if (round) {
        for (int i = 0; i < m; i++) {
          x -= v->t[i] * (float)B[2 * i];
          y -= v->t[i] * (float)B[2 * i + 1];
        }
        w /= 1 + 4 * (x * x + y * y);  // half a module away it counts half
      }
      for (int i = 0; i < m; i++) {
        for (int j = 0; j < m; j++) A[i * m + j] += w * v->t[i] * v->t[j];
        next[2 * i] += w * v->t[i] * v->x;
        next[2 * i + 1] += w * v->t[i] * v->y;
      }
    }
    for (int i = 0; i < m; i++) A[i * m + i] += 1e-4;
    if (!cholesky(A, m, next, 2)) break;
    memcpy(B, next, sizeof next);
    isSolved = 1;
  }
  return isSolved;
}
static float moved;             // how far the last call of refine has moved the grid, in modules
static float refine(pose *p) {  // shifts against what has been added up so far, zone by zone, by the slope of the picture
  enum { zones = 8, m = BEND };
  vote votes[zones * zones];
  double B[BEND * 2];
  float all = 0;
  int n = 0, span = GRID / zones;
  for (int zy = 0; zy < zones; zy++)
    for (int zx = 0; zx < zones; zx++) {
      double xx = 0, xy = 0, yy = 0, xe = 0, ye = 0, ab = 0, aa = 0, bb = 0;
      for (int c = 0; c < 3; c++) {
        const float *a = acc[c], *u = unit[c];
        for (int j = zy * span + 4; j < (zy + 1) * span - 4; j += 2)
          for (int i = zx * span + 4; i < (zx + 1) * span - 4; i++) {
            int k = j * GRID + i;
            float r = a[k], e = r - u[k], gx = .5f * (a[k + 1] - a[k - 1]), gy = .5f * (a[k + GRID] - a[k - GRID]);
            xx += gx * gx;
            xy += gx * gy;
            yy += gy * gy;
            xe += gx * e;
            ye += gy * e;
            ab += r * u[k];
            aa += r * r;
            bb += u[k] * u[k];
          }
      }
      double det2 = xx * yy - xy * xy;
      if (det2 <= 0) continue;
      float w = (float)(ab / __builtin_sqrt(aa * bb + 1e-9));
      all += w;
      vote *v = &votes[n++];
      v->x = (float)((yy * xe - xy * ye) / det2) / FINE;
      v->y = (float)((xx * ye - xy * xe) / det2) / FINE;
      v->w = w > 0 ? w * w : 0;
      terms((zx + .5f) * 2 / zones - 1, (zy + .5f) * 2 / zones - 1, v->t);
    }
  moved = 9;
  if (agree(votes, n, B)) {
    moved = 0;
    for (int i = 0; i < m; i++) {
      p->bx[i] += (float)B[2 * i];
      p->by[i] += (float)B[2 * i + 1];
    }
    for (int k = 0; k < 9; k++) {  // at nine places of the picture
      float t[BEND], x = 0, y = 0;
      terms(.8f * (float)(k % 3 - 1), .8f * (float)(k / 3 - 1), t);
      for (int i = 0; i < m; i++) {
        x += t[i] * (float)B[2 * i];
        y += t[i] * (float)B[2 * i + 1];
      }
      moved = maxf(moved, rootf(x * x + y * y));
    }
  }
  return all / (zones * zones);
}
// What the photos so far and this one have in common in some of the modules: n times the covariance
typedef struct {
  double n, a, b, ab;
} pairs;
static void pair(pairs *p, int c, int cell) {
  double a = acc[c][fineIndex(cell)], b = unit[c][fineIndex(cell)];
  p->n++;
  p->a += a;
  p->b += b;
  p->ab += a * b;
}
static double common(const pairs *p) { return p->n ? p->ab - p->a * p->b / p->n : 0; }
// Does this photo show another picture than the photos so far? Two photos from the same place are alike whatever they show, because the
// camera adds the same moire to both. How much, tell the reference modules that have the same colour. What the data modules have in common
// beyond that comes from the data. In simulated photos of all kinds, sharp and blurred ones mixed, it was .48 to 1.60 times what the
// reference modules have in common beyond that if the picture was the same, and -.04 to .13 times if it was another one.
// Each of 5 x 5 regions is looked at by itself: a reflection takes the contrast from some of them, and among modules of the same colour, a
// contrast that differs from place to place would look like something that the camera adds.
static int regionOf(int cell) { return cell / SIDE * REGIONS / SIDE * REGIONS + cell % SIDE * REGIONS / SIDE; }
static int isAnother(void) {
  static pairs same[REGIONS * REGIONS][512];
  double known = 0, shared = 0;
  for (int c = 0; c < 3; c++) {
    pairs all[REGIONS * REGIONS] = {0}, data[REGIONS * REGIONS] = {0};
    memset(same, 0, sizeof same);
    for (int k = 0; k < pilots; k++) {
      const uint8_t *level = pilotLevel[theClass][k];
      int r = regionOf(pilotCell[k]);
      pair(&same[r][level[0] << 6 | level[1] << 3 | level[2]], c, pilotCell[k]);
      pair(&all[r], c, pilotCell[k]);
    }
    for (int k = 0; k < DATA; k++)  // those farthest from the reference modules, whose light spreads when the photo is blurred
      if (dataCell[k] % SIDE % 6 < 2 && dataCell[k] / SIDE % 6 < 2) pair(&data[regionOf(dataCell[k])], c, dataCell[k]);
    for (int r = 0; r < REGIONS * REGIONS; r++) {
      double camera = 0, n = all[r].n;
      for (int g = 0; g < 512; g++)
        if (same[r][g].n) {
          camera += common(&same[r][g]);
          n--;
        }
      camera /= n;
      known += common(&all[r]) - all[r].n * camera;
      shared += all[r].n * (common(&data[r]) / data[r].n - camera);
    }
  }
  return known > .15 * pilots && shared < .25 * known;  // when the reference modules hardly fit, nothing can be said
}
void lux_reset(void) {
  layout();
  added = 0;
  theClass = -1;
  memset(info, 0, sizeof info);
}

static pose bent;                                                         // how the last photo was bent
static float compare(const photo *im, pose *p, float px, float enough) {  // finds the exact place; returns how much alike they are, 0..1
  float same = 0;
  for (int i = 0; i < 4; i++) {
    take(im, p);
    even();
    same = refine(p);
    if (same < enough) return same;
    if (moved < .06f) break;
  }
  takeFine(im, p, px);
  even();
  same = refine(p);
  bent = *p;
  return same;
}

// How many bits of a module can be read of this light, in the whole picture and in each region: see solve.h
static float quality(float (*light)[GRID * GRID]), bitsIn[REGIONS * REGIONS];

// The new photo becomes part of the mean. The sharper it is, the more it counts, region by region: when a phone is tilted, one side of the
// picture is sharper than the other, and in the next photo it may be a different one.
static void blend(const float *weight) {
  for (int r = 0; r < REGIONS * REGIONS; r++) weightSum[r] += weight[r];
  for (int j = 0; j < GRID; j++) {
    float share[GRID], new[REGIONS], all[REGIONS], v = minf(maxf(((j + .5f) / FINE - PAD) * REGIONS / SIDE - .5f, 0), REGIONS - 1);
    int row = mini((int)v, REGIONS - 2);
    v -= row;
    for (int i = 0; i < REGIONS; i++) {
      new[i] = weight[row * REGIONS + i] * (1 - v) + weight[(row + 1) * REGIONS + i] * v;
      all[i] = weightSum[row * REGIONS + i] * (1 - v) + weightSum[(row + 1) * REGIONS + i] * v;
    }
    for (int i = 0; i < GRID; i++) {
      float u = minf(maxf(((i + .5f) / FINE - PAD) * REGIONS / SIDE - .5f, 0), REGIONS - 1);
      int k = mini((int)u, REGIONS - 2);
      u -= k;
      share[i] = (new[k] * (1 - u) + new[k + 1] * u) / (all[k] * (1 - u) + all[k + 1] * u);
    }
    for (int pl = 0; pl < 6; pl++) {
      float *a = acc[pl] + j * GRID;
      const float *b = unit[pl] + j * GRID;
      for (int i = 0; i < GRID; i++) a[i] += share[i] * (b[i] - a[i]);
    }
  }
}
static int addPhoto(const photo *im) {
  layout();
  pose p;
  memset(&p, 0, sizeof p);
  info[LUX_STATE] = LUX_NOTHING;
  if (!find(im, p.h)) return LUX_NOTHING;
  float side = 0;
  for (int i = 0; i < 4; i++) {
    float dx = quad[2 * i] - quad[(2 * i + 2) % 8], dy = quad[2 * i + 1] - quad[(2 * i + 3) % 8];
    side += rootf(dx * dx + dy * dy) / 4;
    info[LUX_CORNERS + 2 * i] = quad[2 * i];
    info[LUX_CORNERS + 2 * i + 1] = quad[2 * i + 1];
  }
  float px = side / (SIDE - 18);
  info[LUX_SCALE] = px;
  info[LUX_STATE] = LUX_SEEN;
  if (px < .9f) return LUX_SEEN;
  // which way up, and which class: the reference modules near the corners decide
  static int near[400];
  int nn = 0;
  for (int k = 0; k < pilots; k++) {
    int x = pilotCell[k] % SIDE, y = pilotCell[k] / SIDE;
    if (mini(x, SIDE - 1 - x) < 52 && mini(y, SIDE - 1 - y) < 52 && nn < 400) near[nn++] = k;
  }
  const int part = 56 * FINE;
  float best = 0;
  int rot = 0, cls = 0;
  pose q = p;
  for (int r = 0; r < 4 && best < .5f; r++) {
    float to[8];
    for (int i = 0; i < 4; i++) {
      to[2 * i] = quad[2 * ((i + r) % 4)];
      to[2 * i + 1] = quad[2 * ((i + r) % 4) + 1];
    }
    if (!homography(middles, to, q.h)) continue;
    for (int j = 0; j < GRID; j++)
      if (j < part || j >= GRID - part) {
        takeRow(im, &q, j, 0, part);
        takeRow(im, &q, j, GRID - part, GRID);
      }
    average3(0, part - 1);
    average3(GRID - part + 1, GRID);
    for (int c = 0; c < LUX_CLASSES; c++)
      for (int dy = -3; dy <= 3; dy++)
        for (int dx = -3; dx <= 3; dx++) {
          float f = fit(smooth3, near, nn, c, dx, dy);
          if (f > best) {
            best = f;
            rot = r;
            cls = c;
            p = q;
          }
        }
  }
  info[LUX_MATCH] = best;
  info[LUX_TURN] = rot;
  if (best < .2f) return LUX_SEEN;
  // The same picture as before? Then the photos so far show more exactly than the reference modules where everything is.
  float match = 0, same = 0;
  int again = added && cls == theClass;
  if (again) {
    pose t = p;
    memcpy(t.bx, bent.bx, sizeof t.bx);  // the lens bends this photo like the last one
    memcpy(t.by, bent.by, sizeof t.by);
    same = compare(im, &t, px, .45f);
    if (same >= .45f && isAnother()) again = 0;
  }
  if (!again || same < .45f) {
    static const int steps[3][3] = {{3, 9, 2}, {6, 4, 3}, {8, 2, 3}};  // zones, reach, how freely the grid bends
    float drift;
    for (int k = 0; k < 3; k++) {
      take(im, &p);
      average3(0, GRID);
      match = settle(&p, cls, steps[k][0], steps[k][1], steps[k][2], &drift);
    }
    info[LUX_MATCH] = match;
    info[LUX_DRIFT] = drift;
    if (match < .25f) return info[LUX_STATE] = LUX_POOR;
    if (again) {
      pose t = p;
      same = compare(im, &t, px, .3f);
      if (isAnother()) again = 0;
    }
    if (again && same < .3f) {  // the same picture, but one of the two is too poor to put them together exactly: the better one stays
      takeFine(im, &p, px);
      even();
      if (quality(unit) <= quality(acc)) return info[LUX_STATE] = LUX_POOR;
      again = 0;
    }
    if (!again) added = 0;
  }
  if (!added) {  // the first photo of a picture
    takeFine(im, &p, px);
    bent = p;
    even();
    memset(acc, 0, sizeof acc);
    memset(weightSum, 0, sizeof weightSum);
    theClass = cls;
    info[LUX_BITS] = info[LUX_FAILING] = info[LUX_ROUNDS] = 0;
  }
  info[LUX_MATCH] = fit(unit, 0, pilots, cls, 0, 0);
  const float *level = lights[codeOf(cls)->bits];
  float mean = 0, square = 0, weight[REGIONS * REGIONS];
  for (int k = 0; k < 8; k++) {
    mean += level[k] / 8;
    square += level[k] * level[k] / 8;
  }
  for (int c = 0; c < 3; c++) {  // how much of the contrast that the screen shows has arrived: the sharper a photo is, the more it counts
    float sharp = minf(1, contrast[c] * mean / rootf(square - mean * mean));
    info[LUX_SHARPNESS + c] = sharp;
  }
  // A photo counts by what can be read of it: 4^(2/3 bits), a quarter of that judged by the whole picture and the rest region by region
  float whole = quality(unit);
  for (int r = 0; r < REGIONS * REGIONS; r++) weight[r] = fexp(.9242f * (.25f * whole + .75f * bitsIn[r]));
  blend(weight);
  info[LUX_COUNT] = ++added;
  info[LUX_CLASS] = cls;
  return info[LUX_STATE] = LUX_ADDED;
}
int lux_add(const uint8_t *rgba, int w, int h, int stride) {
  photo im = {.p = rgba, .w = w, .h = h, .stride = stride};
  return addPhoto(&im);
}
int lux_add_planes(const uint8_t *y, int w, int h, int stride, const uint8_t *cb, const uint8_t *cr, int cstride, int cstep, int flags) {
  photo im = {y, w, h, stride, cb, cr, cstride, cstep, 0, 1, 1.5748f, -.18732f, -.46812f, 1.8556f};
  if (flags & LUX_BT601) {
    im.rv = 1.402f;
    im.gu = -.34414f;
    im.gv = -.71414f;
    im.bu = 1.772f;
  }
  if (flags & LUX_LIMITED) {
    float c = 255.f / 224;
    im.black = 16;
    im.gain = 255.f / 219;
    im.rv *= c;
    im.gu *= c;
    im.gv *= c;
    im.bu *= c;
  }
  return addPhoto(&im);
}
#include "solve.h"
