/**
 * The ghost hand's demonstration throw (DESIGN §2): 1.2 s into The Quiet Star, until the player
 * first presses. It throws a rocky world at 1 AU from the star with orbit assist on, and the
 * dotted path it leaves is the worker's real prediction of that throw, not an animation.
 */
import { Kind } from '../physics/bodies';
import type { BodyInit } from '../physics/bodies';
import type { PredictionMsg } from '../physics/host';
import { BodyStore, Flag } from '../physics/state';
import { Vector3 } from 'three';
import type { CameraRig } from '../render/camera';
import { GHOST_HAND_STYLE } from '../render/marks';
import type { LineStyle } from '../render/lines';
import type { World } from '../render/world';
import { KINDS } from '../ui/drawer';
import type { GhostHandView } from '../ui/ghosthand';
import { aimNode, cross, faceViewer, hierarchyOf, inPlane, launch, unit, type Vec3 } from './aim';
import type { SimBridge } from './bridge';
import { PREDICT_BUDGET_MS } from './throw';

/** Seconds after load before the hand first appears. */
export const GHOST_DELAY_S = 1.2;
const CYCLE_S = 7;
const PULL_PX = 70;
/** Throw radius (AU) and its direction below the screen's horizontal (rad). */
const RADIUS_AU = 1;
const BELOW_RAD = 0.45;

export interface GhostEnv {
  bridge: SimBridge;
  rig: CameraRig;
  world: World;
  view: GhostHandView;
  viewport(): { width: number; height: number };
  renderT(): number;
}

export class GhostHand {
  enabled = false;
  private startS = 0;
  private body: BodyInit | null = null;
  private t0 = 0;
  private seq = 0;
  /** Whether this cycle's body has been sent for prediction (it is fixed per cycle). */
  private sent = false;
  private prediction: PredictionMsg | null = null;
  private starId = 0;
  /** Spawn relative to the star at t0 (AU), and the pull-back direction in the plane. */
  private readonly rel: Vec3 = [0, 0, 0];
  private readonly pull: Vec3 = [0, 0, 0];
  private readonly store = new BodyStore(8);
  private readonly held = new Float64Array(6 * 301);
  private readonly origin: Vec3 = [0, 0, 0];
  private readonly style: LineStyle = { ...GHOST_HAND_STYLE };
  private readonly a = new Vector3();

  constructor(private readonly env: GhostEnv) {}

  /** Start (or not) for a newly loaded scene; nowS is real time in seconds. */
  reset(enabled: boolean, nowS: number): void {
    this.enabled = enabled;
    this.startS = nowS + GHOST_DELAY_S;
    this.body = null;
    this.prediction = null;
    this.seq = 0;
    this.sent = false;
    this.env.view.hide();
  }

  /** The player pressed: the demonstration is over for good. */
  stop(): void {
    this.enabled = false;
    this.env.view.hide();
  }

  /**
   * Per frame, after the camera update. `positionOf` gives the rendered position of a body.
   * Draws the path into the marks batch (begun by the caller) and moves the hand.
   */
  frame(nowS: number, aiming: boolean, positionOf: (id: number) => Vec3 | null): void {
    const { bridge, view } = this.env;
    if (!this.enabled || nowS < this.startS || !bridge.ready) {
      view.hide();
      return;
    }
    if (!this.body && !this.setup()) {
      view.hide();
      return;
    }
    const star = positionOf(this.starId);
    if (!star) {
      this.stop();
      return;
    }

    // Keep the prediction coming until it is complete; the player's aim has priority.
    const p = bridge.prediction;
    if (p && p.seq >= this.seq && this.seq > 0 && p.t0 === this.t0) this.prediction = p;
    if (!aiming && !bridge.predicting && !(this.prediction?.done && this.sent)) {
      const seq = bridge.predict(this.t0, this.body!, PREDICT_BUDGET_MS);
      if (seq > 0 && !this.sent) {
        this.sent = true;
        this.seq = seq;
      }
    }

    const u = (nowS - this.startS) % CYCLE_S;
    const fadeIn = smooth(u / 0.35);
    const fadeOut = 1 - smooth((u - 5.6) / 0.7);
    const alpha = Math.min(fadeIn, fadeOut);
    const pullK = ease((u - 0.5) / 0.8);
    const released = u >= 1.3;

    const sx = star[0] + this.rel[0];
    const sy = star[1] + this.rel[1];
    const sz = star[2] + this.rel[2];
    const s = this.project(sx, sy, sz);
    if (!s) {
      view.hide();
      return;
    }
    const [spx, spy] = s;
    const q = this.project(
      sx + 0.2 * this.pull[0],
      sy + 0.2 * this.pull[1],
      sz + 0.2 * this.pull[2],
    );
    let dx = 1;
    let dy = 0;
    if (q) {
      const l = Math.hypot(q[0] - spx, q[1] - spy) || 1;
      dx = (q[0] - spx) / l;
      dy = (q[1] - spy) / l;
    }
    // After release the hand drifts a little further back and fades to half.
    const along = released ? PULL_PX + 18 * ease((u - 1.3) / 0.6) : PULL_PX * pullK;
    const handAlpha = released ? alpha * (1 - 0.5 * ease((u - 1.3) / 0.6)) : alpha;
    view.show(spx, spy, spx + dx * along, spy + dy * along, handAlpha, !released && u > 0.5, alpha);

    const pr = this.prediction;
    if (pr && released && alpha > 0) {
      this.origin[0] = star[0];
      this.origin[1] = star[1];
      this.origin[2] = star[2];
      this.style.opacity = GHOST_HAND_STYLE.opacity * alpha;
      const count = 1 + (pr.n - 1) * ease((u - 1.3) / 1.4);
      this.env.world.marks.path(pr, this.origin, this.style, count);
    }
  }

  /** Choose the demonstration throw from the held keyframe. */
  private setup(): boolean {
    const { bridge, rig } = this.env;
    const t0 = this.env.renderT();
    const kf = bridge.buffer.sample(t0, this.held);
    if (!kf || kf.n === 0) return false;
    const X = this.held;
    const s = this.store;
    s.n = 0;
    let star = -1;
    for (let i = 0; i < kf.n && i < s.capacity; i++) {
      const j = s.n++;
      s.id[j] = kf.id[i]!;
      s.kind[j] = kf.kind[i]!;
      s.m[j] = kf.m[i]!;
      s.x[j] = X[6 * i]!;
      s.y[j] = X[6 * i + 1]!;
      s.z[j] = X[6 * i + 2]!;
      s.vx[j] = X[6 * i + 3]!;
      s.vy[j] = X[6 * i + 4]!;
      s.vz[j] = X[6 * i + 5]!;
      if (s.kind[j] === Kind.Star && (star < 0 || s.m[j]! > s.m[star]!)) star = j;
    }
    if (star < 0) return false;
    const h = hierarchyOf(s);
    const eye: Vec3 = [rig.position[0]!, rig.position[1]!, rig.position[2]!];
    const node = faceViewer(aimNode(h, s, h.root), eye);
    const n = node.normal;
    // Toward the screen's right and a little down, in the plane: where the eye rests.
    const m = rig.camera.matrixWorld.elements;
    const right: Vec3 = [m[0]!, m[1]!, m[2]!];
    const up: Vec3 = [m[4]!, m[5]!, m[6]!];
    const c = Math.cos(BELOW_RAD);
    const d = Math.sin(BELOW_RAD);
    const dir = unit(
      inPlane([c * right[0] - d * up[0], c * right[1] - d * up[1], c * right[2] - d * up[2]], n),
    );
    const center: Vec3 = [s.x[star]!, s.y[star]!, s.z[star]!];
    const spawn: Vec3 = [
      center[0] + RADIUS_AU * dir[0],
      center[1] + RADIUS_AU * dir[1],
      center[2] + RADIUS_AU * dir[2],
    ];
    // Pull back against the prograde direction, so the throw goes prograde.
    const t = cross(n, dir);
    const kind = KINDS[0]!;
    const st = launch({ ...node, center }, spawn, {
      drag: [-t[0], -t[1], -t[2]],
      dragPx: 0,
      inclinationDeg: 0,
      assist: true,
      m: kind.default,
    });
    this.starId = s.id[star]!;
    this.t0 = t0;
    this.rel[0] = spawn[0] - center[0];
    this.rel[1] = spawn[1] - center[1];
    this.rel[2] = spawn[2] - center[2];
    this.pull[0] = -t[0];
    this.pull[1] = -t[1];
    this.pull[2] = -t[2];
    this.body = {
      kind: kind.kind,
      m: kind.default,
      x: st.position[0],
      y: st.position[1],
      z: st.position[2],
      vx: st.velocity[0],
      vy: st.velocity[1],
      vz: st.velocity[2],
      flags: Flag.Player,
    };
    this.sent = false;
    return true;
  }

  private project(x: number, y: number, z: number): [number, number] | null {
    const rig = this.env.rig;
    const vp = this.env.viewport();
    const v = this.a.set(x - rig.position[0]!, y - rig.position[1]!, z - rig.position[2]!);
    v.project(rig.camera);
    if (v.z >= 1) return null;
    return [((v.x + 1) / 2) * vp.width, ((1 - v.y) / 2) * vp.height];
  }
}

function smooth(x: number): number {
  const u = x < 0 ? 0 : x > 1 ? 1 : x;
  return u * u * (3 - 2 * u);
}

function ease(x: number): number {
  const u = x < 0 ? 0 : x > 1 ? 1 : x;
  return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
}
