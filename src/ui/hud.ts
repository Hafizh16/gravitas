/**
 * The HUD (DESIGN §6): wordmark and scene title top left, the scenario index under it, the
 * scale statement top right, clock and warp dial bottom right, the rewind tape bottom left,
 * the throw drawer at the left edge, body labels, and a one-line hint. Plain DOM over the
 * canvas; every number goes through ui/format.ts and carries its unit.
 *
 * Until the first throw only the wordmark, the scale badge and a minimal clock show
 * (DESIGN §1, §6.1); reveal() brings in the drawer, the tape and the dial.
 */
import type { ScaleConfig } from '../physics/bodies';
import type { Scenario } from '../scenarios/registry';
import { ThrowDrawer } from './drawer';
import { rateUnits, timeUnits, warp as fmtWarp } from './format';
import { icon } from './icons';
import { canvasMeasure, LabelLayout, type Label, type Rect } from './labels';
import { RewindTape, WarpDial, type TapeState } from './timeline';

export interface HudHandlers {
  scenario(id: string): void;
  toggleScale(): void;
  togglePause(): void;
  warpStep(dir: 1 | -1): void;
  warpSet(warp: number): void;
  scrubStart(): void;
  scrub(t: number): void;
  scrubEnd(t: number): void;
  /** ◁◁: back to just before the last throw. */
  rewindJump(): void;
  drawerChanged(): void;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls = '',
  html = '',
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html) e.innerHTML = html;
  return e;
}

/** HUD elements that body labels avoid. */
const OBSTACLES =
  '.masthead > *, .index-toggle button, .index:not([hidden]), .scale-badge button, ' +
  '.timebar > *, .limited:not([hidden]), .hint:not(.gone), .debug:not([hidden]), ' +
  '.revealed .tapebar > *, .revealed .drawer';

export class Hud {
  private readonly title = el('span', 'scene-title');
  private readonly index = el('div', 'index plate');
  private readonly indexButton = el('button', 'engraved');
  private readonly scaleButton = el('button', 'engraved');
  private readonly clockNum = el('span', 'num');
  private readonly clockUnit = el('span', 'unit');
  private readonly warpNum = el('span', 'num');
  private readonly rateNum = el('span', 'num');
  private readonly rateUnit = el('span', 'unit');
  private readonly limited = el('div', 'limited');
  private readonly pauseButton = el('button', 'engraved');
  private readonly rewindButton = el('button', 'engraved rewind');
  private readonly controls = el('div', 'controls');
  private readonly transport = el('div', 'transport');
  readonly tape: RewindTape;
  readonly dial: WarpDial;
  readonly drawer: ThrowDrawer;
  revealed = false;
  private readonly labelLayer = el('div', 'labels');
  private readonly labelPool: HTMLElement[] = [];
  private readonly hint = el('div', 'hint');
  private readonly cards = new Map<string, HTMLButtonElement>();
  private readonly time = timeUnits();
  private readonly rate = rateUnits();
  private lastClock = '';
  private lastWarp = '';
  private readonly layout = new LabelLayout(
    canvasMeasure('400 10.5px "Libre Caslon Text", Georgia, serif'),
  );
  private readonly obstacles: Rect[] = [];
  private obstaclesAgeS = Infinity;
  /** How many of `obstacles` are the measured HUD plates. */
  private nPlates = 0;

  constructor(
    readonly root: HTMLElement,
    scenarios: readonly Scenario[],
    private readonly on: HudHandlers,
  ) {
    root.append(this.labelLayer);

    const mast = el('div', 'masthead');
    const word = el('span', 'wordmark');
    word.textContent = 'GRAVITAS';
    word.setAttribute('aria-label', 'Gravitas');
    mast.append(word, this.title);
    root.append(mast);

    const toggle = el('div', 'index-toggle');
    this.indexButton.innerHTML = `${icon.index}<span class="label">Scenarios</span>`;
    this.indexButton.setAttribute('aria-expanded', 'false');
    this.indexButton.setAttribute('aria-controls', 'scenario-index');
    this.indexButton.addEventListener('click', () => this.toggleIndex());
    toggle.append(this.indexButton);
    root.append(toggle);

    this.index.id = 'scenario-index';
    this.index.hidden = true;
    this.index.setAttribute('role', 'menu');
    for (const s of scenarios) {
      const card = el('button', 'card');
      card.setAttribute('role', 'menuitem');
      card.innerHTML =
        `<span class="title"></span><span class="line"></span>` +
        `<span class="source label"></span>`;
      card.querySelector('.title')!.textContent = s.title;
      card.querySelector('.line')!.textContent = s.line;
      card.querySelector('.source')!.textContent = s.source;
      card.addEventListener('click', () => {
        this.toggleIndex(false);
        this.on.scenario(s.id);
      });
      this.cards.set(s.id, card);
      this.index.append(card);
    }
    root.append(this.index);

    const badge = el('div', 'scale-badge');
    this.scaleButton.title = 'Switch scale mode (S)';
    this.scaleButton.addEventListener('click', () => this.on.toggleScale());
    badge.append(this.scaleButton);
    root.append(badge);

    this.drawer = new ThrowDrawer({ changed: () => this.on.drawerChanged() });
    root.append(this.drawer.el);

    const tapebar = el('div', 'tapebar');
    this.rewindButton.innerHTML = icon.rewind;
    this.rewindButton.setAttribute('aria-label', 'Rewind to before the last throw');
    this.rewindButton.title = 'Rewind to before the last throw (hold ← to scrub)';
    this.rewindButton.addEventListener('click', () => this.on.rewindJump());
    this.pauseButton.addEventListener('click', () => this.on.togglePause());
    this.tape = new RewindTape({
      scrubStart: () => this.on.scrubStart(),
      scrub: (t) => this.on.scrub(t),
      scrubEnd: (t) => this.on.scrubEnd(t),
    });
    this.transport.append(this.rewindButton);
    tapebar.append(this.transport, this.tape.el);
    root.append(tapebar);

    const bar = el('div', 'timebar');
    this.dial = new WarpDial({
      set: (w) => this.on.warpSet(w),
      step: (d) => this.on.warpStep(d),
    });
    const readout = el('div', 'readout');
    const r1 = el('div', 'row');
    const tLabel = el('span', 'unit', 't');
    r1.append(tLabel, this.clockNum, this.clockUnit);
    const r2 = el('div', 'row warp-row');
    r2.append(this.warpNum, el('span', 'sep', '·'), this.rateNum, this.rateUnit);
    this.limited.hidden = true;
    readout.append(r1, r2, this.limited);
    // Before the reveal the pause button sits by the clock; after, with the transport.
    this.controls.append(this.pauseButton);
    bar.append(this.dial.el, readout, this.controls);
    root.append(bar);

    this.hint.textContent = 'right-drag to turn the sky · scroll to zoom · double-click to follow';
    root.append(this.hint);
    this.setPaused(false);
  }

  /** Bring in the drawer, the tape and the dial (after the first throw). */
  reveal(): void {
    if (this.revealed) return;
    this.revealed = true;
    this.root.classList.add('revealed');
    this.transport.append(this.pauseButton);
    this.dismissHint();
    this.obstaclesAgeS = Infinity;
  }

  /** The rewind button pulses after a collision, inviting a second try. */
  pulseRewind(on: boolean): void {
    this.rewindButton.classList.toggle('pulse', on);
  }

  setTape(s: TapeState): void {
    if (this.revealed) this.tape.update(s);
  }

  setScenario(s: Scenario): void {
    this.title.textContent = s.title;
    for (const [id, card] of this.cards) card.setAttribute('aria-current', String(id === s.id));
    this.time.pick(0);
  }

  setScale(scale: ScaleConfig): void {
    this.scaleButton.innerHTML = scale.readable
      ? `<span class="label">Readable</span><span class="num">· planets ×${scale.fBody} · stars ×${scale.fStar}</span>`
      : `<span class="label">True scale</span><span class="num">· sizes as measured</span>`;
    this.scaleButton.setAttribute(
      'aria-label',
      scale.readable
        ? `Readable scale: planets enlarged ${scale.fBody} times, stars ${scale.fStar} times. Switch to true scale.`
        : 'True scale. Switch to readable scale.',
    );
  }

  setPaused(paused: boolean): void {
    this.pauseButton.innerHTML = paused ? icon.play : icon.pause;
    const label = paused ? 'Run (Space)' : 'Pause (Space)';
    this.pauseButton.setAttribute('aria-label', label);
    this.pauseButton.title = label;
    this.pauseButton.setAttribute('aria-pressed', String(paused));
  }

  /**
   * Clock in yr, requested warp, the measured effective warp (NaN while unknown), and whether
   * time is paused by the player or held (aiming, scrubbing).
   */
  setTime(tYr: number, warpReq: number, warpEff: number, paused: boolean, held = false): void {
    if (this.revealed) this.dial.update(warpReq, paused || held ? NaN : warpEff, held || paused);
    const t = this.time.format(tYr, tYr < 1e-3 ? 2 : 4);
    const clock = t.num + t.unit;
    if (clock !== this.lastClock) {
      this.lastClock = clock;
      this.clockNum.textContent = t.num;
      this.clockUnit.textContent = t.unit;
    }
    const shown = paused ? 0 : warpReq;
    const r = this.rate.format(shown, 2);
    const w = `${fmtWarp(shown)}|${r.num}|${r.unit}`;
    if (w !== this.lastWarp) {
      this.lastWarp = w;
      this.warpNum.textContent = fmtWarp(shown);
      this.rateNum.textContent = r.num;
      this.rateUnit.textContent = r.unit;
    }
    const isLimited = !paused && Number.isFinite(warpEff) && warpEff < 0.97 * warpReq;
    this.limited.hidden = !isLimited;
    if (isLimited)
      this.limited.textContent = `WARP LIMITED · ${fmtWarp(warpEff)} of ${fmtWarp(warpReq)} · accuracy kept`;
  }

  /** Lay out and draw body labels; dtS advances their fades. */
  setLabels(labels: Label[], focusId: number, dtS: number, marks: readonly Rect[] = []): void {
    this.obstaclesAgeS += dtS;
    if (this.obstaclesAgeS > 0.5) this.measureObstacles();
    // The plates are measured now and then; marks that move every frame ride on the end.
    this.obstacles.length = this.nPlates;
    for (const r of marks) this.obstacles.push(r);
    this.layout.layout(labels, this.obstacles, dtS);
    while (this.labelPool.length < labels.length) {
      const e = el('span', 'body-label');
      this.labelPool.push(e);
      this.labelLayer.append(e);
    }
    for (let k = 0; k < this.labelPool.length; k++) {
      const e = this.labelPool[k]!;
      const l = labels[k];
      if (!l || l.alpha < 0.01) {
        e.style.display = 'none';
        continue;
      }
      e.style.display = '';
      if (e.textContent !== l.name) e.textContent = l.name;
      e.classList.toggle('focus', l.id === focusId);
      e.style.transform = `translate(${l.lx.toFixed(1)}px, ${l.ly.toFixed(1)}px)`;
      e.style.opacity = l.alpha.toFixed(3);
    }
  }

  /** Forget label fades (scene change). */
  resetLabels(): void {
    this.layout.reset();
  }

  /** Boxes of the HUD plates that labels must stay clear of (CSS px, viewport coordinates). */
  private measureObstacles(): void {
    this.obstaclesAgeS = 0;
    this.obstacles.length = 0;
    const host = this.root.getBoundingClientRect();
    const add = (e: Element) => {
      const r = e.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return;
      this.obstacles.push({
        x0: r.left - host.left,
        y0: r.top - host.top,
        x1: r.right - host.left,
        y1: r.bottom - host.top,
      });
    };
    for (const e of this.root.querySelectorAll(OBSTACLES)) add(e);
    this.nPlates = this.obstacles.length;
  }

  dismissHint(): void {
    this.hint.classList.add('gone');
  }

  private toggleIndex(open = this.index.hidden): void {
    this.index.hidden = !open;
    this.obstaclesAgeS = Infinity;
    this.indexButton.setAttribute('aria-expanded', String(open));
    this.indexButton.setAttribute('aria-pressed', String(open));
  }
}
