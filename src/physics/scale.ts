/**
 * Readable-scale fitting (PHYSICS §9, DECISIONS D-32).
 *
 * Readable scale enlarges bodies so they can be seen and hit. On scene load, and when the player
 * switches into Readable, the enlargement factors step down the 1-2-5 sequence until no pair
 * overlaps now, and no bound pair would overlap at the pericentre of its osculating two-body
 * orbit, with a 1.5× margin. The factors are then constant for the scene.
 */
import { collisionRadius, Kind, type ScaleConfig } from './bodies';
import type { BodyStore } from './state';

/** The 1-2-5 ladder, largest first. */
export const LADDER = [1000, 500, 200, 100, 50, 20, 10, 5, 2, 1] as const;

/** Clearance asked of every pair, as a multiple of the sum of the enlarged radii. */
export const MARGIN = 1.5;

function stepDown(f: number): number {
  for (const v of LADDER) if (v < f) return v;
  return 1;
}

/**
 * Closest distance a pair must keep: the current separation, or for a bound pair the smaller of
 * that and its osculating pericentre distance q = h² / (μ (1 + e)).
 */
export function pairClearance(s: BodyStore, i: number, j: number, g: number): number {
  const dx = s.x[j]! - s.x[i]!;
  const dy = s.y[j]! - s.y[i]!;
  const dz = s.z[j]! - s.z[i]!;
  const dvx = s.vx[j]! - s.vx[i]!;
  const dvy = s.vy[j]! - s.vy[i]!;
  const dvz = s.vz[j]! - s.vz[i]!;
  const r = Math.sqrt(dx * dx + dy * dy + dz * dz);
  const mu = g * (s.m[i]! + s.m[j]!);
  const v2 = dvx * dvx + dvy * dvy + dvz * dvz;
  const energy = 0.5 * v2 - mu / r;
  if (!(energy < 0)) return r;
  const hx = dy * dvz - dz * dvy;
  const hy = dz * dvx - dx * dvz;
  const hz = dx * dvy - dy * dvx;
  const h2 = hx * hx + hy * hy + hz * hz;
  const e2 = 1 + (2 * energy * h2) / (mu * mu);
  const e = e2 > 0 ? Math.sqrt(e2) : 0;
  const q = h2 / (mu * (1 + e));
  return q < r ? q : r;
}

/**
 * The largest factors on the ladder, at most base.fBody and base.fStar, for which every pair
 * keeps MARGIN × (R_i + R_j) of clearance. When a pair is too close, the factor that contributes
 * more to its summed radius steps down first. Pairs that overlap even at true size are ignored:
 * they will collide whatever the scale. Returns a new config; base is not modified.
 */
export function fitReadableScale(s: BodyStore, g: number, base: ScaleConfig): ScaleConfig {
  const scale: ScaleConfig = { ...base, readable: true };
  const n = s.n;
  const clear = new Float64Array((n * (n - 1)) / 2);
  let k = 0;
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) clear[k++] = pairClearance(s, i, j, g);
  const tru: ScaleConfig = { ...scale, readable: false };
  for (;;) {
    let worst = 1;
    let wi = -1;
    let wj = -1;
    k = 0;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++, k++) {
        const c = clear[k]!;
        const rTrue =
          collisionRadius(s.kind[i]!, s.m[i]!, s.rTrue[i]!, tru) +
          collisionRadius(s.kind[j]!, s.m[j]!, s.rTrue[j]!, tru);
        if (MARGIN * rTrue >= c) continue;
        const ratio =
          (MARGIN *
            (collisionRadius(s.kind[i]!, s.m[i]!, s.rTrue[i]!, scale) +
              collisionRadius(s.kind[j]!, s.m[j]!, s.rTrue[j]!, scale))) /
          c;
        if (ratio > worst) {
          worst = ratio;
          wi = i;
          wj = j;
        }
      }
    }
    if (wi < 0) return scale;
    // Step down whichever factor contributes more of this pair's enlarged radius.
    let starPart = 0;
    let bodyPart = 0;
    for (const b of [wi, wj]) {
      const extra =
        collisionRadius(s.kind[b]!, s.m[b]!, s.rTrue[b]!, scale) -
        collisionRadius(s.kind[b]!, s.m[b]!, s.rTrue[b]!, tru);
      if (s.kind[b] === Kind.Star) starPart += extra;
      else bodyPart += extra;
    }
    if (starPart > bodyPart && scale.fStar > 1) scale.fStar = stepDown(scale.fStar);
    else if (scale.fBody > 1) scale.fBody = stepDown(scale.fBody);
    else if (scale.fStar > 1) scale.fStar = stepDown(scale.fStar);
    else return scale;
  }
}
