/** T-01 (Earth's year), T-04 (Kepler III), T-08 (hyperbolic flyby). PHYSICS §21. */
import { describe, expect, it } from 'vitest';
import { Kind, trueScale } from '../../src/physics/bodies';
import { datan2 } from '../../src/physics/dmath';
import { elementsToState, stateToElements } from '../../src/physics/elements';
import { Simulation } from '../../src/physics/sim';
import { SOLAR_SYSTEM_J2000 } from '../../src/scenarios/data/solar-system';
import { M_EARTH, YEAR_D } from '../../src/physics/units';
import { keplerPeriod, measurePeriod, rel, twoBody } from './helpers';

const report = (label: string, v: unknown) => console.log(`[M1] ${label}:`, v);

describe('T-01 Earth around the Sun', () => {
  it('period from node crossings over 10 orbits', () => {
    // J2000 osculating a and e of the Earth–Moon barycentre about the Sun, from DE421.
    const sun = SOLAR_SYSTEM_J2000[0]!;
    const emb = SOLAR_SYSTEM_J2000[3]!;
    const g = 4 * Math.PI * Math.PI;
    const el = stateToElements(
      emb.x - sun.x,
      emb.y - sun.y,
      emb.z - sun.z,
      emb.vx - sun.vx,
      emb.vy - sun.vy,
      emb.vz - sun.vz,
      g * (sun.m + emb.m),
    );
    const pK = keplerPeriod(el.a, sun.m, emb.m) * YEAR_D;
    const p1 = measurePeriod(twoBody(sun.m, emb.m, el.a, el.e), 0, 1, 10) * YEAR_D;
    const p2 = measurePeriod(twoBody(sun.m, emb.m, el.a, el.e, { eta: 0.01 }), 0, 1, 10) * YEAR_D;
    const pR = (4 * p2 - p1) / 3; // Richardson: the leapfrog phase error is O(η²)
    report('T-01 a, e (J2000, DE421)', { a: el.a, e: el.e });
    report('T-01 period (d) at η=0.02 / Kepler / extrapolated', { p1, pK, pR });
    expect(rel(p1, 365.25)).toBeLessThan(5e-4); // spec: within 0.05 % of 365.25 d
    expect(rel(p1, pK)).toBeLessThan(2e-4); // default-η phase error
    expect(rel(pR, pK)).toBeLessThan(1e-6); // η → 0 limit is Kepler
  });
});

describe('T-04 Kepler III', () => {
  const as = [0.1, 0.5, 1, 5, 30];
  for (const a of as) {
    it(`a = ${a} AU`, () => {
      const p1 = measurePeriod(twoBody(1, M_EARTH, a, 0.0167), 0, 1, 10);
      const p2 = measurePeriod(twoBody(1, M_EARTH, a, 0.0167, { eta: 0.01 }), 0, 1, 10);
      const pR = (4 * p2 - p1) / 3;
      const ratio = pR ** 2 / a ** 3;
      const e1 = rel(p1, keplerPeriod(a, 1, M_EARTH));
      const e2 = rel(p2, keplerPeriod(a, 1, M_EARTH));
      report(`T-04 a=${a}`, {
        err1: e1,
        err2: e2,
        order: Math.log2(e1 / e2),
        p2a3: rel(ratio, 1 / (1 + M_EARTH)),
      });
      expect(rel(ratio, 1 / (1 + M_EARTH))).toBeLessThan(1e-6);
      expect(e1).toBeLessThan(2e-4);
      expect(Math.log2(e1 / e2)).toBeGreaterThan(1.9); // second order
      expect(Math.log2(e1 / e2)).toBeLessThan(2.1);
    });
  }
});

describe('T-08 hyperbolic flyby', () => {
  // Light body past a 1 M☉ star. The analytic reference is the conic itself: between two
  // finite points the velocity turns by φ(ν₁) − φ(ν₀), φ(ν) = atan2(e + cos ν, −sin ν).
  const cases = [
    { vInf: 20, b: 1, label: 'fast, 11° deflection' },
    { vInf: 5, b: 0.2, label: 'slow, near-parabolic, 165° deflection' },
  ];
  for (const { vInf, b, label } of cases) {
    it(label, () => {
      const M = 1;
      const m = 1e-9;
      const sim = new Simulation({ scale: trueScale(), hMax: 1e3 });
      const mu = sim.g * (M + m);
      const a = -mu / (vInf * vInf);
      const e = Math.sqrt(1 + ((b * vInf * vInf) / mu) ** 2);
      const nuInf = Math.acos(-1 / e);
      const nu0 = -0.98 * nuInf;
      const st = new Float64Array(6);
      elementsToState(a, e, 0, 0, 0, nu0, mu, st);
      const f = m / (M + m);
      sim.load([
        {
          kind: Kind.Star,
          m: M,
          x: -f * st[0]!,
          y: -f * st[1]!,
          z: 0,
          vx: -f * st[3]!,
          vy: -f * st[4]!,
          vz: 0,
        },
        {
          kind: Kind.Comet,
          m,
          x: (1 - f) * st[0]!,
          y: (1 - f) * st[1]!,
          z: 0,
          vx: (1 - f) * st[3]!,
          vy: (1 - f) * st[4]!,
          vz: 0,
        },
      ]);
      const s = sim.bodies;
      const r0 = Math.hypot(st[0]!, st[1]!);
      const relState = () => {
        const x = s.x[1]! - s.x[0]!;
        const y = s.y[1]! - s.y[0]!;
        return { x, y, vx: s.vx[1]! - s.vx[0]!, vy: s.vy[1]! - s.vy[0]!, r: Math.hypot(x, y) };
      };
      let r = relState();
      while (!(r.x * r.vx + r.y * r.vy > 0 && r.r >= r0)) {
        sim.step();
        r = relState();
      }
      const nu1 = datan2(r.y, r.x); // periapsis lies on +x (ω = 0)
      const phi = (nu: number) => datan2(e + Math.cos(nu), -Math.sin(nu));
      const turnSim = datan2(st[3]! * r.vy - st[4]! * r.vx, st[3]! * r.vx + st[4]! * r.vy);
      let turnConic = phi(nu1) - phi(nu0);
      if (turnConic > Math.PI) turnConic -= 2 * Math.PI;
      if (turnConic < -Math.PI) turnConic += 2 * Math.PI;
      const deltaInf = 2 * Math.atan(mu / (b * vInf * vInf));
      report(`T-08 ${label}`, {
        turnSim,
        turnConic,
        deltaInf,
        relErr: rel(turnSim, turnConic),
        steps: sim.stepIndex,
      });
      expect(rel(turnSim, turnConic)).toBeLessThan(1e-4);
    });
  }
});
