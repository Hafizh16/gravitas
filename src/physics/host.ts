/**
 * Worker-side simulation host and its message protocol (PHYSICS §5, DECISIONS D-08).
 *
 * SimHost has no dependency on the Worker API, so tests drive it directly; worker.ts only wires
 * it to postMessage. State crosses the thread boundary as transferred ArrayBuffers.
 *
 * Per advance the host posts one 'frame' message carrying 1…k keyframes at step boundaries
 * (the UI asks for up to 2 per tick so Hermite interpolation stays accurate at high warp), the
 * body metadata when it changed, the events, step statistics and, on request, diagnostics.
 */
import type { BodyInit, ScaleConfig } from './bodies';
import type { Conserved } from './diagnostics';
import { Simulation, type SimConfig, type SimEvent } from './sim';

/** Inputs as the UI sends them: they apply at the worker's current time. */
export type HostInput =
  | { type: 'add'; body: BodyInit }
  | { type: 'remove'; id: number }
  | { type: 'scale'; readable: boolean };

export type ToWorker =
  | { type: 'load'; config: SimConfig; bodies: BodyInit[] }
  | {
      type: 'advance';
      tTarget: number;
      budgetMs: number;
      /** Keyframes wanted over this advance, evenly spaced in sim time (default 1). */
      keyframes?: number;
      /** Measure conserved quantities at the end of this advance. */
      diag?: boolean;
    }
  | { type: 'input'; input: HostInput };

export interface Keyframe {
  t: number;
  stepIndex: number;
  /** Simulation.topology when taken: keyframes interpolate only within one topology. */
  topo: number;
  n: number;
  id: Uint32Array;
  kind: Uint8Array;
  /** Interleaved x, y, z, vx, vy, vz per body. */
  state: Float64Array;
  rColl: Float64Array;
  m: Float64Array;
}

/** Per-body properties that change only with the topology. Same order as keyframes. */
export interface BodyMeta {
  topo: number;
  n: number;
  id: Uint32Array;
  kind: Uint8Array;
  flags: Uint8Array;
  m: Float64Array;
  rTrue: Float64Array;
  rColl: Float64Array;
  /** Fe, rock, ice, gas mass fractions, 4 per body. */
  comp: Float64Array;
  heat: Float64Array;
  scale: ScaleConfig;
}

export interface StepStats {
  steps: number;
  lastH: number;
  /** Shortest and longest step of this advance (yr). */
  hMin: number;
  hMax: number;
  meanIters: number;
  maxResidual: number;
  /** Which criterion set the last step: 0 free-fall, 1 encounter, 2 h_max. */
  limiter: number;
  /** True if the budget ran out before tTarget. */
  limited: boolean;
  workerMs: number;
}

export interface Diagnostics extends Conserved {
  t: number;
  eInput: number;
  eRad: number;
  eAcc: number;
  eDebris: number;
  stepsTotal: number;
  iterTotal: number;
  forceEvals: number;
  unconverged: number;
  eta: number;
}

export type FromWorker =
  | { type: 'ready'; frame: Keyframe; meta: BodyMeta; diag: Diagnostics }
  | {
      type: 'frame';
      frames: Keyframe[];
      meta: BodyMeta | null;
      events: SimEvent[];
      stats: StepStats;
      diag: Diagnostics | null;
    }
  | { type: 'error'; message: string };

export type Post = (msg: FromWorker, transfer: Transferable[]) => void;
export type Clock = () => number;

/** Upper bound on keyframes per advance, whatever the UI asks. */
const MAX_KEYFRAMES = 8;

export class SimHost {
  sim: Simulation | null = null;
  private readonly post: Post;
  private readonly now: Clock;
  private postedTopo = -1;

  constructor(post: Post, now: Clock = () => performance.now()) {
    this.post = post;
    this.now = now;
  }

  handle(msg: ToWorker): void {
    try {
      switch (msg.type) {
        case 'load': {
          const sim = new Simulation(msg.config);
          sim.load(msg.bodies);
          sim.ensureForces();
          this.sim = sim;
          const frame = keyframe(sim);
          const meta = bodyMeta(sim);
          this.postedTopo = sim.topology;
          this.post({ type: 'ready', frame, meta, diag: diagnostics(sim) }, [
            ...keyframeTransfer(frame),
            ...metaTransfer(meta),
          ]);
          break;
        }
        case 'advance':
          this.advance(msg.tTarget, msg.budgetMs, msg.keyframes ?? 1, msg.diag ?? false);
          break;
        case 'input': {
          const sim = this.require();
          const t = sim.t;
          const input = msg.input;
          sim.schedule(
            input.type === 'add'
              ? { type: 'add', t, body: input.body }
              : input.type === 'remove'
                ? { type: 'remove', t, id: input.id }
                : { type: 'scale', t, readable: input.readable },
          );
          break;
        }
      }
    } catch (e) {
      this.post({ type: 'error', message: e instanceof Error ? e.message : String(e) }, []);
    }
  }

  /**
   * Step until t ≥ tTarget or the compute budget is spent; stops only at step boundaries, so
   * the trajectory never depends on the budget (PHYSICS §5).
   */
  private advance(tTarget: number, budgetMs: number, keyframes: number, diag: boolean): void {
    const sim = this.require();
    const start = this.now();
    const iter0 = sim.iterTotal;
    const steps0 = sim.stepsTotal;
    const frames: Keyframe[] = [];
    const k = Math.max(1, Math.min(MAX_KEYFRAMES, Math.floor(keyframes)));
    const t0 = sim.t;
    const spacing = (tTarget - t0) / k;
    let nextKey = t0 + spacing;
    let steps = 0;
    let limited = false;
    let hMin = Infinity;
    let hMax = 0;
    while (sim.t < tTarget) {
      const topo = sim.topology;
      sim.step();
      steps++;
      const h = sim.lastH;
      if (h < hMin) hMin = h;
      if (h > hMax) hMax = h;
      // Intermediate keyframes, plus one right after a topology change so the UI gets the new
      // body set without waiting for the end of the advance.
      if (sim.t < tTarget && (sim.t >= nextKey || sim.topology !== topo)) {
        if (frames.length < MAX_KEYFRAMES - 1) frames.push(keyframe(sim));
        while (nextKey <= sim.t) nextKey += spacing;
      }
      // Check the clock every 8 steps: cheap, and steps are short.
      if ((steps & 7) === 0 && this.now() - start > budgetMs) {
        limited = sim.t < tTarget;
        break;
      }
    }
    frames.push(keyframe(sim));
    const events = sim.events.splice(0, sim.events.length);
    const dSteps = sim.stepsTotal - steps0;
    let meta: BodyMeta | null = null;
    if (sim.topology !== this.postedTopo) {
      meta = bodyMeta(sim);
      this.postedTopo = sim.topology;
    }
    const transfer: Transferable[] = [];
    for (const f of frames) transfer.push(...keyframeTransfer(f));
    if (meta) transfer.push(...metaTransfer(meta));
    this.post(
      {
        type: 'frame',
        frames,
        meta,
        events,
        stats: {
          steps,
          lastH: sim.lastH,
          hMin: steps > 0 ? hMin : 0,
          hMax,
          meanIters: dSteps > 0 ? (sim.iterTotal - iter0) / dSteps : 0,
          maxResidual: sim.maxResidual,
          limiter: sim.lastLimiter,
          limited,
          workerMs: this.now() - start,
        },
        diag: diag ? diagnostics(sim) : null,
      },
      transfer,
    );
  }

  private require(): Simulation {
    if (!this.sim) throw new Error('no scene loaded');
    return this.sim;
  }
}

export function keyframe(sim: Simulation): Keyframe {
  const s = sim.bodies;
  const n = s.n;
  const state = new Float64Array(6 * n);
  for (let i = 0; i < n; i++) {
    state[6 * i] = s.x[i]!;
    state[6 * i + 1] = s.y[i]!;
    state[6 * i + 2] = s.z[i]!;
    state[6 * i + 3] = s.vx[i]!;
    state[6 * i + 4] = s.vy[i]!;
    state[6 * i + 5] = s.vz[i]!;
  }
  return {
    t: sim.t,
    stepIndex: sim.stepIndex,
    topo: sim.topology,
    n,
    id: s.id.slice(0, n),
    kind: s.kind.slice(0, n),
    state,
    rColl: s.rColl.slice(0, n),
    m: s.m.slice(0, n),
  };
}

export function bodyMeta(sim: Simulation): BodyMeta {
  const s = sim.bodies;
  const n = s.n;
  const comp = new Float64Array(4 * n);
  for (let i = 0; i < n; i++) {
    comp[4 * i] = s.fFe[i]!;
    comp[4 * i + 1] = s.fRock[i]!;
    comp[4 * i + 2] = s.fIce[i]!;
    comp[4 * i + 3] = s.fGas[i]!;
  }
  return {
    topo: sim.topology,
    n,
    id: s.id.slice(0, n),
    kind: s.kind.slice(0, n),
    flags: s.flags.slice(0, n),
    m: s.m.slice(0, n),
    rTrue: s.rTrue.slice(0, n),
    rColl: s.rColl.slice(0, n),
    comp,
    heat: s.heat.slice(0, n),
    scale: { ...sim.scale },
  };
}

export function diagnostics(sim: Simulation): Diagnostics {
  return {
    ...sim.measure(),
    t: sim.t,
    eInput: sim.ledger.eInput,
    eRad: sim.ledger.eRad,
    eAcc: sim.ledger.eAcc,
    eDebris: sim.ledger.eDebris,
    stepsTotal: sim.stepsTotal,
    iterTotal: sim.iterTotal,
    forceEvals: sim.forceEvals,
    unconverged: sim.unconverged,
    eta: sim.eta,
  };
}

function keyframeTransfer(f: Keyframe): Transferable[] {
  return [f.id.buffer, f.kind.buffer, f.state.buffer, f.rColl.buffer, f.m.buffer];
}

function metaTransfer(m: BodyMeta): Transferable[] {
  return [
    m.id.buffer,
    m.kind.buffer,
    m.flags.buffer,
    m.m.buffer,
    m.rTrue.buffer,
    m.rColl.buffer,
    m.comp.buffer,
    m.heat.buffer,
  ];
}
