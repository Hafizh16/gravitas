/**
 * The render track (DECISIONS D-17): a thinned copy of the keyframes the player has seen, kept
 * on the main thread so that scrubbing the rewind tape shows the past at once, without asking
 * the worker. On release the worker rebuilds the exact state (physics/host.ts).
 *
 * Keyframes are immutable once received, so the track holds references, not copies. It keeps
 * one keyframe per spacing interval plus both sides of every change in the body set, within a
 * memory budget; the oldest are dropped first.
 *
 * When an input branches the history, the keyframes after the branch become the "ghost
 * future" (DESIGN §3.6): the old timeline, shown faintly so the player can compare.
 */
import type { Keyframe } from '../physics/host';
import { hermite } from './interp';

/** Bytes of keyframe state the track may hold (positions dominate). */
export const TRACK_BYTES = 48 * 1024 * 1024;

export class RenderTrack {
  readonly frames: Keyframe[] = [];
  /** The discarded future after the latest branch, oldest first. */
  ghost: Keyframe[] = [];
  private bytes = 0;

  constructor(private readonly budget = TRACK_BYTES) {}

  get start(): number {
    return this.frames.length > 0 ? this.frames[0]!.t : NaN;
  }

  get end(): number {
    return this.frames.length > 0 ? this.frames[this.frames.length - 1]!.t : NaN;
  }

  /**
   * Take keyframes newer than the newest kept one, at least `spacing` apart in simulation time
   * (and always on both sides of a change in the body set).
   */
  add(frames: readonly Keyframe[], spacing: number): void {
    const F = this.frames;
    for (let k = 0; k < frames.length; k++) {
      const f = frames[k]!;
      const last = F[F.length - 1];
      if (last && f.t <= last.t) continue;
      const changed = !!last && last.topo !== f.topo;
      if (changed && k > 0 && frames[k - 1]!.t > last.t && frames[k - 1]!.topo === last.topo) {
        this.keep(frames[k - 1]!); // the last of the old body set
      }
      const prev = F[F.length - 1];
      if (!prev || changed || f.t - prev.t >= spacing) this.keep(f);
    }
    while (this.bytes > this.budget && F.length > 2) this.bytes -= size(F.shift()!);
  }

  /** Drop keyframes the worker can no longer restore (keeping one at or before t). */
  trimBefore(t: number): void {
    const F = this.frames;
    let k = 0;
    while (k + 1 < F.length && F[k + 1]!.t <= t) k++;
    if (k > 0) for (const f of F.splice(0, k)) this.bytes -= size(f);
  }

  private keep(f: Keyframe): void {
    const last = this.frames[this.frames.length - 1];
    if (last && f.t <= last.t) return;
    this.frames.push(f);
    this.bytes += size(f);
  }

  /**
   * State at time t into out (x, y, z, vx, vy, vz per body). Returns the keyframe whose body
   * order out follows, or undefined when the track is empty.
   */
  sample(t: number, out: Float64Array): Keyframe | undefined {
    return sampleFrames(this.frames, t, out);
  }

  /**
   * A branch at t: keyframes at or after t become the ghost future (replacing any earlier
   * ghost), and the track continues from the branch.
   */
  branch(t: number): void {
    const F = this.frames;
    let k = F.length;
    while (k > 0 && F[k - 1]!.t >= t) k--;
    const cut = F.splice(k);
    for (const f of cut) this.bytes -= size(f);
    if (cut.length > 0) this.ghost = cut;
  }

  /** Forget the ghost (the next event happened, or it ran out). */
  clearGhost(): void {
    this.ghost = [];
  }

  clear(): void {
    this.frames.length = 0;
    this.ghost = [];
    this.bytes = 0;
  }
}

function size(f: Keyframe): number {
  return f.state.byteLength + f.rColl.byteLength + f.m.byteLength + f.id.byteLength + 64;
}

/** Hermite sample of a keyframe series (same rules as KeyframeBuffer.sample). */
export function sampleFrames(
  F: readonly Keyframe[],
  t: number,
  out: Float64Array,
): Keyframe | undefined {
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
  // Binary search for the bracketing pair.
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (F[mid]!.t <= t) lo = mid;
    else hi = mid;
  }
  const a = F[lo]!;
  const b = F[hi]!;
  if (a.topo === b.topo) {
    hermite(a, b, t, out);
    return a;
  }
  out.set(a.state);
  return a;
}
