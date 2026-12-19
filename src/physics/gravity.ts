/**
 * Direct-summation gravity for massive bodies (PHYSICS §3.1) and the step-size quantities
 * (PHYSICS §4.2).
 *
 * Both loops visit pairs i < j in index order, so results are a deterministic function of the
 * state. The force loop applies each pair to both bodies (Newton's third law), so total momentum
 * changes only by rounding.
 *
 * Softening: ε_ij = soft · (R_true,i + R_true,j). It uses the physical radius, so gravity is the
 * same in True and Readable scale (DECISIONS D-29). Bodies never come closer than
 * R_coll,i + R_coll,j ≥ 1000 ε_ij, because contact triggers an event first.
 */
import type { BodyStore } from './state';

/**
 * Scalar inputs and outputs of the hot loops travel in a Float64Array rather than as arguments
 * and return values: V8 boxes doubles that cross a non-inlined call, which would allocate on
 * every step. Slot layout:
 */
export const IO_G = 0;
export const IO_SOFT = 1;
/** δ₀², encounter-term weighting. */
export const IO_D0SQ = 2;
/** Trial step length h. */
export const IO_H = 3;
/** Output: free-fall τ quantity. */
export const IO_Q = 4;
/** Output: encounter τ quantity. */
export const IO_ENC = 5;
export const IO_SIZE = 6;

/**
 * Write accelerations at the current positions into s.ax/ay/az, and into io[IO_Q] the
 * min over pairs of (r² + ε²)³ / (G (m_i + m_j))², the quantity behind τ (Infinity if n < 2).
 */
export function computeForces(s: BodyStore, io: Float64Array): void {
  const g = io[IO_G]!;
  const soft = io[IO_SOFT]!;
  const n = s.n;
  const x = s.x;
  const y = s.y;
  const z = s.z;
  const ax = s.ax;
  const ay = s.ay;
  const az = s.az;
  const m = s.m;
  const rt = s.rTrue;
  for (let i = 0; i < n; i++) {
    ax[i] = 0;
    ay[i] = 0;
    az[i] = 0;
  }
  let minq = Infinity;
  for (let i = 0; i < n; i++) {
    const xi = x[i]!;
    const yi = y[i]!;
    const zi = z[i]!;
    const mi = m[i]!;
    const ri = rt[i]!;
    let axi = ax[i]!;
    let ayi = ay[i]!;
    let azi = az[i]!;
    for (let j = i + 1; j < n; j++) {
      const dx = x[j]! - xi;
      const dy = y[j]! - yi;
      const dz = z[j]! - zi;
      const e = soft * (ri + rt[j]!);
      const r2 = dx * dx + dy * dy + dz * dz + e * e;
      const gm = g * (mi + m[j]!);
      const r6 = r2 * r2 * r2;
      if (r6 < minq * gm * gm) minq = r6 / (gm * gm);
      const gInv = g / (r2 * Math.sqrt(r2));
      const fi = m[j]! * gInv;
      const fj = mi * gInv;
      axi += fi * dx;
      ayi += fi * dy;
      azi += fi * dz;
      ax[j] = ax[j]! - fj * dx;
      ay[j] = ay[j]! - fj * dy;
      az[j] = az[j]! - fj * dz;
    }
    ax[i] = axi;
    ay[i] = ayi;
    az[i] = azi;
  }
  io[IO_Q] = minq;
}

/**
 * Step-size quantities for a trial step of length io[IO_H] (PHYSICS §4.2–4.3), in one pair loop.
 * Bodies drift from (x, y, z) to (tx, ty, tz) at the drift velocities (wx, wy, wz).
 * - io[IO_Q] = min (r² + ε²)³ / (G (m_i + m_j))² at the trial end positions: the free-fall term.
 * - io[IO_ENC] = min over pairs of max(r⁴/w⁴, δ₀² (r² + ε²)³ / (G (m_i + m_j))²), with r the
 *   pair's closest approach along the drift segment and w their relative drift speed: the
 *   encounter term. A reversed step traverses the same segment, so this term is time-symmetric,
 *   and it sees an encounter that happens between the step's end points.
 * Both become times through tauFromQ.
 */
export function trialStepQ(
  s: BodyStore,
  tx: Float64Array,
  ty: Float64Array,
  tz: Float64Array,
  wx: Float64Array,
  wy: Float64Array,
  wz: Float64Array,
  io: Float64Array,
): void {
  const g = io[IO_G]!;
  const soft = io[IO_SOFT]!;
  const delta0Sq = io[IO_D0SQ]!;
  const h = io[IO_H]!;
  const n = s.n;
  const m = s.m;
  const rt = s.rTrue;
  const x = s.x;
  const y = s.y;
  const z = s.z;
  let minq = Infinity;
  let minEnc = Infinity;
  for (let i = 0; i < n; i++) {
    const xi = x[i]!;
    const yi = y[i]!;
    const zi = z[i]!;
    const txi = tx[i]!;
    const tyi = ty[i]!;
    const tzi = tz[i]!;
    const wxi = wx[i]!;
    const wyi = wy[i]!;
    const wzi = wz[i]!;
    const mi = m[i]!;
    const ri = rt[i]!;
    for (let j = i + 1; j < n; j++) {
      const e = soft * (ri + rt[j]!);
      const e2 = e * e;
      const gm = g * (mi + m[j]!);
      const gm2 = gm * gm;
      // End of the segment.
      const ex = tx[j]! - txi;
      const ey = ty[j]! - tyi;
      const ez = tz[j]! - tzi;
      const re2 = ex * ex + ey * ey + ez * ez;
      let r2 = re2 + e2;
      // Multiply-compare first: nearly every pair is rejected without a division.
      const r6 = r2 * r2 * r2;
      if (r6 < minq * gm2) minq = r6 / gm2;
      // Closest approach on the segment.
      const dx = x[j]! - xi;
      const dy = y[j]! - yi;
      const dz = z[j]! - zi;
      const vx = wx[j]! - wxi;
      const vy = wy[j]! - wyi;
      const vz = wz[j]! - wzi;
      const v2 = vx * vx + vy * vy + vz * vz;
      const b = dx * vx + dy * vy + dz * vz;
      const rs2 = dx * dx + dy * dy + dz * dz;
      let rmin2 = rs2 < re2 ? rs2 : re2;
      if (b < 0 && -b < v2 * h) {
        const c = rs2 - (b * b) / v2;
        rmin2 = c > 0 ? c : 0;
      }
      r2 = rmin2 + e2;
      // enc = max(r⁴/v⁴, δ₀² r⁶/(Gm)²) < minEnc needs both terms below minEnc.
      const r4 = r2 * r2;
      const v4 = v2 * v2;
      const r6d = delta0Sq * r4 * r2;
      if (r4 < minEnc * v4 && r6d < minEnc * gm2) {
        const a = r4 / v4;
        const bb = r6d / gm2;
        minEnc = a > bb ? a : bb;
      }
    }
  }
  io[IO_Q] = minq;
  io[IO_ENC] = minEnc;
}

/** τ = η · q^{1/4}, with q from computeForces or trialStepQ. */
export function tauFromQ(q: number, eta: number): number {
  return eta * Math.sqrt(Math.sqrt(q));
}
