/** T-05 (merge part: perfect merge conserves M, P, L; ledger closes) and T-06 (no tunnelling). */
import { describe, expect, it } from 'vitest';
import { Kind, trueScale, gasGiantRadius, type BodyInit } from '../../src/physics/bodies';
import { Rng } from '../../src/physics/rng';
import { mergedKind, Simulation, type CollisionEvent } from '../../src/physics/sim';
import { M_EARTH, M_JUPITER, R_JUPITER_AU } from '../../src/physics/units';

const report = (label: string, v: unknown) => console.log(`[M1] ${label}:`, v);

const body = (
  kind: Kind,
  m: number,
  p: number[],
  v: number[],
  extra: Partial<BodyInit> = {},
): BodyInit => ({
  kind,
  m,
  x: p[0]!,
  y: p[1]!,
  z: p[2]!,
  vx: v[0]!,
  vy: v[1]!,
  vz: v[2]!,
  ...extra,
});

/** Run until the body count drops (or a step cap), returning measurements around the event. */
function runToMerge(sim: Simulation, maxSteps = 1e6) {
  const before = sim.measure();
  const n0 = sim.bodies.n;
  let k = 0;
  while (sim.bodies.n === n0 && k++ < maxSteps) sim.step();
  const after = sim.measure();
  return { before, after, events: sim.events as CollisionEvent[] };
}

describe('T-05 perfect merge (Toy Rule T2, and black-hole absorption)', () => {
  it('oblique impact near a third body: M, P, L conserved; spin takes the orbital L; Q ≥ 0', () => {
    const sim = new Simulation({ scale: trueScale(), indestructible: true });
    const vEsc = 11.2 / 4.74; // ≈ Earth's escape speed, AU/yr
    sim.load([
      body(Kind.Star, 1, [0, 0, 0], [0, 0, 0]),
      body(Kind.Rocky, 0.89 * M_EARTH, [1, 0, 0], [0, 6.28, 0]),
      // Theia-like impactor 3e-4 AU away, approaching obliquely at ~1.2 v_esc.
      body(Kind.Rocky, 0.11 * M_EARTH, [1 - 3e-4, 1.6e-5, 0], [1.2 * vEsc, 6.28, 0.1]),
    ]);
    const { before, after, events } = runToMerge(sim);
    const ev = events[0]!;
    const pScale = before.mass * 6.28;
    const lScale = Math.hypot(before.lx, before.ly, before.lz);
    const dP = Math.hypot(after.px - before.px, after.py - before.py, after.pz - before.pz);
    const dL = Math.hypot(after.lx - before.lx, after.ly - before.ly, after.lz - before.lz);
    const s = sim.bodies;
    const spin = Math.hypot(s.sx[1]!, s.sy[1]!, s.sz[1]!);
    report('T-05 oblique merge', {
      relDM: Math.abs(after.mass / before.mass - 1),
      relDP: dP / pScale,
      relDL: dL / lScale,
      relDE: (after.eTotal - before.eTotal) / Math.abs(before.eTotal),
      q: ev.q,
      vImpOverVesc: ev.vImp / vEsc,
      spin,
    });
    expect(s.n).toBe(2);
    expect(Math.abs(after.mass / before.mass - 1)).toBeLessThan(1e-14);
    expect(dP / pScale).toBeLessThan(1e-12);
    expect(dL / lScale).toBeLessThan(1e-12);
    expect(ev.q).toBeGreaterThan(0);
    expect(spin).toBeGreaterThan(0);
    expect(s.heat[1]).toBe(ev.q);
    expect(s.id[1]).toBe(2); // the heavier body keeps its id
    // The ledger closes: E_total changes only by the integrator error of the merging step.
    expect(Math.abs((after.eTotal - before.eTotal) / before.eTotal)).toBeLessThan(1e-8);
  });

  it('composition mixes by mass; density is mass-weighted (spec)', () => {
    const sim = new Simulation({ scale: trueScale(), indestructible: true });
    sim.load([
      body(Kind.Rocky, 3 * M_EARTH, [0, 0, 0], [0, 0, 0]),
      body(Kind.Ice, M_EARTH, [1e-3, 0, 0], [-10, 0, 0]),
    ]);
    const rho0 = sim.bodies.rho[0]!;
    const rho1 = sim.bodies.rho[1]!;
    runToMerge(sim);
    const s = sim.bodies;
    expect(s.n).toBe(1);
    expect(s.fIce[0]).toBeCloseTo(0.125, 14);
    expect(s.fFe[0]).toBeCloseTo(0.75 * 0.32 + 0.25 * 0.05, 14);
    expect(s.rho[0]).toBeCloseTo(0.75 * rho0 + 0.25 * rho1, 6);
    expect(s.kind[0]).toBe(Kind.Rocky);
  });

  it('a gas giant keeps its measured-radius offset; gas giants ignite at 0.08 M☉', () => {
    const sim = new Simulation({ scale: trueScale(), indestructible: true });
    const rSaturn = 58_232e3 / 149_597_870_700;
    const mSaturn = 1 / 3497.9018;
    sim.load([
      body(Kind.Gas, mSaturn, [0, 0, 0], [0, 0, 0], { radius: rSaturn }),
      body(Kind.Comet, 1e-15, [0.01, 0, 0], [-30, 0, 0]),
    ]);
    runToMerge(sim);
    const expected = rSaturn * (gasGiantRadius(mSaturn + 1e-15) / gasGiantRadius(mSaturn));
    expect(sim.bodies.rTrue[0]).toBeCloseTo(expected, 15);

    const sim2 = new Simulation({ scale: trueScale(), indestructible: true });
    sim2.load([
      body(Kind.Gas, 50 * M_JUPITER, [0, 0, 0], [0, 0, 0]),
      body(Kind.Gas, 40 * M_JUPITER, [10 * R_JUPITER_AU, 0, 0], [-5, 0, 0]),
    ]);
    runToMerge(sim2);
    expect(sim2.bodies.kind[0]).toBe(Kind.Star);
  });

  it('a black hole absorbs: energy goes to E_acc, not heat', () => {
    const sim = new Simulation({ scale: trueScale(), indestructible: true });
    sim.load([
      body(Kind.BlackHole, 10, [0, 0, 0], [0, 0, 0]),
      body(Kind.Rocky, M_EARTH, [1e-3, 0, 0], [0, 0.5, 0]),
    ]);
    const { events } = runToMerge(sim);
    expect(sim.bodies.n).toBe(1);
    expect(sim.bodies.kind[0]).toBe(Kind.BlackHole);
    expect(sim.bodies.heat[0]).toBe(0);
    expect(events[0]!.absorbed).toBe(true);
    expect(sim.ledger.eAcc).toBe(events[0]!.q);
  });

  it('the ledger closes at the event instant (merge applied directly)', () => {
    const cases: [string, BodyInit[]][] = [
      [
        'rock + rock with a third body',
        [
          body(Kind.Star, 1, [0, 0, 0], [0, 0, 0]),
          body(Kind.Rocky, 0.89 * M_EARTH, [1, 0, 0], [0, 6.28, 0]),
          body(Kind.Rocky, 0.11 * M_EARTH, [1 + 5e-5, 3e-5, 0], [-2, 6.0, 0.3], {
            spin: [1e-12, 0, 3e-12],
          }),
        ],
      ],
      [
        'black hole + star',
        [
          body(Kind.BlackHole, 10, [0, 0, 0], [0, 0, 0]),
          body(Kind.Star, 1, [1e-6, 0, 0], [0, 900, 0]),
        ],
      ],
    ];
    for (const [label, bodies] of cases) {
      const sim = new Simulation({ scale: trueScale(), indestructible: true });
      sim.load(bodies);
      const before = sim.measure();
      const n = sim.bodies.n;
      sim.collide(n - 2, n - 1);
      const after = sim.measure();
      const scale = Math.abs(before.eKin) + Math.abs(before.ePot) + Math.abs(before.eSelf);
      const dE = Math.abs(after.eTotal - before.eTotal) / scale;
      const dP = Math.hypot(after.px - before.px, after.py - before.py, after.pz - before.pz);
      const dL = Math.hypot(after.lx - before.lx, after.ly - before.ly, after.lz - before.lz);
      report(`T-05 ledger closure, ${label}`, { relDE: dE, dP, dL, q: sim.events[0]!.q });
      expect(dE).toBeLessThan(1e-14);
      expect(dP).toBeLessThan(1e-15 * before.mass * 1000);
      expect(dL / Math.hypot(before.lx, before.ly, before.lz)).toBeLessThan(1e-14);
    }
  });

  it('kind rules', () => {
    expect(mergedKind(Kind.Rocky, Kind.BlackHole, 1, 0, 0)).toBe(Kind.BlackHole);
    expect(mergedKind(Kind.Star, Kind.Gas, 1, 1, 0)).toBe(Kind.Star);
    expect(mergedKind(Kind.Gas, Kind.Rocky, 0.001, 0.5, 0)).toBe(Kind.Gas);
    expect(mergedKind(Kind.Gas, Kind.Gas, 0.09, 0.9, 0)).toBe(Kind.Star);
    expect(mergedKind(Kind.Comet, Kind.Comet, 1e-15, 0, 0.4)).toBe(Kind.Comet);
    expect(mergedKind(Kind.Rocky, Kind.Comet, 1e-6, 0, 0.01)).toBe(Kind.Rocky);
    expect(mergedKind(Kind.Ice, Kind.Rocky, 1e-6, 0, 0.45)).toBe(Kind.Ice);
    expect(mergedKind(Kind.Ocean, Kind.Rocky, 1e-6, 0, 0.25)).toBe(Kind.Ocean);
  });
});

describe('T-06 no tunnelling at 100 × v_esc', () => {
  it('1000 aimed shots all register; 1000 near misses do not', () => {
    const rng = new Rng(2026);
    let hits = 0;
    let falseHits = 0;
    let longSteps = 0;
    const unit = (): [number, number, number] => {
      for (;;) {
        const x = rng.range(-1, 1);
        const y = rng.range(-1, 1);
        const z = rng.range(-1, 1);
        const r2 = x * x + y * y + z * z;
        if (r2 > 1e-6 && r2 <= 1) {
          const r = Math.sqrt(r2);
          return [x / r, y / r, z / r];
        }
      }
    };
    for (let trial = 0; trial < 2000; trial++) {
      const aimHit = trial < 1000;
      // Half the trials use the default step. The other half use η = 2 with an unsymmetrised
      // step, which takes steps far longer than the crossing time 2R/v: contact must still be
      // found, because CCD solves for it on the drift segment itself.
      const stress = trial % 2 === 1;
      const sim = new Simulation({
        scale: trueScale(),
        hMax: 1e6,
        ...(stress ? { eta: 2, symMaxIter: 0 } : {}),
      });
      sim.load([body(Kind.Rocky, M_EARTH, [0, 0, 0], [0, 0, 0])]);
      const R = sim.bodies.rTrue[0]!;
      sim.load([body(Kind.Rocky, 1e-15, [0, 0, 0], [0, 0, 0])]);
      const rSum = R + sim.bodies.rTrue[1]!;
      const vEsc = Math.sqrt((2 * sim.g * M_EARTH) / R);
      const v = 100 * vEsc;
      const d = unit();
      // A perpendicular offset of length b.
      let p = unit();
      const dot = p[0] * d[0] + p[1] * d[1] + p[2] * d[2];
      p = [p[0] - dot * d[0], p[1] - dot * d[1], p[2] - dot * d[2]];
      const pn = Math.hypot(...p);
      const b = (aimHit ? rng.range(0, 0.999) : rng.range(1.01, 2)) * rSum;
      const dist = rng.range(3, 3000) * rSum;
      const s = sim.bodies;
      s.x[1] = -d[0] * dist + (b * p[0]) / pn;
      s.y[1] = -d[1] * dist + (b * p[1]) / pn;
      s.z[1] = -d[2] * dist + (b * p[2]) / pn;
      s.vx[1] = v * d[0];
      s.vy[1] = v * d[1];
      s.vz[1] = v * d[2];
      sim.invalidate();
      const tEnd = (2 * dist) / v;
      const count = () => s.n;
      while (sim.t < tEnd && count() === 2) {
        sim.step();
        if (count() === 1 && sim.lastH > (10 * 2 * rSum) / v) longSteps++;
      }
      if (count() === 1) {
        if (aimHit) hits++;
        else falseHits++;
      }
    }
    report('T-06', { hits, falseHits, mergesInStepsOver10xCrossingTime: longSteps });
    expect(hits).toBe(1000);
    expect(falseHits).toBe(0);
    expect(longSteps).toBeGreaterThan(400);
  });
});
