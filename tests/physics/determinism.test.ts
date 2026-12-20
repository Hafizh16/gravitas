/** T-07: bitwise determinism, snapshot/restore, input log replay. */
import { describe, expect, it } from 'vitest';
import { Kind, type BodyInit } from '../../src/physics/bodies';
import { Rng } from '../../src/physics/rng';
import { Simulation, type SimInput } from '../../src/physics/sim';
import { M_EARTH } from '../../src/physics/units';
import { solarSystemJ2000 } from '../../src/scenarios';
import { bitwiseEqual } from './helpers';

/** Solar System plus a seeded swarm of thrown bodies, some of which will collide. */
function busyScene(seed: number): BodyInit[] {
  const rng = new Rng(seed);
  const bodies = solarSystemJ2000();
  for (let k = 0; k < 40; k++) {
    const r = rng.range(0.5, 6);
    const phi = rng.range(0, 2 * Math.PI);
    const v = Math.sqrt((4 * Math.PI * Math.PI) / r) * rng.range(0.6, 1.3);
    bodies.push({
      kind: k % 3 === 0 ? Kind.Ice : Kind.Rocky,
      m: rng.range(0.01, 2) * M_EARTH,
      x: r * Math.cos(phi),
      y: r * Math.sin(phi),
      z: rng.range(-0.05, 0.05),
      vx: -v * Math.sin(phi) + rng.range(-1, 1),
      vy: v * Math.cos(phi) + rng.range(-1, 1),
      vz: rng.range(-0.1, 0.1),
    });
  }
  return bodies;
}

/** Debris arrays packed to their live length (slots past n may hold stale values). */
function packed(sim: Simulation): { f64: Float64Array; u32: Uint32Array; u8: Uint8Array } {
  return sim.debris.pack(new Float64Array(0), new Uint32Array(0), new Uint8Array(0));
}

function sameState(a: Simulation, b: Simulation): boolean {
  const da = packed(a);
  const db = packed(b);
  return (
    a.debris.n === b.debris.n &&
    a.debris.nextId === b.debris.nextId &&
    bitwiseEqual(da.f64, db.f64) &&
    da.u32.every((v, k) => v === db.u32[k]) &&
    da.u8.every((v, k) => v === db.u8[k]) &&
    JSON.stringify(a.ledger) === JSON.stringify(b.ledger) &&
    a.mFloor === b.mFloor &&
    a.t === b.t &&
    a.stepIndex === b.stepIndex &&
    a.bodies.n === b.bodies.n &&
    bitwiseEqual(a.bodies.f64, b.bodies.f64) &&
    a.bodies.u32.every((v, k) => v === b.bodies.u32[k]) &&
    a.bodies.u8.every((v, k) => v === b.bodies.u8[k]) &&
    a.ledger.eAcc === b.ledger.eAcc &&
    a.eventCounter === b.eventCounter
  );
}

describe('T-07 determinism', () => {
  it('3000 steps twice: bitwise identical, collisions and debris included', () => {
    const a = new Simulation();
    const b = new Simulation();
    a.load(busyScene(7));
    b.load(busyScene(7));
    for (let k = 0; k < 3000; k++) a.step();
    for (let k = 0; k < 3000; k++) b.step();
    console.log(
      `[M4] T-07: ${a.eventCounter} collisions in 3000 steps; ${a.bodies.n} bodies, ` +
        `${a.debris.n} debris at the end`,
    );
    expect(a.eventCounter).toBeGreaterThan(10);
    expect(a.debris.n).toBeGreaterThan(100);
    expect(sameState(a, b)).toBe(true);
    expect(JSON.stringify(a.events)).toBe(JSON.stringify(b.events));
  });

  it('advanceTo is independent of how time is requested', () => {
    const a = new Simulation();
    const b = new Simulation();
    a.load(busyScene(3));
    b.load(busyScene(3));
    a.advanceTo(0.5);
    for (let k = 1; k <= 1000; k++) b.advanceTo((0.5 * k) / 1000);
    expect(sameState(a, b)).toBe(true);
  });

  it('snapshot → run → restore → run: bitwise identical', () => {
    const sim = new Simulation();
    sim.load(busyScene(11));
    for (let k = 0; k < 1500; k++) sim.step();
    const snap = sim.snapshot();
    for (let k = 0; k < 1000; k++) sim.step();
    const ref = new Simulation();
    ref.restore(sim.snapshot());
    // Recover into ref by snapshot to get a copy of the end state.
    sim.restore(snap);
    for (let k = 0; k < 1000; k++) sim.step();
    expect(sameState(sim, ref)).toBe(true);
  });

  it('inputs at exact times replay bitwise, live or from a snapshot', () => {
    const throwA: BodyInit = {
      kind: Kind.Rocky,
      m: M_EARTH,
      x: 1.5,
      y: 0,
      z: 0,
      vx: 0,
      vy: 5,
      vz: 0,
    };
    const make = () => {
      const s = new Simulation();
      s.load(busyScene(5));
      return s;
    };
    const live = make();
    for (let k = 0; k < 500; k++) live.step();
    const snap = live.snapshot();
    const inputs: SimInput[] = [
      { type: 'add', t: live.t, body: throwA }, // "now", at a step boundary
      { type: 'add', t: live.t + 0.0123456789, body: { ...throwA, y: 0.2 } }, // mid-step
      { type: 'remove', t: live.t + 0.15, id: 4 },
    ];
    for (const inp of inputs) live.schedule(inp);
    live.advanceTo(snap.t + 0.3);

    // Replay 1: from the snapshot with the same log.
    const replay = new Simulation();
    replay.restore(snap);
    for (const inp of inputs) replay.schedule(inp);
    replay.advanceTo(snap.t + 0.3);
    expect(sameState(live, replay)).toBe(true);

    // Replay 2: from scratch.
    const fresh = make();
    for (let k = 0; k < 500; k++) fresh.step();
    for (const inp of inputs) fresh.schedule(inp);
    fresh.advanceTo(snap.t + 0.3);
    expect(sameState(live, fresh)).toBe(true);

    // The mid-step input landed exactly on its time.
    expect(live.inputs[1]!.t).toBe(snap.t + 0.0123456789);
    expect(live.bodies.indexOf(4)).toBe(-1);
  });
});
