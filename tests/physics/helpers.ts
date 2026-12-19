/** Shared set-ups and measurements for the physics tests. */
import { Kind, trueScale, type BodyInit } from '../../src/physics/bodies';
import { Simulation, type SimConfig } from '../../src/physics/sim';
import { G } from '../../src/physics/units';

/**
 * Two bodies at pericentre in the barycentric frame: primary M at rest-ish, secondary m on an
 * orbit with semi-major axis a and eccentricity e, in the xy plane (pericentre on +x).
 */
export function twoBody(
  M: number,
  m: number,
  a: number,
  e: number,
  cfg: SimConfig = {},
  kinds: [Kind, Kind] = [Kind.Star, Kind.Rocky],
): Simulation {
  const sim = new Simulation({ scale: trueScale(), hMax: 1e3, ...cfg });
  const g = sim.g;
  const mu = g * (M + m);
  const rp = a * (1 - e);
  const vp = Math.sqrt((mu * (1 + e)) / rp);
  const f = m / (M + m);
  const body = (kind: Kind, mass: number, x: number, vy: number): BodyInit => ({
    kind,
    m: mass,
    x,
    y: 0,
    z: 0,
    vx: 0,
    vy,
    vz: 0,
  });
  sim.load([body(kinds[0], M, -f * rp, -f * vp), body(kinds[1], m, (1 - f) * rp, (1 - f) * vp)]);
  return sim;
}

/** Kepler period 2π √(a³ / (G (M + m))). */
export function keplerPeriod(a: number, M: number, m: number, g = G): number {
  return 2 * Math.PI * Math.sqrt((a * a * a) / (g * (M + m)));
}

/**
 * Mean period of body j around body i from successive crossings of the +x half-plane
 * (relative y going from negative to positive). Crossing times are found inside a step by
 * cubic Hermite interpolation of y(t) from the step's end states, then Newton iteration.
 */
export function measurePeriod(sim: Simulation, i: number, j: number, orbits: number): number {
  const s = sim.bodies;
  const rel = () => ({
    x: s.x[j]! - s.x[i]!,
    y: s.y[j]! - s.y[i]!,
    vy: s.vy[j]! - s.vy[i]!,
  });
  const crossings: number[] = [];
  let prev = rel();
  let tPrev = sim.t;
  while (crossings.length < orbits + 1) {
    sim.step();
    const cur = rel();
    if (prev.y < 0 && cur.y >= 0 && cur.x > 0) {
      const h = sim.t - tPrev;
      // Hermite basis on u ∈ [0, 1].
      const y = (u: number) => {
        const u2 = u * u;
        const u3 = u2 * u;
        return (
          (2 * u3 - 3 * u2 + 1) * prev.y +
          (u3 - 2 * u2 + u) * h * prev.vy +
          (-2 * u3 + 3 * u2) * cur.y +
          (u3 - u2) * h * cur.vy
        );
      };
      const dy = (u: number) => {
        const u2 = u * u;
        return (
          (6 * u2 - 6 * u) * prev.y +
          (3 * u2 - 4 * u + 1) * h * prev.vy +
          (-6 * u2 + 6 * u) * cur.y +
          (3 * u2 - 2 * u) * h * cur.vy
        );
      };
      let u = prev.y / (prev.y - cur.y);
      for (let k = 0; k < 20; k++) u -= y(u) / dy(u);
      crossings.push(tPrev + u * h);
    }
    prev = cur;
    tPrev = sim.t;
  }
  return (crossings[orbits]! - crossings[0]!) / orbits;
}

/** Relative deviation |x/ref − 1|. */
export function rel(x: number, ref: number): number {
  return Math.abs(x / ref - 1);
}

/** Bitwise equality of two Float64Arrays (NaN-safe, −0-safe). */
export function bitwiseEqual(a: Float64Array, b: Float64Array): boolean {
  if (a.length !== b.length) return false;
  const ua = new Uint32Array(a.buffer, a.byteOffset, a.length * 2);
  const ub = new Uint32Array(b.buffer, b.byteOffset, b.length * 2);
  for (let k = 0; k < ua.length; k++) if (ua[k] !== ub[k]) return false;
  return true;
}
