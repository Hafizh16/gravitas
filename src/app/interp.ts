/**
 * Keyframe buffer and cubic Hermite interpolation (PHYSICS §5). Keyframes are exact integrator
 * states at step boundaries; between two of them positions follow the cubic Hermite curve of
 * (x, v) at both ends, which keeps orbits round at high warp where a straight chord would not.
 * At the ends the basis is exactly (1, 0, 0, 0) and (0, 0, 1, 0), so a keyframe time renders
 * the keyframe's position bitwise.
 */
import type { Keyframe } from '../physics/host';

/**
 * Interpolate between keyframes a and b (same topology) at time t into out (x, y, z, vx, vy, vz
 * per body). t outside [a.t, b.t] is clamped.
 */
export function hermite(a: Keyframe, b: Keyframe, t: number, out: Float64Array): void {
  const dt = b.t - a.t;
  let s = dt > 0 ? (t - a.t) / dt : 1;
  if (s < 0) s = 0;
  else if (s > 1) s = 1;
  const s2 = s * s;
  const s3 = s2 * s;
  const h00 = 2 * s3 - 3 * s2 + 1;
  const h10 = s3 - 2 * s2 + s;
  const h01 = -2 * s3 + 3 * s2;
  const h11 = s3 - s2;
  const d00 = 6 * s2 - 6 * s;
  const d10 = 3 * s2 - 4 * s + 1;
  const d01 = -6 * s2 + 6 * s;
  const d11 = 3 * s2 - 2 * s;
  const A = a.state;
  const B = b.state;
  const n = a.n;
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 3; c++) {
      const k = 6 * i + c;
      const pa = A[k]!;
      const pb = B[k]!;
      const va = A[k + 3]!;
      const vb = B[k + 3]!;
      out[k] = h00 * pa + h10 * dt * va + h01 * pb + h11 * dt * vb;
      out[k + 3] = dt > 0 ? (d00 * pa + d01 * pb) / dt + d10 * va + d11 * vb : vb;
    }
  }
}

/** Recent keyframes in time order; samples the state at any time they cover. */
export class KeyframeBuffer {
  readonly frames: Keyframe[] = [];
  constructor(private readonly capacity = 48) {}

  push(f: Keyframe): void {
    const last = this.frames[this.frames.length - 1];
    if (last && f.t < last.t) this.frames.length = 0; // time went back: a new scene or rewind
    this.frames.push(f);
    if (this.frames.length > this.capacity)
      this.frames.splice(0, this.frames.length - this.capacity);
  }

  clear(): void {
    this.frames.length = 0;
  }

  /** Drop keyframes at or after t (a branch replaces the future from t). */
  dropFrom(t: number): void {
    const F = this.frames;
    let k = F.length;
    while (k > 0 && F[k - 1]!.t >= t) k--;
    F.length = k;
  }

  /** The newest keyframe at or before t (the oldest if all are later), or undefined. */
  atOrBefore(t: number): Keyframe | undefined {
    const F = this.frames;
    for (let k = F.length - 1; k >= 0; k--) if (F[k]!.t <= t) return F[k];
    return F[0];
  }

  get latest(): Keyframe | undefined {
    return this.frames[this.frames.length - 1];
  }

  get earliest(): Keyframe | undefined {
    return this.frames[0];
  }

  /**
   * State at time t into out (resized by the caller to 6n of the returned keyframe). Returns the
   * keyframe whose body order out follows, or undefined when empty. Across a topology change
   * the later body set is used from its first keyframe on; before it, the earlier set coasts
   * along its tangent for the remainder of that one step.
   */
  sample(t: number, out: Float64Array): Keyframe | undefined {
    const F = this.frames;
    const n = F.length;
    if (n === 0) return undefined;
    if (t >= F[n - 1]!.t) {
      out.set(F[n - 1]!.state);
      return F[n - 1];
    }
    if (t <= F[0]!.t) {
      out.set(F[0]!.state);
      return F[0];
    }
    let hi = n - 1;
    while (hi > 0 && F[hi - 1]!.t > t) hi--;
    const a = F[hi - 1]!;
    const b = F[hi]!;
    if (a.topo === b.topo) {
      hermite(a, b, t, out);
      return a;
    }
    const dt = t - a.t;
    const S = a.state;
    for (let i = 0; i < a.n; i++) {
      for (let c = 0; c < 3; c++) {
        out[6 * i + c] = S[6 * i + c]! + dt * S[6 * i + c + 3]!;
        out[6 * i + c + 3] = S[6 * i + c + 3]!;
      }
    }
    return a;
  }
}
