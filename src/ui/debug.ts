/**
 * Debug panel v1, "INSTRUMENT" (DESIGN §6.5; the ` key): conserved quantities and their
 * drift, step statistics, worker and frame cost, body count, warp and scale. Numbers here never
 * tween (DECISIONS D-24), and every one carries a unit.
 */
import type { ScaleConfig } from '../physics/bodies';
import type { Diagnostics, StepStats } from '../physics/host';
import { num, sci, THIN, warp } from './format';

export interface DebugFrame {
  diag: Diagnostics | null;
  diag0: Diagnostics | null;
  stats: StepStats | null;
  /** Steps per real second, frame time and fps, smoothed. */
  stepsPerS: number;
  stepsPerFrame: number;
  workerMsPerFrame: number;
  frameMs: number;
  fps: number;
  n: number;
  warpReq: number;
  warpEff: number;
  scale: ScaleConfig | null;
  hMin: number;
  hMax: number;
}

const E_UNIT = 'M☉ AU² yr⁻²';
const L_UNIT = 'M☉ AU² yr⁻¹';
const P_UNIT = 'M☉ AU yr⁻¹';
const ETA_NAME: Record<string, string> = { '0.01': 'Reference', '0.02': 'Fine', '0.04': 'Fast' };

/** Mantissa digits grouped in threes after the point: −1.712 345 678 9·10⁻⁴. */
export function precise(x: number, sig: number): string {
  const s = sci(x, sig);
  const m = /^([−-]?\d)\.(\d+)(.*)$/.exec(s);
  if (!m) return s;
  const frac = m[2]!.replace(/(\d{3})(?=\d)/g, `$1${THIN}`);
  return `${m[1]}.${frac}${m[3]}`;
}

function signed(x: number, sig = 2): string {
  if (!Number.isFinite(x)) return '—';
  if (x === 0) return '0';
  return (x > 0 ? '+' : '') + sci(x, sig);
}

export class DebugPanel {
  readonly el: HTMLElement;
  private readonly cells = new Map<string, HTMLElement>();

  constructor(root: HTMLElement) {
    this.el = document.createElement('section');
    this.el.className = 'debug plate';
    this.el.hidden = true;
    this.el.setAttribute('aria-label', 'Instrument: simulation diagnostics');
    // Symbols are set in italic as in a paper (E, L, P, h); words are small caps.
    const rows: [string, string, string][] = [
      ['<span class="sym"><i>E</i><sub>orb</sub></span>', 'eorb', ''],
      ['<span class="sym"><i>E</i><sub>total</sub></span>', 'etot', 'edrift'],
      ['ledger', 'ledger', ''],
      ['<span class="sym">|<i>L</i>|</span>', 'l', 'ldrift'],
      ['<span class="sym">|<i>P</i>|</span>', 'p', ''],
      ['<span class="sym"><i>h</i></span>', 'h', 'hlim'],
      ['steps', 'steps', 'iters'],
      ['cost', 'cost', 'fps'],
      ['bodies', 'n', ''],
      ['warp', 'warp', ''],
      ['scale', 'scale', ''],
      ['toy rules', 'toy', ''],
    ];
    // An aside (drift, limiter, η, fps) follows its value and wraps under it when the line is
    // full, so nothing is clipped at any panel width.
    const table = rows
      .map(
        ([label, key, aside]) =>
          `<tr><th class="label">${label}</th><td><span class="value" data-k="${key}"></span>` +
          (aside ? `<span class="aside" data-k="${aside}"></span>` : '') +
          `</td></tr>`,
      )
      .join('');
    this.el.innerHTML = `<h2 class="label">Instrument</h2><table>${table}</table>`;
    for (const c of this.el.querySelectorAll<HTMLElement>('[data-k]'))
      this.cells.set(c.dataset.k!, c);
    root.append(this.el);
  }

  get open(): boolean {
    return !this.el.hidden;
  }

  toggle(): void {
    this.el.hidden = !this.el.hidden;
  }

  update(f: DebugFrame): void {
    if (this.el.hidden) return;
    const d = f.diag;
    const d0 = f.diag0;
    if (d && d0) {
      const e0 = d0.eTotal - d0.eInput;
      const eNow = d.eTotal - d.eInput;
      const l = Math.hypot(d.lx, d.ly, d.lz);
      const l0 = Math.hypot(d0.lx, d0.ly, d0.lz);
      this.set('eorb', precise(d.eOrb, 11), E_UNIT);
      this.set('etot', precise(d.eTotal, 11), E_UNIT);
      this.set('edrift', `drift ${signed((eNow - e0) / Math.abs(e0))}`, '');
      this.set(
        'ledger',
        `heat ${sci(d.eHeat, 2)} · radiated ${sci(d.eRad, 2)} · accreted ${sci(d.eAcc, 2)} · input ${sci(d.eInput, 2)}`,
        E_UNIT,
      );
      this.set('l', precise(l, 7), L_UNIT);
      this.set('ldrift', l0 > 0 ? `drift ${signed((l - l0) / l0)}` : '', '');
      this.set('p', sci(Math.hypot(d.px, d.py, d.pz), 2), P_UNIT);
      const etaName = ETA_NAME[String(d.eta)] ?? '';
      this.set('n', `${f.n} massive · 0 debris`, '');
      this.set(
        'iters',
        `η ${num(d.eta, 2)} ${etaName}${d.unconverged > 0 ? ` · ${d.unconverged} unconverged` : ''}`,
        '',
      );
    }
    const s = f.stats;
    if (s) {
      this.set('h', `now ${sci(s.lastH, 3)} · min ${sci(f.hMin, 2)} · max ${sci(f.hMax, 2)}`, 'yr');
      this.set('hlim', ['free-fall', 'encounter', 'h_max'][s.limiter] ?? '', '');
      this.set(
        'steps',
        `${num(f.stepsPerS, 3)} /s · ${num(f.stepsPerFrame, 3)} /frame · sym-iter ${num(s.meanIters, 2)} (res ${sci(s.maxResidual, 1)})`,
        '',
      );
    }
    this.set(
      'cost',
      `worker ${num(f.workerMsPerFrame, 2)} ms/frame · main ${num(f.frameMs, 2)} ms/frame`,
      '',
    );
    this.set('fps', `fps ${Math.round(f.fps)}`, '');
    this.set(
      'warp',
      `${warp(f.warpReq)} req · ${Number.isFinite(f.warpEff) ? warp(f.warpEff) : '—'} eff`,
      '',
    );
    const sc = f.scale;
    this.set(
      'scale',
      sc ? (sc.readable ? `READABLE ×${sc.fBody} / ×${sc.fStar}` : 'TRUE') : '—',
      '',
    );
    this.set('toy', 'none', '');
  }

  private set(key: string, value: string, unit: string): void {
    const c = this.cells.get(key);
    if (!c) return;
    const html = unit
      ? `<span class="num">${value}</span> <span class="unit">${unit}</span>`
      : `<span class="num">${value}</span>`;
    if (c.dataset.v !== html) {
      c.dataset.v = html;
      c.innerHTML = html;
    }
  }
}
