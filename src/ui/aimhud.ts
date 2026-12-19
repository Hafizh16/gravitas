/**
 * Aiming marks in screen space (DESIGN §3.1, §3.2, §6.2): the rubber band with its detent ticks,
 * the spawn ring, the readout at the cursor, the orbit-assist badge, encounter ticks, and for a
 * collision the impact reticle, its countdown and brackets on the partner. SVG and DOM over the
 * canvas, built once and moved each frame; the path itself is drawn in WebGL (render/marks.ts).
 */
import { num, timeUnits, YEAR_S } from './format';
import type { Rect } from './labels';

const SVG = 'http://www.w3.org/2000/svg';
const MAX_TICKS = 32;
/** Half the reticle's extent, px (its cross arms reach 14). */
const RETICLE_HALF = 15;
/** Line heights of the readout and the impact label, px. */
const READOUT_H = 22;
const IMPACT_H = 18;

function svg<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number> = {},
): SVGElementTagNameMap[K] {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
}

function div(cls: string): HTMLDivElement {
  const e = document.createElement('div');
  e.className = cls;
  return e;
}

export interface Point2 {
  x: number;
  y: number;
}

export interface AimFrame {
  spawn: Point2;
  cursor: Point2;
  /** Whether the pointer has left the spawn point far enough for a throw. */
  armed: boolean;
  /** Screen px along the band for the 1 v꜀ and √2 v꜀ detents. */
  detentPx: readonly [number, number];
  speedKms: number;
  fraction: number;
  e: number;
  iDeg: number;
  assist: boolean;
  /** Name of the node the throw is about, for the assist badge. */
  around: string;
  /** "fate" class of the headline fate, for the readout colour. */
  fate: 'bound' | 'eccentric' | 'escape' | 'collision' | 'pending';
}

export interface ImpactMark {
  x: number;
  y: number;
  /** Simulation time to impact (yr) and real seconds at the resume warp. */
  dtYr: number;
  realS: number;
  partner: { x: number; y: number; r: number } | null;
}

export class AimHud {
  readonly root = div('aim');
  private readonly layer = svg('svg', { class: 'aim-svg' });
  private readonly band = svg('line', { class: 'band' });
  private readonly spawnRing = svg('circle', { class: 'spawn', r: 4.5 });
  private readonly detents = [svg('line', { class: 'detent' }), svg('line', { class: 'detent' })];
  private readonly detentLabels = [
    svg('text', { class: 'detent-label' }),
    svg('text', { class: 'detent-label' }),
  ];
  private readonly reticle = svg('g', { class: 'reticle' });
  private readonly brackets = svg('path', { class: 'brackets' });
  private readonly ticks: SVGLineElement[] = [];
  private readonly readout = div('aim-readout');
  private readonly badge = div('assist-badge');
  private readonly impact = div('impact-label');
  private readonly held = div('time-held');
  private readonly time = timeUnits();
  private lastReadout = '';
  private lastBadge = '';
  private lastImpact = '';
  /** Where the readout sits this frame (NaN when hidden), so the impact label can avoid it. */
  private readoutX = NaN;
  private readoutY = 0;
  /** Widths, measured once per text change (NaN: not yet). */
  private readoutW = NaN;
  private impactW = NaN;
  private markX = NaN;
  private markY = 0;
  private impactX = 0;
  private impactY = 0;
  private readonly boxes: Rect[] = [];
  private readonly pool: Rect[] = [0, 1, 2].map(() => ({ x0: 0, y0: 0, x1: 0, y1: 0 }));

  constructor(parent: HTMLElement) {
    this.layer.setAttribute('aria-hidden', 'true');
    this.layer.append(this.band, this.spawnRing, ...this.detents, ...this.detentLabels);
    this.detentLabels[0]!.textContent = '1';
    this.detentLabels[1]!.textContent = '√2';
    this.reticle.append(
      svg('circle', { r: 8 }),
      svg('path', { d: 'M-14 0 H-5 M5 0 H14 M0 -14 V-5 M0 5 V14' }),
    );
    this.layer.append(this.reticle, this.brackets);
    for (let k = 0; k < MAX_TICKS; k++) {
      const t = svg('line', { class: 'enc-tick' });
      this.ticks.push(t);
      this.layer.append(t);
    }
    this.held.innerHTML = '<span class="label">Time held</span><span class="bars">‖</span>';
    this.readout.setAttribute('role', 'status');
    this.root.append(this.layer, this.readout, this.badge, this.impact, this.held);
    parent.append(this.root);
    this.hide();
  }

  /** Show or hide the "time held" tag (aiming or scrubbing). */
  setHeld(held: boolean): void {
    this.held.hidden = !held;
  }

  hide(): void {
    this.layer.style.display = 'none';
    this.readout.hidden = true;
    this.badge.hidden = true;
    this.impact.hidden = true;
    this.readoutX = NaN;
    this.markX = NaN;
  }

  /**
   * Screen boxes of the readout, the reticle and its countdown this frame, for body labels to
   * keep clear of: the marks are what the player is reading while aiming.
   */
  obstacles(): readonly Rect[] {
    const out = this.boxes;
    out.length = 0;
    if (!Number.isNaN(this.readoutX)) {
      if (Number.isNaN(this.readoutW)) this.readoutW = this.readout.offsetWidth;
      const x = this.readoutX;
      const y = this.readoutY;
      out.push(box(this.pool[0]!, x, y, x + this.readoutW, y + READOUT_H));
    }
    if (!Number.isNaN(this.markX)) {
      const x = this.markX;
      const y = this.markY;
      out.push(
        box(this.pool[1]!, x - RETICLE_HALF, y - RETICLE_HALF, x + RETICLE_HALF, y + RETICLE_HALF),
      );
      if (Number.isNaN(this.impactW)) this.impactW = this.impact.offsetWidth;
      const lx = this.impactX;
      const ly = this.impactY;
      out.push(box(this.pool[2]!, lx, ly, lx + this.impactW, ly + IMPACT_H));
    }
    return out;
  }

  show(f: AimFrame): void {
    this.layer.style.display = '';
    const dx = f.cursor.x - f.spawn.x;
    const dy = f.cursor.y - f.spawn.y;
    const len = Math.hypot(dx, dy);
    setLine(this.band, f.spawn.x, f.spawn.y, f.cursor.x, f.cursor.y);
    this.band.style.display = f.armed && !f.assist ? '' : 'none';
    this.spawnRing.setAttribute('cx', f.spawn.x.toFixed(1));
    this.spawnRing.setAttribute('cy', f.spawn.y.toFixed(1));
    const ux = len > 0 ? dx / len : 1;
    const uy = len > 0 ? dy / len : 0;
    for (let k = 0; k < 2; k++) {
      const d = f.detentPx[k]!;
      const tick = this.detents[k]!;
      const label = this.detentLabels[k]!;
      const show = f.armed && !f.assist;
      tick.style.display = show ? '' : 'none';
      label.style.display = show ? '' : 'none';
      if (!show) continue;
      const cx = f.spawn.x + ux * d;
      const cy = f.spawn.y + uy * d;
      // A tick across the band, brighter once the band reaches it.
      setLine(tick, cx - uy * 5, cy + ux * 5, cx + uy * 5, cy - ux * 5);
      tick.classList.toggle('passed', len >= d - 0.5);
      label.setAttribute('x', (cx - uy * 13).toFixed(1));
      label.setAttribute('y', (cy + ux * 13 + 3.5).toFixed(1));
    }

    this.readout.hidden = !f.armed;
    if (f.armed) {
      const text =
        `${num(f.speedKms, 3)}|${f.fraction.toFixed(2)}|${f.e.toFixed(2)}|` +
        `${Math.round(f.iDeg)}|${f.fate}`;
      if (text !== this.lastReadout) {
        this.lastReadout = text;
        this.readoutW = NaN;
        this.readout.className = `aim-readout fate-${f.fate}`;
        this.readout.innerHTML =
          `<span class="num">${num(f.speedKms, 3)}</span><span class="unit">km/s</span>` +
          `<span class="sep">·</span><span class="num">${f.fraction.toFixed(2)}</span>` +
          `<span class="sym">v<sub>c</sub></span><span class="sep">·</span>` +
          `<span class="sym">e</span><span class="num">${f.e.toFixed(2)}</span>` +
          `<span class="sep">·</span><span class="sym">i</span>` +
          `<span class="num">${Math.round(f.iDeg)}°</span>`;
      }
      place(this.readout, f.cursor.x + 18, f.cursor.y + 16);
    }
    this.readoutX = f.armed ? f.cursor.x + 18 : NaN;
    this.readoutY = f.cursor.y + 16;
    this.badge.hidden = !f.assist;
    if (f.assist) {
      const text = `circular · around ${f.around} (Hill)`;
      if (text !== this.lastBadge) {
        this.lastBadge = text;
        this.badge.innerHTML =
          `<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">` +
          `<circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" stroke-width="1.5"/>` +
          `</svg><span></span>`;
        this.badge.querySelector('span')!.textContent = text;
      }
      place(this.badge, f.cursor.x + 18, f.cursor.y + (f.armed ? 38 : 16));
    }
  }

  /** The impact reticle, or null to hide it. */
  setImpact(m: ImpactMark | null): void {
    this.reticle.style.display = m ? '' : 'none';
    this.brackets.style.display = m?.partner ? '' : 'none';
    this.impact.hidden = !m;
    this.markX = m ? m.x : NaN;
    if (!m) return;
    this.markY = m.y;
    this.reticle.setAttribute('transform', `translate(${m.x.toFixed(1)} ${m.y.toFixed(1)})`);
    if (m.partner) {
      const { x, y } = m.partner;
      const r = Math.max(m.partner.r, 6) + 5;
      const a = 5;
      this.brackets.setAttribute(
        'd',
        `M${x - r} ${y - r + a}V${y - r}H${x - r + a}` +
          `M${x + r - a} ${y - r}H${x + r}V${y - r + a}` +
          `M${x + r} ${y + r - a}V${y + r}H${x + r - a}` +
          `M${x - r + a} ${y + r}H${x - r}V${y + r - a}`,
      );
    }
    const t = this.time.format(m.dtYr, 2);
    const text = `impact in ${realTime(m.realS)} · ${t.num} ${t.unit}`;
    if (text !== this.lastImpact) {
      this.lastImpact = text;
      this.impactW = NaN;
      this.impact.textContent = text;
    }
    // Above and right of the reticle, unless that lands on the readout: then above the readout.
    let ly = m.y - 26;
    const lx = m.x + 16;
    const rx = this.readoutX;
    if (!Number.isNaN(rx) && lx < rx + 320 && lx + 220 > rx) {
      const ry = this.readoutY;
      if (ly < ry + 24 && ly + 18 > ry) ly = ry - 24;
    }
    place(this.impact, lx, ly);
    this.impactX = lx;
    this.impactY = ly;
  }

  /** Encounter ticks: screen position and the path's direction there. */
  setTicks(ticks: readonly { x: number; y: number; dx: number; dy: number }[]): void {
    for (let k = 0; k < MAX_TICKS; k++) {
      const el = this.ticks[k]!;
      const t = ticks[k];
      if (!t) {
        el.style.display = 'none';
        continue;
      }
      el.style.display = '';
      const l = Math.hypot(t.dx, t.dy) || 1;
      const nx = -t.dy / l;
      const ny = t.dx / l;
      setLine(el, t.x - nx * 6, t.y - ny * 6, t.x + nx * 6, t.y + ny * 6);
    }
  }
}

/** Real seconds as s / min / h, two significant digits. */
export function realTime(s: number): string {
  if (!Number.isFinite(s)) return '∞';
  if (s < 90) return `${num(s, 2)} s`;
  if (s < 5400) return `${num(s / 60, 2)} min`;
  return `${num(s / 3600, 2)} h`;
}

/** Real seconds for a simulation interval at a warp. */
export function realSeconds(dtYr: number, warp: number): number {
  return warp > 0 ? (dtYr * YEAR_S) / warp : Infinity;
}

function setLine(e: SVGLineElement, x1: number, y1: number, x2: number, y2: number): void {
  e.setAttribute('x1', x1.toFixed(1));
  e.setAttribute('y1', y1.toFixed(1));
  e.setAttribute('x2', x2.toFixed(1));
  e.setAttribute('y2', y2.toFixed(1));
}

function box(r: Rect, x0: number, y0: number, x1: number, y1: number): Rect {
  r.x0 = x0;
  r.y0 = y0;
  r.x1 = x1;
  r.y1 = y1;
  return r;
}

function place(e: HTMLElement, x: number, y: number): void {
  e.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
}
