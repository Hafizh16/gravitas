/**
 * The slingshot (DESIGN §3.1, §3.2): press to hold time, drag back to aim, release to throw.
 *
 * - On press, time holds at the newest keyframe at or before the rendered time, so the state
 *   the player sees, the prediction's base and the committed throw are the same exact state
 *   (PHYSICS §5, DECISIONS D-45).
 * - Each frame the launch state follows the pointer (app/aim.ts) and the worker extends the
 *   prediction from that state; a changed launch restarts it.
 * - Release applies the throw as a logged input at the held time; a release within 8 px of the
 *   spawn point is a cancel.
 */
import { Vector3 } from 'three';
import type { BodyInit } from '../physics/bodies';
import type { Keyframe, PredictionMsg } from '../physics/host';
import { BodyStore, Flag } from '../physics/state';
import type { CameraRig } from '../render/camera';
import type { World } from '../render/world';
import type { AimFrame, AimHud } from '../ui/aimhud';
import { realSeconds } from '../ui/aimhud';
import type { ThrowDrawer } from '../ui/drawer';
import {
  CANCEL_PX,
  detentPx,
  faceViewer,
  hierarchyOf,
  kms,
  launch,
  pickSpawn,
  rayPlane,
  sub,
  type AimNode,
  type ThrowState,
  type Vec3,
} from './aim';
import type { SimBridge } from './bridge';
import type { FixedTickClock } from './loop';

/** Worker time per prediction request (ms): about half a frame, so answers come every frame. */
export const PREDICT_BUDGET_MS = 8;
/** Inclination step per wheel notch (deg). */
const TILT_STEP_DEG = 1;

export interface ThrowEnv {
  bridge: SimBridge;
  clock: FixedTickClock;
  rig: CameraRig;
  world: World;
  drawer: ThrowDrawer;
  hud: AimHud;
  /** Viewport in CSS px. */
  viewport(): { width: number; height: number };
  renderT(): number;
  /** The warp time resumes at, for real-time countdowns. */
  warp(): number;
}

const FATE_NAME = ['pending', 'bound', 'eccentric', 'escape', 'collision'] as const;

export class ThrowController {
  active = false;
  /** Held time (yr): the throw applies here. */
  t0 = 0;
  /** Shift held: orbit assist while aiming. */
  shift = false;
  inclinationDeg = 0;
  node: AimNode | null = null;
  spawn: Vec3 | null = null;
  state: ThrowState | null = null;
  /** The launch state under the pointer, rewritten each frame (copied when thrown). */
  private readonly body: BodyInit = {
    kind: 0,
    m: 0,
    x: 0,
    y: 0,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    flags: Flag.Player,
  };
  /** The current prediction for this throw, or null before the first answer. */
  prediction: PredictionMsg | null = null;
  /** Frame position at t0 that the prediction's path is drawn about. */
  readonly origin: Vec3 = [0, 0, 0];
  private readonly store = new BodyStore(301);
  /** The rendered state at the held time. */
  private readonly held = new Float64Array(6 * 301);
  private readonly cursor = { x: 0, y: 0 };
  private readonly spawnPx = { x: 0, y: 0 };
  private drag: Vec3 = [0, 0, 0];
  private dragPx = 0;
  /** The body last sent for prediction (kind, m, x, y, z, vx, vy, vz); NaN: none. */
  private readonly sentKey = new Float64Array(8).fill(NaN);
  /** Name of the node the throw is about, found once per aim. */
  private around = '';
  private keySeq = Number.POSITIVE_INFINITY;
  private readonly frameKey: number[] = [];
  private readonly aimFrame: AimFrame = {
    spawn: { x: 0, y: 0 },
    cursor: { x: 0, y: 0 },
    armed: false,
    detentPx: [0, 0],
    speedKms: 0,
    fraction: 0,
    e: 0,
    iDeg: 0,
    assist: false,
    around: '',
    fate: 'pending',
  };
  private readonly ticks: { x: number; y: number; dx: number; dy: number }[] = [];
  private readonly scr = { x: 0, y: 0, z: 0 };

  constructor(private readonly env: ThrowEnv) {}

  get assist(): boolean {
    return this.shift || this.env.drawer.assistLatched;
  }

  /** Whether the drag is long enough (or assist on) for a release to throw. */
  get armed(): boolean {
    return this.assist || this.dragPx >= CANCEL_PX;
  }

  /** Press at a canvas point (CSS px). Returns false when no throw can start there. */
  begin(x: number, y: number): boolean {
    const { bridge, clock, world } = this.env;
    if (this.active || !bridge.ready || bridge.awaitingBranch) return false;
    // A press on a body's visible disc is not a throw (it turns the view; later, it selects).
    for (const p of world.picks) {
      if (p.rPx >= 4 && Math.hypot(x - p.x, y - p.y) <= p.rPx + 2) return false;
    }
    const t0 = this.env.renderT();
    const kf = bridge.buffer.sample(t0, this.held);
    if (!kf || kf.n === 0) return false;
    this.mirror(kf, this.held);
    const h = hierarchyOf(this.store);
    const ray = this.ray(x, y);
    const pick = pickSpawn(h, this.store, ray.origin, ray.dir);
    if (!pick) return false;
    this.node = faceViewer(pick.node, ray.origin);
    this.spawn = pick.spawn;
    // Hold time where it is. The worker builds the exact state at t0 for the prediction and
    // the throw alike; the screen shows its interpolation, the same to well under a pixel.
    this.t0 = t0;
    clock.tTarget = t0;
    clock.acc = 0;
    clock.held = true;
    this.active = true;
    this.cursor.x = x;
    this.cursor.y = y;
    this.drag = [0, 0, 0];
    this.dragPx = 0;
    this.inclinationDeg = 0;
    this.prediction = null;
    this.sentKey.fill(NaN);
    this.around = '';
    this.keySeq = Number.POSITIVE_INFINITY;
    return true;
  }

  move(x: number, y: number): void {
    if (!this.active) return;
    this.cursor.x = x;
    this.cursor.y = y;
  }

  /** Release: commit the throw, or cancel when not armed. Returns the body thrown, or null. */
  release(): BodyInit | null {
    if (!this.active) return null;
    this.update();
    const body = this.armed ? { ...this.body } : null;
    this.end();
    if (!body) return null;
    this.env.bridge.input({ type: 'add', body }, this.t0);
    return body;
  }

  cancel(): void {
    if (this.active) this.end();
  }

  tilt(dir: number): void {
    if (!this.active) return;
    this.inclinationDeg = Math.max(-90, Math.min(90, this.inclinationDeg + dir * TILT_STEP_DEG));
  }

  private end(): void {
    this.active = false;
    this.env.clock.held = false;
    this.prediction = null;
    this.env.hud.hide();
    this.env.hud.setImpact(null);
    this.env.hud.setTicks([]);
  }

  /**
   * Per frame while aiming: recompute the launch from the pointer, keep the worker predicting,
   * and lay out the screen marks. Returns false when not aiming.
   */
  update(): boolean {
    if (!this.active || !this.node || !this.spawn) return false;
    const { bridge, drawer } = this.env;
    const node = this.node;
    const spawn = this.spawn;
    this.project(spawn);
    this.spawnPx.x = this.scr.x;
    this.spawnPx.y = this.scr.y;
    this.dragPx = Math.hypot(this.cursor.x - this.spawnPx.x, this.cursor.y - this.spawnPx.y);
    const d = this.dragVector(node, spawn);
    if (d) this.drag = d;
    const st = launch(node, spawn, {
      drag: this.drag,
      dragPx: this.dragPx,
      inclinationDeg: this.inclinationDeg,
      assist: this.assist,
      m: drawer.mass,
    });
    this.state = st;
    const body = this.body;
    body.kind = drawer.kind;
    body.m = drawer.mass;
    body.x = st.position[0];
    body.y = st.position[1];
    body.z = st.position[2];
    body.vx = st.velocity[0];
    body.vy = st.velocity[1];
    body.vz = st.velocity[2];

    // Take the newest answer if it belongs to this launch state.
    const p = bridge.prediction;
    if (p && p.seq >= this.keySeq && p.t0 === this.t0 && p !== this.prediction) {
      this.prediction = p;
      this.updateOrigin(p);
    }
    if (this.armed) {
      const sent = this.isSent();
      if (!bridge.predicting && !(sent && this.prediction?.done)) {
        const seq = bridge.predict(this.t0, body, PREDICT_BUDGET_MS);
        if (seq > 0 && !sent) {
          const k = this.sentKey;
          k[0] = body.kind;
          k[1] = body.m;
          k[2] = body.x;
          k[3] = body.y;
          k[4] = body.z;
          k[5] = body.vx;
          k[6] = body.vy;
          k[7] = body.vz;
          this.keySeq = seq;
        }
      }
    }
    return true;
  }

  /** Screen marks for this frame (after update). */
  draw(nameOf: (id: number) => string): void {
    const hud = this.env.hud;
    const st = this.state;
    const node = this.node;
    if (!this.active || !st || !node) return;
    const f = this.aimFrame;
    f.spawn.x = this.spawnPx.x;
    f.spawn.y = this.spawnPx.y;
    f.cursor.x = this.cursor.x;
    f.cursor.y = this.cursor.y;
    f.armed = this.armed;
    (f.detentPx as [number, number])[0] = detentPx(1);
    (f.detentPx as [number, number])[1] = detentPx(Math.SQRT2);
    f.speedKms = kms(st.speed);
    f.fraction = st.fraction;
    f.e = st.e;
    f.iDeg = st.iDeg;
    f.assist = this.assist;
    if (this.around === '') this.around = this.aroundName(node, nameOf);
    f.around = this.around;
    const p = this.current();
    f.fate = p ? (FATE_NAME[p.fate] ?? 'pending') : 'pending';
    hud.show(f);

    if (p && p.impact) {
      const im = p.impact;
      this.project([this.origin[0] + im.x, this.origin[1] + im.y, this.origin[2] + im.z]);
      const x = this.scr.x;
      const y = this.scr.y;
      let partner: { x: number; y: number; r: number } | null = null;
      for (const pk of this.env.world.picks) {
        if (pk.id === im.partner) partner = { x: pk.x, y: pk.y, r: pk.rPx };
      }
      const dtYr = im.t - this.t0;
      hud.setImpact({ x, y, dtYr, realS: realSeconds(dtYr, this.env.warp()), partner });
    } else {
      hud.setImpact(null);
    }

    this.ticks.length = 0;
    if (p) {
      for (let k = 0; k < p.ticks.length / 5; k++) {
        const t = p.ticks[5 * k]!;
        this.project([
          this.origin[0] + p.ticks[5 * k + 1]!,
          this.origin[1] + p.ticks[5 * k + 2]!,
          this.origin[2] + p.ticks[5 * k + 3]!,
        ]);
        const x = this.scr.x;
        const y = this.scr.y;
        // Direction of the path at the tick, from the neighbouring path points.
        const j = pathIndex(p, t);
        const a = Math.max(0, j - 1);
        const b = Math.min(p.n - 1, j + 1);
        this.project(this.pathPoint(p, a));
        const ax = this.scr.x;
        const ay = this.scr.y;
        this.project(this.pathPoint(p, b));
        this.ticks.push({ x, y, dx: this.scr.x - ax, dy: this.scr.y - ay });
      }
    }
    hud.setTicks(this.ticks);
  }

  /**
   * The latest prediction for this throw. It can trail the pointer by a frame; it is drawn
   * until the next answer replaces it, so the path does not flicker.
   */
  current(): PredictionMsg | null {
    return this.prediction;
  }

  /** Whether the current prediction answers the launch state now under the pointer. */
  get fresh(): boolean {
    return this.prediction !== null && this.isSent() && this.prediction.seq >= this.keySeq;
  }

  /** Radius of the throw about its node (AU), for the polar grid. */
  get radius(): number {
    if (!this.node || !this.spawn) return 0;
    const r = sub(this.spawn, this.node.center);
    return Math.hypot(r[0], r[1], r[2]);
  }

  private aroundName(node: AimNode, nameOf: (id: number) => string): string {
    const s = this.store;
    // Members that carry at least a tenth of the node's mass: a binary is named as a pair.
    const big: number[] = [];
    for (const id of node.ids) {
      const i = this.indexOf(id);
      if (i >= 0 && s.m[i]! >= 0.1 * node.mass) big.push(id);
    }
    if (big.length === 0 && node.primary) big.push(node.primary);
    big.sort((a, b) => s.m[this.indexOf(b)]! - s.m[this.indexOf(a)]!);
    return big
      .slice(0, 2)
      .map((id) => nameOf(id) || 'barycentre')
      .join('–');
  }

  /** Whether the launch state now is the one last sent for prediction. */
  private isSent(): boolean {
    const b = this.body;
    const k = this.sentKey;
    return (
      k[0] === b.kind &&
      k[1] === b.m &&
      k[2] === b.x &&
      k[3] === b.y &&
      k[4] === b.z &&
      k[5] === b.vx &&
      k[6] === b.vy &&
      k[7] === b.vz
    );
  }

  private indexOf(id: number): number {
    const s = this.store;
    for (let i = 0; i < s.n; i++) if (s.id[i] === id) return i;
    return -1;
  }

  /** Barycentre of the prediction's frame bodies in the held state. */
  private updateOrigin(p: PredictionMsg): void {
    const key = this.frameKey;
    let same = key.length === p.frame.length;
    for (let k = 0; same && k < key.length; k++) same = key[k] === p.frame[k];
    if (same) return;
    key.length = 0;
    for (const id of p.frame) key.push(id);
    const s = this.store;
    let m = 0;
    let x = 0;
    let y = 0;
    let z = 0;
    for (const id of p.frame) {
      const i = this.indexOf(id);
      if (i < 0) continue;
      const mi = s.m[i]!;
      m += mi;
      x += mi * s.x[i]!;
      y += mi * s.y[i]!;
      z += mi * s.z[i]!;
    }
    if (m > 0) {
      this.origin[0] = x / m;
      this.origin[1] = y / m;
      this.origin[2] = z / m;
    }
  }

  private pathPoint(p: PredictionMsg, k: number): Vec3 {
    return [
      this.origin[0] + p.path[4 * k + 1]!,
      this.origin[1] + p.path[4 * k + 2]!,
      this.origin[2] + p.path[4 * k + 3]!,
    ];
  }

  /** Mirror a keyframe into the body store the aim geometry reads. */
  private mirror(kf: Keyframe, state: Float64Array): void {
    const s = this.store;
    s.n = 0;
    for (let i = 0; i < kf.n && i < s.capacity; i++) {
      const j = s.n++;
      s.id[j] = kf.id[i]!;
      s.kind[j] = kf.kind[i]!;
      s.m[j] = kf.m[i]!;
      s.rColl[j] = kf.rColl[i]!;
      s.x[j] = state[6 * i]!;
      s.y[j] = state[6 * i + 1]!;
      s.z[j] = state[6 * i + 2]!;
      s.vx[j] = state[6 * i + 3]!;
      s.vy[j] = state[6 * i + 4]!;
      s.vz[j] = state[6 * i + 5]!;
    }
  }

  /** Camera ray through a canvas point (CSS px). */
  private ray(x: number, y: number): { origin: Vec3; dir: Vec3 } {
    const vp = this.env.viewport();
    const rig = this.env.rig;
    const dir = rig.ray((x / vp.width) * 2 - 1, 1 - (y / vp.height) * 2);
    return { origin: [rig.position[0]!, rig.position[1]!, rig.position[2]!], dir };
  }

  /**
   * The drag in the node's plane: where the pointer ray meets the plane, minus the spawn point.
   * Near edge-on, where that point runs off to infinity, the screen drag is carried into the
   * plane along the camera's own axes instead.
   */
  private dragVector(node: AimNode, spawn: Vec3): Vec3 | null {
    if (this.dragPx < 0.5) return null;
    const { origin, dir } = this.ray(this.cursor.x, this.cursor.y);
    const p = rayPlane(origin, dir, node.center, node.normal);
    const toSpawn = Math.hypot(spawn[0] - origin[0], spawn[1] - origin[1], spawn[2] - origin[2]);
    if (p) {
      const d = sub(p, spawn);
      if (Math.hypot(d[0], d[1], d[2]) < 10 * toSpawn) return d;
    }
    const m = this.env.rig.camera.matrixWorld.elements;
    const dx = this.cursor.x - this.spawnPx.x;
    const dy = this.cursor.y - this.spawnPx.y;
    // Columns 0 and 1 of the camera matrix: screen right and up in world space.
    return [m[0]! * dx - m[4]! * dy, m[1]! * dx - m[5]! * dy, m[2]! * dx - m[6]! * dy];
  }

  /** Project a world point (AU) to canvas CSS px into this.scr (z ≥ 1: behind the camera). */
  private project(w: Vec3): void {
    const rig = this.env.rig;
    const vp = this.env.viewport();
    const v = projectTmp.set(
      w[0] - rig.position[0]!,
      w[1] - rig.position[1]!,
      w[2] - rig.position[2]!,
    );
    v.project(rig.camera);
    this.scr.x = ((v.x + 1) / 2) * vp.width;
    this.scr.y = ((1 - v.y) / 2) * vp.height;
    this.scr.z = v.z;
  }
}

const projectTmp = new Vector3();

/** Index of the last path point at or before time t. */
function pathIndex(p: PredictionMsg, t: number): number {
  let lo = 0;
  let hi = p.n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (p.path[4 * mid]! <= t) lo = mid;
    else hi = mid;
  }
  return lo;
}
