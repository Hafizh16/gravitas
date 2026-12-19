/**
 * Deterministic elementary functions (PHYSICS §6).
 *
 * JavaScript guarantees correctly rounded + − × ÷ and Math.sqrt, but not Math.sin, Math.exp
 * and friends: engines may return different last bits. Share links and rewind need bitwise
 * replay across engines, so /physics uses these ports of the FreeBSD/fdlibm algorithms
 * (as found in musl libc). They use only basic IEEE operations and bit manipulation, so every
 * engine computes the same bits.
 *
 * Accuracy: < 1 ulp for sin, cos, atan, atan2, asin, acos, exp, log, cbrt (as fdlibm).
 * dpow is exp(y·log x) and is accurate to about (1 + |y ln x|) ulp: deterministic, not
 * correctly rounded. Argument reduction for sin/cos uses the three-stage Cody–Waite scheme,
 * accurate for |x| < 2²⁰·π/2 and deterministic beyond.
 */

const f64 = new Float64Array(1);
const u32 = new Uint32Array(f64.buffer);
f64[0] = 1;
if (u32[1] !== 0x3ff00000) {
  throw new Error('dmath requires a little-endian platform');
}

function hiWord(x: number): number {
  f64[0] = x;
  return u32[1]! >>> 0;
}
function loWord(x: number): number {
  f64[0] = x;
  return u32[0]! >>> 0;
}
function fromWords(hi: number, lo: number): number {
  u32[1] = hi >>> 0;
  u32[0] = lo >>> 0;
  return f64[0]!;
}

/** x · 2ⁿ, exact where representable (musl scalbn). */
export function dscalbn(x: number, n: number): number {
  let y = x;
  if (n > 1023) {
    y *= TWO1023;
    n -= 1023;
    if (n > 1023) {
      y *= TWO1023;
      n -= 1023;
      if (n > 1023) n = 1023;
    }
  } else if (n < -1022) {
    y *= TWOM1022 * TWO53;
    n += 1022 - 53;
    if (n < -1022) {
      y *= TWOM1022 * TWO53;
      n += 1022 - 53;
      if (n < -1022) n = -1022;
    }
  }
  return y * fromWords((0x3ff + n) << 20, 0);
}

const TWO1023 = fromWords(0x7fe00000, 0);
const TWOM1022 = fromWords(0x00100000, 0);
const TWO53 = fromWords(0x43400000, 0);
const TWO54 = fromWords(0x43500000, 0);

// ---------------------------------------------------------------- sin / cos kernels

const S1 = -1.66666666666666324348e-1;
const S2 = 8.33333333332248946124e-3;
const S3 = -1.98412698298579493134e-4;
const S4 = 2.75573137070700676789e-6;
const S5 = -2.50507602534068634195e-8;
const S6 = 1.58969099521155010221e-10;

function kSin(x: number, y: number, iy: number): number {
  const z = x * x;
  const w = z * z;
  const r = S2 + z * (S3 + z * S4) + z * w * (S5 + z * S6);
  const v = z * x;
  if (iy === 0) return x + v * (S1 + z * r);
  return x - (z * (0.5 * y - v * r) - y - v * S1);
}

const C1 = 4.16666666666666019037e-2;
const C2 = -1.38888888888741095749e-3;
const C3 = 2.48015872894767294178e-5;
const C4 = -2.75573143513906633035e-7;
const C5 = 2.0875723212981748279e-9;
const C6 = -1.13596475577881948265e-11;

function kCos(x: number, y: number): number {
  const z = x * x;
  let w = z * z;
  const r = z * (C1 + z * (C2 + z * C3)) + w * w * (C4 + z * (C5 + z * C6));
  const hz = 0.5 * z;
  w = 1.0 - hz;
  return w + (1.0 - w - hz + (z * r - x * y));
}

// ---------------------------------------------------------------- argument reduction

const TOINT = 1.5 / 2.220446049250313e-16;
const PIO4 = 0.785398185253143310546875; // float(π/4), as in musl
const INVPIO2 = 6.36619772367581382433e-1;
const PIO2_1 = 1.57079632673412561417;
const PIO2_1T = 6.07710050650619224932e-11;
const PIO2_2 = 6.0771005063039659766e-11;
const PIO2_2T = 2.02226624879595063154e-21;
const PIO2_3 = 2.0222662487111664558e-21;
const PIO2_3T = 8.47842766036889956997e-32;

/** Reduced argument y0 + y1 (module scratch; read right after remPio2). */
let red0 = 0;
let red1 = 0;

function remPio2(x: number): number {
  const ix = hiWord(x) & 0x7fffffff;
  let fn = x * INVPIO2 + TOINT - TOINT;
  let n = fn | 0;
  let r = x - fn * PIO2_1;
  let w = fn * PIO2_1T;
  if (r - w < -PIO4) {
    n--;
    fn--;
    r = x - fn * PIO2_1;
    w = fn * PIO2_1T;
  } else if (r - w > PIO4) {
    n++;
    fn++;
    r = x - fn * PIO2_1;
    w = fn * PIO2_1T;
  }
  red0 = r - w;
  const ex = ix >>> 20;
  let ey = (hiWord(red0) >>> 20) & 0x7ff;
  if (ex - ey > 16) {
    let t = r;
    w = fn * PIO2_2;
    r = t - w;
    w = fn * PIO2_2T - (t - r - w);
    red0 = r - w;
    ey = (hiWord(red0) >>> 20) & 0x7ff;
    if (ex - ey > 49) {
      t = r;
      w = fn * PIO2_3;
      r = t - w;
      w = fn * PIO2_3T - (t - r - w);
      red0 = r - w;
    }
  }
  red1 = r - red0 - w;
  return n;
}

export function dsin(x: number): number {
  const ix = hiWord(x) & 0x7fffffff;
  if (ix <= 0x3fe921fb) {
    if (ix < 0x3e500000) return x;
    return kSin(x, 0, 0);
  }
  if (ix >= 0x7ff00000) return x - x;
  const n = remPio2(x);
  switch (n & 3) {
    case 0:
      return kSin(red0, red1, 1);
    case 1:
      return kCos(red0, red1);
    case 2:
      return -kSin(red0, red1, 1);
    default:
      return -kCos(red0, red1);
  }
}

export function dcos(x: number): number {
  const ix = hiWord(x) & 0x7fffffff;
  if (ix <= 0x3fe921fb) {
    if (ix < 0x3e46a09e) return 1.0;
    return kCos(x, 0);
  }
  if (ix >= 0x7ff00000) return x - x;
  const n = remPio2(x);
  switch (n & 3) {
    case 0:
      return kCos(red0, red1);
    case 1:
      return -kSin(red0, red1, 1);
    case 2:
      return -kCos(red0, red1);
    default:
      return kSin(red0, red1, 1);
  }
}

// ---------------------------------------------------------------- atan / atan2

const ATANHI = [
  4.63647609000806093515e-1, 7.85398163397448278999e-1, 9.82793723247329054082e-1,
  1.570796326794896558,
] as const;
const ATANLO = [
  2.26987774529616870924e-17, 3.06161699786838301793e-17, 1.39033110312309984516e-17,
  6.12323399573676603587e-17,
] as const;
const AT0 = 3.33333333333329318027e-1;
const AT1 = -1.99999999998764832476e-1;
const AT2 = 1.42857142725034663711e-1;
const AT3 = -1.1111110405462355788e-1;
const AT4 = 9.09088713343650656196e-2;
const AT5 = -7.69187620504482999495e-2;
const AT6 = 6.66107313738753120669e-2;
const AT7 = -5.83357013379057348645e-2;
const AT8 = 4.97687799461593236017e-2;
const AT9 = -3.6531572744216915527e-2;
const AT10 = 1.62858201153657823623e-2;

export function datan(x: number): number {
  const hx = hiWord(x);
  const sign = hx >>> 31;
  const ix = hx & 0x7fffffff;
  let id: number;
  if (ix >= 0x44100000) {
    if (x !== x) return x;
    return sign ? -ATANHI[3] : ATANHI[3];
  }
  if (ix < 0x3fdc0000) {
    if (ix < 0x3e400000) return x;
    id = -1;
  } else {
    x = Math.abs(x);
    if (ix < 0x3ff30000) {
      if (ix < 0x3fe60000) {
        id = 0;
        x = (2.0 * x - 1.0) / (2.0 + x);
      } else {
        id = 1;
        x = (x - 1.0) / (x + 1.0);
      }
    } else if (ix < 0x40038000) {
      id = 2;
      x = (x - 1.5) / (1.0 + 1.5 * x);
    } else {
      id = 3;
      x = -1.0 / x;
    }
  }
  let z = x * x;
  const w = z * z;
  const s1 = z * (AT0 + w * (AT2 + w * (AT4 + w * (AT6 + w * (AT8 + w * AT10)))));
  const s2 = w * (AT1 + w * (AT3 + w * (AT5 + w * (AT7 + w * AT9))));
  if (id < 0) return x - x * (s1 + s2);
  z = ATANHI[id as 0 | 1 | 2 | 3] - (x * (s1 + s2) - ATANLO[id as 0 | 1 | 2 | 3] - x);
  return sign ? -z : z;
}

const PI = 3.141592653589793116;
const PI_LO = 1.2246467991473532e-16;

export function datan2(y: number, x: number): number {
  if (x !== x || y !== y) return x + y;
  let ix = hiWord(x);
  const lx = loWord(x);
  let iy = hiWord(y);
  const ly = loWord(y);
  if (((ix - 0x3ff00000) | lx) === 0) return datan(y);
  const m = ((iy >>> 31) & 1) | ((ix >>> 30) & 2);
  ix = ix & 0x7fffffff;
  iy = iy & 0x7fffffff;
  if ((iy | ly) === 0) {
    switch (m) {
      case 0:
      case 1:
        return y;
      case 2:
        return PI;
      default:
        return -PI;
    }
  }
  if ((ix | lx) === 0) return m & 1 ? -PI / 2 : PI / 2;
  if (ix === 0x7ff00000) {
    if (iy === 0x7ff00000) {
      switch (m) {
        case 0:
          return PI / 4;
        case 1:
          return -PI / 4;
        case 2:
          return (3 * PI) / 4;
        default:
          return (-3 * PI) / 4;
      }
    }
    switch (m) {
      case 0:
        return 0.0;
      case 1:
        return -0.0;
      case 2:
        return PI;
      default:
        return -PI;
    }
  }
  if (ix + (64 << 20) < iy || iy === 0x7ff00000) return m & 1 ? -PI / 2 : PI / 2;
  let z: number;
  if (m & 2 && iy + (64 << 20) < ix) z = 0;
  else z = datan(Math.abs(y / x));
  switch (m) {
    case 0:
      return z;
    case 1:
      return -z;
    case 2:
      return PI - (z - PI_LO);
    default:
      return z - PI_LO - PI;
  }
}

// ---------------------------------------------------------------- asin / acos

const PIO2_HI = 1.570796326794896558;
const PIO2_LO = 6.12323399573676603587e-17;
const PS0 = 1.66666666666666657415e-1;
const PS1 = -3.25565818622400915405e-1;
const PS2 = 2.01212532134862925881e-1;
const PS3 = -4.00555345006794114027e-2;
const PS4 = 7.91534994289814532176e-4;
const PS5 = 3.4793310759602116757e-5;
const QS1 = -2.40339491173441421878;
const QS2 = 2.02094576023350569471;
const QS3 = -6.8828397160545329303e-1;
const QS4 = 7.70381505559019352791e-2;

function rAsin(z: number): number {
  const p = z * (PS0 + z * (PS1 + z * (PS2 + z * (PS3 + z * (PS4 + z * PS5)))));
  const q = 1.0 + z * (QS1 + z * (QS2 + z * (QS3 + z * QS4)));
  return p / q;
}

/** Clear the low 32 bits of a double. */
function truncLow(x: number): number {
  return fromWords(hiWord(x), 0);
}

export function dacos(x: number): number {
  const hx = hiWord(x);
  const ix = hx & 0x7fffffff;
  if (ix >= 0x3ff00000) {
    const lx = loWord(x);
    if (((ix - 0x3ff00000) | lx) === 0) {
      return hx >>> 31 ? 2 * PIO2_HI : 0;
    }
    return NaN;
  }
  if (ix < 0x3fe00000) {
    if (ix <= 0x3c600000) return PIO2_HI;
    return PIO2_HI - (x - (PIO2_LO - x * rAsin(x * x)));
  }
  if (hx >>> 31) {
    const z = (1.0 + x) * 0.5;
    const s = Math.sqrt(z);
    const w = rAsin(z) * s - PIO2_LO;
    return 2 * (PIO2_HI - (s + w));
  }
  const z = (1.0 - x) * 0.5;
  const s = Math.sqrt(z);
  const df = truncLow(s);
  const c = (z - df * df) / (s + df);
  const w = rAsin(z) * s + c;
  return 2 * (df + w);
}

export function dasin(x: number): number {
  const hx = hiWord(x);
  const ix = hx & 0x7fffffff;
  if (ix >= 0x3ff00000) {
    const lx = loWord(x);
    if (((ix - 0x3ff00000) | lx) === 0) return x * PIO2_HI;
    return NaN;
  }
  if (ix < 0x3fe00000) {
    if (ix < 0x3e500000 && ix >= 0x00100000) return x;
    return x + x * rAsin(x * x);
  }
  const z = (1 - Math.abs(x)) * 0.5;
  const s = Math.sqrt(z);
  const r = rAsin(z);
  let y: number;
  if (ix >= 0x3fef3333) {
    y = PIO2_HI - (2 * (s + s * r) - PIO2_LO);
  } else {
    const f = truncLow(s);
    const c = (z - f * f) / (s + f);
    y = 0.5 * PIO2_HI - (2 * s * r - (PIO2_LO - 2 * c) - (0.5 * PIO2_HI - 2 * f));
  }
  return hx >>> 31 ? -y : y;
}

// ---------------------------------------------------------------- exp / log / pow

const LN2HI = 6.9314718036912381649e-1;
const LN2LO = 1.90821492927058770002e-10;
const INVLN2 = 1.442695040888963387;
const P1 = 1.66666666666666019037e-1;
const P2 = -2.77777777770155933842e-3;
const P3 = 6.61375632143793436117e-5;
const P4 = -1.6533902205465251539e-6;
const P5 = 4.13813679705723846039e-8;

export function dexp(x: number): number {
  let hx = hiWord(x);
  const sign = hx >>> 31;
  hx &= 0x7fffffff;
  if (hx >= 0x4086232b) {
    if (x !== x) return x;
    if (x > 709.782712893383973096) return Infinity;
    if (x < -745.13321910194110842) return 0;
  }
  let hi: number;
  let lo: number;
  let k: number;
  if (hx > 0x3fd62e42) {
    if (hx >= 0x3ff0a2b2) k = (INVLN2 * x + (sign ? -0.5 : 0.5)) | 0;
    else k = 1 - sign - sign;
    hi = x - k * LN2HI;
    lo = k * LN2LO;
    x = hi - lo;
  } else if (hx > 0x3e300000) {
    k = 0;
    hi = x;
    lo = 0;
  } else {
    return 1 + x;
  }
  const xx = x * x;
  const c = x - xx * (P1 + xx * (P2 + xx * (P3 + xx * (P4 + xx * P5))));
  const y = 1 + ((x * c) / (2 - c) - lo + hi);
  if (k === 0) return y;
  return dscalbn(y, k);
}

const LG1 = 6.66666666666673513e-1;
const LG2 = 3.999999999940941908e-1;
const LG3 = 2.857142874366239149e-1;
const LG4 = 2.222219843214978396e-1;
const LG5 = 1.818357216161805012e-1;
const LG6 = 1.531383769920937332e-1;
const LG7 = 1.479819860511658591e-1;

export function dlog(x: number): number {
  let hx = hiWord(x);
  let lx = loWord(x);
  let k = 0;
  if (hx < 0x00100000 || hx >>> 31) {
    if (((hx & 0x7fffffff) | lx) === 0) return -Infinity;
    if (hx >>> 31) return NaN;
    k -= 54;
    x *= TWO54;
    hx = hiWord(x);
    lx = loWord(x);
  } else if (hx >= 0x7ff00000) {
    return x;
  } else if (hx === 0x3ff00000 && lx === 0) {
    return 0;
  }
  hx += 0x3ff00000 - 0x3fe6a09e;
  k += (hx >>> 20) - 0x3ff;
  hx = (hx & 0x000fffff) + 0x3fe6a09e;
  x = fromWords(hx, lx);
  const f = x - 1.0;
  const hfsq = 0.5 * f * f;
  const s = f / (2.0 + f);
  const z = s * s;
  const w = z * z;
  const t1 = w * (LG2 + w * (LG4 + w * LG6));
  const t2 = z * (LG1 + w * (LG3 + w * (LG5 + w * LG7)));
  const R = t2 + t1;
  const dk = k;
  return s * (hfsq + R) + dk * LN2LO - hfsq + f + dk * LN2HI;
}

/**
 * Deterministic power. Integer exponents with |y| ≤ 64 use exact binary exponentiation
 * (correct to a few ulp, and exact for small integers); otherwise exp(y·log x).
 */
export function dpow(x: number, y: number): number {
  if (y === 0) return 1;
  if (x !== x || y !== y) return NaN;
  if (y === Math.floor(y) && Math.abs(y) <= 64) {
    let n = Math.abs(y);
    let base = x;
    let result = 1;
    while (n > 0) {
      if (n & 1) result *= base;
      base *= base;
      n >>>= 1;
    }
    return y < 0 ? 1 / result : result;
  }
  if (x > 0) return dexp(y * dlog(x));
  if (x === 0) return y > 0 ? 0 : Infinity;
  return NaN; // negative base with a non-integer exponent
}

// ---------------------------------------------------------------- cbrt

const B1 = 715094163;
const B2 = 696219795;
const CP0 = 1.87595182427177009643;
const CP1 = -1.88497979543377169875;
const CP2 = 1.62142972010535446614;
const CP3 = -0.758397934778766047437;
const CP4 = 0.145996192886612446982;
const TWO32 = 4294967296;

export function dcbrt(x: number): number {
  let hx = hiWord(x) & 0x7fffffff;
  const signBit = hiWord(x) & 0x80000000;
  if (hx >= 0x7ff00000) return x + x;
  if (hx < 0x00100000) {
    const scaled = x * TWO54;
    hx = hiWord(scaled) & 0x7fffffff;
    if (hx === 0) return x;
    hx = Math.floor(hx / 3) + B2;
  } else {
    hx = Math.floor(hx / 3) + B1;
  }
  let t = fromWords(signBit | hx, 0);
  let r = t * t * (t / x);
  t = t * (CP0 + r * (CP1 + r * CP2) + r * r * r * (CP3 + r * CP4));
  // Round t away from zero to 23 bits (musl: (u.i + 0x80000000) & 0xffffffffc0000000).
  let lo = loWord(t) + 0x80000000;
  let hi = hiWord(t);
  if (lo >= TWO32) {
    lo -= TWO32;
    hi = (hi + 1) >>> 0;
  }
  t = fromWords(hi, lo & 0xc0000000);
  const s = t * t;
  r = x / s;
  const w = t + t;
  r = (r - t) / (w + r);
  return t + t * r;
}

// ---------------------------------------------------------------- log1p / expm1 / hyperbolics

/**
 * log(1 + x) without cancellation for small x (Kahan's method, Goldberg 1991 thm 4): the
 * error of log(u) is cancelled by dividing by the exactly computed u − 1.
 */
export function dlog1p(x: number): number {
  const u = 1 + x;
  if (u === 1) return x;
  if (u === Infinity) return u;
  return (dlog(u) * x) / (u - 1);
}

/** exp(x) − 1 without cancellation for small x (Kahan's method). */
export function dexpm1(x: number): number {
  const u = dexp(x);
  if (u === 1) return x;
  const um1 = u - 1;
  if (um1 === -1) return -1;
  if (u === Infinity) return u;
  return (um1 * x) / dlog(u);
}

/** Hyperbolic sine (musl's formulation on top of expm1). */
export function dsinh(x: number): number {
  const h = x < 0 ? -0.5 : 0.5;
  const ax = Math.abs(x);
  const t = dexpm1(ax);
  if (ax < 1) return h * (2 * t - (t * t) / (t + 1));
  return h * (t + t / (t + 1));
}

export function dcosh(x: number): number {
  const e = dexp(Math.abs(x));
  return 0.5 * (e + 1 / e);
}

/** Inverse hyperbolic tangent, accurate near 0 (musl's formulation on top of log1p). */
export function datanh(x: number): number {
  const s = x < 0 ? -1 : 1;
  const y = Math.abs(x);
  let r: number;
  if (y < 0.5) r = 0.5 * dlog1p(2 * y + (2 * y * y) / (1 - y));
  else r = 0.5 * dlog1p(2 * (y / (1 - y)));
  return s * r;
}

/** Inverse hyperbolic sine, accurate near 0 and for large arguments (musl's branches). */
export function dasinh(x: number): number {
  const s = x < 0 ? -1 : 1;
  const y = Math.abs(x);
  let r: number;
  if (y >= 67108864) r = dlog(y) + 0.6931471805599453;
  else if (y >= 2) r = dlog(2 * y + 1 / (Math.sqrt(y * y + 1) + y));
  else if (y >= 1.4901161193847656e-8) r = dlog1p(y + (y * y) / (Math.sqrt(y * y + 1) + 1));
  else r = y;
  return s * r;
}
