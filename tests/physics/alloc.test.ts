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
});
