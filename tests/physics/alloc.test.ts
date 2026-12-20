/**
 * The hot loop allocates nothing (ROADMAP M1 acceptance): 10⁵ steps of a 40-body scene must
 * leave the young generation untouched apart from a small constant, with no garbage collection.
 * (A regression here once came from numeric class fields declared without initialisers: V8 then
 * tracks them as tagged and boxes every double that meets them.)
 */
import { PerformanceObserver } from 'node:perf_hooks';
import v8 from 'node:v8';
import { describe, expect, it } from 'vitest';
import { Kind, trueScale, type BodyInit } from '../../src/physics/bodies';
import { Rng } from '../../src/physics/rng';
import { Simulation } from '../../src/physics/sim';
import { M_EARTH } from '../../src/physics/units';
import { solarSystemJ2000 } from '../../src/scenarios';

function scene(): BodyInit[] {
  const rng = new Rng(1);
  const bodies = solarSystemJ2000();
  for (let k = 0; k < 31; k++) {
    const r = 2 + k * 0.3;
    const v = Math.sqrt((4 * Math.PI * Math.PI) / r);
    bodies.push({
      kind: Kind.Rocky,
      m: 0.01 * M_EARTH,
      x: r,
      y: 0,
      z: rng.range(-0.01, 0.01),
      vx: 0,
      vy: v,
      vz: 0,
    });
  }
  return bodies;
}

const newSpaceUsed = () =>
  v8.getHeapSpaceStatistics().find((sp) => sp.space_name === 'new_space')!.space_used_size;

describe('allocation', () => {
  it('10⁵ steps allocate (almost) nothing', async () => {
    const sim = new Simulation({ scale: trueScale() });
    sim.load(scene());
    for (let k = 0; k < 5000; k++) sim.step(); // warm up the JIT
    let gcs = 0;
    const obs = new PerformanceObserver((list) => {
      gcs += list.getEntries().length;
    });
    obs.observe({ entryTypes: ['gc'] });
    let best = Infinity;
    // A GC during the window invalidates the measurement; retry a few times.
    for (let attempt = 0; attempt < 5; attempt++) {
      await new Promise((r) => setTimeout(r, 20));
      gcs = 0;
      const before = newSpaceUsed();
      for (let k = 0; k < 100_000; k++) sim.step();
      const delta = newSpaceUsed() - before;
      await new Promise((r) => setTimeout(r, 20));
      if (gcs === 0) {
        best = Math.min(best, delta);
        break;
      }
    }
    obs.disconnect();
    console.log(
      '[M1] allocation over 1e5 steps (bytes, new space):',
      best,
      'events:',
      sim.events.length,
    );
    // Events (rare) allocate their record; that is outside the per-step budget measured here.
    expect(best).toBeLessThan(64 * 1024); // < 0.7 byte per step
  });

  // Debris: sub-cycling, Hermite paths, the host-frame correction and swept-test culling, by
  // direct summation and through the tree.
  for (const nBH of [Number.POSITIVE_INFINITY, 0]) {
    it(`debris steps allocate (almost) nothing (${nBH === 0 ? 'Barnes–Hut' : 'direct'})`, async () => {
      const sim = new Simulation({ scale: trueScale(), debrisCapacity: 512, nBH });
      sim.load(scene());
      const s = sim.bodies;
      const earth = 3; // Sun, Mercury, Venus, Earth…
      const d = sim.debris;
      const rng = new Rng(2);
      for (let k = 0; k < 500; k++) {
        const i = d.push();
        if (k < 300) {
          const r = s.rTrue[earth]! * rng.range(30, 60);
          const phi = rng.range(0, 2 * Math.PI);
          const v = Math.sqrt((4 * Math.PI * Math.PI * s.m[earth]!) / r);
          d.x[i] = s.x[earth]! + r * Math.cos(phi);
          d.y[i] = s.y[earth]! + r * Math.sin(phi);
          d.z[i] = s.z[earth]!;
          d.vx[i] = s.vx[earth]! - v * Math.sin(phi);
          d.vy[i] = s.vy[earth]! + v * Math.cos(phi);
          d.vz[i] = s.vz[earth]!;
        } else {
          const r = rng.range(2, 4);
          const v = Math.sqrt((4 * Math.PI * Math.PI) / r);
          d.x[i] = -r;
          d.vy[i] = -v;
        }
        d.m[i] = 1e-18;
      }
      sim.debrisChanged();
      // Long enough for every debris path to reach optimised code (a short warm-up measures
      // the JIT's own tiering allocations).
      for (let k = 0; k < 2500; k++) sim.step();
      let gcs = 0;
      const obs = new PerformanceObserver((list) => {
        gcs += list.getEntries().length;
      });
      obs.observe({ entryTypes: ['gc'] });
      // Steady state: the best of several windows. The JIT keeps tiering for a while after
      // warm-up (the first window can show tens of kB that never recur).
      let best = Infinity;
      for (let attempt = 0; attempt < 6; attempt++) {
        await new Promise((r) => setTimeout(r, 20));
        gcs = 0;
        const before = newSpaceUsed();
        for (let k = 0; k < 500; k++) sim.step();
        const delta = newSpaceUsed() - before;
        await new Promise((r) => setTimeout(r, 20));
        if (gcs === 0) best = Math.min(best, delta);
        if (best < 8 * 1024) break;
      }
      obs.disconnect();
      console.log(
        `[M4] allocation over 500 debris steps (${nBH === 0 ? 'tree' : 'direct'}, bytes):`,
        best,
        'sub-steps:',
        sim.dyn.subSteps,
        'debris left:',
        d.n,
      );
      expect(d.n).toBeGreaterThan(400);
      expect(best).toBeLessThan(16 * 1024);
    }, 120_000);
  }
});
