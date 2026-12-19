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
