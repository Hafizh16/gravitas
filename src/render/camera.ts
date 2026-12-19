/**
 * Camera rig (DESIGN §3.4): a pivot around a float64 focus point, with distance (in log space),
 * yaw and pitch each driven by a critically damped spring. Released orbit gestures keep their
 * angular velocity, decaying on a 400 ms time constant. Focus changes ease with cubic in-out.
 *
 * Rendering is camera-relative (floating origin): the three.js camera sits at the origin and
 * every object is placed at (its float64 position − the camera's float64 position), converted
 * to float32 only after the subtraction. Zooming to 10⁻⁴ AU around Neptune at 30 AU therefore
 * keeps full precision.
 */
import { PerspectiveCamera, Vector3 } from 'three';
import { easeInOutCubic, Spring } from './springs';

export const OMEGA_USER = 9;
export const OMEGA_DIRECTOR = 3;
const INERTIA_TAU = 0.4;
export const MIN_DISTANCE = 1e-7;
export const MAX_DISTANCE = 1e4;
const PITCH_LIMIT = Math.PI / 2 - 0.01;
/**
 * Following a body brings the camera to this many radii unless it is already closer: the disc
 * then spans about a fifth of the screen height (field of view 38°).
 */
const FOLLOW_FRAME_RADII = 15;
/** Phase angle beyond which a followed body is mostly dark; the azimuth offset chosen then. */
const NIGHT_PHASE = (100 * Math.PI) / 180;
const LIT_PHASE = (50 * Math.PI) / 180;

/** Supplies the current float64 position of a followed body; null when it no longer exists. */
export type Tracker = () => readonly [number, number, number] | null;

export class CameraRig {
  readonly camera: PerspectiveCamera;
  /** Focus point (AU, float64). */
  readonly focus = [0, 0, 0];
  /** Camera position (AU, float64). */
  readonly position = [0, 0, 0];
  readonly logDist = new Spring(0, OMEGA_USER);
  readonly yaw = new Spring(0, OMEGA_USER);
  readonly pitch = new Spring(0.4, OMEGA_USER);
  /** Angular velocity carried after a released orbit gesture (rad/s). */
  private yawRate = 0;
  private pitchRate = 0;
  private tracker: Tracker | null = null;
  /** Offset of the focus from the tracked body, eased to zero during a focus change. */
  private readonly offset = [0, 0, 0];
  private readonly offset0 = [0, 0, 0];
  private transition = 1;
  private transitionS = 0.4;
  private readonly tmpV = new Vector3();

  constructor(aspect: number) {
    this.camera = new PerspectiveCamera(38, aspect, 1e-6, 1e6);
    this.camera.up.set(0, 0, 1);
  }

  get distance(): number {
    return Math.exp(this.logDist.value);
  }

  get following(): boolean {
    return this.tracker !== null;
  }

  /** Jump to a view with no animation (scene load). */
  set(view: { distance: number; pitch: number; yaw: number }, focus = [0, 0, 0]): void {
    this.logDist.snap(Math.log(view.distance));
    this.yaw.snap(view.yaw);
    this.pitch.snap(view.pitch);
    this.yawRate = 0;
    this.pitchRate = 0;
    this.tracker = null;
    this.focus[0] = focus[0]!;
    this.focus[1] = focus[1]!;
    this.focus[2] = focus[2]!;
    this.transition = 1;
  }

  /** Orbit by a pointer delta in radians; velocity (rad/s) is kept for inertia on release. */
  orbit(dYaw: number, dPitch: number, dt: number): void {
    this.yaw.target += dYaw;
    this.pitch.target = clamp(this.pitch.target + dPitch, -PITCH_LIMIT, PITCH_LIMIT);
    if (dt > 0) {
      this.yawRate = dYaw / dt;
      this.pitchRate = dPitch / dt;
    }
  }

  /** Called on pointer down: stop any carried rotation. */
  hold(): void {
    this.yawRate = 0;
    this.pitchRate = 0;
  }

  /** Zoom by factor f (< 1 is in), toward a world point when one is given and not following. */
  zoom(f: number, toward?: readonly number[]): void {
    const cur = this.logDist.target;
    const next = clamp(cur + Math.log(f), Math.log(MIN_DISTANCE), Math.log(MAX_DISTANCE));
    const g = Math.exp(next - cur);
    this.logDist.target = next;
    if (toward && !this.tracker) {
      for (let c = 0; c < 3; c++)
        this.focus[c] = this.focus[c]! + (toward[c]! - this.focus[c]!) * (1 - g);
    }
  }

  /** Pan the focus in the view plane by a fraction of the view height. */
  pan(dx: number, dy: number): void {
    this.unfollow();
    const d = this.distance * 2 * Math.tan((this.camera.fov * Math.PI) / 360);
    const right = this.tmpV.set(1, 0, 0).applyQuaternion(this.camera.quaternion);
    const r = [right.x, right.y, right.z];
    const up = this.tmpV.set(0, 1, 0).applyQuaternion(this.camera.quaternion);
    const u = [up.x, up.y, up.z];
    for (let c = 0; c < 3; c++) this.focus[c] = this.focus[c]! - (dx * r[c]! - dy * u[c]!) * d;
  }

  /** Follow a body, easing the focus onto it (cubic in-out, 0.4–1.6 s by distance ratio). */
  /**
   * Follow a body. frameRadius brings the camera in to FOLLOW_FRAME_RADII radii. light is the
   * direction from the body to its brightest star: if the camera would look at mostly night
   * side (phase angle above NIGHT_PHASE), it swings round to LIT_PHASE from the star's azimuth
   * during the transition, by the shorter way, so a followed planet shows its terminator.
   */
  follow(tracker: Tracker, frameRadius?: number, light?: readonly number[]): void {
    const p = tracker();
    if (!p) return;
    const jump = Math.hypot(p[0] - this.focus[0]!, p[1] - this.focus[1]!, p[2] - this.focus[2]!);
    for (let c = 0; c < 3; c++) {
      this.offset0[c] = this.focus[c]! - p[c]!;
      this.offset[c] = this.offset0[c]!;
    }
    this.tracker = tracker;
    this.transition = 0;
    this.transitionS = clamp(0.4 + 0.4 * Math.log10(1 + jump / this.distance), 0.4, 1.6);
    if (frameRadius !== undefined) {
      const want = Math.log(Math.max(frameRadius * FOLLOW_FRAME_RADII, MIN_DISTANCE));
      if (this.logDist.target > want) this.logDist.target = want;
    }
    if (light) this.towardLight(light);
  }

  private towardLight(light: readonly number[]): void {
    const n = Math.hypot(light[0]!, light[1]!, light[2]!);
    if (!(n > 0)) return;
    const y = this.yaw.target;
    const p = this.pitch.target;
    const cosPhase =
      (Math.cos(p) * (Math.cos(y) * light[0]! + Math.sin(y) * light[1]!) +
        Math.sin(p) * light[2]!) /
      n;
    if (cosPhase > Math.cos(NIGHT_PHASE)) return;
    const az = Math.atan2(light[1]!, light[0]!);
    let best = y;
    let bestTurn = Infinity;
    for (const side of [-1, 1]) {
      // Nearest equivalent of the candidate azimuth to the current yaw.
      let a = az + side * LIT_PHASE;
      a += 2 * Math.PI * Math.round((y - a) / (2 * Math.PI));
      if (Math.abs(a - y) < bestTurn) {
        bestTurn = Math.abs(a - y);
        best = a;
      }
    }
    this.yaw.target = best;
    this.yawRate = 0;
  }

  unfollow(): void {
    this.tracker = null;
    this.transition = 1;
  }

  /** Advance springs and place the camera; dt in real seconds. */
  update(dt: number): void {
    if (this.yawRate !== 0 || this.pitchRate !== 0) {
      this.yaw.target += this.yawRate * dt;
      this.pitch.target = clamp(this.pitch.target + this.pitchRate * dt, -PITCH_LIMIT, PITCH_LIMIT);
      const k = Math.exp(-dt / INERTIA_TAU);
      this.yawRate *= k;
      this.pitchRate *= k;
      if (Math.abs(this.yawRate) < 1e-4 && Math.abs(this.pitchRate) < 1e-4) {
        this.yawRate = 0;
        this.pitchRate = 0;
      }
    }
    this.logDist.step(dt);
    this.yaw.step(dt);
    this.pitch.step(dt);

    if (this.tracker) {
      const p = this.tracker();
      if (!p) this.unfollow();
      else {
        if (this.transition < 1) {
          this.transition = Math.min(1, this.transition + dt / this.transitionS);
          const k = 1 - easeInOutCubic(this.transition);
          for (let c = 0; c < 3; c++) this.offset[c] = this.offset0[c]! * k;
        } else {
          this.offset[0] = this.offset[1] = this.offset[2] = 0;
        }
        for (let c = 0; c < 3; c++) this.focus[c] = p[c]! + this.offset[c]!;
      }
    }

    const d = this.distance;
    const cp = Math.cos(this.pitch.value);
    const off = [
      d * cp * Math.cos(this.yaw.value),
      d * cp * Math.sin(this.yaw.value),
      d * Math.sin(this.pitch.value),
    ];
    for (let c = 0; c < 3; c++) this.position[c] = this.focus[c]! + off[c]!;

    // Camera at the origin, looking along −offset with z up.
    const cam = this.camera;
    cam.position.set(0, 0, 0);
    cam.up.set(0, 0, 1);
    cam.lookAt(-off[0]!, -off[1]!, -off[2]!);
    // Depth range around the focus; the log depth buffer handles the rest.
    cam.near = Math.max(d * 1e-4, 1e-9);
    cam.far = Math.max(d * 1e6, 1e5);
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld(true);
  }

  /** World direction (unit) of the ray through normalised device coordinates (x, y). */
  ray(ndcX: number, ndcY: number): [number, number, number] {
    const v = this.tmpV.set(ndcX, ndcY, 0.5).unproject(this.camera).normalize();
    return [v.x, v.y, v.z];
  }
}

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}
