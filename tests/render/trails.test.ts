import type { BufferGeometry } from 'three';
import { describe, expect, it } from 'vitest';
import type { Keyframe } from '../../src/physics/host';
import { TrailSet } from '../../src/render/trails';

/** Keyframe of one body on a circular orbit of radius a and period P (barycentric frame). */
function circular(t: number, a: number, P: number): Keyframe {
  const w = (2 * Math.PI) / P;
  const v = a * w;
  return {
    t,
    stepIndex: 0,
    topo: 0,
    n: 1,
    id: Uint32Array.of(1),
    kind: Uint8Array.of(0),
    state: Float64Array.of(
      a * Math.cos(w * t),
      a * Math.sin(w * t),
      0,
      -v * Math.sin(w * t),
      v * Math.cos(w * t),
      0,
    ),
    rColl: Float64Array.of(0),
    m: Float64Array.of(0),
  };
}

interface TrailView {
  xyz: Float64Array;
  t: Float64Array;
  head: number;
  count: number;
}

function points(set: TrailSet): [number, number, number][] {
  const tr = (set as unknown as { trails: Map<number, TrailView> }).trails.get(1)!;
  const cap = tr.t.length;
  const out: [number, number, number][] = [];
  for (let k = tr.count - 1; k >= 0; k--) {
    const s = (tr.head - 1 - k + 2 * cap) % cap;
    out.push([tr.xyz[3 * s]!, tr.xyz[3 * s + 1]!, tr.t[s]!]);
  }
  return out;
}

describe('trail sampling', () => {
  it('subdivides coarse keyframes along the orbit (Hermite) and turns ≤ 2° per point', () => {
    const P = 1;
    const set = new TrailSet();
    set.retarget(Uint32Array.of(1), { orbitOf: () => ({ ref: 0, period: P }) });
    // Keyframes 30° apart: a chord polyline would miss the circle by a(1 − cos 15°) = 3.4 %.
    const frames: Keyframe[] = [];
    for (let k = 0; k <= 12; k++) frames.push(circular((k * P) / 12, 1, P));
    set.ingest(frames);
    const pts = points(set);
    expect(pts.length).toBeGreaterThanOrEqual(180);
    let worstR = 0;
    let worstTurn = 0;
    for (let k = 0; k < pts.length; k++) {
      const [x, y] = pts[k]!;
      worstR = Math.max(worstR, Math.abs(Math.hypot(x, y) - 1));
      if (k > 0) {
        const [x0, y0] = pts[k - 1]!;
        // On a circle the velocity turns by the angle the radius vector sweeps.
        worstTurn = Math.max(worstTurn, Math.abs(Math.atan2(x0 * y - y0 * x, x0 * x + y0 * y)));
      }
    }
    // Hermite with 30° spacing: radial error ≈ 1e-4 of a, far below a pixel at any framing.
    expect(worstR).toBeLessThan(2e-4);
    expect(worstTurn).toBeLessThanOrEqual((2.05 * Math.PI) / 180);
  });
});

describe('trail at a merge', () => {
  it('breaks the ribbon where a merge moved the survivor, without a curve across the jump', () => {
    const P = 1;
    const set = new TrailSet();
    set.retarget(Uint32Array.of(1), { orbitOf: () => ({ ref: 0, period: P }) });
    const frames: Keyframe[] = [];
    for (let k = 0; k <= 3; k++) frames.push(circular((k * P) / 12, 1, P));
    // The merge: a new topology, a heavier survivor, displaced to the pair's centre of mass.
    const after = circular((4 * P) / 12, 1.1, P);
    after.topo = 1;
    after.m[0] = 1;
    frames.push(after);
    for (let k = 5; k <= 6; k++) {
      const f = circular((k * P) / 12, 1.1, P);
      f.topo = 1;
      f.m[0] = 1;
      frames.push(f);
    }
    set.ingest(frames);
    const pts = points(set);
    // Every sample lies on one of the two circles: nothing was interpolated across the jump.
    for (const [x, y] of pts) {
      const r = Math.hypot(x, y);
      expect(Math.min(Math.abs(r - 1), Math.abs(r / 1.1 - 1))).toBeLessThan(2e-4);
    }
    const view = set as unknown as { trails: Map<number, { gap: Uint8Array }> };
    const gaps = [...view.trails.get(1)!.gap.subarray(0, pts.length)];
    expect(gaps.filter((g) => g === 1)).toHaveLength(1);
    // The built ribbon has segments on both circles and none joining them.
    set.build(0.5, [0, 0, 10], 1000, (_, out) => {
      out[0] = -1.1;
      out[1] = 0;
      out[2] = 0;
      return true;
    });
    const g = (set as unknown as { geometry: BufferGeometry }).geometry;
    const pos = g.getAttribute('position').array;
    const index = g.getIndex()!.array;
    const radius = (v: number) => Math.hypot(pos[3 * v]!, pos[3 * v + 1]!);
    const kinds = new Set<string>();
    for (let q = 0; q < g.drawRange.count; q += 6) {
      const r0 = radius(index[q]!);
      const r1 = radius(index[q + 2]!);
      expect(Math.abs(r1 - r0)).toBeLessThan(0.01);
      kinds.add(r0 < 1.05 ? 'before' : 'after');
    }
    expect([...kinds].sort()).toEqual(['after', 'before']);
  });
});
