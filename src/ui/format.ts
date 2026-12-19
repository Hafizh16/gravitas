/**
 * Number formatting for instrument readings (DESIGN §7). Every reading has a unit; numbers come
 * back separately from units so the HUD can set units dimmer and one step smaller.
 *
 * Conventions: scientific notation as 3.2·10⁶ with real superscripts; a thin space groups
 * integer digits in threes from four digits up (6 371); the minus sign is U+2212.
 */

export interface Reading {
  num: string;
  unit: string;
}

const SUP: Record<string, string> = {
  '0': '⁰',
  '1': '¹',
  '2': '²',
  '3': '³',
  '4': '⁴',
  '5': '⁵',
  '6': '⁶',
  '7': '⁷',
  '8': '⁸',
  '9': '⁹',
  '-': '⁻',
};
export const THIN = '\u2009';
export const MINUS = '\u2212';

export function superscript(n: number): string {
  return String(n)
    .split('')
    .map((c) => SUP[c] ?? c)
    .join('');
}

/** Thin-space grouping of the integer part, from 4 digits up; U+2212 for negatives. */
export function group(s: string): string {
  const neg = s.startsWith('-');
  const body = neg ? s.slice(1) : s;
  const dot = body.indexOf('.');
  const int = dot < 0 ? body : body.slice(0, dot);
  const frac = dot < 0 ? '' : body.slice(dot);
  let out = int;
  if (int.length >= 4) {
    out = '';
    for (let k = 0; k < int.length; k++) {
      if (k > 0 && (int.length - k) % 3 === 0) out += THIN;
      out += int[k];
    }
  }
  return (neg ? MINUS : '') + out + frac;
}

/**
 * Format x with `sig` significant digits: plain (grouped) decimal for 10⁻³ ≤ |x| < 10⁷, the
 * range where a reader parses digits faster than exponents, otherwise m·10ⁿ. Digits beyond
 * `sig` are rounded to zero (384 000 km), never shown as false precision.
 */
export function num(x: number, sig = 3): string {
  if (!Number.isFinite(x)) return x > 0 ? '∞' : x < 0 ? MINUS + '∞' : '—';
  if (x === 0) return '0';
  const r = Number(x.toPrecision(sig));
  const ar = Math.abs(r);
  if (ar >= 1e-3 && ar < 1e7) {
    const e = Math.floor(Math.log10(ar));
    const decimals = Math.max(0, sig - 1 - e);
    return group(r.toFixed(decimals));
  }
  return sci(x, sig);
}

/** Always scientific: 3.2·10⁶. */
export function sci(x: number, sig = 3): string {
  if (x === 0) return '0';
  if (!Number.isFinite(x)) return num(x);
  const [mant, e] = x.toExponential(sig - 1).split('e') as [string, string];
  const exp = Number(e);
  if (exp === 0) return group(mant);
  const m = mant.startsWith('-') ? MINUS + mant.slice(1) : mant;
  return `${m}·10${superscript(exp)}`;
}

/**
 * Picks a unit from an ordered ladder with hysteresis: it moves up when the value reaches the
 * next unit's threshold, and back down only below 90 % of it, so readings near a boundary do
 * not flicker between units.
 */
export class UnitPicker {
  private index = -1;
  constructor(
    /** [unit name, size of one unit in base units, threshold in base units] ascending. */
    private readonly ladder: readonly (readonly [string, number, number])[],
    private readonly hysteresis = 0.9,
  ) {}

  pick(base: number): readonly [string, number, number] {
    const a = Math.abs(base);
    const L = this.ladder;
    let k = this.index < 0 ? 0 : this.index;
    if (this.index < 0) {
      while (k + 1 < L.length && a >= L[k + 1]![2]) k++;
    } else {
      while (k + 1 < L.length && a >= L[k + 1]![2]) k++;
      while (k > 0 && a < L[k]![2] * this.hysteresis) k--;
    }
    this.index = k;
    return L[k]!;
  }

  format(base: number, sig = 3): Reading {
    const [unit, size] = this.pick(base);
    return { num: num(base / size, sig), unit };
  }
}

/** Seconds per Gaussian year, matching physics/units.ts (yr_G = 365.256 898 d). */
export const YEAR_S = 365.256898 * 86400;

/** Simulation time in yr → d / yr / kyr. */
export const timeUnits = () =>
  new UnitPicker([
    ['d', 1 / 365.256898, 0],
    ['yr', 1, 1],
    ['kyr', 1000, 1000],
  ]);

/** Absolute time rate (sim seconds per real second) → s/s … kyr/s. */
export const rateUnits = () =>
  new UnitPicker([
    ['s/s', 1, 0],
    ['min/s', 60, 60],
    ['h/s', 3600, 3600],
    ['d/s', 86400, 86400],
    ['yr/s', YEAR_S, YEAR_S],
    ['kyr/s', 1000 * YEAR_S, 1000 * YEAR_S],
  ]);

/** Mass in M☉ → kg / M⊕ / M_J / M☉ (thresholds: 10⁻⁴ M⊕, 0.1 M_J, 0.05 M☉). */
const M_EARTH = 1 / 332946.0487;
const M_JUP = 1 / 1047.348644;
const M_SUN_KG = 1.988409870698051e30;
export const massUnits = () =>
  new UnitPicker([
    ['kg', 1 / M_SUN_KG, 0],
    ['M⊕', M_EARTH, 1e-4 * M_EARTH],
    ['M_J', M_JUP, 0.1 * M_JUP],
    ['M☉', 1, 0.05],
  ]);

/** Distance in AU → km / AU (0.01 AU = 1.5 million km). */
const AU_KM = 149597870.7;
export const distanceUnits = () =>
  new UnitPicker([
    ['km', 1 / AU_KM, 0],
    ['AU', 1, 0.01],
  ]);

/** Warp factor: ×3.2·10⁶ (two significant digits; ×1 … ×10⁹). */
export function warp(w: number): string {
  if (w === 0) return '×0';
  if (w < 1e3) return '×' + num(w, 2).replace(/\.0$/, '');
  const s = sci(w, 2).replace(/\.0(?=·)/, '');
  return '×' + (s.startsWith('1·') ? s.slice(2) : s);
}
