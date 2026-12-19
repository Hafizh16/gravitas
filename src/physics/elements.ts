/**
 * Osculating Keplerian elements ↔ Cartesian state (PHYSICS §13). Display and set-up only: the
 * simulation never moves bodies along conics (PHYSICS §0).
 *
 * Reference frame: x towards the reference direction (the J2000 equinox in the Solar System
 * scene), z along the reference-plane normal. Angles are radians.
 */
import { dasinh, datan2, dcos, dcosh, dlog, dsin, dsinh } from './dmath';

export interface Elements {
  /** Semi-major axis (AU); negative for hyperbolic orbits, Infinity for parabolic. */
  a: number;
  e: number;
  /** Inclination. */
  i: number;
  /** Longitude of the ascending node. */
  Omega: number;
  /** Argument of pericentre. */
  omega: number;
  /** True anomaly. */
  nu: number;
  /** Mean anomaly (elliptic) or hyperbolic mean anomaly. */
  M: number;
  /** Period (yr); Infinity if unbound. */
  P: number;
  /** Pericentre distance. */
  q: number;
  /** Apocentre distance; Infinity if unbound. */
  Q: number;
  /** Specific orbital energy v²/2 − μ/r. */
  energy: number;
  /** Specific angular momentum |r × v|. */
  h: number;
  /** Separation |r|. */
  r: number;
}

const TWO_PI = 2 * Math.PI;
/** Below this, e or sin i is treated as zero and the undefined angle is set to 0. */
const SMALL = 1e-11;

function wrap(a: number): number {
  let x = a % TWO_PI;
  if (x < 0) x += TWO_PI;
  return x;
}

/** Elements of relative state (r, v) about a centre with gravitational parameter μ. */
export function stateToElements(
  rx: number,
  ry: number,
  rz: number,
  vx: number,
  vy: number,
  vz: number,
  mu: number,
): Elements {
  const r = Math.sqrt(rx * rx + ry * ry + rz * rz);
  const v2 = vx * vx + vy * vy + vz * vz;
  const hx = ry * vz - rz * vy;
  const hy = rz * vx - rx * vz;
  const hz = rx * vy - ry * vx;
  const hxy = Math.sqrt(hx * hx + hy * hy);
  const h = Math.sqrt(hxy * hxy + hz * hz);
  const energy = 0.5 * v2 - mu / r;
  const rv = rx * vx + ry * vy + rz * vz;
  // Eccentricity vector e = ((v² − μ/r) r − (r·v) v) / μ.
  const c1 = v2 - mu / r;
  const ex = (c1 * rx - rv * vx) / mu;
  const ey = (c1 * ry - rv * vy) / mu;
  const ez = (c1 * rz - rv * vz) / mu;
  const e = Math.sqrt(ex * ex + ey * ey + ez * ez);
  const a = energy === 0 ? Infinity : -mu / (2 * energy);
  const i = datan2(hxy, hz);
  const p = (h * h) / mu;

  // Node vector n = ẑ × h; reference direction x̂ when the orbit is equatorial.
  let nx = -hy;
  let ny = hx;
  let nn = Math.sqrt(nx * nx + ny * ny);
  let Omega = 0;
  if (nn > SMALL * h) {
    Omega = wrap(datan2(ny, nx));
    nx /= nn;
    ny /= nn;
  } else {
    nx = 1;
    ny = 0;
    nn = 1;
  }
  // In-plane angle from unit vector u (in plane) to vector w: atan2((u × w)·ĥ, u·w).
  const ux = hx / h;
  const uy = hy / h;
  const uz = hz / h;
  const angle = (ax: number, ay: number, az: number, bx: number, by: number, bz: number) =>
    datan2(
      (ay * bz - az * by) * ux + (az * bx - ax * bz) * uy + (ax * by - ay * bx) * uz,
      ax * bx + ay * by + az * bz,
    );

  let omega = 0;
  let nu: number;
  if (e > SMALL) {
    omega = wrap(angle(nx, ny, 0, ex, ey, ez));
    nu = wrap(angle(ex, ey, ez, rx, ry, rz));
  } else {
    // Circular: pericentre undefined; ν is the argument of latitude.
    nu = wrap(angle(nx, ny, 0, rx, ry, rz));
  }

  let M: number;
  let P: number;
  let Q: number;
  const cosNu = dcos(nu);
  const sinNu = dsin(nu);
  if (e < 1) {
    const E = datan2(Math.sqrt(1 - e * e) * sinNu, e + cosNu);
    M = wrap(E - e * dsin(E));
    P = TWO_PI * Math.sqrt((a * a * a) / mu);
    Q = a * (1 + e);
  } else {
    const H = dasinh((Math.sqrt(e * e - 1) * sinNu) / (1 + e * cosNu));
    M = e * dsinh(H) - H;
    P = Infinity;
    Q = Infinity;
  }
  return { a, e, i, Omega, omega, nu, M, P, q: p / (1 + e), Q, energy, h, r };
}

/**
 * Relative state from elements; writes [x, y, z, vx, vy, vz] into out. Works for elliptic and
 * hyperbolic orbits (a < 0 when e > 1).
 */
export function elementsToState(
  a: number,
  e: number,
  i: number,
  Omega: number,
  omega: number,
  nu: number,
  mu: number,
  out: Float64Array,
): void {
  const p = a * (1 - e * e);
  const cn = dcos(nu);
  const sn = dsin(nu);
  const r = p / (1 + e * cn);
  const px = r * cn;
  const py = r * sn;
  const k = Math.sqrt(mu / p);
  const qx = -k * sn;
  const qy = k * (e + cn);
  rotate(px, py, i, Omega, omega, out, 0);
  rotate(qx, qy, i, Omega, omega, out, 3);
}

function rotate(
  px: number,
  py: number,
  i: number,
  Omega: number,
  omega: number,
  out: Float64Array,
  o: number,
): void {
  const cO = dcos(Omega);
  const sO = dsin(Omega);
  const cw = dcos(omega);
  const sw = dsin(omega);
  const ci = dcos(i);
  const si = dsin(i);
  out[o] = (cO * cw - sO * sw * ci) * px + (-cO * sw - sO * cw * ci) * py;
  out[o + 1] = (sO * cw + cO * sw * ci) * px + (-sO * sw + cO * cw * ci) * py;
  out[o + 2] = sw * si * px + cw * si * py;
}

/** Solve Kepler's equation E − e sin E = M (elliptic) by Newton's method. */
export function solveKepler(M: number, e: number): number {
  const m = wrap(M);
  let E = e < 0.8 ? m : m < Math.PI ? m + 0.85 * e : m - 0.85 * e;
  for (let k = 0; k < 50; k++) {
    const f = E - e * dsin(E) - m;
    const d = f / (1 - e * dcos(E));
    E -= d;
    if (Math.abs(d) < 1e-15 * (1 + Math.abs(E))) break;
  }
  return E;
}

/** Solve e sinh H − H = M (hyperbolic) by Newton's method. */
export function solveKeplerHyperbolic(M: number, e: number): number {
  const sgn = M < 0 ? -1 : 1;
  const am = Math.abs(M);
  // Danby's starting value; Newton converges from it for all e > 1 and M.
  let H = dlog((2 * am) / e + 1.8);
  for (let k = 0; k < 100; k++) {
    const f = e * dsinh(H) - H - am;
    const d = f / (e * dcosh(H) - 1);
    H -= d;
    if (Math.abs(d) < 1e-15 * (1 + Math.abs(H))) break;
  }
  return sgn * H;
}

/** True anomaly from mean anomaly. */
export function meanToTrue(M: number, e: number): number {
  if (e < 1) {
    const E = solveKepler(M, e);
    return wrap(datan2(Math.sqrt(1 - e * e) * dsin(E), dcos(E) - e));
  }
  const H = solveKeplerHyperbolic(M, e);
  return datan2(Math.sqrt(e * e - 1) * dsinh(H), e - dcosh(H));
}
