/** T-02 (eccentric orbit, no secular drift), T-03 (figure-eight), T-09 (Solar System). */
import { describe, expect, it } from 'vitest';
import { Kind, trueScale } from '../../src/physics/bodies';
import { Simulation } from '../../src/physics/sim';
import { M_EARTH } from '../../src/physics/units';
import { FIGURE_EIGHT, figureEight, solarSystemJ2000 } from '../../src/scenarios';
import { twoBody } from './helpers';

const report = (label: string, v: unknown) => console.log(`[M1] ${label}:`, v);

describe('T-02 e = 0.9 orbit over 10 000 orbits (default η)', () => {
  it('bounded energy error, no secular drift', () => {
    const sim = twoBody(1, M_EARTH, 1, 0.9);
    const s = sim.bodies;
    const g = sim.g;
    const soft = sim.soft;
    // Two-body energy inline (cheap enough to evaluate every step).
    const energy = () => {
      const dx = s.x[1]! - s.x[0]!;
      const dy = s.y[1]! - s.y[0]!;
      const dz = s.z[1]! - s.z[0]!;
      const e = soft * (s.rTrue[0]! + s.rTrue[1]!);
      const k0 = s.vx[0]! ** 2 + s.vy[0]! ** 2 + s.vz[0]! ** 2;
      const k1 = s.vx[1]! ** 2 + s.vy[1]! ** 2 + s.vz[1]! ** 2;
      return (
        0.5 * (s.m[0]! * k0 + s.m[1]! * k1) -
        (g * s.m[0]! * s.m[1]!) / Math.sqrt(dx * dx + dy * dy + dz * dz + e * e)
      );
    };
    const e0 = energy();
    let maxErr = 0;
    const apo: number[] = [];
    let prevRv = 1;
    while (apo.length < 10_000) {
      sim.step();
      const err = Math.abs(energy() / e0 - 1);
      if (err > maxErr) maxErr = err;
      const rv =
        (s.x[1]! - s.x[0]!) * (s.vx[1]! - s.vx[0]!) + (s.y[1]! - s.y[0]!) * (s.vy[1]! - s.vy[0]!);
      if (prevRv > 0 && rv <= 0) apo.push(err); // apocentre passage
      prevRv = rv;
    }
    const mean = (a: number[]) => a.reduce((p, q) => p + q, 0) / a.length;
    const first = mean(apo.slice(0, 1000));
    const last = mean(apo.slice(-1000));
    let sx = 0;
    let sy = 0;
    let sxx = 0;
    let sxy = 0;
    apo.forEach((y, i) => {
      sx += i;
      sy += y;
      sxx += i * i;
      sxy += i * y;
    });
    const n = apo.length;
    const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx);
    report('T-02', {
      maxAbsDE: maxErr,
      meanFirst1000: first,
      meanLast1000: last,
      driftPer1e4Orbits: slope * 1e4,
      steps: sim.stepIndex,
      stepsPerOrbit: sim.stepIndex / 10_000,
      meanSymIters: sim.iterTotal / sim.stepsTotal,
    });
    expect(maxErr).toBeLessThan(1e-3);
    expect(Math.abs(last / first - 1)).toBeLessThan(0.1);
    expect(Math.abs(slope * 1e4)).toBeLessThan(0.1 * maxErr);
  });

  it('control: the same leapfrog with an unsymmetrised step, h = τ(x_n), drifts', () => {
    const sim = twoBody(1, M_EARTH, 1, 0.9, { symMaxIter: 0 });
    const e0 = sim.measure().eOrb;
    sim.advanceTo(1000 * Math.sqrt(1 / (1 + M_EARTH)));
    const drift = sim.measure().eOrb / e0 - 1;
    report('T-02 control (unsymmetrised), ΔE/E after 1000 orbits', drift);
    expect(Math.abs(drift)).toBeGreaterThan(10 * 1e-3);
  });
});

describe('T-03 figure-eight choreography (G = m = 1), 10 periods', () => {
  /** Reference curve: one period integrated at η = 0.002. */
  function referenceCurve(): Float64Array {
    const sim = new Simulation({ g: 1, eta: 0.002, scale: trueScale(), hMax: 1e3 });
    sim.load(figureEight(1, Kind.Star));
    const pts: number[] = [];
    while (sim.t < FIGURE_EIGHT.period) {
      sim.step();
      pts.push(sim.bodies.x[0]!, sim.bodies.y[0]!);
    }
    return Float64Array.from(pts);
  }
  function distanceToCurve(c: Float64Array, x: number, y: number): number {
    let best = Infinity;
    for (let k = 0; k + 3 < c.length; k += 2) {
      const ax = c[k]!;
      const ay = c[k + 1]!;
      const bx = c[k + 2]!;
      const by = c[k + 3]!;
      const ex = bx - ax;
      const ey = by - ay;
      let u = ((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey);
      u = u < 0 ? 0 : u > 1 ? 1 : u;
      const d = Math.hypot(ax + u * ex - x, ay + u * ey - y);
      if (d < best) best = d;
    }
    return best;
  }

  it('stays on the curve; angular momentum stays zero', () => {
    const curve = referenceCurve();
    const sim = new Simulation({ g: 1, scale: trueScale(), hMax: 1e3 });
    sim.load(figureEight(1, Kind.Star));
    const c0 = sim.measure();
    let maxDist = 0;
    let maxL = 0;
    let maxDE = 0;
    let k = 0;
    while (sim.t < 10 * FIGURE_EIGHT.period) {
      sim.step();
      if (++k % 4 === 0) {
        for (let i = 0; i < 3; i++) {
          const d = distanceToCurve(curve, sim.bodies.x[i]!, sim.bodies.y[i]!);
          if (d > maxDist) maxDist = d;
        }
      }
      const c = sim.measure();
      maxL = Math.max(maxL, Math.hypot(c.lx, c.ly, c.lz));
      maxDE = Math.max(maxDE, Math.abs(c.eTotal / c0.eTotal - 1));
    }
    report('T-03', {
      maxDistanceFromCurve: maxDist,
      maxAbsL: maxL,
      maxAbsDE: maxDE,
      steps: sim.stepIndex,
    });
    expect(sim.bodies.n).toBe(3);
    expect(maxDist).toBeLessThan(1e-3);
    expect(maxL).toBeLessThan(1e-13);
  });
});

describe('T-09 Solar System for 10⁴ yr', () => {
  it('conserves L to 1e-12 and P to 1e-14', () => {
    const sim = new Simulation({ scale: trueScale() });
    sim.load(solarSystemJ2000());
    const c0 = sim.measure();
    const L0 = Math.hypot(c0.lx, c0.ly, c0.lz);
    let maxDL = 0;
    let maxP = 0;
    let maxDE = 0;
    const t0 = performance.now();
    for (let year = 100; year <= 10_000; year += 100) {
      sim.advanceTo(year);
      const c = sim.measure();
      maxDL = Math.max(maxDL, Math.hypot(c.lx - c0.lx, c.ly - c0.ly, c.lz - c0.lz) / L0);
      maxP = Math.max(maxP, Math.hypot(c.px, c.py, c.pz));
      maxDE = Math.max(maxDE, Math.abs(c.eTotal / c0.eTotal - 1));
    }
    const ms = performance.now() - t0;
    report('T-09', {
      maxRelDL: maxDL,
      maxAbsP: maxP,
      maxRelDE: maxDE,
      steps: sim.stepIndex,
      usPerStep: (1000 * ms) / sim.stepIndex,
      bodies: sim.bodies.n,
      events: sim.events.length,
    });
    expect(sim.bodies.n).toBe(9);
    expect(maxDL).toBeLessThan(1e-12);
    expect(maxP).toBeLessThan(1e-14);
  });
});
