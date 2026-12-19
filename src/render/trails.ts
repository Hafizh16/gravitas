/**
 * Fading ribbon trails (DESIGN §4.6): one orbit of each body, sampled from exact keyframes, so
 * a trail has the same shape at any warp. A body's trail is kept relative to its primary when
 * the primary is a body (a moon draws its orbit around the moving planet), and in the
 * barycentric frame otherwise (stars of a figure-eight draw the figure-eight).
 */
import {
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  DynamicDrawUsage,
  Mesh,
  NormalBlending,
  ShaderMaterial,
  Vector2,
} from 'three';
import type { Keyframe } from '../physics/host';
import { linearRgb, color } from '../ui/tokens';
import { RIBBON } from './shaders';

/**
 * Sampling: a point is kept when 1/SAMPLES_PER_ORBIT of the trail's duration has passed or the
 * direction of motion has turned by MAX_TURN, whichever comes first, so a pericentre passage or
 * a close encounter is as smooth as the rest. Between keyframes, points come from the same
 * cubic Hermite the renderer interpolates with. One orbit needs at most 200 + 180 points.
 */
const CAPACITY = 512;
const SAMPLES_PER_ORBIT = 200;
const MAX_TURN = (2 * Math.PI) / 180;
const COS_MAX_TURN = Math.cos(MAX_TURN);
/** At most this many Hermite points between two keyframes. */
const MAX_SUBDIVISION = 16;
/** Trail length for bodies with no bound orbit (yr). */
export const DEFAULT_TRAIL_YR = 1;

class Trail {
  readonly xyz = new Float64Array(3 * CAPACITY);
  readonly t = new Float64Array(CAPACITY);
  /** 1 where the ribbon does not join this sample to the one before (a merge moved the body). */
  readonly gap = new Uint8Array(CAPACITY);
  head = 0;
  count = 0;
  lastT = -Infinity;
  /** Velocity (relative to the reference) at the last kept point. */
  readonly lastV = new Float64Array(3);
  /** Primary body id the samples are relative to; 0 for the barycentric frame. */
  ref = 0;
  /** Trail duration (yr): one orbital period, or the default. */
  duration = DEFAULT_TRAIL_YR;

  /** Whether a point at time t moving along v is due (time or turning criterion). */
  due(t: number, vx: number, vy: number, vz: number): boolean {
    if (t <= this.lastT) return false;
    if (t - this.lastT >= this.duration / SAMPLES_PER_ORBIT) return true;
    const a = this.lastV;
    const dot = a[0]! * vx + a[1]! * vy + a[2]! * vz;
    const n2 = (a[0]! * a[0]! + a[1]! * a[1]! + a[2]! * a[2]!) * (vx * vx + vy * vy + vz * vz);
    return dot < COS_MAX_TURN * Math.sqrt(n2);
  }

  push(
    t: number,
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    gap = 0,
  ): void {
    this.lastV[0] = vx;
    this.lastV[1] = vy;
    this.lastV[2] = vz;
    const k = this.head;
    this.xyz[3 * k] = x;
    this.xyz[3 * k + 1] = y;
    this.xyz[3 * k + 2] = z;
    this.t[k] = t;
    this.gap[k] = gap;
    this.head = (k + 1) % CAPACITY;
    if (this.count < CAPACITY) this.count++;
    this.lastT = t;
  }

  clear(): void {
    this.count = 0;
    this.head = 0;
    this.lastT = -Infinity;
  }

  /** Forget samples after time t (the history was rewound or branched there). */
  cut(t: number): void {
    while (this.count > 0) {
      const last = (this.head - 1 + CAPACITY) % CAPACITY;
      if (this.t[last]! <= t) break;
      this.head = last;
      this.count--;
    }
    this.lastT = this.count > 0 ? this.t[(this.head - 1 + CAPACITY) % CAPACITY]! : -Infinity;
    // The direction at the cut is unknown; the time criterion takes the next sample.
    this.lastV.fill(0);
  }
}

export interface TrailFrame {
  /** Primary id and orbital period (yr; 0 if unbound) per body id. */
  orbitOf(id: number): { ref: number; period: number };
}

export class TrailSet {
  readonly mesh: Mesh;
  private readonly trails = new Map<number, Trail>();
  private readonly geometry = new BufferGeometry();
  readonly material: ShaderMaterial;
  private vertexCapacity = 0;
  private pos = new Float32Array(0);
  private prev = new Float32Array(0);
  private next = new Float32Array(0);
  private side = new Float32Array(0);
  private alpha = new Float32Array(0);
  private index = new Uint32Array(0);
  private readonly pts = new Float64Array(3 * (CAPACITY + 1));
  private readonly ages = new Float64Array(CAPACITY + 1);
  private readonly gaps = new Uint8Array(CAPACITY + 1);
  private readonly headPos = new Float64Array(3);
  private readonly origin = new Float64Array(3);
  private lastKeyT = -Infinity;
  private prevKey: Keyframe | null = null;
  private readonly relA = new Float64Array(6);
  private readonly relB = new Float64Array(6);
  private readonly pt = new Float64Array(6);

  constructor() {
    this.material = new ShaderMaterial({
      vertexShader: RIBBON.vertex,
      fragmentShader: RIBBON.fragment,
      uniforms: {
        uResolution: { value: new Vector2(1, 1) },
        uWidth: { value: 1.5 },
        uColor: { value: linearRgb(color.bone300) },
        uOpacity: { value: 0.55 },
      },
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: NormalBlending,
      // A projected trail can fold back across itself, so either winding may face the camera.
      side: DoubleSide,
    });
    this.mesh = new Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
  }

  setViewport(widthPx: number, heightPx: number, pixelRatio: number): void {
    (this.material.uniforms.uResolution!.value as Vector2).set(widthPx, heightPx);
    this.material.uniforms.uWidth!.value = 1.5 * pixelRatio;
  }

  clear(): void {
    this.trails.clear();
    this.lastKeyT = -Infinity;
    this.prevKey = null;
  }

  /** Time of the newest keyframe taken in. */
  get lastT(): number {
    return this.lastKeyT;
  }

  /**
   * The history jumped to time t (rewind, or an input in the past): drop later samples so the
   * trails retrace, and take keyframes from t on again.
   */
  cut(t: number): void {
    if (t >= this.lastKeyT) return;
    for (const tr of this.trails.values()) tr.cut(t);
    this.lastKeyT = t;
    this.prevKey = null;
  }

  /** Update reference frames and durations (called a few times per second). */
  retarget(ids: ArrayLike<number>, frame: TrailFrame): void {
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i]!;
      let tr = this.trails.get(id);
      if (!tr) {
        tr = new Trail();
        this.trails.set(id, tr);
      }
      const { ref, period } = frame.orbitOf(id);
      if (ref !== tr.ref) {
        tr.clear();
        tr.ref = ref;
      }
      tr.duration = period > 0 ? period : DEFAULT_TRAIL_YR;
    }
  }

  /** Append samples from keyframes newer than those already consumed. */
  ingest(frames: readonly Keyframe[]): void {
    const a = this.relA;
    const b = this.relB;
    for (const f of frames) {
      if (f.t <= this.lastKeyT) continue;
      const p = this.prevKey;
      this.lastKeyT = f.t;
      this.prevKey = f;
      for (let i = 0; i < f.n; i++) {
        const tr = this.trails.get(f.id[i]!);
        if (!tr) continue;
        if (!relative(f, i, tr.ref, b)) continue;
        // Previous state of the same body, if the previous keyframe has it.
        const j = p ? (p.topo === f.topo ? i : indexOf(p.id, f.id[i]!, p.n)) : -1;
        // A merge put the survivor at the pair's centre of mass: no curve joins the two states.
        if (p && j >= 0 && p.topo !== f.topo && p.m[j] !== f.m[i]) {
          if (f.t > tr.lastT) tr.push(f.t, b[0]!, b[1]!, b[2]!, b[3]!, b[4]!, b[5]!, 1);
          continue;
        }
        if (!p || j < 0 || p.id[j] !== f.id[i] || !relative(p, j, tr.ref, a)) {
          if (tr.due(f.t, b[3]!, b[4]!, b[5]!))
            tr.push(f.t, b[0]!, b[1]!, b[2]!, b[3]!, b[4]!, b[5]!);
          continue;
        }
        const h = f.t - p.t;
        const dot = a[3]! * b[3]! + a[4]! * b[4]! + a[5]! * b[5]!;
        const na = Math.hypot(a[3]!, a[4]!, a[5]!);
        const nb = Math.hypot(b[3]!, b[4]!, b[5]!);
        const turn = na > 0 && nb > 0 ? Math.acos(Math.min(1, Math.max(-1, dot / (na * nb)))) : 0;
        const m = Math.min(MAX_SUBDIVISION, Math.max(1, Math.ceil(turn / MAX_TURN)));
        for (let k = 1; k <= m; k++) {
          const s = k / m;
          const s2 = s * s;
          const s3 = s2 * s;
          // Cubic Hermite basis and its derivative (per unit s).
          const h00 = 2 * s3 - 3 * s2 + 1;
          const h10 = s3 - 2 * s2 + s;
          const h01 = -2 * s3 + 3 * s2;
          const h11 = s3 - s2;
          const d00 = 6 * s2 - 6 * s;
          const d10 = 3 * s2 - 4 * s + 1;
          const d01 = -d00;
          const d11 = 3 * s2 - 2 * s;
          const x = this.pt;
          for (let c = 0; c < 3; c++) {
            x[c] = h00 * a[c]! + h10 * h * a[3 + c]! + h01 * b[c]! + h11 * h * b[3 + c]!;
            x[3 + c] = (d00 * a[c]! + d10 * h * a[3 + c]! + d01 * b[c]! + d11 * h * b[3 + c]!) / h;
          }
          const t = p.t + s * h;
          if (tr.due(t, x[3]!, x[4]!, x[5]!)) tr.push(t, x[0]!, x[1]!, x[2]!, x[3]!, x[4]!, x[5]!);
        }
      }
    }
  }

  /** Drop trails of bodies that no longer exist. */
  prune(ids: ArrayLike<number>): void {
    const live = new Set<number>();
    for (let i = 0; i < ids.length; i++) live.add(ids[i]!);
    for (const id of this.trails.keys()) if (!live.has(id)) this.trails.delete(id);
  }

  /**
   * Rebuild the ribbon geometry, camera-relative, ending at each body's current (interpolated)
   * position. positionOf writes a body's position into out and returns false for bodies not
   * present at render time. pxPerRad converts angles to screen pixels: samples closer than half
   * a pixel to the previous one are skipped (their extrusion direction would be noise), and a
   * trail whose whole extent is under a pixel is not drawn (a ribbon would show as a stub
   * across the body).
   */
  build(
    tNow: number,
    cam: ArrayLike<number>,
    pxPerRad: number,
    positionOf: (id: number, out: Float64Array) => boolean,
  ): void {
    let verts = 0;
    for (const tr of this.trails.values()) verts += 2 * (tr.count + 1);
    this.ensure(verts);
    const pts = this.pts;
    const ages = this.ages;
    const gaps = this.gaps;
    const head = this.headPos;
    const origin = this.origin;
    let v = 0;
    let ni = 0;
    for (const [id, tr] of this.trails) {
      if (tr.count === 0 || !positionOf(id, head)) continue;
      let ox = -cam[0]!;
      let oy = -cam[1]!;
      let oz = -cam[2]!;
      if (tr.ref !== 0) {
        if (!positionOf(tr.ref, origin)) continue;
        ox += origin[0]!;
        oy += origin[1]!;
        oz += origin[2]!;
      }
      const hx = head[0]! - cam[0]!;
      const hy = head[1]! - cam[1]!;
      const hz = head[2]! - cam[2]!;
      // Oldest to newest within the duration, then the live head.
      let m = 0;
      let extent2 = 0;
      // A gap on a sample that is skipped moves to the next sample kept.
      let gap = 0;
      for (let k = tr.count - 1; k >= 0; k--) {
        const slot = (tr.head - 1 - k + 2 * CAPACITY) % CAPACITY;
        const age = tNow - tr.t[slot]!;
        if (age > tr.duration || age < 0) continue;
        gap |= tr.gap[slot]!;
        const x = tr.xyz[3 * slot]! + ox;
        const y = tr.xyz[3 * slot + 1]! + oy;
        const z = tr.xyz[3 * slot + 2]! + oz;
        if (m > 0 && !apart(pts, m - 1, x, y, z, pxPerRad)) continue;
        pts[3 * m] = x;
        pts[3 * m + 1] = y;
        pts[3 * m + 2] = z;
        ages[m] = age;
        gaps[m] = m > 0 ? gap : 0;
        gap = 0;
        const ex = x - hx;
        const ey = y - hy;
        const ez = z - hz;
        extent2 = Math.max(extent2, ex * ex + ey * ey + ez * ez);
        m++;
      }
      // The live head replaces a last sample too close to it, and inherits its gap.
      let headGap = 0;
      if (m > 0 && !apart(pts, m - 1, hx, hy, hz, pxPerRad)) headGap = gaps[--m]!;
      pts[3 * m] = hx;
      pts[3 * m + 1] = hy;
      pts[3 * m + 2] = hz;
      ages[m] = 0;
      gaps[m] = m > 0 ? headGap : 0;
      m++;
      if (m < 2) continue;
      const hd = Math.sqrt(hx * hx + hy * hy + hz * hz);
      if (Math.sqrt(extent2) * pxPerRad < hd) continue;
      const start = v;
      for (let k = 0; k < m; k++) {
        // Neighbours across a gap belong to another strip: extrude from this point alone.
        const kp = k > 0 && gaps[k] === 0 ? k - 1 : k;
        const kn = k < m - 1 && gaps[k + 1] === 0 ? k + 1 : k;
        const u = 1 - ages[k]! / tr.duration;
        const a = u * u;
        for (let s = -1; s <= 1; s += 2) {
          for (let c = 0; c < 3; c++) {
            this.pos[3 * v + c] = pts[3 * k + c]!;
            this.prev[3 * v + c] = pts[3 * kp + c]!;
            this.next[3 * v + c] = pts[3 * kn + c]!;
          }
          this.side[v] = s;
          this.alpha[v] = a;
          v++;
        }
      }
      for (let k = 0; k < m - 1; k++) {
        if (gaps[k + 1] !== 0) continue;
        const a = start + 2 * k;
        const ix = this.index;
        ix[ni++] = a;
        ix[ni++] = a + 1;
        ix[ni++] = a + 2;
        ix[ni++] = a + 1;
        ix[ni++] = a + 3;
        ix[ni++] = a + 2;
      }
    }
    const g = this.geometry;
    for (const name of ATTRIBUTES) upload(g.getAttribute(name) as BufferAttribute, v);
    upload(g.getIndex()!, ni);
    g.setDrawRange(0, ni);
  }

  private ensure(verts: number): void {
    if (verts <= this.vertexCapacity && this.vertexCapacity > 0) return;
    const cap = Math.max(1024, 2 * verts);
    this.vertexCapacity = cap;
    this.pos = new Float32Array(3 * cap);
    this.prev = new Float32Array(3 * cap);
    this.next = new Float32Array(3 * cap);
    this.side = new Float32Array(cap);
    this.alpha = new Float32Array(cap);
    this.index = new Uint32Array(3 * cap);
    const g = this.geometry;
    g.dispose();
    g.setAttribute('position', dynamic(new BufferAttribute(this.pos, 3)));
    g.setAttribute('prev', dynamic(new BufferAttribute(this.prev, 3)));
    g.setAttribute('next', dynamic(new BufferAttribute(this.next, 3)));
    g.setAttribute('side', dynamic(new BufferAttribute(this.side, 1)));
    g.setAttribute('alpha', dynamic(new BufferAttribute(this.alpha, 1)));
    g.setIndex(dynamic(new BufferAttribute(this.index, 1)));
  }
}

const ATTRIBUTES = ['position', 'prev', 'next', 'side', 'alpha'] as const;

function dynamic(a: BufferAttribute): BufferAttribute {
  a.setUsage(DynamicDrawUsage);
  return a;
}

/** Upload only the first `count` items of an attribute. */
function upload(a: BufferAttribute, count: number): void {
  a.clearUpdateRanges();
  if (count === 0) return;
  a.addUpdateRange(0, count * a.itemSize);
  a.needsUpdate = true;
}

/** Whether (x, y, z) is at least half a pixel from point k of pts, all camera-relative. */
function apart(pts: Float64Array, k: number, x: number, y: number, z: number, pxPerRad: number) {
  const dx = x - pts[3 * k]!;
  const dy = y - pts[3 * k + 1]!;
  const dz = z - pts[3 * k + 2]!;
  const d2 = x * x + y * y + z * z;
  const s2 = dx * dx + dy * dy + dz * dz;
  return 4 * s2 * pxPerRad * pxPerRad >= d2;
}

function indexOf(ids: Uint32Array, id: number, n: number): number {
  for (let k = 0; k < n; k++) if (ids[k] === id) return k;
  return -1;
}

/**
 * State (position, velocity) of body i of keyframe f relative to body `ref` (0: none) into out.
 * False if the reference is not in the keyframe.
 */
function relative(f: Keyframe, i: number, ref: number, out: Float64Array): boolean {
  const S = f.state;
  for (let c = 0; c < 6; c++) out[c] = S[6 * i + c]!;
  if (ref === 0) return true;
  const j = indexOf(f.id, ref, f.n);
  if (j < 0) return false;
  for (let c = 0; c < 6; c++) out[c] = out[c]! - S[6 * j + c]!;
  return true;
}
