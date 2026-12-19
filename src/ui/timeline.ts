/**
 * Time controls (DESIGN §3.6, §6.2, §6.4): the rewind tape along the bottom edge and the
 * logarithmic warp dial at the bottom right.
 *
 * - The tape spans the restorable history. The scrub head (◆) sits at the rendered time;
 *   merges are vermilion ticks above the line and throws bone ticks below. After a rewind the
 *   recorded future to the right of the head is drawn as a solid hairline (it will replay);
 *   after a throw in the past the discarded future is a faint dashed "ghost".
 * - The dial runs from 1× to 10⁹× over a half circle with a detent at each decade. When the
 *   warp is auto-limited the needle splits: a hairline at the requested rate and a filled
 *   needle at the achieved one. While time is held the needle is a brass hairline.
 */
import { superscript, warp as fmtWarp } from './format';

const SVG = 'http://www.w3.org/2000/svg';

function svg<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number> = {},
): SVGElementTagNameMap[K] {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
}

export interface TapeMarker {
  t: number;
  kind: 'impact' | 'throw';
}

export interface TapeState {
  /** Restorable span (yr). */
  start: number;
  end: number;
  /** Rendered time (yr). */
  head: number;
  /** End of the recorded future after a rewind (yr), or NaN. */
  recordedEnd: number;
  /** Ghost future span after a branch (yr), or NaN. */
  ghostEnd: number;
  markers: readonly TapeMarker[];
  ghostMarkers: readonly TapeMarker[];
  /** Offset of the head from the newest time, while rewound (yr; ≤ 0), or NaN. */
  rewound: number;
}

export interface TapeHandlers {
  scrubStart(): void;
  scrub(t: number): void;
  scrubEnd(t: number): void;
}

const TAPE_H = 30;
const BASE_Y = 15;
const MAX_MARKERS = 64;

export class RewindTape {
  readonly el = document.createElement('div');
  private readonly svgEl = svg('svg', { class: 'tape-svg', height: TAPE_H });
  private readonly past = svg('line', { class: 'tape-past', y1: BASE_Y, y2: BASE_Y });
  private readonly future = svg('line', { class: 'tape-future', y1: BASE_Y, y2: BASE_Y });
  private readonly ghost = svg('line', { class: 'tape-ghost', y1: BASE_Y, y2: BASE_Y });
  private readonly head = svg('path', { class: 'tape-head', d: 'M0 -5 L5 0 L0 5 L-5 0 Z' });
  private readonly marks: SVGPathElement[] = [];
  private readonly label = document.createElement('span');
  private width = 0;
  private state: TapeState | null = null;
  private dragging = false;
  private lastLabel = '';

  constructor(private readonly on: TapeHandlers) {
    this.el.className = 'tape plate-free';
    this.el.setAttribute('role', 'slider');
    this.el.setAttribute('aria-label', 'Rewind tape: drag to scrub through time');
    this.el.tabIndex = -1;
    this.svgEl.append(this.past, this.future, this.ghost);
    for (let k = 0; k < 2 * MAX_MARKERS; k++) {
      const m = svg('path', { class: 'tape-mark' });
      this.marks.push(m);
      this.svgEl.append(m);
    }
    this.svgEl.append(this.head);
    this.label.className = 'tape-label';
    this.el.append(this.svgEl, this.label);
    this.el.addEventListener('pointerdown', (e) => {
      if (!this.state || e.button !== 0) return;
      this.el.setPointerCapture(e.pointerId);
      this.dragging = true;
      this.on.scrubStart();
      this.on.scrub(this.timeAt(e.clientX));
    });
    this.el.addEventListener('pointermove', (e) => {
      if (this.dragging) this.on.scrub(this.timeAt(e.clientX));
    });
    const end = (e: PointerEvent): void => {
      if (!this.dragging) return;
      this.dragging = false;
      this.on.scrubEnd(this.timeAt(e.clientX));
    };
    this.el.addEventListener('pointerup', end);
    this.el.addEventListener('pointercancel', end);
  }

  get scrubbing(): boolean {
    return this.dragging;
  }

  private span(s: TapeState): [number, number] {
    let hi = s.end;
    if (Number.isFinite(s.recordedEnd) && s.recordedEnd > hi) hi = s.recordedEnd;
    if (Number.isFinite(s.ghostEnd) && s.ghostEnd > hi) hi = s.ghostEnd;
    if (s.head > hi) hi = s.head;
    const lo = Math.min(s.start, s.head);
    return [lo, hi > lo ? hi : lo + 1e-9];
  }

  /** x (CSS px within the tape) of time t. */
  xOf(t: number): number {
    const s = this.state;
    if (!s) return 0;
    const [lo, hi] = this.span(s);
    return 6 + ((t - lo) / (hi - lo)) * Math.max(1, this.width - 12);
  }

  private timeAt(clientX: number): number {
    const s = this.state!;
    const r = this.el.getBoundingClientRect();
    const [lo, hi] = this.span(s);
    const u = (clientX - r.left - 6) / Math.max(1, r.width - 12);
    const t = lo + Math.min(1, Math.max(0, u)) * (hi - lo);
    // Scrubbing reaches as far as the recorded history, not into the ghost.
    const max = Number.isFinite(s.recordedEnd) ? Math.max(s.end, s.recordedEnd) : s.end;
    return Math.max(s.start, Math.min(max, t));
  }

  update(s: TapeState): void {
    this.state = s;
    this.width = this.el.clientWidth;
    if (this.width === 0) return;
    this.svgEl.setAttribute('width', String(this.width));
    const xs = this.xOf(s.start);
    const xh = this.xOf(s.head);
    const xe = this.xOf(s.end);
    setX(this.past, xs, xh);
    const rec = Number.isFinite(s.recordedEnd) ? Math.max(s.recordedEnd, s.end) : s.end;
    setX(this.future, xh, this.xOf(rec));
    this.future.style.display = rec > s.head ? '' : 'none';
    if (Number.isFinite(s.ghostEnd) && s.ghostEnd > s.head) {
      this.ghost.style.display = '';
      setX(this.ghost, Math.max(xh, xe), this.xOf(s.ghostEnd));
    } else {
      this.ghost.style.display = 'none';
    }
    this.head.setAttribute('transform', `translate(${xh.toFixed(1)} ${BASE_Y})`);
    let k = 0;
    const put = (m: TapeMarker, ghost: boolean): void => {
      if (k >= this.marks.length || m.t < s.start) return;
      const el = this.marks[k++]!;
      const x = this.xOf(m.t).toFixed(1);
      el.style.display = '';
      el.setAttribute(
        'd',
        m.kind === 'impact'
          ? `M${x} ${BASE_Y - 3} l-3.5 -6 h7 Z`
          : `M${x} ${BASE_Y + 3} l-3 5 h6 Z`,
      );
      el.setAttribute('class', `tape-mark ${m.kind}${ghost ? ' ghost' : ''}`);
    };
    for (const m of s.markers) put(m, false);
    for (const m of s.ghostMarkers) put(m, true);
    for (; k < this.marks.length; k++) this.marks[k]!.style.display = 'none';
    const label = Number.isFinite(s.rewound) && s.rewound < 0 ? s.rewound : NaN;
    const text = Number.isNaN(label) ? '' : rewindLabel(label);
    if (text !== this.lastLabel) {
      this.lastLabel = text;
      this.label.textContent = text;
      this.label.hidden = text === '';
    }
  }
}

/** "REWIND −0.84 yr" (or d / kyr). */
export function rewindLabel(dtYr: number): string {
  const a = Math.abs(dtYr);
  const [v, u] = a < 1 ? [a * 365.256898, 'd'] : a < 1000 ? [a, 'yr'] : [a / 1000, 'kyr'];
  const digits = v >= 100 ? 0 : v >= 10 ? 1 : 2;
  return `REWIND \u2212${v.toFixed(digits)} ${u}`;
}

function setX(e: SVGLineElement, x1: number, x2: number): void {
  e.setAttribute('x1', x1.toFixed(1));
  e.setAttribute('x2', x2.toFixed(1));
}

// ---------------------------------------------------------------------------- warp dial

export const WARP_MIN_LOG = 0;
export const WARP_MAX_LOG = 9;
/** Snap to a decade within this many decades of it. */
const DETENT = 0.08;
const R = 44;
const CX = 56;
const CY = 52;

export interface DialHandlers {
  /** A new requested warp (×). */
  set(warp: number): void;
  /** One detent of the 1-3 ladder up or down. */
  step(dir: 1 | -1): void;
}

/** Angle on the dial (rad, π at 1×, 0 at 10⁹×) for a warp. */
export function dialAngle(warp: number): number {
  const l = Math.log10(Math.max(1, warp));
  const u = (Math.min(WARP_MAX_LOG, Math.max(WARP_MIN_LOG, l)) - WARP_MIN_LOG) / WARP_MAX_LOG;
  return Math.PI * (1 - u);
}

/** Warp for a dial angle, with soft detents on the decades. */
export function dialWarp(angle: number): number {
  const u = 1 - Math.min(Math.PI, Math.max(0, angle)) / Math.PI;
  let l = WARP_MIN_LOG + u * (WARP_MAX_LOG - WARP_MIN_LOG);
  const near = Math.round(l);
  if (Math.abs(l - near) < DETENT) l = near;
  const w = Math.pow(10, l);
  // Two significant digits: the dial is not a vernier.
  return Number(w.toPrecision(2));
}

export class WarpDial {
  readonly el = document.createElement('div');
  private readonly svgEl = svg('svg', {
    class: 'dial-svg',
    width: 112,
    height: 60,
    viewBox: '0 0 112 60',
  });
  private readonly needle = svg('line', { class: 'needle', x1: CX, y1: CY });
  private readonly request = svg('line', { class: 'needle-request', x1: CX, y1: CY });
  private readonly hub = svg('circle', { class: 'hub', cx: CX, cy: CY, r: 2.5 });
  private dragging = false;
  private lastKey = '';

  constructor(private readonly on: DialHandlers) {
    this.el.className = 'dial';
    this.el.setAttribute('role', 'slider');
    this.el.setAttribute('aria-label', 'Time warp');
    this.el.setAttribute('aria-valuemin', '1');
    this.el.setAttribute('aria-valuemax', '1000000000');
    this.el.tabIndex = 0;
    const arc = svg('path', {
      class: 'arc',
      d: `M${CX - R} ${CY} A${R} ${R} 0 0 1 ${CX + R} ${CY}`,
    });
    this.svgEl.append(arc);
    for (let d = WARP_MIN_LOG; d <= WARP_MAX_LOG; d++) {
      const a = dialAngle(Math.pow(10, d));
      const major = d % 3 === 0;
      const r0 = R - (major ? 7 : 4);
      this.svgEl.append(
        svg('line', {
          class: major ? 'tick major' : 'tick',
          x1: CX + r0 * Math.cos(a),
          y1: CY - r0 * Math.sin(a),
          x2: CX + R * Math.cos(a),
          y2: CY - R * Math.sin(a),
        }),
      );
      if (major) {
        const t = svg('text', {
          class: 'tick-label',
          x: CX + (R + 8) * Math.cos(a),
          y: CY - (R + 8) * Math.sin(a) + 3,
        });
        t.textContent = d === 0 ? '1' : `10${superscript(d)}`;
        this.svgEl.append(t);
      }
    }
    this.svgEl.append(this.request, this.needle, this.hub);
    this.el.append(this.svgEl);
    const angleAt = (e: PointerEvent): number => {
      const r = this.svgEl.getBoundingClientRect();
      const x = ((e.clientX - r.left) / r.width) * 112 - CX;
      const y = CY - ((e.clientY - r.top) / r.height) * 60;
      return Math.atan2(Math.max(0, y), x);
    };
    this.el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      this.el.setPointerCapture(e.pointerId);
      this.dragging = true;
      this.on.set(dialWarp(angleAt(e)));
    });
    this.el.addEventListener('pointermove', (e) => {
      if (this.dragging) this.on.set(dialWarp(angleAt(e)));
    });
    const end = (): void => {
      this.dragging = false;
    };
    this.el.addEventListener('pointerup', end);
    this.el.addEventListener('pointercancel', end);
    this.el.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.on.step(e.deltaY < 0 ? 1 : -1);
      },
      { passive: false },
    );
    this.el.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowUp' || e.key === 'ArrowRight') this.on.step(1);
      else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') this.on.step(-1);
      else return;
      e.preventDefault();
      e.stopPropagation();
    });
  }

  /** Requested and achieved warp (NaN: unknown); held draws the needle as a brass hairline. */
  update(requested: number, achieved: number, held: boolean): void {
    const limited = !held && Number.isFinite(achieved) && achieved < 0.97 * requested;
    const key = `${requested}|${limited ? achieved.toPrecision(2) : ''}|${held}`;
    if (key === this.lastKey) return;
    this.lastKey = key;
    setNeedle(this.request, dialAngle(requested), R - 3);
    this.request.style.display = limited ? '' : 'none';
    setNeedle(this.needle, dialAngle(limited ? achieved : requested), R - 3);
    this.needle.classList.toggle('held', held);
    this.el.setAttribute('aria-valuenow', String(requested));
    this.el.setAttribute('aria-valuetext', fmtWarp(requested));
  }
}

function setNeedle(e: SVGLineElement, a: number, r: number): void {
  e.setAttribute('x2', (CX + r * Math.cos(a)).toFixed(2));
  e.setAttribute('y2', (CY - r * Math.sin(a)).toFixed(2));
}
