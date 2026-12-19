/**
 * A batch of engraved overlay polylines, rebuilt each frame they change: the prediction path,
 * the aiming plane grid and the ghost future (DESIGN §3.1, §3.2, §3.6). Points arrive in
 * float64 world coordinates and are made camera-relative before they reach the GPU (render
 * rule 2). Dash patterns are measured in screen pixels along the projected line. Buffers grow
 * to the largest batch seen and are reused.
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
  Vector3,
  type PerspectiveCamera,
} from 'three';
import { LINE } from './shaders';

export interface LineStyle {
  /** Linear-light RGB. */
  color: readonly [number, number, number];
  opacity: number;
  /** Line width in CSS px. */
  width: number;
  /** Dash and gap lengths in CSS px; dash 0 draws solid. */
  dash: number;
  gap: number;
}

const ATTRS = [
  ['position', 3],
  ['prev', 3],
  ['next', 3],
  ['side', 1],
  ['alpha', 1],
  ['color', 3],
  ['dash', 2],
  ['along', 1],
  ['width', 1],
] as const;
type AttrName = (typeof ATTRS)[number][0];

export class LineBatch {
  readonly mesh: Mesh;
  private readonly geometry = new BufferGeometry();
  private readonly material: ShaderMaterial;
  private capacity = 0;
  private readonly arrays = {} as Record<AttrName, Float32Array>;
  private index = new Uint32Array(0);
  private v = 0;
  private ni = 0;
  // Frame context.
  private camera: PerspectiveCamera | null = null;
  private readonly cam = new Float64Array(3);
  private width = 1;
  private height = 1;
  private readonly tmp = new Vector3();
  /** Screen position (CSS px) of the previous point, for dash lengths. */
  private sx = 0;
  private sy = 0;
  /** Screen position (CSS px) of the latest point, written by screen(). */
  private tsx = 0;
  private tsy = 0;

  constructor() {
    this.material = new ShaderMaterial({
      vertexShader: LINE.vertex,
      fragmentShader: LINE.fragment,
      uniforms: {
        uResolution: { value: new Vector2(1, 1) },
        uPixelRatio: { value: 1 },
      },
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: NormalBlending,
      side: DoubleSide,
    });
    this.mesh = new Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.ensure(1024);
  }

  setViewport(widthCss: number, heightCss: number, pixelRatio: number): void {
    (this.material.uniforms.uResolution!.value as Vector2).set(
      widthCss * pixelRatio,
      heightCss * pixelRatio,
    );
    this.material.uniforms.uPixelRatio!.value = pixelRatio;
    this.width = widthCss;
    this.height = heightCss;
  }

  /** Start a new batch for this camera (float64 position `cam`). */
  begin(camera: PerspectiveCamera, cam: ArrayLike<number>): void {
    this.camera = camera;
    this.cam[0] = cam[0]!;
    this.cam[1] = cam[1]!;
    this.cam[2] = cam[2]!;
    this.v = 0;
    this.ni = 0;
  }

  /**
   * Add points [from, to] of a polyline (xyz stride 3, world AU, offset added to each). The dash
   * pattern starts `along` px into its cycle; returns the length drawn (CSS px), so a run in a
   * new style can continue the pattern. alphaAt gives each point's opacity factor.
   */
  polyline(
    xyz: ArrayLike<number>,
    stride: number,
    first: number,
    from: number,
    to: number,
    offset: ArrayLike<number>,
    style: LineStyle,
    along = 0,
    alphaAt?: (k: number) => number,
  ): number {
    const m = to - from + 1;
    if (m < 2) return along;
    this.ensure(this.v + 2 * m);
    const A = this.arrays;
    const ox = offset[0]! - this.cam[0]!;
    const oy = offset[1]! - this.cam[1]!;
    const oz = offset[2]! - this.cam[2]!;
    const start = this.v;
    let dist = along;
    for (let k = from; k <= to; k++) {
      const kp = k > from ? k - 1 : k;
      const kn = k < to ? k + 1 : k;
      const b = first + stride * k;
      const x = xyz[b]! + ox;
      const y = xyz[b + 1]! + oy;
      const z = xyz[b + 2]! + oz;
      this.screen(x, y, z);
      if (k > from) dist += Math.hypot(this.tsx - this.sx, this.tsy - this.sy);
      this.sx = this.tsx;
      this.sy = this.tsy;
      const a = style.opacity * (alphaAt ? alphaAt(k) : 1);
      const bp = first + stride * kp;
      const bn = first + stride * kn;
      for (let s = -1; s <= 1; s += 2) {
        const v = this.v++;
        A.position[3 * v] = x;
        A.position[3 * v + 1] = y;
        A.position[3 * v + 2] = z;
        A.prev[3 * v] = xyz[bp]! + ox;
        A.prev[3 * v + 1] = xyz[bp + 1]! + oy;
        A.prev[3 * v + 2] = xyz[bp + 2]! + oz;
        A.next[3 * v] = xyz[bn]! + ox;
        A.next[3 * v + 1] = xyz[bn + 1]! + oy;
        A.next[3 * v + 2] = xyz[bn + 2]! + oz;
        A.side[v] = s;
        A.alpha[v] = a;
        A.color[3 * v] = style.color[0];
        A.color[3 * v + 1] = style.color[1];
        A.color[3 * v + 2] = style.color[2];
        A.dash[2 * v] = style.dash;
        A.dash[2 * v + 1] = style.gap;
        A.along[v] = dist;
        A.width[v] = style.width;
      }
    }
    const ix = this.index;
    for (let k = 0; k < m - 1; k++) {
      const a = start + 2 * k;
      ix[this.ni++] = a;
      ix[this.ni++] = a + 1;
      ix[this.ni++] = a + 2;
      ix[this.ni++] = a + 1;
      ix[this.ni++] = a + 3;
      ix[this.ni++] = a + 2;
    }
    return dist;
  }

  /** Upload the batch. */
  end(): void {
    const g = this.geometry;
    for (const [name] of ATTRS) upload(g.getAttribute(name) as BufferAttribute, this.v);
    upload(g.getIndex()!, this.ni);
    g.setDrawRange(0, this.ni);
  }

  private screen(x: number, y: number, z: number): void {
    const p = this.tmp.set(x, y, z).project(this.camera!);
    this.tsx = ((p.x + 1) / 2) * this.width;
    this.tsy = ((1 - p.y) / 2) * this.height;
  }

  private ensure(verts: number): void {
    if (verts <= this.capacity) return;
    const cap = Math.max(1024, 2 * verts);
    const old = this.arrays;
    const g = this.geometry;
    g.dispose();
    for (const [name, size] of ATTRS) {
      const a = new Float32Array(size * cap);
      if (old[name]) a.set(old[name].subarray(0, size * this.v));
      this.arrays[name] = a;
      const attr = new BufferAttribute(a, size);
      attr.setUsage(DynamicDrawUsage);
      g.setAttribute(name, attr);
    }
    const ix = new Uint32Array(3 * cap);
    ix.set(this.index.subarray(0, this.ni));
    this.index = ix;
    const ia = new BufferAttribute(ix, 1);
    ia.setUsage(DynamicDrawUsage);
    g.setIndex(ia);
    this.capacity = cap;
  }
}

function upload(a: BufferAttribute, count: number): void {
  a.clearUpdateRanges();
  if (count === 0) return;
  a.addUpdateRange(0, count * a.itemSize);
  a.needsUpdate = true;
}
