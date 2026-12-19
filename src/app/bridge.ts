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
  private inFlight = false;
  private generation = 0;
  private readonly listeners: (() => void)[] = [];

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

  input(input: HostInput): void {
    this.endpoint.post({ type: 'input', input });
  }

  /** Called after each message that changed the state. */
  onUpdate(fn: () => void): void {
    this.listeners.push(fn);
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
        this.events.push(...msg.events);
        this.inFlight = false;
        break;
      case 'error':
        this.error = msg.message;
        this.inFlight = false;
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
