/**
 * Trajectory prediction (PHYSICS §5, DESIGN §3.2). The predictor runs a private Simulation from
 * the exact state at the throw time, adds the candidate body through the same input path a real
 * throw takes, and steps it with the same integrator. Its path is therefore the future, bitwise,
 * for as long as it runs (T-13).
 *
 * The path is recorded relative to the dominant node of the throw point (PHYSICS §13), so a moon
 * thrown around a planet draws a closed loop around that planet rather than a heliocentric
 * spiral. Each point carries the fate of the path up to it, which lets the line change colour
 * where a close encounter changes the outcome.
 *
 * Work is split across calls to run(): the host gives it a slice of time per message, and the
 * path grows while the aim stays steady.
 */
import type { BodyInit } from './bodies';
import { buildHierarchy, dominantNode, type Hierarchy } from './hierarchy';
import type { SimInput, SimSnapshot, Simulation } from './sim';

export const Fate = {
  Pending: 0,
  /** Bound to its node with e < 0.3. */
  Bound: 1,
  /** Bound with e ≥ 0.3, or crossing a sibling's orbit. */
  Eccentric: 2,
  /** Unbound from its node, or outside its Hill sphere. */
  Escape: 3,
  Collision: 4,
} as const;
export type Fate = (typeof Fate)[keyof typeof Fate];

/** Eccentricity that separates the bound and eccentric fates (DESIGN §3.2). */
export const ECCENTRIC_E = 0.3;
/** Hysteresis on ECCENTRIC_E, so an orbit at e ≈ 0.3 does not flicker between fates. */
const ECCENTRIC_HYST = 0.01;
/** Horizon rules (PHYSICS §5). */
export const HORIZON_PERIODS = 3;
export const HORIZON_STEPS = 20_000;
/** Escape is decided this far out: twice the node's Hill radius, or twice the system extent. */
const LEAVE_FACTOR = 2;
/** Path points kept; on overflow every other point is dropped. */
export const MAX_POINTS = 2048;
/** A point is recorded when the relative velocity has turned by 2°… */
const TURN_COS = 0.999_390_827_019_095_8; // cos 2°
/** …or this fraction of the horizon has passed since the last point. */
const TIME_SAMPLES = 360;
export const MAX_TICKS = 32;

export interface Impact {
  t: number;
  /** Contact point relative to the frame (AU). */
  x: number;
  y: number;
  z: number;
  /** The other body. */
  partner: number;
}

export class Predictor {
  /** Candidate's id in the predicted (and, after a commit, the real) simulation. */
  candId = 0;
  /** Throw time. */
  t0 = 0;
  /** Simulation time at the last step. */
  tEnd = 0;
  steps = 0;
  done = true;
  fate: Fate = Fate.Pending;
  /** Horizon in simulation time: 3 osculating periods about the node, or ∞ if unbound. */
  horizon = 0;
  /** Ids of the bodies whose barycentre is the path's frame (the dominant node). */
  readonly frame: number[] = [];
  /** Points: t, x, y, z relative to the frame. */
  readonly path = new Float64Array(4 * MAX_POINTS);
  /** Fate of the path up to each point. */
  readonly fates = new Uint8Array(MAX_POINTS);
  n = 0;
  /** Encounter ticks (closest approach inside another body's Hill sphere): t, x, y, z, id. */
  readonly ticks = new Float64Array(5 * MAX_TICKS);
  nTicks = 0;
  impact: Impact | null = null;
  /** The candidate's last state (t, x, y, z, vx, vy, vz) and step index, for checks. */
  readonly final = new Float64Array(7);
  finalStep = 0;

  private mu = 0;
  private rHill = 0;
  private leaveR = 0;
  private escapeR = 0;
  private muRoot = 0;
  private readonly frameIdx: number[] = [];
  private frameTopo = -1;
  /** Siblings' pericentre and apocentre distances, for the orbit-crossing test. */
  private readonly sibling: number[] = [];
  private readonly encId: number[] = [];
  private readonly encR: number[] = [];
  private readonly encIn: boolean[] = [];
  private readonly encMin: number[] = [];
  /** Per encounter: t, x, y, z (relative) at the closest approach so far. */
  private readonly encPt: number[] = [];
  private eventsSeen = 0;
  private lastT = 0;
  private sampleDt = Infinity;
  private lvx = 0;
  private lvy = 0;
  private lvz = 0;
  // Frame state at the current step (fields rather than a returned object).
  private fx = 0;
  private fy = 0;
  private fz = 0;
  private fvx = 0;
  private fvy = 0;
  private fvz = 0;

  constructor(readonly sim: Simulation) {}

  /**
   * Start a prediction from `base` (the exact state at the throw time), the input log up to it,
   * and the candidate body.
   */
  start(base: SimSnapshot, inputs: readonly SimInput[], body: BodyInit): void {
    const sim = this.sim;
    sim.restore(base);
    sim.inputs.length = 0;
    for (const input of inputs) sim.inputs.push(input);
    sim.events.length = 0;
    this.eventsSeen = 0;
    this.t0 = sim.t;
    this.tEnd = sim.t;
    this.steps = 0;
    this.done = false;
    this.n = 0;
    this.nTicks = 0;
    this.impact = null;

    // The node and its neighbourhood, from the state before the candidate exists.
    const s = sim.bodies;
    const h = buildHierarchy(s, sim.g);
    const node = dominantNode(h, body.x, body.y, body.z);
    this.frame.length = 0;
    collectBodies(h, node, this.frame, s.id);
    if (this.frame.length === 0) for (let i = 0; i < s.n; i++) this.frame.push(s.id[i]!);
    this.rHill = h.nodes[node]!.rHill;
    this.sibling.length = 0;
    for (const c of h.nodes[node]!.children) {
      const el = h.nodes[c]!.elements;
      if (el) this.sibling.push(el.q, el.Q);
    }
    const ancestors = new Set<number>();
    for (let k = node; k >= 0; k = h.nodes[k]!.parent) ancestors.add(k);
    const inFrame = new Set(this.frame);
    this.encId.length = 0;
    this.encR.length = 0;
    this.encIn.length = 0;
    this.encMin.length = 0;
    this.encPt.length = 0;
    for (let i = 0; i < s.n; i++) {
      const nd = h.nodes[h.nodeOfBody[i]!]!;
      if (inFrame.has(s.id[i]!) || ancestors.has(nd.index)) continue;
      if (!(nd.rHill > 0) || !Number.isFinite(nd.rHill)) continue;
      this.encId.push(s.id[i]!);
      this.encR.push(nd.rHill);
      this.encIn.push(false);
      this.encMin.push(Infinity);
      this.encPt.push(0, 0, 0, 0);
    }
    const root = h.nodes[h.root]!;
    let extent = 0;
    for (let i = 0; i < s.n; i++) {
      const dx = s.x[i]! - root.x;
      const dy = s.y[i]! - root.y;
      const dz = s.z[i]! - root.z;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d > extent) extent = d;
    }
    {
      const dx = body.x - root.x;
      const dy = body.y - root.y;
      const dz = body.z - root.z;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d > extent) extent = d;
    }
    this.escapeR = LEAVE_FACTOR * extent;
    this.leaveR = Number.isFinite(this.rHill) ? LEAVE_FACTOR * this.rHill : this.escapeR;
    this.muRoot = sim.g * (root.mass + body.m);

    // The throw itself: the same input a real throw logs.
    sim.schedule({ type: 'add', t: sim.t, body });
    this.candId = s.id[s.n - 1]!;
    this.frameTopo = -1;

    let mFrame = 0;
    this.refreshFrame();
    for (const k of this.frameIdx) mFrame += s.m[k]!;
    this.mu = sim.g * (mFrame + body.m);
    this.frameState();
    const c = s.n - 1;
    const rx = s.x[c]! - this.fx;
    const ry = s.y[c]! - this.fy;
    const rz = s.z[c]! - this.fz;
    const vx = s.vx[c]! - this.fvx;
    const vy = s.vy[c]! - this.fvy;
    const vz = s.vz[c]! - this.fvz;
    const r = Math.sqrt(rx * rx + ry * ry + rz * rz);
    const energy = 0.5 * (vx * vx + vy * vy + vz * vz) - this.mu / r;
    if (energy < 0) {
      const a = -this.mu / (2 * energy);
      this.horizon = HORIZON_PERIODS * 2 * Math.PI * Math.sqrt((a * a * a) / this.mu);
    } else {
      this.horizon = Infinity;
    }
    this.sampleDt = this.horizon / TIME_SAMPLES;
    this.fate = this.classify(rx, ry, rz, vx, vy, vz, r, Fate.Pending);
    this.lastT = sim.t;
    this.addPoint(sim.t, rx, ry, rz, this.fate);
    this.setVelocityRef(vx, vy, vz);
    this.recordFinal(c);
  }

  /**
   * Step until done or until `more()` returns false (checked every 16 steps). Returns the number
   * of steps taken.
   */
  run(more: () => boolean): number {
    const sim = this.sim;
    const s = sim.bodies;
    let k = 0;
    while (!this.done) {
      if ((k & 15) === 15 && !more()) break;
      sim.step();
      k++;
      this.steps++;
      this.tEnd = sim.t;
      if (this.scanEvents()) break;
      const c = s.indexOf(this.candId);
      this.refreshFrame();
      this.frameState();
      const rx = s.x[c]! - this.fx;
      const ry = s.y[c]! - this.fy;
      const rz = s.z[c]! - this.fz;
      const vx = s.vx[c]! - this.fvx;
      const vy = s.vy[c]! - this.fvy;
      const vz = s.vz[c]! - this.fvz;
      const r = Math.sqrt(rx * rx + ry * ry + rz * rz);
      const fate = this.classify(rx, ry, rz, vx, vy, vz, r, this.fate);
      this.encounters(c, rx, ry, rz);
      const escaped = fate === Fate.Escape && (r > this.leaveR || this.leftSystem(c));
      const finished = escaped || this.steps >= HORIZON_STEPS || sim.t - this.t0 >= this.horizon;
      const v = Math.sqrt(vx * vx + vy * vy + vz * vz);
      const turned = v > 0 && (vx * this.lvx + vy * this.lvy + vz * this.lvz) / v < TURN_COS;
      if (finished || fate !== this.fate || turned || sim.t - this.lastT >= this.sampleDt) {
        this.addPoint(sim.t, rx, ry, rz, fate);
        this.setVelocityRef(vx, vy, vz);
        this.lastT = sim.t;
      }
      this.fate = fate;
      this.recordFinal(c);
      if (finished) this.finish();
    }
    return k;
  }

  // ---------------------------------------------------------------------------- internals

  /** Handle merges since the last step; returns true if the candidate collided. */
  private scanEvents(): boolean {
    const events = this.sim.events;
    for (; this.eventsSeen < events.length; this.eventsSeen++) {
      const ev = events[this.eventsSeen]!;
      if (ev.idA === this.candId || ev.idB === this.candId) {
        const partner = ev.idA === this.candId ? ev.idB : ev.idA;
        this.refreshFrame();
        this.frameState();
        // The frame moved on after the contact; take it back along its velocity.
        const back = this.sim.t - ev.t;
        const x = ev.x - (this.fx - back * this.fvx);
        const y = ev.y - (this.fy - back * this.fvy);
        const z = ev.z - (this.fz - back * this.fvz);
        this.impact = { t: ev.t, x, y, z, partner };
        this.addPoint(ev.t, x, y, z, Fate.Collision);
        this.fate = Fate.Collision;
        // A collision path is vermilion all the way to the reticle (DESIGN §3.2).
        for (let k = 0; k < this.n; k++) this.fates[k] = Fate.Collision;
        this.finish();
        return true;
      }
      // A frame body absorbed by another: the survivor carries the frame on.
      if (!ev.bGone) continue;
      const k = this.frame.indexOf(ev.idB);
      if (k >= 0) {
        if (this.frame.includes(ev.idA)) this.frame.splice(k, 1);
        else this.frame[k] = ev.idA;
        this.frameTopo = -1;
      }
      const e = this.encId.indexOf(ev.idB);
      if (e >= 0) this.encR[e] = 0;
    }
    return false;
  }

  private refreshFrame(): void {
    const sim = this.sim;
    if (this.frameTopo === sim.topology) return;
    this.frameIdx.length = 0;
    for (const id of this.frame) {
      const i = sim.bodies.indexOf(id);
      if (i >= 0) this.frameIdx.push(i);
    }
    this.frameTopo = sim.topology;
  }

  /** Barycentre position and velocity of the frame bodies into fx…fvz. */
  private frameState(): void {
    const s = this.sim.bodies;
    let m = 0;
    let x = 0;
    let y = 0;
    let z = 0;
    let vx = 0;
    let vy = 0;
    let vz = 0;
    for (const i of this.frameIdx) {
      const mi = s.m[i]!;
      m += mi;
      x += mi * s.x[i]!;
      y += mi * s.y[i]!;
      z += mi * s.z[i]!;
      vx += mi * s.vx[i]!;
      vy += mi * s.vy[i]!;
      vz += mi * s.vz[i]!;
    }
    const w = m > 0 ? 1 / m : 0;
    this.fx = x * w;
    this.fy = y * w;
    this.fz = z * w;
    this.fvx = vx * w;
    this.fvy = vy * w;
    this.fvz = vz * w;
  }

  private classify(
    rx: number,
    ry: number,
    rz: number,
    vx: number,
    vy: number,
    vz: number,
    r: number,
    prev: Fate,
  ): Fate {
    const mu = this.mu;
    const energy = 0.5 * (vx * vx + vy * vy + vz * vz) - mu / r;
    if (energy >= 0 || r > this.rHill) return Fate.Escape;
    const hx = ry * vz - rz * vy;
    const hy = rz * vx - rx * vz;
    const hz = rx * vy - ry * vx;
    const h2 = hx * hx + hy * hy + hz * hz;
    const e2 = 1 + (2 * energy * h2) / (mu * mu);
    const e = e2 > 0 ? Math.sqrt(e2) : 0;
    const a = -mu / (2 * energy);
    const q = a * (1 - e);
    const Q = a * (1 + e);
    for (let k = 0; k < this.sibling.length; k += 2) {
      if (q < this.sibling[k + 1]! && Q > this.sibling[k]!) return Fate.Eccentric;
    }
    const limit = prev === Fate.Eccentric ? ECCENTRIC_E - ECCENTRIC_HYST : ECCENTRIC_E;
    return e >= limit ? Fate.Eccentric : Fate.Bound;
  }

  /** True when the candidate is unbound from the whole system and beyond twice its extent. */
  private leftSystem(c: number): boolean {
    const s = this.sim.bodies;
    let m = 0;
    let x = 0;
    let y = 0;
    let z = 0;
    let vx = 0;
    let vy = 0;
    let vz = 0;
    for (let i = 0; i < s.n; i++) {
      if (i === c) continue;
      const mi = s.m[i]!;
      m += mi;
      x += mi * s.x[i]!;
      y += mi * s.y[i]!;
      z += mi * s.z[i]!;
      vx += mi * s.vx[i]!;
      vy += mi * s.vy[i]!;
      vz += mi * s.vz[i]!;
    }
    if (!(m > 0)) return true;
    const dx = s.x[c]! - x / m;
    const dy = s.y[c]! - y / m;
    const dz = s.z[c]! - z / m;
    const r = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (r <= this.escapeR) return false;
    const dvx = s.vx[c]! - vx / m;
    const dvy = s.vy[c]! - vy / m;
    const dvz = s.vz[c]! - vz / m;
    return 0.5 * (dvx * dvx + dvy * dvy + dvz * dvz) - this.muRoot / r >= 0;
  }

  /** Track passages through other bodies' Hill spheres; tick each at its closest approach. */
  private encounters(c: number, rx: number, ry: number, rz: number): void {
    const s = this.sim.bodies;
    for (let e = 0; e < this.encId.length; e++) {
      const rH = this.encR[e]!;
      if (!(rH > 0)) continue;
      const i = s.indexOf(this.encId[e]!);
      if (i < 0) {
        this.encR[e] = 0;
        continue;
      }
      const dx = s.x[c]! - s.x[i]!;
      const dy = s.y[c]! - s.y[i]!;
      const dz = s.z[c]! - s.z[i]!;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d < rH) {
        this.encIn[e] = true;
        if (d < this.encMin[e]!) {
          this.encMin[e] = d;
          this.encPt[4 * e] = this.sim.t;
          this.encPt[4 * e + 1] = rx;
          this.encPt[4 * e + 2] = ry;
          this.encPt[4 * e + 3] = rz;
        }
      } else if (this.encIn[e]) {
        this.closeEncounter(e);
      }
    }
  }

  private closeEncounter(e: number): void {
    this.encIn[e] = false;
    this.encMin[e] = Infinity;
    if (this.nTicks >= MAX_TICKS) return;
    const k = 5 * this.nTicks++;
    this.ticks[k] = this.encPt[4 * e]!;
    this.ticks[k + 1] = this.encPt[4 * e + 1]!;
    this.ticks[k + 2] = this.encPt[4 * e + 2]!;
    this.ticks[k + 3] = this.encPt[4 * e + 3]!;
    this.ticks[k + 4] = this.encId[e]!;
  }

  private finish(): void {
    for (let e = 0; e < this.encId.length; e++) if (this.encIn[e]) this.closeEncounter(e);
    this.done = true;
  }

  private addPoint(t: number, x: number, y: number, z: number, fate: Fate): void {
    if (this.n >= MAX_POINTS) {
      // Keep every other point; the first stays, so the path still starts at the throw.
      let w = 0;
      for (let r = 0; r < this.n; r += 2) {
        this.path.copyWithin(4 * w, 4 * r, 4 * r + 4);
        this.fates[w] = this.fates[r]!;
        w++;
      }
      this.n = w;
      this.sampleDt *= 2;
    }
    const k = 4 * this.n;
    this.path[k] = t;
    this.path[k + 1] = x;
    this.path[k + 2] = y;
    this.path[k + 3] = z;
    this.fates[this.n] = fate;
    this.n++;
  }

  private setVelocityRef(vx: number, vy: number, vz: number): void {
    const v = Math.sqrt(vx * vx + vy * vy + vz * vz);
    const w = v > 0 ? 1 / v : 0;
    this.lvx = vx * w;
    this.lvy = vy * w;
    this.lvz = vz * w;
  }

  private recordFinal(c: number): void {
    const s = this.sim.bodies;
    const f = this.final;
    f[0] = this.sim.t;
    f[1] = s.x[c]!;
    f[2] = s.y[c]!;
    f[3] = s.z[c]!;
    f[4] = s.vx[c]!;
    f[5] = s.vy[c]!;
    f[6] = s.vz[c]!;
    this.finalStep = this.sim.stepIndex;
  }
}

/** Ids of the bodies that make up a hierarchy node (the node's own body, or a binary's members). */
function collectBodies(h: Hierarchy, node: number, out: number[], ids: Uint32Array): void {
  const nd = h.nodes[node]!;
  if (nd.body >= 0) {
    out.push(ids[nd.body]!);
    return;
  }
  if (node === h.root) return; // the caller uses every body
  for (const m of nd.members) collectBodies(h, m, out, ids);
}
