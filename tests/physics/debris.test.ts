/**
 * T-14 and T-15 (debris): ring particles stay with their planet under sub-cycling and Hermite
 * interpolation of the massive bodies (PHYSICS §4.4), and Barnes–Hut debris forces agree with
 * direct summation (§3.2).
 */
import { describe, expect, it } from 'vitest';
import { Kind, trueScale } from '../../src/physics/bodies';
import { BarnesHut } from '../../src/physics/bhtree';
import { DebrisIntegrator, IO_G, IO_X, IO_Y, IO_Z } from '../../src/physics/debrisdyn';
import { Rng } from '../../src/physics/rng';
import { Simulation } from '../../src/physics/sim';
import { G, M_EARTH } from '../../src/physics/units';

const report = (label: string, v: unknown) => console.log(`[M4] ${label}:`, v);

/** Planetocentric semi-major axis of debris particle i about body b. */
function aAbout(sim: Simulation, i: number, b: number): number {
  const s = sim.bodies;
  const d = sim.debris;
  const rx = d.x[i]! - s.x[b]!;
  const ry = d.y[i]! - s.y[b]!;
  const rz = d.z[i]! - s.z[b]!;
  const vx = d.vx[i]! - s.vx[b]!;
  const vy = d.vy[i]! - s.vy[b]!;
  const vz = d.vz[i]! - s.vz[b]!;
  const r = Math.sqrt(rx * rx + ry * ry + rz * rz);
  const v2 = vx * vx + vy * vy + vz * vz;
  return 1 / (2 / r - v2 / (G * s.m[b]!));
}

describe('T-14 ring particle at 2 R_p', () => {
  it('stays on its orbit about an Earth circling the Sun for 100 orbits: |Δa|/a < 1e-4', () => {
    // True scale: at 2 R_p a particle would sit inside the drawn planet in Readable scale.
    const sim = new Simulation({ scale: trueScale(), debrisCapacity: 16 });
    const vE = Math.sqrt(G * (1 + M_EARTH));
    sim.load([
      { kind: Kind.Star, m: 1, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 },
      { kind: Kind.Rocky, m: M_EARTH, x: 1, y: 0, z: 0, vx: 0, vy: vE, vz: 0 },
    ]);
    const s = sim.bodies;
    const rP = s.rTrue[1]!;
    // Four particles at 2 R_p: prograde in the orbital plane at two phases, retrograde (the
    // third) and polar, so the test covers the tidal geometries a ring meets.
    const r = 2 * rP;
    const vc = Math.sqrt((G * M_EARTH) / r);
    const d = sim.debris;
    const layouts: [number, number, number, number, number, number][] = [
      [r, 0, 0, 0, vc, 0],
      [0, r, 0, -vc, 0, 0],
      [-r, 0, 0, 0, vc, 0],
      [0, 0, r, 0, vc, 0],
    ];
    for (const [x, y, z, vx, vy, vz] of layouts) {
      const i = d.push();
      d.x[i] = s.x[1]! + x;
      d.y[i] = s.y[1]! + y;
      d.z[i] = s.z[1]! + z;
      d.vx[i] = s.vx[1]! + vx;
      d.vy[i] = s.vy[1]! + vy;
      d.vz[i] = s.vz[1]! + vz;
      d.m[i] = 1e-20;
    }
    sim.debrisChanged();
    const a0 = layouts.map((_, i) => aAbout(sim, i, 1));
    const period = 2 * Math.PI * Math.sqrt((r * r * r) / (G * M_EARTH));
    const worst = layouts.map(() => 0);
    const samples = 400;
    for (let k = 1; k <= samples; k++) {
      sim.advanceTo((k / samples) * 100 * period);
      for (let i = 0; i < layouts.length; i++) {
        const drift = Math.abs(aAbout(sim, i, 1) / a0[i]! - 1);
        if (drift > worst[i]!) worst[i] = drift;
      }
    }
    expect(d.n).toBe(layouts.length);
    const final = layouts.map((_, i) => Math.abs(aAbout(sim, i, 1) / a0[i]! - 1));
    report('T-14 ring particles at 2 R_p, 100 orbits', {
      period_h: Number((period * 365.25 * 24).toFixed(2)),
      steps: sim.stepsTotal,
      maxLevel: sim.dyn.maxLevel,
      finalDrift: final.map((x) => Number(x.toExponential(2))),
      worstDrift: worst.map((x) => Number(x.toExponential(2))),
    });
    for (const x of final) expect(x).toBeLessThan(1e-4);
    for (const x of worst) expect(x).toBeLessThan(1e-4);
  }, 120_000);
});

describe('T-15 Barnes–Hut against direct summation', () => {
  it('debris forces: median relative error < 1e-3, 99th percentile < 1e-2', () => {
    const rng = new Rng(15);
    const N = 300;
    const dyn = new DebrisIntegrator(N, 1);
    // A star, then planets with moons: the clustered field the tree must get right.
    let n = 0;
    const put = (x: number, y: number, z: number, m: number, r: number) => {
      dyn.px[n] = x;
      dyn.py[n] = y;
      dyn.pz[n] = z;
      dyn.pm[n] = m;
      dyn.pe2[n] = (1e-3 * r) ** 2;
      dyn.prc[n] = r;
      n++;
    };
    put(0, 0, 0, 1, 0.00465);
    while (n < N) {
      const a = 0.3 * Math.pow(100, rng.next());
      const phi = rng.range(0, 2 * Math.PI);
      const z = a * rng.range(-0.05, 0.05);
      const m = rng.range(0.01, 300) * M_EARTH;
      const px = a * Math.cos(phi);
      const py = a * Math.sin(phi);
      put(px, py, z, m, 4.26e-5 * Math.cbrt(m / M_EARTH));
      for (let k = 0; k < 3 && n < N; k++) {
        const am = rng.range(0.002, 0.02) * a;
        const pm = rng.range(-Math.PI, Math.PI);
        put(px + am * Math.cos(pm), py + am * Math.sin(pm), z, 1e-3 * m, 1e-5);
      }
    }
    const tree = new BarnesHut(N, 0.6);
    tree.build(dyn, N);
    const errs: number[] = [];
    // Test points: a debris field around the bodies (near each planet and spread through the
    // system), as collisions and rings produce it.
    for (let k = 0; k < 20_000; k++) {
      const j = Math.min(N - 1, Math.floor(rng.next() * N));
      const near = rng.next() < 0.5;
      // Near a body: within 1% of its distance from the star (0.01 AU around the star itself).
      const spread = near ? 0.01 * Math.max(1, Math.sqrt(dyn.px[j]! ** 2 + dyn.py[j]! ** 2)) : 3;
      const x = (near ? dyn.px[j]! : 0) + rng.range(-1, 1) * spread;
      const y = (near ? dyn.py[j]! : 0) + rng.range(-1, 1) * spread;
      const z = (near ? dyn.pz[j]! : 0) + rng.range(-0.1, 0.1) * spread;
      dyn.hint = -1;
      dyn.tree = null;
      dyn.io[IO_X] = x;
      dyn.io[IO_Y] = y;
      dyn.io[IO_Z] = z;
      dyn.io[IO_G] = G;
      dyn.force(N);
      const ax = dyn.f[0]!;
      const ay = dyn.f[1]!;
      const az = dyn.f[2]!;
      // The host (largest pull) is always opened in production; here the test is harder:
      // no hint.
      dyn.tree = tree;
      dyn.nBH = 0;
      dyn.force(N);
      const ex = dyn.f[0]! - ax;
      const ey = dyn.f[1]! - ay;
      const ez = dyn.f[2]! - az;
      errs.push(Math.sqrt((ex * ex + ey * ey + ez * ez) / (ax * ax + ay * ay + az * az)));
      dyn.nBH = Number.POSITIVE_INFINITY;
    }
    errs.sort((a, b) => a - b);
    const median = errs[errs.length >> 1]!;
    const p99 = errs[Math.floor(0.99 * errs.length)]!;
    report('T-15 Barnes–Hut (θ = 0.6, N = 300, 2·10⁴ points)', {
      median: Number(median.toExponential(2)),
      p99: Number(p99.toExponential(2)),
      max: Number(errs[errs.length - 1]!.toExponential(2)),
    });
    expect(median).toBeLessThan(1e-3);
    expect(p99).toBeLessThan(1e-2);
  });
});
