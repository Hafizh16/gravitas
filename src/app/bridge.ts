/**
 * Main-thread side of the worker protocol (physics/host.ts). Keeps one 'advance' request in
 * flight, buffers keyframes for interpolation, and holds the latest body metadata, statistics
 * and diagnostics for the HUD.
 */
import type {
  BodyMeta,
  Diagnostics,
  FromWorker,
  HostInput,
  PredictionMsg,
  StepStats,
  ToWorker,
} from '../physics/host';
import type { BodyInit } from '../physics/bodies';
import type { SimConfig, SimEvent } from '../physics/sim';
import { KeyframeBuffer } from './interp';

export interface Endpoint {
  post(msg: ToWorker): void;
  onMessage(handler: (msg: FromWorker) => void): void;
  terminate(): void;
}

/** The real Web Worker. */
export function workerEndpoint(): Endpoint {
  const w = new Worker(new URL('../physics/worker.ts', import.meta.url), { type: 'module' });
  return {
    post: (msg) => w.postMessage(msg),
    onMessage: (h) => {
      w.onmessage = (e: MessageEvent<FromWorker>) => h(e.data);
    },
    terminate: () => w.terminate(),
  };
}

export class SimBridge {
  readonly buffer = new KeyframeBuffer();
  meta: BodyMeta | null = null;
  stats: StepStats | null = null;
  diag: Diagnostics | null = null;
  /** Diagnostics at load, the reference for drift. */
  diag0: Diagnostics | null = null;
  /** Events not yet consumed by the UI. */
  readonly events: SimEvent[] = [];
  error: string | null = null;
  ready = false;
  /** Earliest time the worker can restore (yr). */
  history = 0;
  /** The latest prediction answer. */
  prediction: PredictionMsg | null = null;
  /** A rewind or past input was sent and its branch has not arrived yet. */
  awaitingBranch = false;
  /** Round trip of the last rewind, request to answer (ms), for the debug panel and tests. */
  lastRewindMs = NaN;
  /** Worker time of the last rewind's restore and replay (ms), the part the gate bounds. */
  lastReplayMs = NaN;
  private rewindSentAt = NaN;
  private inFlight = false;
  private predictInFlight = false;
  private predictSeq = 0;
  private generation = 0;
  private readonly listeners: (() => void)[] = [];
  private readonly branchListeners: ((t: number, rewind: boolean) => void)[] = [];

  constructor(private readonly endpoint: Endpoint) {
    endpoint.onMessage((msg) => this.receive(msg));
  }

  load(config: SimConfig, bodies: BodyInit[]): void {
    this.generation++;
    this.ready = false;
    this.inFlight = false;
    this.buffer.clear();
    this.meta = null;
    this.diag = null;
    this.diag0 = null;
    this.events.length = 0;
    this.prediction = null;
    this.predictInFlight = false;
    this.awaitingBranch = false;
    this.history = 0;
    this.lastRewindMs = NaN;
    this.lastReplayMs = NaN;
    this.endpoint.post({ type: 'load', config, bodies });
  }

  /**
   * Ask the worker to reach tTarget. Ignored while a request is outstanding: the next frame asks
   * again with a later target, so requests never queue up behind a slow worker.
   */
  advance(tTarget: number, budgetMs: number, keyframes: number, diag: boolean): boolean {
    if (!this.ready || this.inFlight) return false;
    const latest = this.buffer.latest;
    if (latest && latest.t >= tTarget && !diag) return false;
    this.inFlight = true;
    this.endpoint.post({ type: 'advance', tTarget, budgetMs, keyframes, diag });
    return true;
  }

  /**
   * Apply an input at time t (the render time the player saw; default: the worker's time). A
   * time in the worker's past branches the history; the answer is a 'branch' message.
   */
  input(input: HostInput, t?: number): void {
    if (t === undefined) {
      this.endpoint.post({ type: 'input', input });
      return;
    }
    this.awaitingBranch = true;
    this.endpoint.post({ type: 'input', input, t });
  }

  /**
   * Ask for (more of) the prediction of a throw at time t. Ignored while one is outstanding.
   * Returns the request's sequence number, or 0 if nothing was sent.
   */
  predict(t: number, body: BodyInit, budgetMs: number): number {
    if (!this.ready || this.predictInFlight) return 0;
    this.predictInFlight = true;
    const seq = ++this.predictSeq;
    this.endpoint.post({ type: 'predict', seq, t, body, budgetMs });
    return seq;
  }

  /** Restore the state at time t; the recorded future replays from there. */
  rewind(t: number): void {
    this.awaitingBranch = true;
    this.rewindSentAt = performance.now();
    this.endpoint.post({ type: 'rewind', t });
  }

  /** Called after each message that changed the state. */
  onUpdate(fn: () => void): void {
    this.listeners.push(fn);
  }

  /** Called when the history branched (an input in the past) or was rewound. */
  onBranch(fn: (t: number, rewind: boolean) => void): void {
    this.branchListeners.push(fn);
  }

  get predicting(): boolean {
    return this.predictInFlight;
  }

  get busy(): boolean {
    return this.inFlight;
  }

  private receive(msg: FromWorker): void {
    switch (msg.type) {
      case 'ready':
        this.buffer.clear();
        this.buffer.push(msg.frame);
        this.meta = msg.meta;
        this.diag = msg.diag;
        this.diag0 = msg.diag;
        this.events.length = 0;
        this.ready = true;
        this.inFlight = false;
        break;
      case 'frame':
        for (const f of msg.frames) this.buffer.push(f);
        if (msg.meta) this.meta = msg.meta;
        if (msg.diag) this.diag = msg.diag;
        this.stats = msg.stats;
        this.history = msg.stats.history;
        this.events.push(...msg.events);
        this.inFlight = false;
        break;
      case 'prediction':
        this.prediction = msg.prediction;
        this.predictInFlight = false;
        break;
      case 'branch':
        if (msg.rewind) this.buffer.clear();
        else this.buffer.dropFrom(msg.t);
        for (const f of msg.frames) this.buffer.push(f);
        this.meta = msg.meta;
        this.history = msg.history;
        if (!msg.rewind) {
          // Events of the discarded future never happened.
          let k = this.events.length;
          while (k > 0 && this.events[k - 1]!.t > msg.t) k--;
          this.events.length = k;
        }
        this.awaitingBranch = false;
        if (msg.rewind) {
          this.lastRewindMs = performance.now() - this.rewindSentAt;
          this.lastReplayMs = msg.ms;
        }
        for (const fn of this.branchListeners) fn(msg.t, msg.rewind);
        break;
      case 'error':
        this.error = msg.message;
        this.inFlight = false;
        this.predictInFlight = false;
        this.awaitingBranch = false;
        console.error(`simulation: ${msg.message}`);
        break;
    }
    for (const fn of this.listeners) fn();
  }

  dispose(): void {
    this.endpoint.terminate();
  }

  /** Increments on every load; lets callers drop state that belongs to an older scene. */
  get scene(): number {
    return this.generation;
  }
}
