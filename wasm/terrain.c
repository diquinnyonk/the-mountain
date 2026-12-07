// Terrain mesher kernel, compiled to WebAssembly (see tools/build-wasm.mjs).
//
// Builds the vertex grid of a terrain chunk: bicubic DEM heights plus procedural detail,
// central-difference normals, surface colour and relief shading. It mirrors, operation
// for operation, Terrain.demAt/detailAt, terrainColor and TerrainMesh.reliefShade in
// TypeScript (tests/wasm.test.ts holds them to the same result). Chunks that touch the
// sculpted summit ridge stay on the TypeScript path.
//
// No libc: only compiler builtins that map onto WebAssembly instructions.

typedef unsigned short u16;
typedef unsigned char u8;
typedef unsigned long size_t;

#define floor __builtin_floor
#define sqrt __builtin_sqrt
#define fabs __builtin_fabs

extern unsigned char __heap_base;
static size_t heap_top = 0;

__attribute__((export_name("alloc"))) void *alloc(size_t bytes) {
  if (!heap_top) heap_top = (size_t)&__heap_base;
  size_t p = (heap_top + 15) & ~(size_t)15;
  size_t end = p + bytes;
  size_t have = __builtin_wasm_memory_size(0) * 65536;
  if (end > have) {
    size_t pages = (end - have + 65535) / 65536;
    if (__builtin_wasm_memory_grow(0, pages) == (size_t)-1) return 0;
  }
  heap_top = end;
  return (void *)p;
}

typedef struct {
  const u8 *perm; // 512
  const float *gx; // 256
  const float *gy; // 256
} Noise;

static double noise(const Noise *N, double x, double y) {
  double xi = floor(x), yi = floor(y);
  double xf = x - xi, yf = y - yi;
  double u = xf * xf * xf * (xf * (xf * 6 - 15) + 10);
  double v = yf * yf * yf * (yf * (yf * 6 - 15) + 10);
  int X = (int)(long long)xi & 255, Y = (int)(long long)yi & 255;
#define G(ix, iy, dx, dy) ({ int h_ = N->perm[(ix) + N->perm[(iy)]]; (double)N->gx[h_] * (dx) + (double)N->gy[h_] * (dy); })
  double n00 = G(X, Y, xf, yf);
  double n10 = G(X + 1, Y, xf - 1, yf);
  double n01 = G(X, Y + 1, xf, yf - 1);
  double n11 = G(X + 1, Y + 1, xf - 1, yf - 1);
#undef G
  double a = n00 + u * (n10 - n00);
  double b = n01 + u * (n11 - n01);
  return (a + v * (b - a)) * 1.4;
}

static double fbm(const Noise *N, double x, double y, int octaves) {
  double sum = 0, amp = 1, freq = 1, norm = 0;
  for (int o = 0; o < octaves; o++) {
    sum += noise(N, x * freq + o * 17.3, y * freq - o * 9.1) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2;
  }
  return sum / norm;
}

static inline double clampd(double v, double a, double b) { return v < a ? a : v > b ? b : v; }
static inline double smoothstep(double a, double b, double v) {
  double t = clampd((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

// atan for x >= 0, accurate to ~1e-7 rad (range reduction + odd polynomial).
static double atan_pos(double x) {
  const double PI_2 = 1.5707963267948966;
  int inv = x > 1;
  if (inv) x = 1 / x;
  int red = x > 0.4142135623730950;
  if (red) x = (x - 1) / (x + 1);
  double x2 = x * x;
  double r = x * (1 + x2 * (-1.0 / 3 + x2 * (1.0 / 5 + x2 * (-1.0 / 7 + x2 * (1.0 / 9 + x2 * (-1.0 / 11 + x2 * (1.0 / 13 + x2 * (-1.0 / 15))))))));
  if (red) r += 0.7853981633974483;
  return inv ? PI_2 - r : r;
}
// acos for ny in [0, 1] (terrain normals face up).
static double acos_up(double ny) {
  ny = clampd(ny, -1, 1);
  double s = sqrt(1 - ny * ny);
  if (ny <= 0) return 1.5707963267948966 + atan_pos(-ny / (s > 0 ? s : 1e-300));
  return atan_pos(s / ny);
}

static struct {
  const u16 *dem;
  int w, h;
  double mpp, halfW, halfH;
  const float *routeDist;
  Noise detail, color;
} T;

__attribute__((export_name("init"))) void init(const u16 *dem, int w, int h, double mpp, const float *routeDist,
                                               const u8 *dPerm, const float *dGx, const float *dGy,
                                               const u8 *cPerm, const float *cGx, const float *cGy) {
  T.dem = dem; T.w = w; T.h = h; T.mpp = mpp;
  T.halfW = (w * mpp) / 2; T.halfH = (h * mpp) / 2;
  T.routeDist = routeDist;
  T.detail.perm = dPerm; T.detail.gx = dGx; T.detail.gy = dGy;
  T.color.perm = cPerm; T.color.gx = cGx; T.color.gy = cGy;
}

static inline double px(int i, int j) {
  i = i < 0 ? 0 : i >= T.w ? T.w - 1 : i;
  j = j < 0 ? 0 : j >= T.h ? T.h - 1 : j;
  return T.dem[j * T.w + i];
}

static inline double cubic(double p0, double p1, double p2, double p3, double t) {
  return p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));
}

__attribute__((export_name("demAt"))) double demAt(double x, double z) {
  double fx = (x + T.halfW) / T.mpp - 0.5;
  double fz = (z + T.halfH) / T.mpp - 0.5;
  double fi = floor(fx), fj = floor(fz);
  int i = (int)fi, j = (int)fj;
  double tx = fx - fi, tz = fz - fj;
  double rows[4];
  for (int r = -1; r <= 2; r++) rows[r + 1] = cubic(px(i - 1, j + r), px(i, j + r), px(i + 1, j + r), px(i + 2, j + r), tx);
  return cubic(rows[0], rows[1], rows[2], rows[3], tz);
}

static double routeDistance(double x, double z) {
  double fi = floor((x + T.halfW) / T.mpp), fj = floor((z + T.halfH) / T.mpp);
  if (fi < 0 || fj < 0 || fi >= T.w || fj >= T.h) return 1e6;
  return T.routeDist[(int)fj * T.w + (int)fi];
}

__attribute__((export_name("detailAt"))) double detailAt(double x, double z) {
  double d = routeDistance(x, z);
  double trail = smoothstep(3, 25, d);
  if (trail <= 0) return 0;
  double base = fbm(&T.detail, x / 38, z / 38, 3) * 2.2;
  double fine = noise(&T.detail, x / 9 + 100, z / 9) * 0.35;
  double alt = demAt(x, z);
  double icefall = smoothstep(5420, 5500, alt) * (1 - smoothstep(5980, 6080, alt)) * (1 - smoothstep(250, 500, d));
  double hummock = icefall * fabs(fbm(&T.detail, x / 22 + 40, z / 22 - 40, 3)) * 7;
  return (base + fine + hummock) * trail;
}

static void terrainColor(double x, double z, double y, double ny, double routeDist, float *out) {
  double slope = (acos_up(ny) * 180) / 3.141592653589793;
  double n = fbm(&T.color, x / 120, z / 120, 3);
  double n2 = noise(&T.color, x / 17, z / 17);
  double r = 0.3 + n2 * 0.03, g = 0.28 + n2 * 0.03, b = 0.27 + n2 * 0.03;
  double yellow = smoothstep(7380, 7450, y) * (1 - smoothstep(7650, 7720, y));
  r += yellow * 0.22; g += yellow * 0.15; b += yellow * 0.02;
  double moraine = 1 - smoothstep(5330, 5480, y);
  r += moraine * 0.1; g += moraine * 0.09; b += moraine * 0.08;
  double snowLine = smoothstep(5250, 5550, y + n * 160);
  double hi = smoothstep(8300, 8700, y);
  double hold = smoothstep(52 + 12 * hi + n * 8, 36 + 14 * hi + n * 8, slope);
  double snow = clampd(snowLine * hold + (y > 7000 ? 0.15 * hold : 0), 0, 1);
  double iceBand = smoothstep(5400, 5480, y) * (1 - smoothstep(5980, 6080, y)) * (1 - smoothstep(150, 450, routeDist));
  double lhotse = smoothstep(6550, 6650, y) * (1 - smoothstep(7300, 7400, y)) * smoothstep(25, 35, slope) * (1 - smoothstep(300, 700, routeDist));
  double ia = iceBand * (0.55 + 0.45 * n2), ib = lhotse * 0.7;
  double ice = clampd(ia > ib ? ia : ib, 0, 1);
  double sr = 0.83 - ice * 0.2 + n * 0.02, sg = 0.86 - ice * 0.08 + n * 0.02, sb = 0.91 + n * 0.01;
  out[0] = (float)(r + (sr - r) * snow);
  out[1] = (float)(g + (sg - g) * snow);
  out[2] = (float)(b + (sb - b) * snow);
}

static inline double nearestPx(double x, double z) {
  // Math.round(v) == floor(v + 0.5)
  return px((int)floor((x + T.halfW) / T.mpp - 0.5 + 0.5), (int)floor((z + T.halfH) / T.mpp - 0.5 + 0.5));
}
static double ring(double x, double z, double rr) {
  return (nearestPx(x + rr, z) + nearestPx(x - rr, z) + nearestPx(x, z + rr) + nearestPx(x, z - rr)) / 4;
}

static inline double height(double x, double z, int detailed) {
  double y = demAt(x, z);
  return detailed ? y + detailAt(x, z) : y;
}

// Fill the n*n grid of a chunk: positions, normals and colours (3 floats each, row-major)
// and the heights (1 float each). Returns 0.
__attribute__((export_name("buildGrid")))
int buildGrid(double x0, double z0, double d, int n, int detailed, float *pos, float *nor, float *col, float *heights) {
  double e = d * 0.5 > 1.5 ? d * 0.5 : 1.5;
  double rNear = d * 2 > 40 ? d * 2 : 40;
  for (int j = 0; j < n; j++) {
    for (int i = 0; i < n; i++) {
      double x = x0 + i * d, z = z0 + j * d;
      double y = height(x, z, detailed);
      int k = j * n + i;
      heights[k] = (float)y;
      double hx = height(x + e, z, detailed) - height(x - e, z, detailed);
      double hz = height(x, z + e, detailed) - height(x, z - e, detailed);
      double l = sqrt(hx * hx + 4 * e * e + hz * hz);
      double ny = (2 * e) / l;
      pos[k * 3] = (float)x; pos[k * 3 + 1] = (float)y; pos[k * 3 + 2] = (float)z;
      nor[k * 3] = (float)(-hx / l); nor[k * 3 + 1] = (float)ny; nor[k * 3 + 2] = (float)(-hz / l);
      float *c = col + k * 3;
      terrainColor(x, z, y, ny, routeDistance(x, z), c);
      double local = clampd(1 + (y - ring(x, z, rNear)) / 140, 0.72, 1.14);
      double broad = clampd(1 + (y - ring(x, z, rNear * 7)) / 900, 0.82, 1.08);
      double f = local * broad;
      c[0] = (float)(c[0] * f); c[1] = (float)(c[1] * f); c[2] = (float)(c[2] * f);
    }
  }
  return 0;
}
