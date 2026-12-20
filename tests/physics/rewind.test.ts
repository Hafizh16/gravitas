/**
 * Rewind and warp (PHYSICS §5–§6, §21): T-17 warp invariance, rewind round trips, branching on
 * an input in the past, and snapshot-ring eviction.
 */
import { describe, expect, it } from 'vitest';
import { Kind, trueScale, type BodyInit } from '../../src/physics/bodies';
import { SimHost, type FromWorker, type Keyframe } from '../../src/physics/host';
import { SnapshotRing } from '../../src/physics/ring';
import { Simulation } from '../../src/physics/sim';
import { G, M_EARTH, YEAR_S } from '../../src/physics/units';
import { solarSystemJ2000 } from '../../src/scenarios';

const TICK_S = 1 / 120;

/** A host on a clock that advances `msPerRead` per read. */
function makeHost(msPerRead = 0): { host: SimHost; out: FromWorker[] } {
  const out: FromWorker[] = [];
  let ms = 0;
  const host = new SimHost(
    (msg) => out.push(msg),
    () => (ms += msPerRead),
  );
  host.handle({ type: 'load', config: { scale: trueScale() }, bodies: solarSystemJ2000() });
  return { host, out };
}

/**
 * Drive the host the way the app does at a given warp: the target rises one tick at a time and
 * an advance is sent whenever it passes the worker. Returns every keyframe by step index.
 */
function runAtWarp(warp: number, steps: number): Map<number, Keyframe> {
  const { host, out } = makeHost();
  const tick = (TICK_S * warp) / YEAR_S;
  const byStep = new Map<number, Keyframe>();
  let target = 0;
  while (host.sim!.stepIndex < steps) {
    target += tick;
    if (target <= host.sim!.t) {
      // Ticks that would not reach the worker send nothing (the bridge skips them).
      target += Math.ceil((host.sim!.t - target) / tick) * tick;
      continue;
    }
    host.handle({ type: 'advance', tTarget: target, budgetMs: 1e9, keyframes: 8 });
    const msg = out[out.length - 1]!;
    if (msg.type !== 'frame') throw new Error('expected a frame');
    for (const f of msg.frames) byStep.set(f.stepIndex, f);
  }
  return byStep;
}

function sameState(a: Keyframe, b: Keyframe): boolean {
  if (a.t !== b.t || a.n !== b.n) return false;
  for (let k = 0; k < a.state.length; k++) if (a.state[k] !== b.state[k]) return false;
  return true;
}

describe('T-17: warp invariance', () => {
  it('×10³ and ×10⁸ give bitwise-identical states at matching step indices', () => {
    const slow = runAtWarp(1e3, 400);
    const fast = runAtWarp(1e8, 400);
    let compared = 0;
    let inRange = 0;
    const slowEnd = Math.max(...slow.keys());
    for (const [k, f] of fast) {
      if (k > slowEnd) continue;
      inRange++;
      const g = slow.get(k);
      if (!g) continue;
      expect(sameState(f, g)).toBe(true);
      compared++;
    }
    // At ×10³ every advance takes one step, so every fast keyframe has a partner.
    expect(compared).toBe(inRange);
    expect(compared).toBeGreaterThan(50);
    console.log(`[M3] T-17: ${compared} keyframes compared at ×10³ vs ×10⁸, all bitwise equal`);
  });
});

describe('rewind', () => {
  it('replays the recorded future bitwise, inputs included', () => {
    // 10 ms per clock read: snapshots enter the history every few advances.
    const { host, out } = makeHost(10);
    const record = new Map<number, Keyframe>();
    const collect = (): void => {
      const m = out[out.length - 1]!;
      if (m.type === 'frame') for (const f of m.frames) record.set(f.stepIndex, f);
    };
    let t = 0;
    for (let k = 0; k < 120; k++) {
      t += 0.01;
      host.handle({ type: 'advance', tTarget: t, budgetMs: 1e9, keyframes: 8 });
      collect();
      if (k === 60) {
        // A throw in the middle of the recording: part of the log the rewind must replay.
        host.handle({ type: 'input', input: { type: 'add', body: thrown(host) } });
      }
    }
    expect(host.history!.length).toBeGreaterThan(5);
    const tEnd = host.sim!.t;

    // Rewind to before the throw, then run to the end again.
    host.handle({ type: 'rewind', t: 0.35 });
    const br = out[out.length - 1]!;
    if (br.type !== 'branch') throw new Error('expected a branch');
    expect(br.rewind).toBe(true);
    expect(br.frames.length).toBe(2);
    expect(br.frames[0]!.t).toBeLessThan(0.35);
    expect(br.frames[1]!.t).toBeGreaterThanOrEqual(0.35);
    for (const f of br.frames) {
      const g = record.get(f.stepIndex);
      if (g) expect(sameState(f, g)).toBe(true);
    }
    let replayed = 0;
    t = 0.35;
    while (host.sim!.t < tEnd) {
      t += 0.013;
      host.handle({ type: 'advance', tTarget: Math.min(t, tEnd), budgetMs: 1e9, keyframes: 8 });
      const m = out[out.length - 1]!;
      if (m.type !== 'frame') throw new Error('expected a frame');
      for (const f of m.frames) {
        const g = record.get(f.stepIndex);
        // At the throw's instant the original keyframe was taken before the input, the replay's
        // after it: same step, different body sets.
        if (!g || g.n !== f.n) continue;
        expect(sameState(f, g)).toBe(true);
        replayed++;
      }
    }
    expect(replayed).toBeGreaterThan(50);
    expect(host.sim!.bodies.n).toBe(10); // the throw was replayed
    console.log(`[M3] rewind: ${replayed} replayed keyframes bitwise equal to the original`);
  });

  it('an input in the past discards the old future', () => {
    const { host, out } = makeHost(1);
    let t = 0;
    for (let k = 0; k < 40; k++) {
      t += 0.01;
      host.handle({ type: 'advance', tTarget: t, budgetMs: 1e9 });
    }
    host.handle({ type: 'input', input: { type: 'add', body: thrown(host) } });
    const n0 = host.sim!.inputs.length;
    for (let k = 0; k < 10; k++) {
      t += 0.01;
      host.handle({ type: 'advance', tTarget: t, budgetMs: 1e9 });
    }
    // Rewind before that throw, then throw something else: the first throw is gone.
    host.handle({ type: 'rewind', t: 0.2 });
    const tIn = host.sim!.t - 0.001;
    host.handle({ type: 'input', t: tIn, input: { type: 'remove', id: 9 } });
    const br = out[out.length - 1]!;
    if (br.type !== 'branch') throw new Error('expected a branch');
    expect(br.rewind).toBe(false);
    expect(br.t).toBe(tIn);
    expect(n0).toBe(1);
    expect(host.sim!.inputs.length).toBe(1);
    expect(host.sim!.inputs[0]!.type).toBe('remove');
    expect(host.history!.latest).toBeLessThan(tIn);
    host.handle({ type: 'advance', tTarget: t, budgetMs: 1e9 });
    expect(host.sim!.bodies.n).toBe(8);
  });
});

describe('snapshot ring', () => {
  it('evicts the oldest, recycles slots and restores what it stored', () => {
    const sim = new Simulation({ scale: trueScale() });
    sim.load(solarSystemJ2000());
    const ring = new SnapshotRing(4);
    const times: number[] = [];
    const xs: number[] = [];
    for (let k = 0; k < 10; k++) {
      sim.advanceTo(sim.t + 0.01);
      expect(ring.push(sim, k)).toBe(true);
      times.push(sim.t);
      xs.push(sim.bodies.x[3]!);
    }
    expect(ring.length).toBe(4);
    expect(ring.earliest).toBe(times[6]);
    expect(ring.latest).toBe(times[9]);
    expect(ring.atOrBefore(times[5]!)).toBeNull();
    expect(ring.atOrBefore(times[7]! + 1e-9)!.t).toBe(times[7]);
    // A recycled slot holds the newer state, bitwise.
    const probe = new Simulation({ scale: trueScale() });
    probe.restore(ring.atOrBefore(times[8]!)!);
    expect(probe.bodies.x[3]).toBe(xs[8]);
    // Pushing an older or equal time is refused; dropFrom cuts the future.
    expect(ring.push(sim, 99)).toBe(false);
    ring.dropFrom(times[8]!);
    expect(ring.latest).toBe(times[7]);
    // Spacing in wall-clock time.
    const spaced = new SnapshotRing(8, 250);
    sim.advanceTo(sim.t + 0.01);
    expect(spaced.push(sim, 0)).toBe(true);
    sim.advanceTo(sim.t + 0.01);
    expect(spaced.push(sim, 100)).toBe(false);
    expect(spaced.push(sim, 300)).toBe(true);
    const cap = SnapshotRing.capacityFor(64 * 1024 * 1024, sim);
    console.log(`[M3] rewind ring: ${cap} snapshots of 300 bodies fit in 64 MB`);
    expect(cap).toBeGreaterThan(900);
  });

  it('evicts by bytes once debris make snapshots large, and restores debris bitwise', () => {
    const sim = new Simulation({ scale: trueScale(), debrisCapacity: 4096 });
    sim.load([
      { kind: Kind.Star, m: 1, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 },
      { kind: Kind.Rocky, m: 3e-6, x: 1, y: 0, z: 0, vx: 0, vy: 6.28, vz: 0 },
    ]);
    // A thin ring at 2 AU, well clear of the planet: every particle survives the run.
    const d = sim.debris;
    for (let k = 0; k < 4000; k++) {
      const i = d.push();
      d.x[i] = -2 - k * 1e-6;
      d.vy[i] = -Math.sqrt(G / 2) - k * 1e-7;
      d.m[i] = 1e-15;
    }
    sim.debrisChanged();
    const one = sim.snapshotBytesNow();
    const ring = new SnapshotRing(1000, 0, 3.5 * one);
    const seen: number[][] = [];
    for (let k = 0; k < 6; k++) {
      sim.advanceTo(sim.t + 0.01);
      expect(ring.push(sim, k)).toBe(true);
      seen.push([d.n, d.x[4]!, d.vy[4]!, d.x[3999]!]);
    }
    expect(ring.length).toBe(3);
    expect(ring.bytes).toBeLessThanOrEqual(3.5 * one);
    const snap = ring.at(1);
    const probe = new Simulation({ scale: trueScale(), debrisCapacity: 4096 });
    probe.restore(snap);
    const [n, x4, vy4, x3999] = seen[4]!;
    expect(probe.debris.n).toBe(n);
    expect(probe.debris.x[4]).toBe(x4);
    expect(probe.debris.vy[4]).toBe(vy4);
    expect(probe.debris.x[3999]).toBe(x3999);
    expect(probe.debris.nextId).toBe(4001);
  });
});

function thrown(host: SimHost): BodyInit {
  const s = host.sim!.bodies;
  const sun = s.indexOf(1);
  const r = 1.2;
  const v = Math.sqrt((G * s.m[sun]!) / r);
  return {
    kind: Kind.Rocky,
    m: M_EARTH,
    x: s.x[sun]! + r,
    y: s.y[sun]!,
    z: s.z[sun]!,
    vx: s.vx[sun]!,
    vy: s.vy[sun]! + v,
    vz: s.vz[sun]!,
  };
}

describe('rewind cost', () => {
  it('replays a 30 s rewind of the Solar System to the exact target in under 250 ms', () => {
    // Driven like the app at the scene's warp, on a wall clock that moves one tick per tick.
    const out: FromWorker[] = [];
    let ms = 0;
    const host = new SimHost(
      (msg) => out.push(msg),
      () => ms,
    );
    host.handle({ type: 'load', config: { scale: trueScale() }, bodies: solarSystemJ2000() });
    const warp = 1e7;
    const tick = (TICK_S * warp) / YEAR_S;
    let target = 0;
    for (let k = 0; k < 120 * 35; k++) {
      ms += 1000 / 120;
      target += tick;
      if (target > host.sim!.t) {
        host.handle({ type: 'advance', tTarget: target + 3 * tick, budgetMs: 1e9, keyframes: 2 });
      }
    }
    const tNow = host.sim!.t;
    const tBack = tNow - (30 * warp) / YEAR_S;
    const steps0 = host.sim!.stepsTotal;
    const t0 = performance.now();
    host.handle({ type: 'rewind', t: tBack });
    const dt = performance.now() - t0;
    const msg = out[out.length - 1]!;
    expect(msg.type).toBe('branch');
    if (msg.type !== 'branch') return;
    const last = msg.frames[msg.frames.length - 1]!;
    expect(last.t).toBeGreaterThanOrEqual(tBack);
    console.log(
      `[M3] rewind cost: 30 s at ×10⁷ (${(tNow - tBack).toFixed(3)} yr back), ` +
        `${host.sim!.stepsTotal - steps0} steps replayed from the snapshot at ` +
        `${(tBack - msg.t).toExponential(2)} yr before the target, ${dt.toFixed(2)} ms ` +
        `(history: ${host.history!.length} snapshots)`,
    );
    expect(dt).toBeLessThan(250);
  });
});
