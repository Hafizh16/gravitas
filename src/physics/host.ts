/**
 * Worker-side simulation host and its message protocol (PHYSICS §5, DECISIONS D-08).
 *
 * SimHost has no dependency on the Worker API, so tests drive it directly; worker.ts only wires
 * it to postMessage. State crosses the thread boundary as transferred ArrayBuffers.
 *
 * Per advance the host posts one 'frame' message carrying 1…k keyframes at step boundaries
 * (the UI asks for up to 2 per tick so Hermite interpolation stays accurate at high warp), the
 * body metadata when it changed, the events, step statistics and, on request, diagnostics.
 *
 * Time travel (PHYSICS §5–§6, DECISIONS D-17, D-45):
 * - The host keeps two rings of snapshots: every advance's end for the last few frames, and one
 *   every 250 ms of wall-clock time within a 64 MB budget for the rewind tape.
 * - An input carries the exact time the player saw (the render time, which trails the worker by
 *   a few ticks). The host restores the newest snapshot at or before it, replays to that exact
 *   time, drops the future that followed, and applies the input there. It answers with a
 *   'branch' message so the UI drops the keyframes of the discarded future.
 * - A prediction starts from the same exact state and applies the candidate through the same
 *   input path, so a committed throw follows its prediction bitwise.
 * - A rewind restores the newest snapshot at or before the target time and replays the log as
 *   recorded: the future replays identically until the player changes something.
 */
import type { BodyInit, ScaleConfig } from './bodies';
import type { Conserved } from './diagnostics';
import { Predictor, type Fate, type Impact } from './predict';
import { SnapshotRing } from './ring';
import { Simulation, type SimConfig, type SimEvent, type SimInput, type SimSnapshot } from './sim';

/** Inputs as the UI sends them; they apply at the message's time t, or the worker's time. */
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
  | {
      type: 'input';
      input: HostInput;
      /** Exact time to apply it (default: the worker's current time). */
      t?: number;
    }
  | {
      type: 'predict';
      /** Echoed in the reply. */
      seq: number;
      /** Throw time (a keyframe time the UI is holding). */
      t: number;
      body: BodyInit;
      budgetMs: number;
    }
  | { type: 'rewind'; t: number };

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
  /** Earliest time the worker can rewind to (yr). */
  history: number;
}

/** A prediction as posted to the UI (PHYSICS §5, DESIGN §3.2). */
export interface PredictionMsg {
  seq: number;
  t0: number;
  /** Id the candidate gets when the throw is committed. */
  candId: number;
  done: boolean;
  fate: Fate;
  horizon: number;
  steps: number;
  tEnd: number;
  /** Bodies whose barycentre is the path's frame. */
  frame: Uint32Array;
  n: number;
  /** t, x, y, z per point, relative to the frame. */
  path: Float64Array;
  fates: Uint8Array;
  /** t, x, y, z, id per encounter tick. */
  ticks: Float64Array;
  impact: Impact | null;
  /** Candidate's last state (t, x, y, z, vx, vy, vz) and step index. */
  final: Float64Array;
  finalStep: number;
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
  | { type: 'prediction'; prediction: PredictionMsg }
  | {
      /**
       * The state jumped (an input in the past, or a rewind). Keyframes after `t` belong to a
       * discarded or replayed future; `frames` restart the buffer from there.
       */
      type: 'branch';
      t: number;
      rewind: boolean;
      frames: Keyframe[];
      meta: BodyMeta;
      history: number;
      /** Worker time spent restoring and replaying to t, ms (0 for an input's branch). */
      ms: number;
    }
  | { type: 'error'; message: string };

export type Post = (msg: FromWorker, transfer: Transferable[]) => void;
export type Clock = () => number;

/** Upper bound on keyframes per advance, whatever the UI asks. */
const MAX_KEYFRAMES = 8;
/** Rewind budget (DECISIONS D-17). */
export const HISTORY_BYTES = 64 * 1024 * 1024;
/** Wall-clock spacing of rewind snapshots (DECISIONS D-17). */
export const HISTORY_SPACING_MS = 250;
/**
 * A rewind snapshot is also taken after this much stepping time since the last one, so that
 * replaying from a snapshot to any time after it costs at most about this much (D-45).
 */
export const HISTORY_COMPUTE_MS = 100;
/** Snapshots of the most recent advances: covers the ticks the render trails the worker by. */
const RECENT = 16;

export class SimHost {
  sim: Simulation | null = null;
  /** Private simulation for exact states and predictions; never posted. */
  private scratch: Simulation | null = null;
  predictor: Predictor | null = null;
  private recent: SnapshotRing | null = null;
  history: SnapshotRing | null = null;
  private readonly post: Post;
  private readonly now: Clock;
  private postedTopo = -1;
  /** Wall clock and stepping time at and since the last history snapshot (ms). */
  private historyWallMs = Number.NEGATIVE_INFINITY;
  private historyComputeMs = 0;
  /** Bumped whenever the trajectory branches or rewinds: cached exact states expire. */
  private generation = 0;
  private base: SimSnapshot | null = null;
  private baseT = NaN;
  private baseGen = -1;
  /** Input log up to baseT, matching base's cursor. */
  private baseInputs: SimInput[] = [];
  /** Identifies the base and candidate the running prediction started from. */
  private predKey = '';
  private baseVersion = 0;
  private predVersion = -1;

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
          this.scratch = new Simulation(msg.config);
          this.predictor = new Predictor(this.scratch);
          this.recent = new SnapshotRing(RECENT);
          this.history = new SnapshotRing(
            SnapshotRing.capacityFor(HISTORY_BYTES, sim),
            0,
            HISTORY_BYTES,
          );
          this.historyWallMs = Number.NEGATIVE_INFINITY;
          this.historyComputeMs = 0;
          this.generation++;
          this.base = null;
          this.record(0);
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
        case 'input':
          this.input(msg.input, msg.t);
          break;
        case 'predict':
          this.predict(msg.seq, msg.t, msg.body, msg.budgetMs);
          break;
        case 'rewind':
          this.rewind(msg.t);
          break;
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
    this.record(this.now() - start);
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
          history: this.earliest(),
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

  // ---------------------------------------------------------------- time travel

  /**
   * Snapshot the current state into the rings after an advance that stepped for computeMs:
   * into the recent ring always, into the history every 250 ms of wall clock or every 100 ms
   * of stepping, whichever comes first.
   */
  private record(computeMs: number): void {
    const sim = this.require();
    const now = this.now();
    this.recent!.push(sim, now);
    this.historyComputeMs += computeMs;
    if (
      now - this.historyWallMs >= HISTORY_SPACING_MS ||
      this.historyComputeMs >= HISTORY_COMPUTE_MS
    ) {
      if (this.history!.push(sim, now)) {
        this.historyWallMs = now;
        this.historyComputeMs = 0;
      }
    }
  }

  /** Earliest restorable time. */
  earliest(): number {
    const a = this.history?.earliest ?? NaN;
    const b = this.recent?.earliest ?? NaN;
    if (Number.isNaN(a)) return b;
    if (Number.isNaN(b)) return a;
    return a < b ? a : b;
  }

  /** The newest snapshot at or before t from either ring. */
  private snapshotAtOrBefore(t: number): SimSnapshot | null {
    const a = this.recent!.atOrBefore(t);
    const b = this.history!.atOrBefore(t);
    if (!a) return b;
    if (!b) return a;
    return a.t >= b.t ? a : b;
  }

  /**
   * The exact state at time t on the current branch (cached): restore the newest snapshot at or
   * before t and replay the log up to t, ending the last step exactly at t. Times before the
   * history are clamped to its start.
   */
  baseAt(t: number): SimSnapshot {
    if (this.base && this.baseT === t && this.baseGen === this.generation) return this.base;
    const sim = this.require();
    const scratch = this.scratch!;
    let snap = this.snapshotAtOrBefore(t);
    if (!snap) {
      t = this.earliest();
      snap = this.snapshotAtOrBefore(t);
      if (!snap) throw new Error('no history to restore');
    }
    scratch.restore(snap);
    scratch.inputs.length = 0;
    for (const input of sim.inputs) if (input.t <= t) scratch.inputs.push(input);
    scratch.events.length = 0;
    scratch.advanceExactly(t);
    if (this.base) scratch.snapshotInto(this.base);
    else this.base = scratch.snapshot();
    this.baseInputs = scratch.inputs.slice();
    this.baseT = t;
    this.baseGen = this.generation;
    this.baseVersion++;
    return this.base;
  }

  /** Apply a player input at time t (default now), branching the history if t is past. */
  private input(input: HostInput, tIn?: number): void {
    const sim = this.require();
    let t = tIn ?? sim.t;
    const past = t < sim.t;
    if (past) {
      const base = this.baseAt(t);
      t = base.t;
      sim.restore(base);
      sim.inputs.length = 0;
      for (const i of this.baseInputs) sim.inputs.push(i);
    } else {
      if (t > sim.t) sim.advanceExactly(t);
      sim.truncateInputsAfter(t);
    }
    sim.events.length = 0;
    sim.schedule(
      input.type === 'add'
        ? { type: 'add', t, body: input.body }
        : input.type === 'remove'
          ? { type: 'remove', t, id: input.id }
          : { type: 'scale', t, readable: input.readable },
    );
    // Snapshots from t on describe the replaced future (one at t itself lacks the input).
    this.recent!.dropFrom(t);
    this.history!.dropFrom(t);
    this.generation++;
    // An input aimed at a time the UI chose always answers with a branch, so the UI knows when
    // the new body set is in place; one at the worker's own time rides on the next frame.
    if (tIn !== undefined) this.postBranch(t, false, [keyframe(sim)]);
  }

  /**
   * Restore the newest snapshot at or before t and replay the recorded log to the first step
   * boundary at or after t. Posts the keyframes either side of t so the UI interpolates there.
   */
  private rewind(tWanted: number): void {
    const sim = this.require();
    const start = this.now();
    const t = Math.max(tWanted, this.earliest());
    const snap = this.snapshotAtOrBefore(t);
    if (!snap) throw new Error('no history to restore');
    sim.restore(snap);
    sim.events.length = 0;
    const prev = new KeyframeCapture(sim.bodies.capacity);
    let stepped = false;
    while (sim.t < t) {
      prev.capture(sim);
      sim.step();
      stepped = true;
    }
    // Events up to t were reported in the original pass; later ones come with later frames.
    let k = 0;
    while (k < sim.events.length && sim.events[k]!.t <= t) k++;
    sim.events.splice(0, k);
    this.generation++;
    const frames = stepped ? [prev.keyframe(), keyframe(sim)] : [keyframe(sim)];
    this.postBranch(snap.t, true, frames, this.now() - start);
  }

  private postBranch(t: number, rewind: boolean, frames: Keyframe[], ms = 0): void {
    const sim = this.require();
    const meta = bodyMeta(sim);
    this.postedTopo = sim.topology;
    const transfer: Transferable[] = [];
    for (const f of frames) transfer.push(...keyframeTransfer(f));
    transfer.push(...metaTransfer(meta));
    this.post({ type: 'branch', t, rewind, frames, meta, history: this.earliest(), ms }, transfer);
  }

  /** Extend (or start) the prediction for this throw within the budget and post it. */
  private predict(seq: number, t: number, body: BodyInit, budgetMs: number): void {
    const start = this.now();
    const base = this.baseAt(t);
    const p = this.predictor!;
    const key = JSON.stringify(body);
    if (key !== this.predKey || this.predVersion !== this.baseVersion) {
      p.start(base, this.baseInputs, body);
      this.predKey = key;
      this.predVersion = this.baseVersion;
    }
    p.run(() => this.now() - start < budgetMs);
    const msg: PredictionMsg = {
      seq,
      t0: p.t0,
      candId: p.candId,
      done: p.done,
      fate: p.fate,
      horizon: p.horizon,
      steps: p.steps,
      tEnd: p.tEnd,
      frame: Uint32Array.from(p.frame),
      n: p.n,
      path: p.path.slice(0, 4 * p.n),
      fates: p.fates.slice(0, p.n),
      ticks: p.ticks.slice(0, 5 * p.nTicks),
      impact: p.impact ? { ...p.impact } : null,
      final: p.final.slice(),
      finalStep: p.finalStep,
    };
    this.post({ type: 'prediction', prediction: msg }, [
      msg.frame.buffer,
      msg.path.buffer,
      msg.fates.buffer,
      msg.ticks.buffer,
      msg.final.buffer,
    ]);
  }
}

/** Reusable copy of the bodies' state between steps (rewind's keyframe before the target). */
class KeyframeCapture {
  private t = 0;
  private stepIndex = 0;
  private topo = 0;
  private n = 0;
  private readonly id: Uint32Array;
  private readonly kind: Uint8Array;
  private readonly state: Float64Array;
  private readonly rColl: Float64Array;
  private readonly m: Float64Array;

  constructor(capacity: number) {
    this.id = new Uint32Array(capacity);
    this.kind = new Uint8Array(capacity);
    this.state = new Float64Array(6 * capacity);
    this.rColl = new Float64Array(capacity);
    this.m = new Float64Array(capacity);
  }

  capture(sim: Simulation): void {
    const s = sim.bodies;
    const n = s.n;
    this.t = sim.t;
    this.stepIndex = sim.stepIndex;
    this.topo = sim.topology;
    this.n = n;
    this.id.set(s.id.subarray(0, n));
    this.kind.set(s.kind.subarray(0, n));
    this.rColl.set(s.rColl.subarray(0, n));
    this.m.set(s.m.subarray(0, n));
    const st = this.state;
    for (let i = 0; i < n; i++) {
      st[6 * i] = s.x[i]!;
      st[6 * i + 1] = s.y[i]!;
      st[6 * i + 2] = s.z[i]!;
      st[6 * i + 3] = s.vx[i]!;
      st[6 * i + 4] = s.vy[i]!;
      st[6 * i + 5] = s.vz[i]!;
    }
  }

  keyframe(): Keyframe {
    const n = this.n;
    return {
      t: this.t,
      stepIndex: this.stepIndex,
      topo: this.topo,
      n,
      id: this.id.slice(0, n),
      kind: this.kind.slice(0, n),
      state: this.state.slice(0, 6 * n),
      rColl: this.rColl.slice(0, n),
      m: this.m.slice(0, n),
    };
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
