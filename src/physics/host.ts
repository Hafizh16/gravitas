/**
 * Worker-side simulation host and its message protocol (PHYSICS §5, DECISIONS D-08).
 *
 * SimHost has no dependency on the Worker API, so tests drive it directly; worker.ts only wires
 * it to postMessage. State crosses the thread boundary as transferred ArrayBuffers.
 */
import type { BodyInit } from './bodies';
import { Simulation, type SimConfig, type SimEvent } from './sim';

/** Inputs as the UI sends them: they apply at the worker's current time. */
export type HostInput = { type: 'add'; body: BodyInit } | { type: 'remove'; id: number };

export type ToWorker =
  | { type: 'load'; config: SimConfig; bodies: BodyInit[] }
  | { type: 'advance'; tTarget: number; budgetMs: number }
  | { type: 'input'; input: HostInput };

export interface Keyframe {
  t: number;
  stepIndex: number;
  n: number;
  id: Uint32Array;
  kind: Uint8Array;
  /** Interleaved x, y, z, vx, vy, vz per body. */
  state: Float64Array;
  rColl: Float64Array;
  m: Float64Array;
}

export interface StepStats {
  steps: number;
  lastH: number;
  meanIters: number;
  maxResidual: number;
  /** True if the budget ran out before tTarget. */
  limited: boolean;
  workerMs: number;
}

export type FromWorker =
  | { type: 'ready'; frame: Keyframe }
  | { type: 'frame'; frame: Keyframe; events: SimEvent[]; stats: StepStats }
  | { type: 'error'; message: string };

export type Post = (msg: FromWorker, transfer: Transferable[]) => void;
export type Clock = () => number;

export class SimHost {
  sim: Simulation | null = null;
  private readonly post: Post;
  private readonly now: Clock;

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
          this.post({ type: 'ready', frame }, transferList(frame));
          break;
        }
        case 'advance':
          this.advance(msg.tTarget, msg.budgetMs);
          break;
        case 'input': {
          const sim = this.require();
          const t = sim.t;
          sim.schedule(
            msg.input.type === 'add'
              ? { type: 'add', t, body: msg.input.body }
              : { type: 'remove', t, id: msg.input.id },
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
  private advance(tTarget: number, budgetMs: number): void {
    const sim = this.require();
    const start = this.now();
    const iter0 = sim.iterTotal;
    const steps0 = sim.stepsTotal;
    let steps = 0;
    let limited = false;
    while (sim.t < tTarget) {
      sim.step();
      steps++;
      // Check the clock every 8 steps: cheap, and steps are short.
      if ((steps & 7) === 0 && this.now() - start > budgetMs) {
        limited = sim.t < tTarget;
        break;
      }
    }
    const frame = keyframe(sim);
    const events = sim.events.splice(0, sim.events.length);
    const dSteps = sim.stepsTotal - steps0;
    this.post(
      {
        type: 'frame',
        frame,
        events,
        stats: {
          steps,
          lastH: sim.lastH,
          meanIters: dSteps > 0 ? (sim.iterTotal - iter0) / dSteps : 0,
          maxResidual: sim.maxResidual,
          limited,
          workerMs: this.now() - start,
        },
      },
      transferList(frame),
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
    n,
    id: s.id.slice(0, n),
    kind: s.kind.slice(0, n),
    state,
    rColl: s.rColl.slice(0, n),
    m: s.m.slice(0, n),
  };
}

function transferList(f: Keyframe): Transferable[] {
  return [f.id.buffer, f.kind.buffer, f.state.buffer, f.rColl.buffer, f.m.buffer];
}
