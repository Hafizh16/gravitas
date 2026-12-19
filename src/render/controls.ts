/**
 * Pointer, wheel and touch input (DESIGN §3.1, §3.4). The primary button (one finger on touch)
 * throws; the secondary button or Alt + primary turns the view; the middle button or Ctrl +
 * drag pans. The wheel zooms toward the cursor, or tilts the throw while aiming. Two fingers
 * pinch to zoom and drag to turn; a second finger cancels a throw in progress. Double-click
 * follows a body.
 */
import type { CameraRig } from './camera';

export interface PickTarget {
  id: number;
  x: number;
  y: number;
  rPx: number;
}

export interface ControlHandlers {
  /** Screen-space pick candidates for the current frame. */
  picks(): readonly PickTarget[];
  follow(id: number): void;
  unfollow(): void;
  interacted(): void;
  /** A throw gesture begins at a canvas point (CSS px); false if no throw starts there. */
  aimStart(x: number, y: number, timeStamp: number): boolean;
  aimMove(x: number, y: number, timeStamp: number): void;
  aimEnd(x: number, y: number): void;
  aimCancel(): void;
  /** Wheel while aiming: inclination steps (+1 / −1). */
  aimTilt(dir: number): void;
  aiming(): boolean;
}

const TURN_PER_PX = 0.0055;

export class Controls {
  private readonly pointers = new Map<number, { x: number; y: number }>();
  private mode: 'turn' | 'pan' | 'aim' | null = null;
  private lastT = 0;
  private lastMoveT = 0;
  private pinchDist = 0;
  private pinchMid = { x: 0, y: 0 };

  constructor(
    private readonly el: HTMLElement,
    private readonly rig: CameraRig,
    private readonly on: ControlHandlers,
  ) {
    el.addEventListener('pointerdown', this.down);
    el.addEventListener('pointermove', this.move);
    el.addEventListener('pointerup', this.up);
    el.addEventListener('pointercancel', this.up);
    el.addEventListener('wheel', this.wheel, { passive: false });
    el.addEventListener('dblclick', this.dbl);
    el.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  private readonly down = (e: PointerEvent): void => {
    this.el.setPointerCapture(e.pointerId);
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    this.rig.hold();
    this.on.interacted();
    this.lastT = e.timeStamp;
    if (this.pointers.size === 2) {
      if (this.mode === 'aim') this.on.aimCancel();
      const [a, b] = [...this.pointers.values()] as [
        { x: number; y: number },
        { x: number; y: number },
      ];
      this.pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
      this.pinchMid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      this.mode = 'turn';
      return;
    }
    const pan = e.button === 1 || ((e.ctrlKey || e.metaKey) && e.button === 0);
    const turn = e.button === 2 || (e.altKey && e.button === 0);
    if (!pan && !turn && e.button === 0) {
      const r = this.el.getBoundingClientRect();
      if (this.on.aimStart(e.clientX - r.left, e.clientY - r.top, e.timeStamp)) {
        this.mode = 'aim';
        this.el.classList.add('aiming');
        return;
      }
    }
    this.mode = pan ? 'pan' : 'turn';
    this.el.classList.add('dragging');
  };

  private readonly move = (e: PointerEvent): void => {
    const p = this.pointers.get(e.pointerId);
    if (!p || !this.mode) return;
    const dt = Math.max(1e-3, (e.timeStamp - this.lastT) / 1000);
    this.lastT = e.timeStamp;
    this.lastMoveT = e.timeStamp;
    if (this.pointers.size === 2) {
      p.x = e.clientX;
      p.y = e.clientY;
      const [a, b] = [...this.pointers.values()] as [
        { x: number; y: number },
        { x: number; y: number },
      ];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      if (this.pinchDist > 0 && d > 0) this.rig.zoom(this.pinchDist / d);
      this.rig.orbit(
        -(mid.x - this.pinchMid.x) * TURN_PER_PX,
        (mid.y - this.pinchMid.y) * TURN_PER_PX,
        dt,
      );
      this.pinchDist = d;
      this.pinchMid = mid;
      return;
    }
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    p.x = e.clientX;
    p.y = e.clientY;
    if (this.mode === 'aim') {
      const r = this.el.getBoundingClientRect();
      this.on.aimMove(e.clientX - r.left, e.clientY - r.top, e.timeStamp);
      return;
    }
    if (this.mode === 'pan') {
      const h = this.el.clientHeight || 1;
      this.rig.pan(dx / h, dy / h);
      this.on.unfollow();
    } else {
      this.rig.orbit(-dx * TURN_PER_PX, dy * TURN_PER_PX, dt);
    }
  };

  private readonly up = (e: PointerEvent): void => {
    this.pointers.delete(e.pointerId);
    if (this.pointers.size > 0) return;
    if (this.mode === 'aim') {
      const r = this.el.getBoundingClientRect();
      if (e.type === 'pointercancel') this.on.aimCancel();
      else this.on.aimEnd(e.clientX - r.left, e.clientY - r.top);
      this.mode = null;
      this.el.classList.remove('aiming');
      return;
    }
    // A pointer that rested before release throws nothing: no inertia.
    if (e.timeStamp - this.lastMoveT > 60) this.rig.hold();
    this.mode = null;
    this.el.classList.remove('dragging');
  };

  /** The aim ended elsewhere (Esc): forget the gesture. */
  endAim(): void {
    if (this.mode === 'aim') {
      this.mode = null;
      this.el.classList.remove('aiming');
    }
  }

  private readonly wheel = (e: WheelEvent): void => {
    e.preventDefault();
    this.on.interacted();
    if (this.on.aiming()) {
      if (e.deltaY !== 0) this.on.aimTilt(e.deltaY < 0 ? 1 : -1);
      return;
    }
    const lines = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1;
    const f = Math.exp(e.deltaY * lines * 0.0016);
    const r = this.el.getBoundingClientRect();
    const ndcX = ((e.clientX - r.left) / r.width) * 2 - 1;
    const ndcY = -((e.clientY - r.top) / r.height) * 2 + 1;
    const dir = this.rig.ray(ndcX, ndcY);
    const d = this.rig.distance;
    const p = this.rig.position;
    this.rig.zoom(f, [p[0]! + dir[0] * d, p[1]! + dir[1] * d, p[2]! + dir[2] * d]);
  };

  private readonly dbl = (e: MouseEvent): void => {
    const r = this.el.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    let best: PickTarget | null = null;
    let bestD = Infinity;
    for (const t of this.on.picks()) {
      const d = Math.hypot(t.x - x, t.y - y);
      if (d <= Math.max(t.rPx, 14) && d < bestD) {
        best = t;
        bestD = d;
      }
    }
    if (best) this.on.follow(best.id);
    else this.on.unfollow();
  };
}
