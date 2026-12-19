import { describe, expect, it } from 'vitest';
import {
  dacos,
  dasin,
  dasinh,
  datan,
  datan2,
  datanh,
  dcbrt,
  dcos,
  dcosh,
  dexp,
  dexpm1,
  dlog,
  dlog1p,
  dpow,
  dsin,
  dsinh,
} from '../../src/physics/dmath';
import { Rng } from '../../src/physics/rng';

const buf = new DataView(new ArrayBuffer(8));
function ordered(x: number): bigint {
  buf.setFloat64(0, x);
  const b = buf.getBigInt64(0);
  return b < 0n ? -(b & 0x7fffffffffffffffn) : b;
}
/** Distance in units in the last place between two doubles. */
function ulps(a: number, b: number): number {
  if (Number.isNaN(a) || Number.isNaN(b)) return Number.isNaN(a) && Number.isNaN(b) ? 0 : Infinity;
  const d = ordered(a) - ordered(b);
  return Number(d < 0n ? -d : d);
}

function worst(
  f: (x: number) => number,
  ref: (x: number) => number,
  gen: (r: Rng) => number,
  n = 20000,
): { maxUlp: number; at: number } {
  const r = new Rng(12345);
  let maxUlp = 0;
  let at = 0;
  for (let k = 0; k < n; k++) {
    const x = gen(r);
    const u = ulps(f(x), ref(x));
    if (u > maxUlp) {
      maxUlp = u;
      at = x;
    }
  }
  return { maxUlp, at };
}

const logUniform = (lo: number, hi: number) => (r: Rng) =>
  Math.exp(Math.log(lo) + (Math.log(hi) - Math.log(lo)) * r.next());
const signed = (g: (r: Rng) => number) => (r: Rng) => (r.next() < 0.5 ? -g(r) : g(r));

describe('dmath agrees with the platform libm to ≤ 2 ulp', () => {
  const cases: [string, (x: number) => number, (x: number) => number, (r: Rng) => number][] = [
    ['sin', dsin, Math.sin, (r) => r.range(-100, 100)],
    ['sin small', dsin, Math.sin, signed(logUniform(1e-12, 1))],
    ['cos', dcos, Math.cos, (r) => r.range(-100, 100)],
    ['cos small', dcos, Math.cos, signed(logUniform(1e-12, 1))],
    ['atan', datan, Math.atan, signed(logUniform(1e-10, 1e10))],
    ['asin', dasin, Math.asin, (r) => r.range(-1, 1)],
    ['acos', dacos, Math.acos, (r) => r.range(-1, 1)],
    ['exp', dexp, Math.exp, (r) => r.range(-700, 700)],
    ['exp small', dexp, Math.exp, signed(logUniform(1e-12, 1))],
    ['log', dlog, Math.log, logUniform(1e-300, 1e300)],
    ['log near 1', dlog, Math.log, (r) => 1 + r.range(-0.1, 0.1)],
    ['cbrt', dcbrt, Math.cbrt, signed(logUniform(1e-300, 1e300))],
    ['log1p', dlog1p, Math.log1p, signed(logUniform(1e-14, 0.9))],
    ['expm1', dexpm1, Math.expm1, signed(logUniform(1e-14, 30))],
    ['sinh', dsinh, Math.sinh, signed(logUniform(1e-10, 30))],
    ['cosh', dcosh, Math.cosh, (r) => r.range(-30, 30)],
    ['atanh', datanh, Math.atanh, (r) => r.range(-0.999, 0.999)],
    ['asinh', dasinh, Math.asinh, signed(logUniform(1e-10, 1e10))],
  ];
  for (const [name, f, ref, gen] of cases) {
    it(name, () => {
      const { maxUlp, at } = worst(f, ref, gen);
      expect(maxUlp, `${name}: ${maxUlp} ulp at x = ${at}`).toBeLessThanOrEqual(2);
    });
  }

  it('atan2 over all quadrants and special values', () => {
    const r = new Rng(7);
    let maxUlp = 0;
    for (let k = 0; k < 20000; k++) {
      const y = r.range(-10, 10);
      const x = r.range(-10, 10);
      maxUlp = Math.max(maxUlp, ulps(datan2(y, x), Math.atan2(y, x)));
    }
    expect(maxUlp).toBeLessThanOrEqual(2);
    const specials = [0, -0, 1, -1, Infinity, -Infinity, 1e-300, -1e300];
    for (const y of specials)
      for (const x of specials) expect(ulps(datan2(y, x), Math.atan2(y, x))).toBeLessThanOrEqual(1);
  });

  it('pow: exact for small integer exponents; exp(y log x) error bound otherwise', () => {
    expect(dpow(3, 4)).toBe(81);
    expect(dpow(2, -3)).toBe(0.125);
    expect(dpow(7.5, 0)).toBe(1);
    // exp(y·log x) amplifies the rounding of log x and of the product by |y ln x|.
    const r = new Rng(99);
    for (let k = 0; k < 20000; k++) {
      const x = logUniform(1e-6, 1e6)(r);
      const y = r.range(-4, 4);
      const bound = 3 + 2 * Math.abs(y * Math.log(x));
      expect(ulps(dpow(x, y), Math.pow(x, y))).toBeLessThanOrEqual(bound);
    }
  });

  it('edge cases', () => {
    expect(dsin(0)).toBe(0);
    expect(Object.is(dsin(-0), -0)).toBe(true);
    expect(dcos(0)).toBe(1);
    expect(dexp(0)).toBe(1);
    expect(dlog(1)).toBe(0);
    expect(dlog(0)).toBe(-Infinity);
    expect(dlog(-1)).toBeNaN();
    expect(dexp(1000)).toBe(Infinity);
    expect(dexp(-1000)).toBe(0);
    expect(dcbrt(27)).toBe(3);
    expect(dcbrt(-8)).toBe(-2);
    expect(dasin(1)).toBe(Math.PI / 2);
    expect(dacos(-1)).toBe(Math.PI);
    expect(dasin(1.5)).toBeNaN();
    expect(dsin(Infinity)).toBeNaN();
  });
});
