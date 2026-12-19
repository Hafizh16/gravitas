/**
 * Blackbody colour (PHYSICS §14.2). The CIE 1931 2° colour-matching functions, in the
 * multi-lobe Gaussian fit of Wyman, Sloan & Shirley (2013), are integrated against Planck's law,
 * converted to linear sRGB (Rec. 709 primaries, D65 white) and normalised to unit luminance:
 * the colour carries chromaticity only, and brightness comes from the physics. Out-of-gamut
 * colours (very red stars) are desaturated toward white at constant luminance.
 */

const H = 6.62607015e-34;
const C = 299792458;
const K = 1.380649e-23;

function lobe(l: number, mu: number, s1: number, s2: number): number {
  const t = (l - mu) / (l < mu ? s1 : s2);
  return Math.exp(-0.5 * t * t);
}

/** CIE 1931 2° observer, Wyman–Sloan–Shirley multi-lobe fit; λ in nm. */
export function cmf(l: number): [number, number, number] {
  const x =
    1.056 * lobe(l, 599.8, 37.9, 31.0) +
    0.362 * lobe(l, 442.0, 16.0, 26.7) -
    0.065 * lobe(l, 501.1, 20.4, 26.2);
  const y = 0.821 * lobe(l, 568.8, 46.9, 40.5) + 0.286 * lobe(l, 530.9, 16.3, 31.1);
  const z = 1.217 * lobe(l, 437.0, 11.8, 36.0) + 0.681 * lobe(l, 459.0, 26.0, 13.8);
  return [x, y, z];
}

/** Planck spectral radiance B_λ(T), up to a constant factor; λ in nm. */
function planck(lNm: number, T: number): number {
  const l = lNm * 1e-9;
  return 1 / (l ** 5 * (Math.exp((H * C) / (l * K * T)) - 1));
}

/** XYZ → linear sRGB (IEC 61966-2-1, D65). */
function xyzToRgb(X: number, Y: number, Z: number): [number, number, number] {
  return [
    3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z,
    -0.969266 * X + 1.8760108 * Y + 0.041556 * Z,
    0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z,
  ];
}

/** Linear sRGB of a blackbody at T (K), normalised to luminance Y = 1. */
export function blackbodyRgb(T: number): [number, number, number] {
  let X = 0;
  let Y = 0;
  let Z = 0;
  for (let l = 360; l <= 830; l += 1) {
    const b = planck(l, T);
    const [x, y, z] = cmf(l);
    X += b * x;
    Y += b * y;
    Z += b * z;
  }
  const rgb = xyzToRgb(X / Y, 1, Z / Y);
  // Desaturate toward the white point (1, 1, 1)·Y until no channel is negative.
  const m = Math.min(...rgb);
  if (m < 0) {
    const k = -m / (1 - m);
    for (let c = 0; c < 3; c++) rgb[c] = rgb[c]! * (1 - k) + k;
  }
  return rgb;
}

export const LUT_SIZE = 256;
export const LUT_T_MIN = 1000;
export const LUT_T_MAX = 40000;

/** 256 entries, log-spaced 1000–40 000 K; built once at startup. */
export class BlackbodyLut {
  readonly rgb = new Float32Array(3 * LUT_SIZE);
  constructor() {
    for (let k = 0; k < LUT_SIZE; k++) {
      const T = LUT_T_MIN * (LUT_T_MAX / LUT_T_MIN) ** (k / (LUT_SIZE - 1));
      this.rgb.set(blackbodyRgb(T), 3 * k);
    }
  }

  /** Interpolated colour at T, clamped to the table (above 40 000 K chromaticity has converged). */
  at(T: number, out: [number, number, number] = [0, 0, 0]): [number, number, number] {
    const u =
      Math.log(Math.min(Math.max(T, LUT_T_MIN), LUT_T_MAX) / LUT_T_MIN) /
      Math.log(LUT_T_MAX / LUT_T_MIN);
    const f = u * (LUT_SIZE - 1);
    const i = Math.min(Math.floor(f), LUT_SIZE - 2);
    const w = f - i;
    for (let c = 0; c < 3; c++)
      out[c] = this.rgb[3 * i + c]! * (1 - w) + this.rgb[3 * i + 3 + c]! * w;
    return out;
  }
}
