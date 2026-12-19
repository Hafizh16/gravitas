import { describe, expect, it } from 'vitest';
import {
  elementsToState,
  meanToTrue,
  solveKepler,
  solveKeplerHyperbolic,
  stateToElements,
} from '../../src/physics/elements';
import { Rng } from '../../src/physics/rng';

describe('osculating elements', () => {
  it('round-trip elements → state → elements (elliptic and hyperbolic)', () => {
    const rng = new Rng(9);
    const mu = 4 * Math.PI * Math.PI;
    const out = new Float64Array(6);
    for (let k = 0; k < 2000; k++) {
      const hyper = k % 2 === 1;
      const e = hyper ? rng.range(1.05, 5) : rng.range(0.001, 0.97);
      const a = hyper ? -rng.range(0.1, 10) : rng.range(0.1, 40);
      const i = rng.range(0.01, 3.1);
      const Om = rng.range(0, 6.28);
      const w = rng.range(0, 6.28);
      const nuMax = hyper ? Math.acos(-1 / e) * 0.95 : Math.PI;
      let nu = rng.range(-nuMax, nuMax);
      elementsToState(a, e, i, Om, w, nu, mu, out);
      const el = stateToElements(out[0]!, out[1]!, out[2]!, out[3]!, out[4]!, out[5]!, mu);
      const ang = (p: number, q: number) => Math.abs(Math.atan2(Math.sin(p - q), Math.cos(p - q)));
      if (!hyper && nu < 0) nu += 2 * Math.PI;
      expect(Math.abs(el.a / a - 1)).toBeLessThan(1e-10);
      expect(Math.abs(el.e - e)).toBeLessThan(1e-10);
      expect(ang(el.i, i)).toBeLessThan(1e-10);
      expect(ang(el.Omega, Om)).toBeLessThan(1e-9);
      expect(ang(el.omega, w)).toBeLessThan(1e-8);
      expect(ang(el.nu, nu)).toBeLessThan(1e-8);
    }
  });

  it('Kepler equations', () => {
    for (const e of [0, 0.1, 0.5, 0.9, 0.999]) {
      for (const M of [0.001, 0.5, 2, 3.1, 5]) {
        const E = solveKepler(M, e);
        expect(Math.abs(E - e * Math.sin(E) - M)).toBeLessThan(1e-13);
      }
    }
    for (const e of [1.0001, 1.5, 10]) {
      for (const M of [-50, -1, 0.001, 1, 50]) {
        const H = solveKeplerHyperbolic(M, e);
        expect(Math.abs(e * Math.sinh(H) - H - M)).toBeLessThan(1e-11 * (1 + Math.abs(M)));
      }
    }
    expect(meanToTrue(0, 0.5)).toBe(0);
  });

  it('circular and equatorial orbits get defined angles', () => {
    const el = stateToElements(1, 0, 0, 0, 2 * Math.PI, 0, 4 * Math.PI * Math.PI);
    expect(el.e).toBeLessThan(1e-12);
    expect(el.i).toBe(0);
    expect(el.Omega).toBe(0);
    expect(el.omega).toBe(0);
    expect(el.P).toBeCloseTo(1, 12);
  });
});
