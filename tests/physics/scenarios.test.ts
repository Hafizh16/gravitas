/**
 * T-10 (scenario data) and T-11 (equilibrium temperature), PHYSICS §21; Readable-scale fitting
 * (PHYSICS §9).
 */
import { describe, expect, it } from 'vitest';
import { applyScale, defaultScale, Kind, trueScale } from '../../src/physics/bodies';
import { stateToElements } from '../../src/physics/elements';
import { fitReadableScale, LADDER, MARGIN, pairClearance } from '../../src/physics/scale';
import { Simulation } from '../../src/physics/sim';
import {
  ALBEDO,
  effectiveTemperature,
  equilibriumTemperature,
  fluxAt,
  habitableZone,
  stellarLuminosity,
  T_EQ_1AU,
} from '../../src/physics/stars';
import { G, M_EARTH, R_EARTH_AU } from '../../src/physics/units';
import { SOLAR_SYSTEM_J2000 } from '../../src/scenarios/data/solar-system';
import { figureEight, solarSystemJ2000 } from '../../src/scenarios';

/** Standish, "Keplerian Elements for Approximate Positions of the Major Planets", Table 1. */
const STANDISH: Record<string, [a: number, e: number, iDeg: number]> = {
  Mercury: [0.38709927, 0.20563593, 7.00497902],
  Venus: [0.72333566, 0.00677672, 3.39467605],
  Earth: [1.00000261, 0.01671123, -0.00001531],
  Mars: [1.52371034, 0.0933941, 1.84969142],
  Jupiter: [5.202887, 0.04838624, 1.30439695],
  Saturn: [9.53667594, 0.05386179, 2.48599187],
  Uranus: [19.18916464, 0.04725744, 0.77263783],
  Neptune: [30.06992276, 0.00859048, 1.77004347],
};

describe('T-10 J2000 Solar System from DE421', () => {
  it('heliocentric osculating elements agree with the Standish J2000 mean elements', () => {
    const sun = SOLAR_SYSTEM_J2000[0]!;
    const rows: Record<string, unknown> = {};
    for (const b of SOLAR_SYSTEM_J2000.slice(1)) {
      const el = stateToElements(
        b.x - sun.x,
        b.y - sun.y,
        b.z - sun.z,
        b.vx - sun.vx,
        b.vy - sun.vy,
        b.vz - sun.vz,
        G * (sun.m + b.m),
      );
      const [a, e, iDeg] = STANDISH[b.name]!;
      const iSim = (el.i * 180) / Math.PI;
      rows[b.name] = {
        da: (el.a - a) / a,
        de: el.e - e,
        di: iSim - Math.abs(iDeg),
      };
      // Osculating heliocentric elements differ from mean ones by the planets' perturbations.
      // For the terrestrial planets that is ~10⁻⁵, so the bounds are tight and would catch any
      // frame, unit or epoch error. The giants also feel the Sun's own 13 m/s reflex motion
      // around the barycentre (mostly from Jupiter): 0.1 % of Saturn's speed, which moves its
      // osculating a by up to ~0.5 % and e by ~0.003.
      const giant = el.a > 3;
      expect(Math.abs((el.a - a) / a)).toBeLessThan(giant ? 1e-2 : 1e-4);
      expect(Math.abs(el.e - e)).toBeLessThan(giant ? 5e-3 : 2e-4);
      expect(Math.abs(iSim - Math.abs(iDeg))).toBeLessThan(giant ? 0.01 : 1e-3);
    }
    console.log('[M2] T-10 osculating − Standish mean:', rows);
  });

  it('the scene is barycentric with zero momentum', () => {
    const bodies = solarSystemJ2000();
    let px = 0;
    let x = 0;
    let m = 0;
    for (const b of bodies) {
      px += b.m * b.vx;
      x += b.m * b.x;
      m += b.m;
    }
    expect(Math.abs(px / m)).toBeLessThan(1e-15);
    expect(Math.abs(x / m)).toBeLessThan(1e-15);
  });
});

describe('T-11 stars and equilibrium temperature', () => {
  it('Earth at 1 AU with A = 0.306 has T_eq = 254 ± 1 K', () => {
    expect(T_EQ_1AU).toBeCloseTo(278.33, 2);
    const teq = equilibriumTemperature(1, 0.306);
    console.log('[M2] T-11 T_eq(Earth, A = 0.306):', teq);
    expect(Math.abs(teq - 254)).toBeLessThan(1);
  });

  it('T_eq from the J2000 scene: Earth (EMB) and the giants', () => {
    const sim = new Simulation({ scale: trueScale() });
    sim.load(solarSystemJ2000());
    const s = sim.bodies;
    const teq = (i: number, a: number) => equilibriumTemperature(fluxAt(s, i), a);
    // Earth at 0.983 AU on 1 January: the flux is 3.4 % above the mean.
    expect(teq(3, 0.306)).toBeGreaterThan(254);
    expect(teq(3, 0.306)).toBeLessThan(257);
    // Jupiter with A = 0.343 is 110 K (NASA fact sheet black-body temperature 109.9 K).
    expect(Math.abs(teq(5, 0.343) - 110)).toBeLessThan(3);
    // Neptune with the gas-giant albedo: 46–47 K.
    expect(Math.abs(teq(8, ALBEDO.gas) - 46.6)).toBeLessThan(1.5);
  });

  it('main-sequence laws and the habitable zone', () => {
    expect(stellarLuminosity(1)).toBe(1);
    expect(effectiveTemperature(1)).toBe(5772);
    expect(stellarLuminosity(2)).toBeCloseTo(11.3137, 3);
    const hz = habitableZone(1);
    expect(hz.inner).toBeCloseTo(0.9535, 3);
    expect(hz.outer).toBeCloseTo(1.3736, 3);
  });
});

describe('Readable scale fitting (PHYSICS §9)', () => {
  it('keeps ×1000 / ×20 for the Solar System', () => {
    const sim = new Simulation({ fitScale: true });
    sim.load(solarSystemJ2000());
    expect(sim.scale).toEqual({ readable: true, fBody: 1000, fStar: 20, fAbsorb: 1 });
  });

  it('steps the star factor down for a binary on a tight orbit', () => {
    // Two suns on a 0.1 AU circular orbit: at ×20 their discs (0.093 AU each) would touch.
    const v = Math.sqrt((G * 2) / 0.1) / 2;
    const sim = new Simulation({ fitScale: true });
    sim.load([
      { kind: Kind.Star, m: 1, x: 0.05, y: 0, z: 0, vx: 0, vy: v, vz: 0 },
      { kind: Kind.Star, m: 1, x: -0.05, y: 0, z: 0, vx: 0, vy: -v, vz: 0 },
    ]);
    // 1.5 × 2 R☉ × f ≤ 0.1 AU → f ≤ 7.2, so ×5 on the ladder.
    expect(sim.scale.fStar).toBe(5);
    expect(sim.scale.fBody).toBe(1000);
  });

  it('steps the planet factor down for a close moon, and every pair then clears', () => {
    const v = Math.sqrt((G * 1.01 * M_EARTH) / 0.002);
    const bodies = [
      ...solarSystemJ2000(),
      // A moon 0.002 AU (47 Earth radii) from the EMB body, circular.
    ];
    const emb = bodies[3]!;
    bodies.push({
      kind: Kind.Rocky,
      m: 0.01 * M_EARTH,
      x: emb.x + 0.002,
      y: emb.y,
      z: emb.z,
      vx: emb.vx,
      vy: emb.vy + v,
      vz: emb.vz,
    });
    const sim = new Simulation({ fitScale: true });
    sim.load(bodies);
    // Earth ×f + moon ×f must fit 0.002/1.5 AU: f(1 + 0.215) R⊕ ≤ 0.00133 AU → f ≤ 25.
    expect(sim.scale.fBody).toBe(20);
    expect(sim.scale.fStar).toBe(20);
    const s = sim.bodies;
    for (let i = 0; i < s.n; i++)
      for (let j = i + 1; j < s.n; j++)
        expect(MARGIN * (s.rColl[i]! + s.rColl[j]!)).toBeLessThanOrEqual(
          pairClearance(s, i, j, G) * (1 + 1e-12),
        );
    expect(R_EARTH_AU).toBeGreaterThan(0);
  });

  it('pairs that touch at true size do not drag the factors to 1', () => {
    const bodies = figureEight();
    const sim = new Simulation({ scale: trueScale() });
    sim.load([
      ...bodies,
      // A pebble already inside the third star: it will merge whatever the scale.
      { kind: Kind.Rocky, m: 1e-12, x: 1e-4, y: 0, z: 0, vx: 0, vy: 0, vz: 0 },
    ]);
    const fitted = fitReadableScale(sim.bodies, G, defaultScale());
    expect(LADDER).toContain(fitted.fStar);
    expect(fitted.fStar).toBeGreaterThan(1);
    applyScale(sim.bodies, fitted);
  });
});
