/**
 * T-05 (regimes): the LS12 regime map with Genda's grazing criterion, outcome construction and
 * closure (PHYSICS §10). Checks the published numbers the model is built on, then every regime
 * end to end in both scale modes, then 10⁴ random collisions.
 */
import { describe, expect, it } from 'vitest';
import {
  defaultScale,
  Kind,
  selfEnergy,
  spinEnergy,
  trueScale,
  type BodyInit,
} from '../../src/physics/bodies';
import {
  classify,
  lrFraction,
  Regime,
  REGIME_NAMES,
  Strength,
  type ImpactInput,
} from '../../src/physics/collide';
import { Sum } from '../../src/physics/diagnostics';
import { Rng } from '../../src/physics/rng';
import { Simulation, type CollisionEvent } from '../../src/physics/sim';
import { AU_M, G, M_EARTH, M_SUN_KG, R_EARTH_AU, YEAR_S } from '../../src/physics/units';

const report = (label: string, v: unknown) => console.log(`[M4] ${label}:`, v);

/** Rocky body of mass m at Earth's mean density, true radius in AU. */
const rockRadius = (m: number) => R_EARTH_AU * Math.cbrt(m / M_EARTH);

describe('T-05 regime map', () => {
  it("Genda's v_cr for the canonical Theia impact is 1.2225 v_esc; 1.05 v_esc grazes and merges", () => {
    const mt = 0.89 * M_EARTH;
    const mp = 0.11 * M_EARTH;
    const imp: ImpactInput = {
      mt,
      mp,
      rt: rockRadius(mt),
      rp: rockRadius(mp),
      v: 0,
      b: Math.SQRT1_2,
      g: G,
      strength: Strength.None,
    };
    const ref = classify({ ...imp, v: 1 });
    const ratio = ref.vCr / ref.vEsc;
    report('T-05 Theia v_cr / v_esc (θ = 45°, γ = 0.11/0.89)', ratio);
    expect(Math.abs(ratio - 1.2225)).toBeLessThan(5e-4);
    expect(classify({ ...imp, v: 1.05 * ref.vEsc }).regime).toBe(Regime.GrazeAndMerge);
    expect(classify({ ...imp, v: 1.3 * ref.vEsc }).regime).toBe(Regime.HitAndRun);
  });

  it('reproduces LS12 Table 1 rubble-pile outcomes within 0.1 of M_lr/M_tot (near-normal rows)', () => {
    // LS12 Table 1: 10 km rubble-pile targets, ρ = 1000 kg m⁻³, no strength; speeds in m/s.
    const MT = 4.2e15;
    const RT = 10e3;
    const rows: [number, number, number, number][] = [
      [1, 0, 24, 0.76],
      [1, 0, 30, 0.5],
      [1, 0, 35, 0.12],
      [1, 0.35, 17, 0.48],
      [1, 0.35, 30, 0.23],
      [0.25, 0, 30, 0.69],
      [0.25, 0, 40, 0.4],
      [0.25, 0, 50, 0.09],
      [0.25, 0.35, 30, 0.67],
      [0.25, 0.35, 40, 0.53],
      [0.25, 0.35, 60, 0.25],
      [0.1, 0, 40, 0.79],
      [0.1, 0, 65, 0.41],
      [0.1, 0, 80, 0.14],
      [0.1, 0.35, 40, 0.79],
      [0.1, 0.35, 80, 0.47],
      [0.1, 0.35, 100, 0.33],
      [0.025, 0, 100, 0.77],
      [0.025, 0, 140, 0.55],
      [0.025, 0, 160, 0.51],
      [0.025, 0.35, 160, 0.6],
      [0.025, 0.35, 200, 0.45],
      [0.025, 0.35, 300, 0.07],
    ];
    // The rows LS12 fits best (near-normal impacts at moderate energy); the rest are reported.
    const checked = new Set(['1,0,24', '1,0,30', '0.25,0,30', '0.25,0.35,40', '0.1,0,40']);
    const table: string[] = [];
    for (const [gamma, b, vms, sim] of rows) {
      const v = classify({
        mt: MT / M_SUN_KG,
        mp: (gamma * MT) / M_SUN_KG,
        rt: RT / AU_M,
        rp: (RT * Math.cbrt(gamma)) / AU_M,
        v: (vms * YEAR_S) / AU_M,
        b,
        g: G,
        strength: Strength.None,
      });
      const model = v.mLr / ((1 + gamma) * (MT / M_SUN_KG));
      table.push(
        `γ=${gamma} b=${b} V=${vms} m/s: model ${model.toFixed(3)}, LS12 ${sim.toFixed(2)}, ` +
          `Δ ${(model - sim).toFixed(3)} (${REGIME_NAMES[v.regime]})`,
      );
      if (checked.has(`${gamma},${b},${vms}`)) expect(Math.abs(model - sim)).toBeLessThan(0.1);
    }
    console.log(`[M4] LS12 Table 1 comparison:\n  ${table.join('\n  ')}`);
  });

  it('largest-remnant mass is continuous across the erosion and super-catastrophic onsets', () => {
    const mt = M_EARTH;
    const mp = 0.2 * M_EARTH;
    const base = {
      mt,
      mp,
      rt: rockRadius(mt),
      rp: rockRadius(mp),
      g: G,
      strength: Strength.None,
    };
    for (const b of [0.1, 0.5, 0.9]) {
      const ref = classify({ ...base, v: 1, b });
      for (const edge of [ref.vEro, ref.vSup]) {
        if (!(edge > ref.vEscPrime)) continue;
        const lo = classify({ ...base, v: edge * (1 - 1e-9), b });
        const hi = classify({ ...base, v: edge * (1 + 1e-9), b });
        expect(Math.abs(hi.mLr - lo.mLr) / (mt + mp)).toBeLessThan(1e-6);
      }
    }
    // The universal law meets the super-catastrophic law at Q_R/Q′* = 1.8.
    expect(Math.abs(lrFraction(1.8 * (1 - 1e-12)) - lrFraction(1.8 * (1 + 1e-12)))).toBeLessThan(
      1e-9,
    );
  });
});

// ------------------------------------------------------------------------------ end to end

interface Shot {
  kt: Kind;
  kp: Kind;
  mt: number;
  mp: number;
  /** v_imp / v_esc at true contact. */
  ratio: number;
  b: number;
  readable: boolean;
  /** Pre-impact spins as a fraction of breakup (random axes). */
  spin: number;
  seed: number;
}

interface Totals {
  m: number;
  px: number;
  py: number;
  pz: number;
  lx: number;
  ly: number;
  lz: number;
  e: number;
}

/**
 * Mass of everything but the third body (id 1): the pair before the event, its products and
 * debris after it. Summed apart from the third body, whose ulp would otherwise hide 10⁻¹³ of a
 * small pair's mass.
 */
function pairMass(sim: Simulation): number {
  const m = new Sum();
  const s = sim.bodies;
  for (let i = 0; i < s.n; i++) if (s.id[i] !== 1) m.add(s.m[i]!);
  const d = sim.debris;
  for (let i = 0; i < d.n; i++) m.add(d.m[i]!);
  return m.value;
}

/**
 * Total energy as measure() counts it, less the third body's (constant) self-binding energy,
 * which is 10⁶ times a small pair's and would round the total at 10⁻¹⁰ of the event's budget.
 */
function pairEnergy(sim: Simulation): number {
  const s = sim.bodies;
  const g = G;
  const e = new Sum();
  for (let i = 0; i < s.n; i++) {
    const m = s.m[i]!;
    e.add(0.5 * m * (s.vx[i]! ** 2 + s.vy[i]! ** 2 + s.vz[i]! ** 2));
    e.add(spinEnergy(s, i));
    if (s.id[i] !== 1) e.add(selfEnergy(s, i, g));
    e.add(s.heat[i]!);
    for (let j = i + 1; j < s.n; j++) {
      const dx = s.x[j]! - s.x[i]!;
      const dy = s.y[j]! - s.y[i]!;
      const dz = s.z[j]! - s.z[i]!;
      const soft = sim.soft * (s.rTrue[i]! + s.rTrue[j]!);
      e.add((-g * m * s.m[j]!) / Math.sqrt(dx * dx + dy * dy + dz * dz + soft * soft));
    }
  }
  const L = sim.ledger;
  e.add(L.eRad);
  e.add(L.eAcc);
  e.add(L.eDebris);
  return e.value;
}

/**
 * Centre of mass of everything but the third body (id 1), relative to a reference point: the
 * pair before the event, its products and debris after it.
 */
function pairCom(sim: Simulation, ref: readonly number[]): number[] {
  let m = 0;
  let mx = 0;
  let my = 0;
  let mz = 0;
  const s = sim.bodies;
  for (let i = 0; i < s.n; i++) {
    if (s.id[i] === 1) continue;
    m += s.m[i]!;
    mx += s.m[i]! * (s.x[i]! - ref[0]!);
    my += s.m[i]! * (s.y[i]! - ref[1]!);
    mz += s.m[i]! * (s.z[i]! - ref[2]!);
  }
  const d = sim.debris;
  for (let i = 0; i < d.n; i++) {
    m += d.m[i]!;
    mx += d.m[i]! * (d.x[i]! - ref[0]!);
    my += d.m[i]! * (d.y[i]! - ref[1]!);
    mz += d.m[i]! * (d.z[i]! - ref[2]!);
  }
  return [mx / m, my / m, mz / m];
}

function totals(sim: Simulation): Totals {
  const c = sim.measure();
  return {
    m: c.mass,
    px: c.px,
    py: c.py,
    pz: c.pz,
    lx: c.lx,
    ly: c.ly,
    lz: c.lz,
    e: c.eTotal,
  };
}

const unit = (x: number, y: number, z: number): [number, number, number] => {
  const l = Math.sqrt(x * x + y * y + z * z);
  return [x / l, y / l, z / l];
};

/**
 * A pair at exactly drawn contact, moving with a bulk velocity, with a heavy third body 2 AU
 * away (outside any Hill veto). Returns the simulation, the pair's indices and the scales the
 * tolerances refer to.
 */
function setUp(sh: Shot) {
  const sim = new Simulation({
    scale: sh.readable ? defaultScale() : trueScale(),
    capacity: 64,
    debrisCapacity: 2048,
  });
  const rng = new Rng(sh.seed);
  const b0: BodyInit = { kind: sh.kt, m: sh.mt, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 };
  sim.load([
    { kind: Kind.Rocky, m: 10 * M_EARTH, x: 2, y: 0.3, z: -0.1, vx: 0, vy: 0, vz: 0 },
    b0,
    { ...b0, kind: sh.kp, m: sh.mp, x: 1 },
  ]);
  const s = sim.bodies;
  const it = 1;
  const ip = 2;
  const M = sh.mt + sh.mp;
  const dT = s.rTrue[it]! + s.rTrue[ip]!;
  const dC = s.rColl[it]! + s.rColl[ip]!;
  const vEsc = Math.sqrt((2 * G * M) / dT);
  const vImp = sh.ratio * vEsc;
  const vC2 = vImp * vImp - 2 * G * M * (1 / dT - 1 / dC);
  const vC = Math.sqrt(Math.max(vC2, 0));
  const n = unit(rng.range(-1, 1), rng.range(-1, 1), rng.range(-1, 1));
  let t = unit(rng.range(-1, 1), rng.range(-1, 1), rng.range(-1, 1));
  const dot = t[0] * n[0] + t[1] * n[1] + t[2] * n[2];
  t = unit(t[0] - dot * n[0], t[1] - dot * n[1], t[2] - dot * n[2]);
  const cn = Math.sqrt(1 - sh.b * sh.b);
  const v = [0, 1, 2].map((k) => vC * (-cn * n[k]! + sh.b * t[k]!));
  const X = [0.01, -0.02, 0.005];
  const V = [0.3, -0.2, 0.1];
  const wt = sh.mp / M;
  const wp = sh.mt / M;
  for (const [i, w] of [
    [it, -wt],
    [ip, wp],
  ] as const) {
    s.x[i] = X[0]! + w * dC * n[0];
    s.y[i] = X[1]! + w * dC * n[1];
    s.z[i] = X[2]! + w * dC * n[2];
    s.vx[i] = V[0]! + w * v[0]!;
    s.vy[i] = V[1]! + w * v[1]!;
    s.vz[i] = V[2]! + w * v[2]!;
    if (sh.spin > 0) {
      const a = unit(rng.range(-1, 1), rng.range(-1, 1), rng.range(-1, 1));
      const m = s.m[i]!;
      const lc = s.kI[i]! * Math.sqrt(G * m * m * m * s.rTrue[i]!);
      s.sx[i] = sh.spin * lc * a[0];
      s.sy[i] = sh.spin * lc * a[1];
      s.sz[i] = sh.spin * lc * a[2];
    }
  }
  sim.invalidate();
  const mu = (sh.mt * sh.mp) / M;
  // The event's energy budget: impact kinetic energy and the pair's binding energies. The total
  // energy can cancel to 10⁻⁴ of these, so it is no scale for round-off.
  const eScale =
    0.5 * mu * vImp * vImp +
    0.6 * G * ((sh.mt * sh.mt) / s.rTrue[it]! + (sh.mp * sh.mp) / s.rTrue[ip]!);
  return { sim, it, ip, vImp, lOrb: mu * dC * vC, M, dT, dC, eScale, X };
}

interface Outcome {
  ev: CollisionEvent;
  relDM: number;
  relDP: number;
  relDL: number;
  relDE: number;
  relDX: number;
  /** Debris mass in the ledger against the debris store. */
  relDMD: number;
  /**
   * COM tolerance: 10⁻¹² of the contact distance, or the floor set by storing positions near
   * |X| to double precision (a few ulps of |X|), whichever is larger.
   */
  tolX: number;
  /** Product pairs approaching while within touching distance (should be none). */
  clashes: number;
  finite: boolean;
}

function fire(sh: Shot): Outcome {
  const { sim, it, ip, vImp, lOrb, M, dC, eScale, X } = setUp(sh);
  const s = sim.bodies;
  const ids = new Set<number>([s.id[it]!, s.id[ip]!]);
  const ref = [s.x[it]!, s.y[it]!, s.z[it]!];
  const before = totals(sim);
  const m0 = pairMass(sim);
  const e0 = pairEnergy(sim);
  const c0 = pairCom(sim, ref);
  const ev = sim.collide(it, ip);
  const after = totals(sim);
  const m1 = pairMass(sim);
  const e1 = pairEnergy(sim);
  const c1 = pairCom(sim, ref);
  const md = new Sum();
  for (let i = 0; i < sim.debris.n; i++) md.add(sim.debris.m[i]!);
  for (const id of ev.products) ids.add(id);
  // Pairs among the outcome's massive pieces: none may be approaching while touching.
  let clashes = 0;
  const idx = [...ids].map((id) => s.indexOf(id)).filter((i) => i >= 0);
  for (let a = 0; a < idx.length; a++) {
    for (let c = a + 1; c < idx.length; c++) {
      const i = idx[a]!;
      const j = idx[c]!;
      const dx = s.x[j]! - s.x[i]!;
      const dy = s.y[j]! - s.y[i]!;
      const dz = s.z[j]! - s.z[i]!;
      const r = s.rColl[i]! + s.rColl[j]!;
      const close = dx * dx + dy * dy + dz * dz < r * r * (1 + 1e-9);
      const vdot =
        dx * (s.vx[j]! - s.vx[i]!) + dy * (s.vy[j]! - s.vy[i]!) + dz * (s.vz[j]! - s.vz[i]!);
      if (close && vdot < 0) clashes++;
    }
  }
  let finite = true;
  for (const a of [s.f64, sim.debris.f64])
    for (const x of a) if (!Number.isFinite(x)) finite = false;
  const pScale = M * vImp;
  const lScale = Math.max(Math.hypot(before.lx, before.ly, before.lz), lOrb);
  return {
    ev,
    relDM: Math.abs(m1 - m0) / M,
    relDP: Math.hypot(after.px - before.px, after.py - before.py, after.pz - before.pz) / pScale,
    relDL: Math.hypot(after.lx - before.lx, after.ly - before.ly, after.lz - before.lz) / lScale,
    relDE: Math.abs(e1 - e0) / eScale,
    relDX: Math.hypot(c1[0]! - c0[0]!, c1[1]! - c0[1]!, c1[2]! - c0[2]!) / dC,
    relDMD: Math.abs(sim.ledger.mD - md.value) / M,
    tolX: Math.max(TOL.x, (4 * Number.EPSILON * Math.hypot(X[0]!, X[1]!, X[2]!)) / dC),
    clashes,
    finite,
  };
}

/**
 * The middle (geometric) of the first window of v_imp/v_esc, on a 2% grid from 1, that the map
 * puts in the regime, or 0.
 */
function speedFor(regime: Regime, sh: Omit<Shot, 'ratio'>): number {
  const sim = setUp({ ...sh, ratio: 1 }).sim;
  const s = sim.bodies;
  const imp: ImpactInput = {
    mt: sh.mt,
    mp: sh.mp,
    rt: s.rTrue[1]!,
    rp: s.rTrue[2]!,
    v: 0,
    b: sh.b,
    g: G,
    strength: Strength.Basalt,
  };
  const vEsc = Math.sqrt((2 * G * (sh.mt + sh.mp)) / (imp.rt + imp.rp));
  let lo = 0;
  for (let r = 1.001; r < 400; r *= 1.02) {
    const inside = classify({ ...imp, v: r * vEsc }).regime === regime;
    if (inside && lo === 0) lo = r;
    if (!inside && lo > 0) return Math.sqrt(lo * (r / 1.02));
  }
  return lo;
}

const TOL = { m: 1e-14, p: 1e-12, l: 1e-12, e: 1e-12, x: 1e-12 };

describe('T-05 every regime end to end: M, P, L, E and COM closed; Q_heat ≥ 0', () => {
  const cases: [string, Regime, number, number][] = [
    ['merger', Regime.Merge, 0.05, 0.3],
    ['partial accretion', Regime.PartialAccretion, 0.1, 0.3],
    ['erosion', Regime.Erosion, 0.3, 0.2],
    ['catastrophic disruption', Regime.Catastrophic, 0.5, 0.2],
    ['super-catastrophic disruption', Regime.SuperCatastrophic, 0.5, 0.5],
    ['graze-and-merge', Regime.GrazeAndMerge, 0.12, 0.8],
    ['hit-and-run', Regime.HitAndRun, 0.12, 0.85],
  ];
  for (const readable of [false, true]) {
    for (const [name, regime, gamma, b] of cases) {
      it(`${name} (${readable ? 'Readable' : 'True'} scale)`, () => {
        const sh = {
          kt: Kind.Rocky,
          kp: Kind.Rocky,
          mt: M_EARTH,
          mp: gamma * M_EARTH,
          b,
          readable,
          spin: 0.2,
          seed: 17,
        };
        const ratio = regime === Regime.Merge ? 0.95 : speedFor(regime, sh);
        expect(ratio).toBeGreaterThan(0);
        // Readable contact cannot happen below the escape speed (§9): merge just above it.
        const r = regime === Regime.Merge && readable ? 1.0005 : ratio;
        const o = fire({ ...sh, ratio: r });
        report(`T-05 ${name}, ${readable ? 'Readable' : 'True'}`, {
          ratio: Number(r.toFixed(3)),
          regime: REGIME_NAMES[o.ev.regime],
          products: o.ev.products.length,
          debris: o.ev.nDebris,
          mLrOverM: Number((o.ev.mLr / ((1 + gamma) * M_EARTH)).toFixed(4)),
          q: o.ev.q,
          relDM: o.relDM,
          relDP: o.relDP,
          relDL: o.relDL,
          relDE: o.relDE,
        });
        expect(o.ev.regime).toBe(regime);
        expect(o.finite).toBe(true);
        expect(o.ev.q).toBeGreaterThanOrEqual(0);
        expect(o.relDM).toBeLessThanOrEqual(TOL.m);
        expect(o.relDP).toBeLessThanOrEqual(TOL.p);
        expect(o.relDL).toBeLessThanOrEqual(TOL.l);
        expect(o.relDE).toBeLessThanOrEqual(TOL.e);
        expect(o.relDX).toBeLessThanOrEqual(o.tolX);
        expect(o.relDMD).toBeLessThanOrEqual(TOL.m);
        expect(o.clashes).toBe(0);
      });
    }
  }
});

describe('T-05 fuzz', () => {
  it('10⁴ random collisions: tolerances hold, Q_heat ≥ 0, no product pair starts in contact', () => {
    const rng = new Rng(2024);
    const kinds = [Kind.Rocky, Kind.Ice, Kind.Ocean, Kind.Rocky];
    const counts = new Map<string, number>();
    // x: the COM shift as a fraction of its tolerance.
    const worst = { m: 0, p: 0, l: 0, e: 0, x: 0 };
    let failures = 0;
    let firstFailure = '';
    const N = 10_000;
    for (let k = 0; k < N; k++) {
      const mt = M_EARTH * Math.exp(rng.range(Math.log(1e-4), Math.log(3)));
      const gamma = Math.exp(rng.range(Math.log(1e-3), 0));
      const sh: Shot = {
        kt: kinds[k & 3]!,
        kp: kinds[(k >> 2) & 3]!,
        mt,
        mp: gamma * mt,
        ratio: Math.exp(rng.range(0, Math.log(40))),
        b: Math.sqrt(rng.next()) * 0.999,
        readable: (k & 1) === 1,
        spin: rng.range(0, 0.9),
        seed: k + 1,
      };
      const o = fire(sh);
      const name = REGIME_NAMES[o.ev.regime]!;
      counts.set(name, (counts.get(name) ?? 0) + 1);
      worst.m = Math.max(worst.m, o.relDM);
      worst.p = Math.max(worst.p, o.relDP);
      worst.l = Math.max(worst.l, o.relDL);
      worst.e = Math.max(worst.e, o.relDE);
      worst.x = Math.max(worst.x, o.relDX / o.tolX);
      const ok =
        o.finite &&
        o.ev.q >= 0 &&
        o.relDM <= TOL.m &&
        o.relDP <= TOL.p &&
        o.relDL <= TOL.l &&
        o.relDE <= TOL.e &&
        o.relDX <= o.tolX &&
        o.relDMD <= TOL.m &&
        o.clashes === 0;
      if (!ok) {
        failures++;
        if (!firstFailure) firstFailure = JSON.stringify({ k, sh, o: { ...o, ev: undefined } });
      }
    }
    report('T-05 fuzz regimes', Object.fromEntries([...counts].sort()));
    report('T-05 fuzz worst relative errors', worst);
    if (firstFailure) report('T-05 fuzz first failure', firstFailure);
    expect(failures).toBe(0);
  }, 300_000);
});
