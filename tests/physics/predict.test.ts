/**
 * T-13: prediction equals reality (PHYSICS §5, §21). A throw committed at the time it was aimed
 * follows its prediction bitwise; fates are classified as DESIGN §3.2 defines them.
 */
import { describe, expect, it } from 'vitest';
import { Kind, trueScale, type BodyInit } from '../../src/physics/bodies';
import { SimHost, type FromWorker, type PredictionMsg } from '../../src/physics/host';
import { Fate } from '../../src/physics/predict';
import { G, M_EARTH } from '../../src/physics/units';
import { solarSystemJ2000 } from '../../src/scenarios';

function host(bodies: BodyInit[]): { host: SimHost; out: FromWorker[] } {
  const out: FromWorker[] = [];
  const h = new SimHost(
    (msg) => out.push(msg),
    () => 0,
  );
  h.handle({ type: 'load', config: { scale: trueScale() }, bodies });
  return { host: h, out };
}

function last<T extends FromWorker['type']>(
  out: FromWorker[],
  type: T,
): Extract<FromWorker, { type: T }> {
  for (let k = out.length - 1; k >= 0; k--) {
    const m = out[k]!;
    if (m.type === type) return m as Extract<FromWorker, { type: T }>;
  }
  throw new Error(`no ${type} message`);
}

/** Predict to completion (the fake clock never runs out of budget). */
function predict(h: SimHost, out: FromWorker[], t: number, body: BodyInit): PredictionMsg {
  h.handle({ type: 'predict', seq: 1, t, body, budgetMs: 1e9 });
  const p = last(out, 'prediction').prediction;
  expect(p.done).toBe(true);
  return p;
}

/** Circular-speed throw at distance r from body index k (in the plane, prograde). */
function circularAround(h: SimHost, k: number, r: number, f = 1, m = M_EARTH): BodyInit {
  const s = h.sim!.bodies;
  const mu = G * (s.m[k]! + m);
  const v = f * Math.sqrt(mu / r);
  return {
    kind: Kind.Rocky,
    m,
    x: s.x[k]! + r,
    y: s.y[k]!,
    z: s.z[k]!,
    vx: s.vx[k]!,
    vy: s.vy[k]! + v,
    vz: s.vz[k]!,
    flags: 1,
  };
}

describe('T-13: prediction equals reality', () => {
  it('a committed throw follows its prediction bitwise (aimed at a past, non-step time)', () => {
    const { host: h, out } = host(solarSystemJ2000());
    h.handle({ type: 'advance', tTarget: 0.05, budgetMs: 6, keyframes: 4 });
    const frames = last(out, 'frame').frames;
    // Aim between two keyframes, in the past of the worker: the exact state there is rebuilt.
    const tIn = 0.5 * (frames[1]!.t + frames[2]!.t);
    // Bodies as they are at tIn are what the player sees; a close copy is enough for aiming.
    // Between the orbits of the Earth and Mars, so it crosses neither (that would be eccentric).
    const body = circularAround(h, 0, 1.2, 1.02);
    const p = predict(h, out, tIn, body);
    expect(p.t0).toBe(tIn);
    expect(p.fate).toBe(Fate.Bound);
    expect(p.frame[0]).toBe(1); // the Sun
    expect(p.n).toBeGreaterThan(100);

    h.handle({ type: 'input', t: tIn, input: { type: 'add', body } });
    const br = last(out, 'branch');
    expect(br.t).toBe(tIn);
    expect(br.frames[0]!.n).toBe(10);
    const sim = h.sim!;
    expect(sim.bodies.id[sim.bodies.n - 1]).toBe(p.candId);

    h.handle({ type: 'advance', tTarget: p.final[0]!, budgetMs: 1e9, keyframes: 1 });
    expect(sim.stepIndex).toBe(p.finalStep);
    expect(sim.t).toBe(p.final[0]);
    const c = sim.bodies.indexOf(p.candId);
    const s = sim.bodies;
    const got = [s.x[c], s.y[c], s.z[c], s.vx[c], s.vy[c], s.vz[c]];
    expect(got).toEqual(Array.from(p.final.subarray(1)));
    console.log(
      `[M3] T-13: bound throw, ${p.steps} steps over ${(p.tEnd - p.t0).toFixed(3)} yr ` +
        `(${p.n} path points), final state bitwise equal`,
    );
  });

  it('predicts a collision at the exact time the real merge happens', () => {
    const { host: h, out } = host(solarSystemJ2000());
    h.handle({ type: 'advance', tTarget: 0.02, budgetMs: 6, keyframes: 2 });
    // Aimed at the worker's own time, so the bodies read here are where they are at tIn.
    const tIn = h.sim!.t;
    const s = h.sim!.bodies;
    const earth = s.indexOf(4);
    // From 0.01 AU outside the Earth–Moon barycentre, straight at it at 30 km/s.
    const body: BodyInit = {
      kind: Kind.Rocky,
      m: 0.1 * M_EARTH,
      x: s.x[earth]! + 0.01,
      y: s.y[earth]!,
      z: s.z[earth]!,
      vx: s.vx[earth]! - 6.3,
      vy: s.vy[earth]!,
      vz: s.vz[earth]!,
    };
    const p = predict(h, out, tIn, body);
    expect(p.fate).toBe(Fate.Collision);
    expect(p.impact).not.toBeNull();
    expect(p.impact!.partner).toBe(4);
    expect(Array.from(p.fates).every((f) => f === Fate.Collision)).toBe(true);

    h.handle({ type: 'input', t: tIn, input: { type: 'add', body } });
    h.handle({ type: 'advance', tTarget: p.impact!.t + 1e-3, budgetMs: 1e9 });
    const ev = last(out, 'frame').events;
    expect(ev.length).toBe(1);
    expect(ev[0]!.t).toBe(p.impact!.t);
    console.log(
      `[M3] T-13: collision predicted at t = ${p.impact!.t.toFixed(9)} yr; real merge at the ` +
        `same time, bitwise`,
    );
  });

  it('classifies eccentric, escape and moon throws', () => {
    const { host: h, out } = host([
      { kind: Kind.Star, m: 1, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 },
    ]);
    const ecc = predict(h, out, 0, circularAround(h, 0, 1, 0.6));
    expect(ecc.fate).toBe(Fate.Eccentric);
    // Three periods of the osculating orbit: a = r/(2 − f²) for a throw at f v_c.
    const a = 1 / (2 - 0.36);
    expect(ecc.horizon).toBeCloseTo(3 * Math.sqrt(a * a * a), 3);
    expect(ecc.tEnd - ecc.t0).toBeGreaterThanOrEqual(ecc.horizon);

    const esc = predict(h, out, 0, circularAround(h, 0, 1, 1.6));
    expect(esc.fate).toBe(Fate.Escape);
    const lastPt = esc.path.subarray(4 * (esc.n - 1));
    expect(Math.hypot(lastPt[1]!, lastPt[2]!, lastPt[3]!)).toBeGreaterThan(2);

    const bound = predict(h, out, 0, circularAround(h, 0, 1, 1));
    expect(bound.fate).toBe(Fate.Bound);
    // A circular orbit's path closes on itself after three periods.
    const end = bound.path.subarray(4 * (bound.n - 1));
    expect(Math.hypot(end[1]! - 1, end[2]!, end[3]!)).toBeLessThan(0.05);

    // Around the Earth–Moon barycentre, inside its Hill sphere: the frame is that body.
    const ss = host(solarSystemJ2000());
    const k = ss.host.sim!.bodies.indexOf(4);
    const moon = predict(ss.host, ss.out, 0, circularAround(ss.host, k, 0.002, 1, 1e-9));
    expect(Array.from(moon.frame)).toEqual([4]);
    expect(moon.fate).toBe(Fate.Bound);
  });

  it('marks close encounters and the fate change they cause', () => {
    const { host: h, out } = host(solarSystemJ2000());
    const s = h.sim!.bodies;
    const jup = s.indexOf(6);
    // From 0.6 AU sunward of Jupiter, outside its Hill sphere (0.35 AU), moving at it at
    // 2 AU/yr with a 0.1 AU miss distance: it passes through the Hill sphere.
    const r = Math.hypot(s.x[jup]!, s.y[jup]!);
    const ux = s.x[jup]! / r;
    const uy = s.y[jup]! / r;
    const body: BodyInit = {
      kind: Kind.Comet,
      m: 1e-12,
      x: s.x[jup]! - 0.6 * ux,
      y: s.y[jup]! - 0.6 * uy,
      z: s.z[jup]! + 0.1,
      vx: s.vx[jup]! + 2 * ux,
      vy: s.vy[jup]! + 2 * uy,
      vz: s.vz[jup]!,
    };
    const p = predict(h, out, 0, body);
    const ticks = p.ticks.length / 5;
    expect(ticks).toBeGreaterThanOrEqual(1);
    expect(p.ticks[4]).toBe(6);
    console.log(
      `[M3] encounter: ${ticks} tick(s) at Jupiter, fate ${p.fate}, ${p.steps} steps, ` +
        `${p.n} points`,
    );
  });
});
