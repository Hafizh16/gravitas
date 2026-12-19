/**
 * Engraved marks for aiming and rewinding (DESIGN §3.1, §3.2, §3.6), drawn in the overlay pass:
 * - the predicted path, coloured and patterned by fate so it reads without colour vision, and
 *   fading toward its horizon;
 * - a faint polar grid in the reference plane while aiming, like the rete of an astrolabe;
 * - the ghost future after a branch: the old timeline's paths, dotted and faint.
 */
import type { PerspectiveCamera } from 'three';
import type { Vec3 } from '../app/aim';
import { cross, perpendicular, unit } from '../app/aim';
import type { PredictionMsg } from '../physics/host';
import { Fate } from '../physics/predict';
import { color, linearRgb } from '../ui/tokens';
import { LineBatch, type LineStyle } from './lines';

const style = (token: string, opacity: number, width: number, dash = 0, gap = 0): LineStyle => ({
  color: linearRgb(token),
  opacity,
  width,
  dash,
  gap,
});

/** Fate → line style (DESIGN §3.2): bone solid, steel long dash, verdigris dotted, vermilion. */
export const FATE_STYLE: Record<number, LineStyle> = {
  [Fate.Pending]: style(color.bone100, 0.9, 1.5),
  [Fate.Bound]: style(color.bone100, 0.9, 1.5),
  [Fate.Eccentric]: style(color.fateEccentric, 0.95, 1.5, 9, 6),
  [Fate.Escape]: style(color.fateEscape, 0.95, 1.75, 1.75, 4.5),
  [Fate.Collision]: style(color.vermilion500, 0.95, 1.5),
};
/** The ghost hand's demonstration path: engraved dots (DESIGN §2). */
export const GHOST_HAND_STYLE = style(color.bone300, 0.7, 1.5, 1.5, 5);
const GRID = style(color.bone100, 0.11, 1);
const GRID_AXIS = style(color.bone100, 0.16, 1);
const GHOST = style(color.bone300, 0.4, 1.25, 2, 5);

const RING_SEGMENTS = 128;
const RADIALS = 12;
const MAX_RINGS = 8;

export class Marks {
  readonly lines = new LineBatch();
  private readonly ring = new Float64Array(3 * (RING_SEGMENTS + 1));
  private readonly spoke = new Float64Array(6);
  private readonly zero = [0, 0, 0];
  private ghostPts = new Float64Array(3 * 256);
  // The path being drawn, for fade (a bound method, so drawing allocates no closure).
  private fadeP: PredictionMsg | null = null;
  private fadeSpan = 1;

  setViewport(widthCss: number, heightCss: number, pixelRatio: number): void {
    this.lines.setViewport(widthCss, heightCss, pixelRatio);
  }

  begin(camera: PerspectiveCamera, cam: ArrayLike<number>): void {
    this.lines.begin(camera, cam);
  }

  end(): void {
    this.lines.end();
  }

  /**
   * A predicted path, drawn about `origin` (the frame's position at the throw time), split into
   * runs of equal fate so the colour changes where the fate does. `override` draws every run
   * in one style (the ghost hand); `count` draws only the first points (the ghost hand's path
   * growing).
   */
  path(p: PredictionMsg, origin: Vec3, override?: LineStyle, count = p.n): void {
    const n = Math.min(p.n, Math.floor(count));
    if (n < 2) return;
    this.fadeP = p;
    this.fadeSpan = Number.isFinite(p.horizon) ? p.horizon : Math.max(p.tEnd - p.t0, 1e-30);
    let along = 0;
    let from = 0;
    for (let k = 1; k < n; k++) {
      const end = k === n - 1 || p.fates[k + 1] !== p.fates[k];
      if (!end) continue;
      const st = override ?? FATE_STYLE[p.fates[k]!]!;
      along = this.lines.polyline(p.path, 4, 1, from, k, origin, st, along, this.fade);
      from = k;
    }
    this.fadeP = null;
  }

  /** Fades toward the horizon; an escape fades further, as it leaves for good. */
  private readonly fade = (k: number): number => {
    const p = this.fadeP!;
    const u = Math.min(1, Math.max(0, (p.path[4 * k]! - p.t0) / this.fadeSpan));
    return 1 - (p.fates[k] === Fate.Escape ? 0.85 : 0.6) * u;
  };

  /** Polar grid in the plane through `center` with normal `n`, out past radius r. */
  grid(center: Vec3, n: Vec3, r: number): void {
    if (!(r > 0)) return;
    const step = niceStep(r / 2);
    const rings = Math.min(MAX_RINGS, Math.ceil((1.6 * r) / step));
    const e1 = perpendicular(n);
    const e2 = unit(cross(n, e1));
    const R = this.ring;
    for (let k = 1; k <= rings; k++) {
      const rk = k * step;
      for (let s = 0; s <= RING_SEGMENTS; s++) {
        const a = (2 * Math.PI * s) / RING_SEGMENTS;
        const c = Math.cos(a) * rk;
        const d = Math.sin(a) * rk;
        R[3 * s] = c * e1[0] + d * e2[0];
        R[3 * s + 1] = c * e1[1] + d * e2[1];
        R[3 * s + 2] = c * e1[2] + d * e2[2];
      }
      this.lines.polyline(R, 3, 0, 0, RING_SEGMENTS, center, GRID);
    }
    const outer = rings * step;
    const S = this.spoke;
    for (let k = 0; k < RADIALS; k++) {
      const a = (2 * Math.PI * k) / RADIALS;
      const c = Math.cos(a);
      const d = Math.sin(a);
      const inner = step * 0.25;
      for (let j = 0; j < 2; j++) {
        const rr = j === 0 ? inner : outer;
        S[3 * j] = rr * (c * e1[0] + d * e2[0]);
        S[3 * j + 1] = rr * (c * e1[1] + d * e2[1]);
        S[3 * j + 2] = rr * (c * e1[2] + d * e2[2]);
      }
      this.lines.polyline(S, 3, 0, 0, 1, center, k % 3 === 0 ? GRID_AXIS : GRID);
    }
  }

  /**
   * One body's ghost path: points (world AU, stride 3) from the ghost timeline, starting at the
   * present.
   */
  ghost(points: Float64Array, count: number): void {
    if (count < 2) return;
    this.lines.polyline(points, 3, 0, 0, count - 1, this.zero, GHOST);
  }

  /** Scratch buffer for ghost paths of up to `count` points. */
  ghostBuffer(count: number): Float64Array {
    if (this.ghostPts.length < 3 * count) this.ghostPts = new Float64Array(6 * count);
    return this.ghostPts;
  }
}

/** 1, 2 or 5 × 10ᵏ at or below x. */
export function niceStep(x: number): number {
  const p = Math.pow(10, Math.floor(Math.log10(x)));
  const m = x / p;
  return (m >= 5 ? 5 : m >= 2 ? 2 : 1) * p;
}
