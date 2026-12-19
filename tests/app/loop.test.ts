/** Render-loop tests (ROADMAP M2): accumulator cap, render time, Hermite endpoints. */
import { describe, expect, it } from 'vitest';
import { FixedTickClock, MAX_TICKS, TICK_S, WarpMeter } from '../../src/app/loop';
import { hermite, KeyframeBuffer } from '../../src/app/interp';
import { trueScale } from '../../src/physics/bodies';
import { elementsToState } from '../../src/physics/elements';
import { keyframe, type Keyframe } from '../../src/physics/host';
import { Simulation } from '../../src/physics/sim';
import { G } from '../../src/physics/units';
import { YEAR_S } from '../../src/ui/format';
import { solarSystemJ2000 } from '../../src/scenarios';

describe('fixed-tick clock', () => {
  it('turns real time into 1/120 s ticks and sim time into tick × warp', () => {
    const c = new FixedTickClock();
    c.warp = YEAR_S; // one year per real second
    let ticks = 0;
    for (let k = 0; k < 60; k++) ticks += c.frame(1 / 60);
    expect(ticks).toBe(120);
    expect(c.tTarget).toBeCloseTo(1, 12);
  });

  it('caps a frame at 4 ticks and 100 ms, dropping the excess', () => {
    const c = new FixedTickClock();
    c.warp = 1;
    expect(c.frame(0.5)).toBe(MAX_TICKS);
    expect(c.acc).toBeLessThan(TICK_S);
    expect(c.droppedS).toBeCloseTo(0.5 - MAX_TICKS * TICK_S - c.acc, 12);
    expect(c.frame(-1)).toBe(0);
  });

  it('holds time when paused and renders at most one tick behind the target', () => {
    const c = new FixedTickClock();
    c.warp = YEAR_S;
    c.frame(1 / 60 + 1e-9);
    const t1 = c.tTarget;
    expect(c.renderTime(Infinity)).toBeLessThanOrEqual(t1);
    expect(c.renderTime(Infinity)).toBeGreaterThanOrEqual(t1 - TICK_S);
    expect(c.renderTime(0.001)).toBe(0.001);
    c.paused = true;
    c.frame(1 / 60);
    expect(c.tTarget).toBe(t1);
  });

  it('measures effective warp', () => {
    const m = new WarpMeter(1);
    for (let k = 0; k <= 60; k++) m.sample(k / 60, (k / 60) * 2);
    expect(m.effective() / YEAR_S).toBeCloseTo(2, 9);
  });
});

describe('keyframe interpolation', () => {
  const kepler = (t0: number, t1: number) => {
    const sim = new Simulation({ scale: trueScale(), hMax: 1e3 });
    const st = new Float64Array(6);
    elementsToState(1, 0.3, 0, 0, 0, 0, G, st);
    sim.load([
      { kind: 5, m: 1, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 },
      { kind: 0, m: 1e-12, x: st[0]!, y: st[1]!, z: st[2]!, vx: st[3]!, vy: st[4]!, vz: st[5]! },
    ]);
    sim.advanceTo(t0);
    const a = keyframe(sim);
    sim.advanceTo(t1);
    const b = keyframe(sim);
    return { a, b, sim };
  };

  it('reproduces keyframe positions exactly at both ends', () => {
    const { a, b } = kepler(0.1, 0.2);
    const out = new Float64Array(12);
    hermite(a, b, a.t, out);
    for (let k = 0; k < 12; k += 6)
      for (let c = 0; c < 3; c++) expect(out[k + c]).toBe(a.state[k + c]);
    hermite(a, b, b.t, out);
    for (let k = 0; k < 12; k += 6)
      for (let c = 0; c < 3; c++) expect(out[k + c]).toBe(b.state[k + c]);
  });

  it('follows the orbit far better than a chord between sparse keyframes', () => {
    // Keyframes 0.02 yr apart at pericentre of an e = 0.3 orbit (about 14° of true anomaly);
    // compare the midpoint with the integrator's own state there. The Hermite error is
    // O(Δ⁴ x⁗/384) against the chord's O(Δ² x″/8).
    const { a, b } = kepler(0, 0.02);
    const tm = 0.5 * (a.t + b.t);
    const ref = kepler(0, 0).sim;
    // Integrate the reference to tm exactly by shrinking hMax so a step boundary lands there.
    ref.hMax = (tm - ref.t) / Math.ceil((tm - ref.t) / 1e-4);
    while (ref.t < tm * (1 - 1e-12)) ref.step();
    const out = new Float64Array(12);
    hermite(a, b, ref.t, out);
    const err = Math.hypot(out[6]! - ref.bodies.x[1]!, out[7]! - ref.bodies.y[1]!);
    const chord = Math.hypot(
      0.5 * (a.state[6]! + b.state[6]!) - ref.bodies.x[1]!,
      0.5 * (a.state[7]! + b.state[7]!) - ref.bodies.y[1]!,
    );
    console.log('[M2] Hermite vs chord midpoint error, keyframes 0.02 yr apart (AU):', err, chord);
    expect(err).toBeLessThan(chord / 100);
  });

  it('buffer samples between keyframes and snaps across a topology change', () => {
    const sim = new Simulation({ scale: trueScale() });
    sim.load(solarSystemJ2000());
    const buf = new KeyframeBuffer(8);
    const frames: Keyframe[] = [];
    for (let k = 0; k < 12; k++) {
      sim.step();
      frames.push(keyframe(sim));
      buf.push(frames[k]!);
    }
    expect(buf.frames.length).toBe(8);
    const out = new Float64Array(6 * 9);
    const f = buf.sample(frames[6]!.t, out)!;
    expect(f.n).toBe(9);
    expect(out[18]).toBe(frames[6]!.state[18]);
    // A later keyframe with a new topology: before it, the old body set coasts linearly.
    const changed = { ...frames[11]!, t: frames[11]!.t + 0.01, topo: frames[11]!.topo + 1 };
    buf.push(changed);
    const mid = buf.sample(frames[11]!.t + 0.005, out)!;
    expect(mid.topo).toBe(frames[11]!.topo);
    expect(buf.sample(changed.t, out)!.topo).toBe(changed.topo);
    // Going back in time (a new scene) clears the buffer.
    buf.push({ ...frames[0]!, t: 0 });
    expect(buf.frames.length).toBe(1);
  });
});
