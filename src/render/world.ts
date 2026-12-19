/**
 * The rendered world: per-body meshes (limb-darkened stars, lit planets), position glyphs for
 * bodies too small to see, trails and the starfield. Everything is placed camera-relative each
 * frame from float64 positions (floating origin, DESIGN §3.4).
 *
 * Two scenes: `world` is HDR (tone-mapped, emissives bloom); `overlay` holds the engraved
 * marks (trails, glyphs), drawn after tone mapping in exact token colours and depth-tested
 * against the bodies.
 */
import {
  BufferAttribute,
  BufferGeometry,
  Mesh,
  Points,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  Vector3,
} from 'three';
import type { SceneAnalysis } from '../app/analysis';
import { Kind } from '../physics/bodies';
import type { BodyMeta } from '../physics/host';
import { effectiveTemperature, stellarLuminosity } from '../physics/stars';
import { color, linearRgb } from '../ui/tokens';
import { BlackbodyLut } from './blackbody';
import type { CameraRig } from './camera';
import type { PickTarget } from './controls';
import { exposure, surfaceLook } from './palette';
import { GLYPH, PLANET, STAR } from './shaders';
import { makeStarfield } from './starfield';
import { Marks } from './marks';
import { TrailSet } from './trails';
import type { Label } from '../ui/labels';

/** Layer used to draw bodies into the depth buffer before the overlay. */
export const BODY_LAYER = 1;
const MAX_BODIES = 300;
const MAX_LIGHTS = 4;
/** Discs smaller than this radius (CSS px) are marked by a glyph. */
const GLYPH_BELOW_PX = 3.5;
/** Solar surface brightness in HDR before metering (DECISIONS D-36). */
const STAR_SURFACE = 1.6;
/**
 * Metering (D-36): exposure falls from 1 to METER_MIN as stars cover METER_FROM … METER_TO of the
 * frame, so a star filling the view shows its limb-darkened surface (centre ≈ 0.85, inside the
 * tone curve's linear range) while a distant one is bright enough to glare. Adapts with time
 * constant METER_TAU_S, like an eye or a camera's auto-exposure.
 */
const METER_MIN = 0.53;
const METER_FROM = 0.003;
const METER_TO = 0.08;
const METER_TAU_S = 0.6;

interface BodyView {
  id: number;
  kind: number;
  mesh: Mesh;
  material: ShaderMaterial;
  radius: number;
  name: string;
  /** Stars: luminance-normalised colour and luminosity (L☉). */
  starRgb: [number, number, number];
  lum: number;
  lookTeq: number;
  mass: number;
  /** Stars: surface brightness before metering. */
  surface: number;
}

export class World {
  readonly world = new Scene();
  readonly overlay = new Scene();
  readonly lut = new BlackbodyLut();
  readonly trails = new TrailSet();
  /** Aiming and rewind marks (prediction, plane grid, ghost future). */
  readonly marks = new Marks();
  readonly starfield;
  readonly labels: Label[] = [];
  private readonly labelPool: Label[] = [];
  /** Screen positions of all bodies this frame, for picking. */
  readonly picks: PickTarget[] = [];
  /** Body id the camera follows, drawn in brass. */
  focusId = 0;
  private readonly views = new Map<number, BodyView>();
  private readonly sphere = new SphereGeometry(1, 96, 64);
  private readonly glyphs: Points;
  private readonly gPos = new Float32Array(3 * MAX_BODIES);
  private readonly gSize = new Float32Array(MAX_BODIES);
  private readonly gAlpha = new Float32Array(MAX_BODIES);
  private readonly gColor = new Float32Array(3 * MAX_BODIES);
  private readonly glyphMaterial: ShaderMaterial;
  private nameOf: (id: number, flags: number) => string = () => '';
  private metaTopo = -1;
  private readonly tmp = new Vector3();
  /** Per-frame scratch, kept to avoid garbage at 60 fps. */
  private readonly indexOf = new Map<number, number>();
  private readonly starIdx = new Int32Array(MAX_LIGHTS);
  private readonly starView: (BodyView | null)[] = new Array<BodyView | null>(MAX_LIGHTS).fill(
    null,
  );
  private readonly flux = new Float64Array(MAX_LIGHTS);
  private readonly bone = linearRgb(color.bone100);
  private readonly brass = linearRgb(color.brass400);
  private frameState: Float64Array<ArrayBufferLike> = new Float64Array(0);
  /** Current metered exposure and the wall-clock time it was last advanced (s). */
  exposure = 1;
  private meterTimeS = NaN;
  private readonly positionOf = (id: number, out: Float64Array): boolean => {
    const i = this.indexOf.get(id);
    if (i === undefined) return false;
    out[0] = this.frameState[6 * i]!;
    out[1] = this.frameState[6 * i + 1]!;
    out[2] = this.frameState[6 * i + 2]!;
    return true;
  };

  constructor() {
    this.starfield = makeStarfield(this.lut);
    this.world.add(this.starfield);
    this.overlay.add(this.trails.mesh);
    this.overlay.add(this.marks.lines.mesh);
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(this.gPos, 3));
    g.setAttribute('aSize', new BufferAttribute(this.gSize, 1));
    g.setAttribute('aAlpha', new BufferAttribute(this.gAlpha, 1));
    g.setAttribute('aColor', new BufferAttribute(this.gColor, 3));
    this.glyphMaterial = new ShaderMaterial({
      vertexShader: GLYPH.vertex,
      fragmentShader: GLYPH.fragment,
      uniforms: { uPixelRatio: { value: 1 } },
      transparent: true,
      depthWrite: false,
      depthTest: true,
    });
    this.glyphs = new Points(g, this.glyphMaterial);
    this.glyphs.frustumCulled = false;
    this.overlay.add(this.glyphs);
  }

  setViewport(widthCss: number, heightCss: number, pixelRatio: number): void {
    this.trails.setViewport(widthCss * pixelRatio, heightCss * pixelRatio, pixelRatio);
    this.marks.setViewport(widthCss, heightCss, pixelRatio);
    this.glyphMaterial.uniforms.uPixelRatio!.value = pixelRatio;
    (this.starfield.material as ShaderMaterial).uniforms.uPixelRatio!.value = pixelRatio;
  }

  /** New scene: drop every view and trail. nameOf names a body from its id and flags. */
  reset(nameOf: (id: number, flags: number) => string): void {
    for (const v of this.views.values()) this.dispose(v);
    this.views.clear();
    this.trails.clear();
    this.nameOf = nameOf;
    this.metaTopo = -1;
    this.focusId = 0;
    this.meterTimeS = NaN;
  }

  /** Create, update or remove body views to match the metadata. */
  /** Display name of a body ('' if it has none or is gone). */
  displayName(id: number): string {
    return this.views.get(id)?.name ?? '';
  }

  sync(meta: BodyMeta): void {
    if (meta.topo === this.metaTopo) return;
    this.metaTopo = meta.topo;
    const live = new Set<number>();
    for (let k = 0; k < meta.n; k++) {
      const id = meta.id[k]!;
      live.add(id);
      const kind = meta.kind[k]!;
      let v = this.views.get(id);
      if (v && v.kind !== kind) {
        this.dispose(v);
        this.views.delete(id);
        v = undefined;
      }
      if (!v) {
        v = this.create(id, kind);
        v.name = this.nameOf(id, meta.flags[k]!);
        this.views.set(id, v);
      }
      v.radius = meta.rColl[k]!;
      v.mass = meta.m[k]!;
      if (kind === Kind.Star) {
        const T = effectiveTemperature(meta.m[k]!);
        v.lum = stellarLuminosity(meta.m[k]!);
        this.lut.at(T, v.starRgb);
        const u = v.material.uniforms;
        (u.uColor!.value as Vector3).set(...v.starRgb);
        // Surface brightness rises with T (∝ T⁴ physically), compressed for display; always
        // above 1, so every star blooms when it is small on screen. Metering scales it.
        v.surface = Math.min(5, Math.max(1.2, STAR_SURFACE * (T / 5772) ** 1.2));
        // Granule size ∝ pressure scale height ∝ T R / M, relative to the radius.
        const rel = ((T / 5772) * (meta.rTrue[k]! / 0.00465047)) / meta.m[k]!;
        u.uCells!.value = Math.min(160, Math.max(10, 44 / Math.sqrt(rel)));
      }
    }
    for (const [id, v] of this.views) {
      if (!live.has(id)) {
        this.dispose(v);
        this.views.delete(id);
      }
    }
    this.trails.prune(meta.id);
  }

  /** Refresh slow-changing looks (gas-giant classes from T_eq, trail frames). */
  analyse(a: SceneAnalysis, meta: BodyMeta): void {
    for (let k = 0; k < meta.n; k++) {
      const v = this.views.get(meta.id[k]!);
      if (!v || v.kind === Kind.Star) continue;
      const teq = a.teq(v.id);
      if (Math.abs(teq - v.lookTeq) < 2 && v.lookTeq > 0) continue;
      v.lookTeq = teq;
      const look = surfaceLook(v.kind, teq, meta.comp, 4 * k);
      const u = v.material.uniforms;
      (u.uColA!.value as Vector3).set(...look.colA);
      (u.uColB!.value as Vector3).set(...look.colB);
      u.uContrast!.value = look.contrast;
      u.uBands!.value = look.bands;
    }
    this.trails.retarget(meta.id, a);
  }

  /**
   * Place everything for this frame. ids/state are the interpolated bodies (x, y, z, vx, vy,
   * vz per body); timeS is real time for surface animation.
   */
  update(
    ids: Uint32Array,
    n: number,
    state: Float64Array,
    rig: CameraRig,
    viewport: { width: number; height: number },
    tNow: number,
    timeS: number,
  ): void {
    const cam = rig.position;
    const camera = rig.camera;
    const pxPerRad = viewport.height / 2 / Math.tan((camera.fov * Math.PI) / 360);
    const index = this.indexOf;
    index.clear();
    for (let i = 0; i < n; i++) index.set(ids[i]!, i);
    this.frameState = state;

    // Light sources: up to four stars, brightest first (insertion into a short sorted list).
    let nStars = 0;
    for (let i = 0; i < n; i++) {
      const v = this.views.get(ids[i]!);
      if (!v || v.kind !== Kind.Star) continue;
      let k = Math.min(nStars, MAX_LIGHTS - 1);
      if (nStars === MAX_LIGHTS && v.lum <= this.starView[k]!.lum) continue;
      while (k > 0 && this.starView[k - 1]!.lum < v.lum) {
        this.starView[k] = this.starView[k - 1]!;
        this.starIdx[k] = this.starIdx[k - 1]!;
        k--;
      }
      this.starView[k] = v;
      this.starIdx[k] = i;
      if (nStars < MAX_LIGHTS) nStars++;
    }

    // Metering: fraction of the frame covered by star discs.
    let cover = 0;
    for (let i = 0; i < n; i++) {
      const v = this.views.get(ids[i]!);
      if (!v || v.kind !== Kind.Star) continue;
      const rx = state[6 * i]! - cam[0]!;
      const ry = state[6 * i + 1]! - cam[1]!;
      const rz = state[6 * i + 2]! - cam[2]!;
      const p = this.tmp.set(rx, ry, rz).project(camera);
      if (p.z >= 1) continue;
      const rPx = (v.radius / Math.max(Math.hypot(rx, ry, rz), 1e-30)) * pxPerRad;
      const sx = ((p.x + 1) / 2) * viewport.width;
      const sy = ((1 - p.y) / 2) * viewport.height;
      // Disc area clipped to the viewport by its bounding box.
      const w = Math.max(0, Math.min(sx + rPx, viewport.width) - Math.max(sx - rPx, 0));
      const h = Math.max(0, Math.min(sy + rPx, viewport.height) - Math.max(sy - rPx, 0));
      cover += (Math.PI / 4) * w * h;
    }
    cover /= Math.max(1, viewport.width * viewport.height);
    const c01 = Math.min(1, Math.max(0, (cover - METER_FROM) / (METER_TO - METER_FROM)));
    const target = 1 + (METER_MIN - 1) * c01 * c01 * (3 - 2 * c01);
    const dtS = Number.isFinite(this.meterTimeS) ? Math.max(0, timeS - this.meterTimeS) : Infinity;
    this.meterTimeS = timeS;
    this.exposure += (target - this.exposure) * (1 - Math.exp(-dtS / METER_TAU_S));
    const E = this.exposure;
    (this.starfield.material as ShaderMaterial).uniforms.uExposure!.value = E;

    this.labels.length = 0;
    this.picks.length = 0;
    let g = 0;
    const bone = this.bone;
    const brass = this.brass;
    for (let i = 0; i < n; i++) {
      const id = ids[i]!;
      const v = this.views.get(id);
      if (!v) continue;
      const x = state[6 * i]!;
      const y = state[6 * i + 1]!;
      const z = state[6 * i + 2]!;
      const rx = x - cam[0]!;
      const ry = y - cam[1]!;
      const rz = z - cam[2]!;
      v.mesh.position.set(rx, ry, rz);
      v.mesh.scale.setScalar(v.radius);
      const u = v.material.uniforms;
      u.uTime!.value = v.kind === Kind.Star ? timeS * 0.02 : timeS;
      if (v.kind === Kind.Star) u.uIntensity!.value = v.surface * E;

      if (v.kind !== Kind.Star && v.kind !== Kind.BlackHole) {
        // Flux-weighted lighting from each star.
        let total = 0;
        for (let k = 0; k < nStars; k++) {
          const si = this.starIdx[k]!;
          const dx = state[6 * si]! - x;
          const dy = state[6 * si + 1]! - y;
          const dz = state[6 * si + 2]! - z;
          const f = this.starView[k]!.lum / (dx * dx + dy * dy + dz * dz);
          this.flux[k] = f;
          total += f;
        }
        const e = exposure(total);
        const dirs = u.uLightDir!.value as Vector3[];
        const cols = u.uLightCol!.value as Vector3[];
        for (let k = 0; k < nStars; k++) {
          const si = this.starIdx[k]!;
          const rgb = this.starView[k]!.starRgb;
          const w = total > 0 ? (E * e * this.flux[k]!) / total : 0;
          dirs[k]!.set(state[6 * si]! - x, state[6 * si + 1]! - y, state[6 * si + 2]! - z);
          dirs[k]!.normalize();
          cols[k]!.set(rgb[0] * w, rgb[1] * w, rgb[2] * w);
        }
        u.uLights!.value = nStars;
      }

      // Projected size decides between disc and glyph.
      const dist = Math.sqrt(rx * rx + ry * ry + rz * rz);
      const rPx = dist > 0 ? (v.radius / dist) * pxPerRad : Infinity;
      const glyphAlpha =
        rPx < GLYPH_BELOW_PX ? 1 : rPx < 2 * GLYPH_BELOW_PX ? 2 - rPx / GLYPH_BELOW_PX : 0;
      const focused = id === this.focusId;
      if (glyphAlpha > 0 && g < MAX_BODIES) {
        this.gPos[3 * g] = rx;
        this.gPos[3 * g + 1] = ry;
        this.gPos[3 * g + 2] = rz;
        this.gSize[g] = v.kind === Kind.Star ? 13 : 9;
        this.gAlpha[g] = glyphAlpha * (focused ? 1 : 0.8);
        this.gColor.set(focused ? brass : bone, 3 * g);
        g++;
      }
      const p = this.tmp.set(rx, ry, rz).project(camera);
      if (p.z < 1 && Math.abs(p.x) <= 1.1 && Math.abs(p.y) <= 1.1) {
        const sx = ((p.x + 1) / 2) * viewport.width;
        const sy = ((1 - p.y) / 2) * viewport.height;
        this.picks.push({ id, x: sx, y: sy, rPx });
        if (v.name) {
          const k = this.labels.length;
          const l = (this.labelPool[k] ??= {
            id: 0,
            name: '',
            x: 0,
            y: 0,
            r: 0,
            priority: 0,
            lx: 0,
            ly: 0,
            alpha: 0,
          });
          l.id = id;
          l.name = v.name;
          l.x = sx;
          l.y = sy;
          // A star's glare reads as part of the body; glyphs are 9-13 px across.
          l.r = Math.max(v.kind === Kind.Star ? 1.3 * rPx : rPx, v.kind === Kind.Star ? 6.5 : 4.5);
          l.priority =
            (focused ? 1000 : 0) + (v.kind === Kind.Star ? 100 : 0) + Math.log10(v.mass + 1e-30);
          this.labels.push(l);
        }
      }
    }
    const geo = this.glyphs.geometry;
    for (const a of ['position', 'aSize', 'aAlpha', 'aColor'])
      (geo.getAttribute(a) as BufferAttribute).needsUpdate = true;
    geo.setDrawRange(0, g);

    this.trails.build(tNow, cam, pxPerRad, this.positionOf);
  }

  private create(id: number, kind: number): BodyView {
    const star = kind === Kind.Star;
    const material = star
      ? new ShaderMaterial({
          vertexShader: STAR.vertex,
          fragmentShader: STAR.fragment,
          uniforms: {
            uColor: { value: new Vector3(1, 1, 1) },
            uIntensity: { value: 4 },
            uCells: { value: 40 },
            uTime: { value: 0 },
          },
        })
      : new ShaderMaterial({
          vertexShader: PLANET.vertex,
          fragmentShader: PLANET.fragment,
          uniforms: {
            uKind: { value: kind },
            uColA: { value: new Vector3() },
            uColB: { value: new Vector3() },
            uContrast: { value: 0 },
            uBands: { value: 0 },
            uSeed: { value: new Vector3(...seedOf(id)) },
            uTime: { value: 0 },
            uLights: { value: 0 },
            uLightDir: { value: Array.from({ length: MAX_LIGHTS }, () => new Vector3()) },
            uLightCol: { value: Array.from({ length: MAX_LIGHTS }, () => new Vector3()) },
          },
        });
    const mesh = new Mesh(this.sphere, material);
    mesh.layers.enable(BODY_LAYER);
    mesh.frustumCulled = false;
    this.world.add(mesh);
    return {
      id,
      kind,
      mesh,
      material,
      radius: 0,
      name: '',
      starRgb: [1, 1, 1],
      lum: 0,
      lookTeq: 0,
      mass: 0,
      surface: 1,
    };
  }

  private dispose(v: BodyView): void {
    this.world.remove(v.mesh);
    v.material.dispose();
  }
}

/** A stable per-body offset into noise space, so each world gets its own surface. */
function seedOf(id: number): [number, number, number] {
  let h = (id * 2654435761) >>> 0;
  const r = () => {
    h ^= h << 13;
    h >>>= 0;
    h ^= h >>> 17;
    h ^= h << 5;
    h >>>= 0;
    return (h / 4294967296) * 40 - 20;
  };
  return [r(), r(), r()];
}
