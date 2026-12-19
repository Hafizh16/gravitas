/**
 * Scenario initial conditions (PHYSICS §18). A builder returns the bodies of the initial
 * state; everything afterwards is integration.
 */
import { Kind, type BodyInit } from '../physics/bodies';
import { G, AU_M } from '../physics/units';
import { SOLAR_SYSTEM_J2000 } from './data/solar-system';

/** (a) The J2000 Solar System from DE421: Sun, planets, Earth–Moon barycentre. */
export function solarSystemJ2000(): BodyInit[] {
  const bodies = SOLAR_SYSTEM_J2000.map((b): BodyInit => ({
    kind: b.kind === 'Star' ? Kind.Star : b.kind === 'Gas' ? Kind.Gas : Kind.Rocky,
    m: b.m,
    x: b.x,
    y: b.y,
    z: b.z,
    vx: b.vx,
    vy: b.vy,
    vz: b.vz,
    radius: (b.radiusKm * 1000) / AU_M,
  }));
  return toBarycentric(bodies);
}

/**
 * (b) Chenciner–Montgomery figure-eight, initial conditions as tabulated by Simó.
 * With G = 1 the bodies have unit mass and the period is 6.32591398. In scene units (G = 4π²,
 * 1 M☉ each) positions are unchanged and velocities scale by √G = 2π (period 1.0068 yr).
 */
export const FIGURE_EIGHT = {
  x1: 0.97000436,
  y1: -0.24308753,
  vx3: -0.93240737,
  vy3: -0.86473146,
  period: 6.32591398,
} as const;

export function figureEight(g: number = G, kind: Kind = Kind.Star): BodyInit[] {
  const k = Math.sqrt(g);
  const { x1, y1, vx3, vy3 } = FIGURE_EIGHT;
  const common = { kind, m: 1, z: 0, vz: 0 };
  return [
    { ...common, x: x1, y: y1, vx: (-k * vx3) / 2, vy: (-k * vy3) / 2 },
    { ...common, x: -x1, y: -y1, vx: (-k * vx3) / 2, vy: (-k * vy3) / 2 },
    { ...common, x: 0, y: 0, vx: k * vx3, vy: k * vy3 },
  ];
}

/** Shift to the barycentric, zero-momentum frame. */
export function toBarycentric(bodies: readonly BodyInit[]): BodyInit[] {
  let M = 0;
  let x = 0;
  let y = 0;
  let z = 0;
  let px = 0;
  let py = 0;
  let pz = 0;
  for (const b of bodies) {
    M += b.m;
    x += b.m * b.x;
    y += b.m * b.y;
    z += b.m * b.z;
    px += b.m * b.vx;
    py += b.m * b.vy;
    pz += b.m * b.vz;
  }
  return bodies.map((b) => ({
    ...b,
    x: b.x - x / M,
    y: b.y - y / M,
    z: b.z - z / M,
    vx: b.vx - px / M,
    vy: b.vy - py / M,
    vz: b.vz - pz / M,
  }));
}
