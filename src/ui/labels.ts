/**
 * Body label layout (DESIGN §4.5). Labels sit just off the limb, up and to the right, in small
 * caps. When labels would collide with each other, with another body's disc, or with a HUD
 * plate, the more important one is kept: the focused body, then stars, then by mass. A label
 * that loses its place fades out over a tenth of a second instead of popping.
 */

/** A labelled body as the renderer sees it (CSS px). */
export interface Label {
  id: number;
  name: string;
  /** Body centre on screen. */
  x: number;
  y: number;
  /** Visible radius on screen, glow included for stars. */
  r: number;
  /** Larger wins a collision. */
  priority: number;
  /** Laid out by LabelLayout: top-left of the text box and opacity. */
  lx: number;
  ly: number;
  alpha: number;
}

export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Text height of a label box (CSS px) and the gap between the limb and the text. */
const HEIGHT = 14;
const GAP = 6;
/** Breathing room kept around every box when testing overlap (CSS px). */
const PAD = 3;
/** Fade time constant (s). */
const FADE_S = 0.1;
/** Candidate directions from the body centre (unit vectors, screen y down). */
const SPOTS: readonly (readonly [number, number])[] = [
  [0.866, -0.5],
  [0.866, 0.5],
  [-0.866, -0.5],
  [-0.866, 0.5],
];

export type Measure = (text: string) => number;

/** Width of a label in the body-label style: 10.5 px uppercase serif, 0.14 em tracking. */
export function canvasMeasure(font: string): Measure {
  const cache = new Map<string, number>();
  const ctx =
    typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
  return (text) => {
    let w = cache.get(text);
    if (w === undefined) {
      if (ctx) {
        ctx.font = font;
        w = ctx.measureText(text.toUpperCase()).width + 0.14 * 10.5 * text.length;
      } else {
        w = 8.8 * text.length;
      }
      cache.set(text, w);
    }
    return w;
  };
}

export class LabelLayout {
  private readonly shown = new Map<number, number>();
  private readonly order: Label[] = [];
  /** Boxes accepted this frame: a pool of which the first nPlaced are live. */
  private readonly placed: Rect[] = [];
  private nPlaced = 0;
  /** Spot each label used last frame, tried first so labels do not hop between spots. */
  private readonly spot = new Map<number, number>();

  constructor(private readonly measure: Measure) {}

  /**
   * Place labels, decide which are visible, and advance their fades by dtS. Bodies are the
   * discs that labels must not cover (a label may touch its own body's glow, not another's).
   */
  layout(labels: Label[], obstacles: readonly Rect[], dtS: number): void {
    const order = this.order;
    order.length = 0;
    for (const l of labels) order.push(l);
    order.sort((a, b) => b.priority - a.priority);
    this.nPlaced = 0;
    const k = 1 - Math.exp(-Math.max(dtS, 0) / FADE_S);
    for (const l of order) {
      const w = this.measure(l.name);
      // Up-right first, then down-right, up-left, down-left: 30° off the horizontal, just off
      // the limb. The spot used last frame is tried first; the first free spot wins.
      const d = l.r + GAP;
      const last = this.spot.get(l.id) ?? 0;
      let free = false;
      for (let c = -1; c < SPOTS.length && !free; c++) {
        const s = c < 0 ? last : c;
        if (c === last) continue;
        this.place(l, s, w, d);
        const box = this.next();
        box.x0 = l.lx - PAD;
        box.y0 = l.ly - PAD;
        box.x1 = l.lx + w + PAD;
        box.y1 = l.ly + HEIGHT + PAD;
        free = this.isFree(box, l, labels, obstacles);
        if (free) {
          this.nPlaced++;
          this.spot.set(l.id, s);
        }
      }
      // A label that lost its place fades out where it last stood.
      if (!free) this.place(l, last, w, d);
      const a0 = this.shown.get(l.id) ?? 0;
      const a = a0 + ((free ? 1 : 0) - a0) * k;
      this.shown.set(l.id, a);
      l.alpha = a;
    }
    if (this.shown.size > 2 * labels.length + 16) {
      const live = new Set(labels.map((l) => l.id));
      for (const id of this.shown.keys()) {
        if (live.has(id)) continue;
        this.shown.delete(id);
        this.spot.delete(id);
      }
    }
  }

  private place(l: Label, spot: number, w: number, d: number): void {
    const [cx, cy] = SPOTS[spot]!;
    l.lx = cx > 0 ? l.x + cx * d : l.x + cx * d - w;
    l.ly = l.y + cy * d - HEIGHT / 2;
  }

  /** The pooled box after the live ones (not yet accepted). */
  private next(): Rect {
    return (this.placed[this.nPlaced] ??= { x0: 0, y0: 0, x1: 0, y1: 0 });
  }

  private isFree(box: Rect, l: Label, labels: readonly Label[], obstacles: readonly Rect[]) {
    for (let i = 0; i < this.nPlaced; i++) if (overlaps(box, this.placed[i]!)) return false;
    for (const r of obstacles) if (overlaps(box, r)) return false;
    for (const o of labels) if (o.id !== l.id && circleHits(box, o.x, o.y, o.r)) return false;
    return true;
  }

  /** Forget fade state (scene change). */
  reset(): void {
    this.shown.clear();
    this.spot.clear();
  }
}

function overlaps(a: Rect, b: Rect): boolean {
  return a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
}

function circleHits(b: Rect, cx: number, cy: number, r: number): boolean {
  const x = Math.min(Math.max(cx, b.x0), b.x1);
  const y = Math.min(Math.max(cy, b.y0), b.y1);
  return (x - cx) * (x - cx) + (y - cy) * (y - cy) < r * r;
}
