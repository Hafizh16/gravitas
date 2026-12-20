/**
 * The simulation core: time-symmetrised adaptive KDK leapfrog with continuous collision
 * detection, perfect merges, an input log and bitwise snapshots (PHYSICS §4–§7).
 *
 * Hot-path methods (step, chooseStep, kdk, drift, findContact) allocate nothing. Allocation
 * happens only at events, inputs and snapshots.
 */
import { addBody, applyScale, defaultScale, Kind, type BodyInit, type ScaleConfig } from './bodies';
import { resolveContact, type CollideHost, type CollisionEvent } from './collide';
import { BarnesHut } from './bhtree';
import { DebrisStore, debrisBytes } from './debris';
import { DebrisIntegrator, IO_H as DEBRIS_IO_H } from './debrisdyn';
import { emptyLedger, measure, type Conserved, type Ledger } from './diagnostics';
import {
  computeForces,
  IO_D0SQ,
  IO_ENC,
  IO_G,
  IO_H,
  IO_Q,
  IO_SIZE,
  IO_SOFT,
  tauFromQ,
  trialStepQ,
} from './gravity';
import { Rng } from './rng';
import { fitReadableScale } from './scale';
import { BodyStore } from './state';
import { G } from './units';

export interface SimConfig {
  /** Body capacity (PHYSICS §2: 300). */
  capacity?: number;
  /** Gravitational constant; 4π² in scene units, 1 in dimensionless tests. */
  g?: number;
  /** Accuracy parameter η (PHYSICS §4.2). */
  eta?: number;
  /** Step cap (yr). */
  hMax?: number;
  /** Softening factor: ε_ij = soft · (R_true,i + R_true,j). */
  soft?: number;
  scale?: ScaleConfig;
  seed?: number;
  /** Symmetrisation tolerance on |Δh|/h. */
  symTol?: number;
  /** Symmetrisation iteration cap; 0 disables symmetrisation (control experiments only). */
  symMaxIter?: number;
  /**
   * Encounter-term weighting δ₀ (PHYSICS §4.2): pairs whose gravitational deflection
   * G(m_i+m_j)/(r v²) is below δ₀ are not resolved more finely than √δ₀ × their free-fall time.
   */
  delta0?: number;
  /**
   * Fit the Readable factors to the scene at load (PHYSICS §9): config.scale then gives the
   * largest factors allowed. Off by default so tests control radii exactly.
   */
  fitScale?: boolean;
  /** Debris super-particle capacity (PHYSICS §12.1). */
  debrisCapacity?: number;
  /** Debris population the outcome builders aim for (PHYSICS §10.4a; DESIGN §11). */
  debrisBudget?: number;
  /** Toy Rule T2, indestructible worlds: every contact is a perfect merge (PHYSICS §20). */
  indestructible?: boolean;
  /**
   * Least scene floor for collision products kept as massive bodies, M☉ (PHYSICS §10.4a). The
   * floor in use is the larger of this and 10⁻⁶ of the scene's non-stellar mass (D-56).
   */
  mFloor?: number;
  /** Debris forces use the Barnes–Hut tree from this many massive bodies (PHYSICS §3.2). */
  nBH?: number;
  /** Opening angle of the debris tree. */
  theta?: number;
}

/**
 * Massive-body count from which debris forces use the tree (D-53). `npm run bench` measures the
 * tree at 0.5–0.8× the speed of direct summation at every N from 50 to 300 (it visits about N/2
 * nodes per force: an 8-deep tree, with the host's chain always opened), so up to N_max debris
 * forces are summed directly. The tree stays selectable (cfg.nBH) and verified (T-15).
 */
export const N_BH_DEFAULT = Number.POSITIVE_INFINITY;

export type SimInput =
  | { readonly type: 'add'; readonly t: number; readonly body: BodyInit }
  | { readonly type: 'remove'; readonly t: number; readonly id: number }
  /** Switch scale mode; switching into Readable re-fits the factors (PHYSICS §9). */
  | { readonly type: 'scale'; readonly t: number; readonly readable: boolean };

export type { CollisionEvent } from './collide';
export { mergedKind } from './collide';

export type SimEvent = CollisionEvent;

/** Everything needed to resume bitwise: body arrays, clocks, RNG, cursor, ledger, settings. */
export interface SimSnapshot {
  f64: Float64Array;
  u32: Uint32Array;
  u8: Uint8Array;
  n: number;
  nextId: number;
  t: number;
  stepIndex: number;
  q0: number;
  tauPrev: number;
  forcesValid: boolean;
  eventCounter: number;
  rng: Uint32Array;
  inputCursor: number;
  ledger: Ledger;
  eta: number;
  hMax: number;
  scale: ScaleConfig;
  mFloor: number;
  /** Debris, packed to dn entries per field (see DebrisStore.pack). */
  dn: number;
  dNextId: number;
  df64: Float64Array;
  du32: Uint32Array;
  du8: Uint8Array;
}

/** Bytes a snapshot holds (its arrays as allocated), for the rewind ring's budget. */
export function snapshotBytes(snap: SimSnapshot): number {
  return (
    snap.f64.byteLength +
    snap.u32.byteLength +
    snap.u8.byteLength +
    snap.df64.byteLength +
    snap.du32.byteLength +
    snap.du8.byteLength +
    256
  );
}

/** Drop a snapshot's debris arrays (the ring calls this on eviction, to return the memory). */
export function releaseDebris(snap: SimSnapshot): void {
  snap.df64 = new Float64Array(0);
  snap.du32 = new Uint32Array(0);
  snap.du8 = new Uint8Array(0);
}

export class Simulation implements CollideHost {
  // Numeric fields get numeric initialisers: a field declared without one starts as undefined
  // (ES2022 class fields), V8 then tracks it as tagged, and the step loop would box doubles.
  readonly bodies: BodyStore;
  readonly debris: DebrisStore;
  /** Debris sub-cycling, interpolation, contact and accretion (PHYSICS §4.4). */
  readonly dyn: DebrisIntegrator;
  /** Prediction runs skip the debris pass: debris never pull on massive bodies. */
  skipDebris = false;
  /** Debris index from which particles were born in the current step. */
  private bornFrom = 0;
  readonly debrisBudget: number = 0;
  readonly indestructible: boolean = false;
  /** Scene floor for massive collision products (D-56); only ever rises. */
  mFloor = 0;
  readonly g: number = 0;
  eta = 0;
  hMax = 0;
  readonly soft: number = 0;
  readonly symTol: number = 0;
  readonly symMaxIter: number = 0;
  readonly delta0: number = 0;
  scale: ScaleConfig;
  /** The largest Readable factors the scene allows (the configured scale). */
  readonly baseScale: ScaleConfig;
  readonly fitScale: boolean = false;
  readonly seed: number = 0;
  readonly rng: Rng;

  t = 0;
  stepIndex = 0;
  eventCounter = 0;
  readonly ledger: Ledger = emptyLedger();

  /** Events since the host last drained them. */
  readonly events: SimEvent[] = [];
  /** The input log, sorted by t. Entries before inputCursor have been applied. */
  readonly inputs: SimInput[] = [];
  inputCursor = 0;

  // Step statistics (debug panel).
  lastH = 0;
  lastIters = 0;
  lastResidual = 0;
  maxResidual = 0;
  iterTotal = 0;
  stepsTotal = 0;
  forceEvals = 0;
  /** Steps whose symmetrisation did not converge and fell back to a safe h. */
  unconverged = 0;
  /**
   * Bumped whenever bodies appear, disappear or change kind, mass or radius (load, inputs,
   * merges, restore). Presentation only: the UI uses it to know when to refresh body metadata.
   */
  topology = 0;

  /** Time at which the current advanceExactly() must end a step (∞ otherwise). */
  private stopAt = Number.POSITIVE_INFINITY;
  /** τ quantity at the current positions, from the last force evaluation. */
  private q0 = Infinity;
  /** τ at the start of the previous step (0 when unknown, e.g. after an event or input). */
  private tauPrev = 0;
  private forcesValid = false;
  /** Scalar I/O for the hot functions (see gravity.ts), plus the step being taken. */
  private readonly io = new Float64Array(IO_SIZE);
  /** Length of the step being taken, and the remaining span searched for contacts. */
  private stepH = 0;
  private span = 0;
  private readonly tx: Float64Array;
  private readonly ty: Float64Array;
  private readonly tz: Float64Array;
  private readonly hx: Float64Array;
  private readonly hy: Float64Array;
  private readonly hz: Float64Array;
  /** Which criterion set the last step: 0 free-fall, 1 encounter, 2 h_max. */
  lastLimiter = 0;
  // findContact results (fields, not a returned object, to avoid allocation).
  private hitI = -1;
  private hitJ = -1;
  private hitS = 0;

  constructor(cfg: SimConfig = {}) {
    const capacity = cfg.capacity ?? 300;
    this.bodies = new BodyStore(capacity);
    this.debris = new DebrisStore(cfg.debrisCapacity ?? 8192);
    this.dyn = new DebrisIntegrator(capacity, this.debris.capacity);
    this.dyn.tree = new BarnesHut(capacity, cfg.theta ?? 0.6);
    this.dyn.nBH = cfg.nBH ?? N_BH_DEFAULT;
    this.debrisBudget = cfg.debrisBudget ?? 5000;
    this.indestructible = cfg.indestructible ?? false;
    this.mFloor = cfg.mFloor ?? 0;
    this.g = cfg.g ?? G;
    this.eta = cfg.eta ?? 0.02;
    this.hMax = cfg.hMax ?? 0.1;
    this.soft = cfg.soft ?? 1e-3;
    this.symTol = cfg.symTol ?? 1e-9;
    this.symMaxIter = cfg.symMaxIter ?? 6;
    this.delta0 = cfg.delta0 ?? 0.01;
    this.scale = { ...(cfg.scale ?? defaultScale()) };
    this.baseScale = { ...this.scale };
    this.fitScale = cfg.fitScale ?? false;
    this.seed = cfg.seed ?? 1;
    this.rng = new Rng(this.seed);
    this.io[IO_G] = this.g;
    this.io[IO_SOFT] = this.soft;
    this.io[IO_D0SQ] = this.delta0 * this.delta0;
    this.tx = new Float64Array(capacity);
    this.ty = new Float64Array(capacity);
    this.tz = new Float64Array(capacity);
    this.hx = new Float64Array(capacity);
    this.hy = new Float64Array(capacity);
    this.hz = new Float64Array(capacity);
  }

  /** Add a body to the initial state (not logged). Use schedule() for edits during play. */
  add(b: BodyInit): number {
    this.forcesValid = false;
    this.tauPrev = 0;
    this.topology++;
    return addBody(this.bodies, b, this.scale);
  }

  /** Call after writing body arrays directly (scene set-up), so forces are recomputed. */
  invalidate(): void {
    this.forcesValid = false;
    this.tauPrev = 0;
  }

  /** Load a scene: the given bodies form the initial state (not logged). */
  load(bodies: readonly BodyInit[]): void {
    for (const b of bodies) addBody(this.bodies, b, this.scale);
    this.raiseFloor();
    if (this.fitScale && this.scale.readable) this.setScale(true);
    this.invalidate();
    this.topology++;
  }

  /**
   * Scene floor (PHYSICS §10.4a, D-56): collision products lighter than 10⁻⁶ of the scene's
   * planetary mass become debris, so fragments of fragments do not multiply without bound.
   */
  private raiseFloor(): void {
    const s = this.bodies;
    let m = 0;
    for (let i = 0; i < s.n; i++) {
      const k = s.kind[i];
      if (k !== Kind.Star && k !== Kind.BlackHole) m += s.m[i]!;
    }
    const f = 1e-6 * m;
    if (f > this.mFloor) this.mFloor = f;
  }

  /**
   * Switch scale mode now. Readable re-fits the factors to the current state, up to baseScale.
   * Gravity is unaffected (softening uses true radii), so no energy changes hands. Use an input
   * ('scale') instead of calling this directly once a run is being recorded.
   */
  setScale(readable: boolean): void {
    this.scale = readable
      ? fitReadableScale(this.bodies, this.g, this.baseScale)
      : { ...this.baseScale, readable: false };
    applyScale(this.bodies, this.scale);
    this.topology++;
  }

  /** Accelerations and τ at the current positions (recomputed after edits). */
  ensureForces(): void {
    if (this.forcesValid) return;
    computeForces(this.bodies, this.io);
    this.q0 = this.io[IO_Q]!;
    this.forceEvals++;
    this.forcesValid = true;
  }

  /** τ(x) at the current positions. */
  tau(): number {
    this.ensureForces();
    return tauFromQ(this.q0, this.eta);
  }

  // ------------------------------------------------------------------ stepping

  /**
   * One step. Its length is h_n = min(½[τ(x_n) + τ(x_{n+1}(h_n))], h_max), except that a step
   * ends exactly at the time of the next scheduled input (an "input step").
   */
  step(): void {
    this.applyDueInputs();
    this.solveStep();
    let h = this.stepH;
    let tNext = this.t + h;
    let tCut = this.stopAt;
    if (this.inputCursor < this.inputs.length) {
      const tIn = this.inputs[this.inputCursor]!.t;
      if (tIn < tCut) tCut = tIn;
    }
    if (tCut < tNext) {
      h = tCut - this.t;
      tNext = tCut;
    }
    this.stepH = h;
    this.kdk();
    this.t = tNext;
    this.stepIndex++;
    this.lastH = h;
    this.applyDueInputs();
  }

  /**
   * Step until t ≥ tTarget or maxSteps steps have run. Never shortens a step to land on
   * tTarget (PHYSICS §5), so the trajectory does not depend on how time is requested.
   * Returns the number of steps taken.
   */
  advanceTo(tTarget: number, maxSteps = Number.POSITIVE_INFINITY): number {
    let k = 0;
    while (this.t < tTarget && k < maxSteps) {
      this.step();
      k++;
    }
    return k;
  }

  /**
   * Step until t equals tStop exactly: the last step is shortened the way an input step is, so
   * the state reached is bitwise the state at which an input logged at tStop would be applied
   * (PHYSICS §5). Used to find the exact state under an aim, a throw or an edit. Returns true
   * when tStop was reached within maxSteps.
   */
  advanceExactly(tStop: number, maxSteps = Number.POSITIVE_INFINITY): boolean {
    this.stopAt = tStop;
    let k = 0;
    while (this.t < tStop && k < maxSteps) {
      this.step();
      k++;
    }
    this.stopAt = Number.POSITIVE_INFINITY;
    return this.t >= tStop;
  }

  /** The step length the next step() would take (before any input-step shortening). */
  chooseStep(): number {
    this.solveStep();
    return this.stepH;
  }

  /**
   * Solve the time-symmetric step equation (PHYSICS §4.3) into this.stepH. Results go to fields
   * rather than a return value so no double is boxed per step.
   */
  private solveStep(): void {
    this.ensureForces();
    const s = this.bodies;
    const n = s.n;
    const hMax = this.hMax;
    const tau0 = this.eta * Math.sqrt(Math.sqrt(this.q0));
    if (n < 2) {
      this.lastIters = 0;
      this.lastResidual = 0;
      this.stepH = hMax;
      return;
    }
    if (this.symMaxIter === 0) {
      // Unsymmetrised h = τ(x_n): only for the control experiment in T-02.
      this.lastIters = 0;
      this.stepH = tau0 < hMax ? tau0 : hMax;
      return;
    }
    // Start from a linear extrapolation of τ along the trajectory, which saves about two
    // iterations. The converged h does not depend on the start beyond the tolerance.
    let h = tau0;
    if (this.tauPrev > 0) {
      h = 1.5 * tau0 - 0.5 * this.tauPrev;
      if (h < 0.5 * tau0) h = 0.5 * tau0;
      else if (h > 2 * tau0) h = 2 * tau0;
    }
    if (h > hMax) h = hMax;
    this.tauPrev = tau0;
    const x = s.x;
    const y = s.y;
    const z = s.z;
    const vx = s.vx;
    const vy = s.vy;
    const vz = s.vz;
    const ax = s.ax;
    const ay = s.ay;
    const az = s.az;
    const tx = this.tx;
    const ty = this.ty;
    const tz = this.tz;
    const hx = this.hx;
    const hy = this.hy;
    const hz = this.hz;
    const io = this.io;
    // Safeguarded fixed-point iteration for h = F(h). F(h) ≥ h means a step of length h meets
    // the accuracy criteria; the bracket [lo, hi] keeps the iteration from running away when an
    // encounter falls inside a trial step.
    let lo = 0;
    let hi = Number.POSITIVE_INFINITY;
    let iters = 0;
    let residual = Number.POSITIVE_INFINITY;
    let limiter = 0;
    let converged = false;
    let hPrev = 0;
    let gPrev = 0;
    const maxIter = this.symMaxIter + 40;
    while (iters < maxIter) {
      // Same arithmetic as kick + drift in kdk(), so the trial positions are bitwise x_{n+1}(h).
      const hh = 0.5 * h;
      for (let i = 0; i < n; i++) {
        const wxi = vx[i]! + hh * ax[i]!;
        const wyi = vy[i]! + hh * ay[i]!;
        const wzi = vz[i]! + hh * az[i]!;
        tx[i] = x[i]! + h * wxi;
        ty[i] = y[i]! + h * wyi;
        tz[i] = z[i]! + h * wzi;
        hx[i] = wxi;
        hy[i] = wyi;
        hz[i] = wzi;
      }
      io[IO_H] = h;
      trialStepQ(s, tx, ty, tz, hx, hy, hz, io);
      const tau1 = this.eta * Math.sqrt(Math.sqrt(io[IO_Q]!));
      const tauEnc = this.eta * Math.sqrt(Math.sqrt(io[IO_ENC]!));
      let f = 0.5 * (tau0 + tau1);
      limiter = 0;
      if (tauEnc < f) {
        f = tauEnc;
        limiter = 1;
      }
      if (f > hMax) {
        f = hMax;
        limiter = 2;
      }
      iters++;
      residual = Math.abs(f - h) / f;
      if (f >= h) {
        if (h > lo) lo = h;
      } else if (h < hi) {
        hi = h;
      }
      if (residual <= this.symTol) {
        h = f;
        converged = true;
        break;
      }
      // Next trial: a secant step on G(h) = F(h) − h once two points are known (superlinear
      // where F is smooth), else the plain fixed-point step F(h); either only inside the
      // bracket. Otherwise bisect, geometrically: the scales involved span many decades.
      const gk = f - h;
      let next = f;
      if (iters > 1 && gk !== gPrev) next = h - (gk * (h - hPrev)) / (gk - gPrev);
      hPrev = h;
      gPrev = gk;
      if (next > lo && next < hi) h = next;
      else if (f > lo && f < hi) h = f;
      else if (lo > 0 && hi < Number.POSITIVE_INFINITY) h = Math.sqrt(lo * hi);
      else if (lo > 0) h = 2 * lo;
      else h = 0.0625 * hi;
    }
    if (!converged) {
      // Fall back to the longest step known to satisfy the criteria.
      if (lo > 0) h = lo;
      this.unconverged++;
    }
    this.lastLimiter = limiter;
    this.lastIters = iters;
    this.lastResidual = residual;
    if (residual > this.maxResidual) this.maxResidual = residual;
    this.iterTotal += iters;
    this.stepsTotal++;
    this.stepH = h;
  }

  /** Kick–drift–kick over stepH, with collision detection and resolution inside the drift. */
  private kdk(): void {
    this.ensureForces();
    const h = this.stepH;
    const s = this.bodies;
    const d = this.debris;
    const hh = 0.5 * h;
    const debris = d.n > 0 && !this.skipDebris;
    if (debris) this.dyn.begin(s, this.topology);
    let n = s.n;
    for (let i = 0; i < n; i++) {
      s.vx[i] = s.vx[i]! + hh * s.ax[i]!;
      s.vy[i] = s.vy[i]! + hh * s.ay[i]!;
      s.vz[i] = s.vz[i]! + hh * s.az[i]!;
    }
    this.drift();
    computeForces(s, this.io);
    this.q0 = this.io[IO_Q]!;
    this.forceEvals++;
    this.forcesValid = true;
    n = s.n;
    for (let i = 0; i < n; i++) {
      s.vx[i] = s.vx[i]! + hh * s.ax[i]!;
      s.vy[i] = s.vy[i]! + hh * s.ay[i]!;
      s.vz[i] = s.vz[i]! + hh * s.az[i]!;
    }
    if (d.n > 0 && !this.skipDebris) {
      // Debris created in this step (debris === false) have no start-of-step state: they only
      // need their closing kick, and the pass handles that with bornFrom = 0 and no old ones.
      if (!debris) this.dyn.begin(s, this.topology);
      const acc0 = this.dyn.accreted;
      this.dyn.io[DEBRIS_IO_H] = h;
      this.dyn.pass(this, debris ? this.bornFrom : 0, this.topology);
      if (this.dyn.accreted !== acc0) {
        // Accretion changed masses and states at the step's end: forces are recomputed.
        this.forcesValid = false;
        this.tauPrev = 0;
      }
    }
  }

  /**
   * Drift every body along its straight segment for time h. Contacts along the way are found
   * exactly (PHYSICS §4.5), resolved in time order, and the drift continues afterwards.
   */
  private drift(): void {
    const h = this.stepH;
    const s = this.bodies;
    const d = this.debris;
    // Debris born at an event in this drift move with it for the rest of the step (PHYSICS
    // §4.5): they start at the event, at the bodies' drift velocities.
    const born0 = d.n;
    let cursor = 0;
    for (;;) {
      this.span = h - cursor;
      if (!this.findContact()) break;
      const sc = this.hitS;
      if (sc > 0) {
        const n = s.n;
        for (let k = 0; k < n; k++) {
          s.x[k] = s.x[k]! + sc * s.vx[k]!;
          s.y[k] = s.y[k]! + sc * s.vy[k]!;
          s.z[k] = s.z[k]! + sc * s.vz[k]!;
        }
        for (let k = born0; k < d.n; k++) {
          d.x[k] = d.x[k]! + sc * d.vx[k]!;
          d.y[k] = d.y[k]! + sc * d.vy[k]!;
          d.z[k] = d.z[k]! + sc * d.vz[k]!;
        }
        cursor += sc;
      }
      this.collide(this.hitI, this.hitJ, this.t + cursor);
    }
    const rem = h - cursor;
    const n = s.n;
    for (let k = 0; k < n; k++) {
      s.x[k] = s.x[k]! + rem * s.vx[k]!;
      s.y[k] = s.y[k]! + rem * s.vy[k]!;
      s.z[k] = s.z[k]! + rem * s.vz[k]!;
    }
    for (let k = born0; k < d.n; k++) {
      d.x[k] = d.x[k]! + rem * d.vx[k]!;
      d.y[k] = d.y[k]! + rem * d.vy[k]!;
      d.z[k] = d.z[k]! + rem * d.vz[k]!;
    }
    this.bornFrom = born0;
  }

  /**
   * Earliest contact within [0, this.span] for bodies moving at constant velocity. Sets hitI,
   * hitJ and hitS and returns true if there is one. Ties go to the first pair in index order.
   */
  private findContact(): boolean {
    const span = this.span;
    const s = this.bodies;
    const n = s.n;
    const x = s.x;
    const y = s.y;
    const z = s.z;
    const vx = s.vx;
    const vy = s.vy;
    const vz = s.vz;
    const rc = s.rColl;
    let best = Number.POSITIVE_INFINITY;
    let bi = -1;
    let bj = -1;
    outer: for (let i = 0; i < n; i++) {
      const xi = x[i]!;
      const yi = y[i]!;
      const zi = z[i]!;
      const vxi = vx[i]!;
      const vyi = vy[i]!;
      const vzi = vz[i]!;
      const ri = rc[i]!;
      for (let j = i + 1; j < n; j++) {
        const dx = x[j]! - xi;
        const dy = y[j]! - yi;
        const dz = z[j]! - zi;
        const rs = ri + rc[j]!;
        const c = dx * dx + dy * dy + dz * dz - rs * rs;
        const dvx = vx[j]! - vxi;
        const dvy = vy[j]! - vyi;
        const dvz = vz[j]! - vzi;
        const b = dx * dvx + dy * dvy + dz * dvz;
        // Separating pairs never make contact, touching or not: bodies that have just parted
        // (a bounce, a hit-and-run) start exactly at touching distance.
        if (b >= 0) continue;
        let sHit: number;
        if (c <= 0) {
          sHit = 0; // touching and approaching
        } else {
          const a = dvx * dvx + dvy * dvy + dvz * dvz;
          const disc = b * b - a * c;
          if (disc < 0) continue; // closest approach misses
          // Closest approach after the span and still apart at its end: no contact in span.
          if (-b > a * span && c + span * (2 * b + a * span) > 0) continue;
          sHit = c / (-b + Math.sqrt(disc)); // smaller root, cancellation-free form
          if (sHit > span) continue;
        }
        if (sHit < best) {
          best = sHit;
          bi = i;
          bj = j;
          if (sHit === 0) break outer;
        }
      }
    }
    if (bi < 0) return false;
    this.hitI = bi;
    this.hitJ = bj;
    this.hitS = best;
    return true;
  }

  // ------------------------------------------------------------------ collisions

  /**
   * Resolve a contact between bodies i and j at their current (contact) positions and drift
   * velocities with the full collision model (PHYSICS §10), and record the event.
   */
  collide(i: number, j: number, tEvent: number = this.t): CollisionEvent {
    const ev = resolveContact(this, i, j, tEvent);
    this.forcesValid = false;
    this.tauPrev = 0;
    this.topology++;
    this.events.push(ev);
    return ev;
  }

  // ------------------------------------------------------------------ inputs

  /** Add an input to the log at time input.t ≥ t (sorted; equal times keep insertion order). */
  schedule(input: SimInput): void {
    if (!(input.t >= this.t)) throw new Error(`input at t=${input.t} is before now (${this.t})`);
    let k = this.inputs.length;
    while (k > this.inputCursor && this.inputs[k - 1]!.t > input.t) k--;
    this.inputs.splice(k, 0, input);
    this.applyDueInputs();
  }

  /** Drop log entries after time t (a new branch after rewinding). */
  truncateInputsAfter(t: number): void {
    let k = this.inputs.length;
    while (k > this.inputCursor && this.inputs[k - 1]!.t > t) k--;
    this.inputs.length = k;
  }

  private applyDueInputs(): void {
    while (this.inputCursor < this.inputs.length && this.inputs[this.inputCursor]!.t <= this.t) {
      this.applyInput(this.inputs[this.inputCursor]!);
      this.inputCursor++;
    }
  }

  private applyInput(input: SimInput): void {
    const before = this.measure().eTotal;
    switch (input.type) {
      case 'add':
        addBody(this.bodies, input.body, this.scale);
        this.raiseFloor();
        break;
      case 'remove': {
        const i = this.bodies.indexOf(input.id);
        if (i >= 0) this.bodies.remove(i);
        break;
      }
      case 'scale':
        this.setScale(input.readable);
        break;
    }
    this.forcesValid = false;
    this.tauPrev = 0;
    this.topology++;
    this.ledger.eInput += this.measure().eTotal - before;
    // The field changed under the debris: their stored accelerations are recomputed now.
    this.debrisChanged();
  }

  /**
   * Recompute every debris particle's stored acceleration, host and timescale at the current
   * state. Call after writing debris directly (scene setup, tests); inputs do it themselves.
   */
  debrisChanged(): void {
    if (this.debris.n > 0) this.dyn.refresh(this);
  }

  // ------------------------------------------------------------------ diagnostics

  measure(): Conserved {
    return measure(this.bodies, this.g, this.soft, this.ledger);
  }

  // ------------------------------------------------------------------ snapshots

  snapshot(): SimSnapshot {
    const s = this.bodies;
    const snap: SimSnapshot = {
      f64: new Float64Array(s.f64.length),
      u32: new Uint32Array(s.u32.length),
      u8: new Uint8Array(s.u8.length),
      n: 0,
      nextId: 0,
      t: 0,
      stepIndex: 0,
      q0: 0,
      tauPrev: 0,
      forcesValid: false,
      eventCounter: 0,
      rng: new Uint32Array(4),
      inputCursor: 0,
      ledger: emptyLedger(),
      eta: 0,
      hMax: 0,
      scale: { ...this.scale },
      mFloor: 0,
      dn: 0,
      dNextId: 0,
      df64: new Float64Array(0),
      du32: new Uint32Array(0),
      du8: new Uint8Array(0),
    };
    this.snapshotInto(snap);
    return snap;
  }

  /** Write the state into an existing snapshot (no allocation; for the rewind ring). */
  snapshotInto(snap: SimSnapshot): void {
    const s = this.bodies;
    snap.f64.set(s.f64);
    snap.u32.set(s.u32);
    snap.u8.set(s.u8);
    snap.n = s.n;
    snap.nextId = s.nextId;
    snap.t = this.t;
    snap.stepIndex = this.stepIndex;
    snap.q0 = this.q0;
    snap.tauPrev = this.tauPrev;
    snap.forcesValid = this.forcesValid;
    snap.eventCounter = this.eventCounter;
    snap.rng.set(this.rng.s);
    snap.inputCursor = this.inputCursor;
    Object.assign(snap.ledger, this.ledger);
    snap.eta = this.eta;
    snap.hMax = this.hMax;
    Object.assign(snap.scale, this.scale);
    snap.mFloor = this.mFloor;
    const d = this.debris;
    const packed = d.pack(snap.df64, snap.du32, snap.du8);
    snap.df64 = packed.f64;
    snap.du32 = packed.u32;
    snap.du8 = packed.u8;
    snap.dn = d.n;
    snap.dNextId = d.nextId;
  }

  /** Bytes snapshotInto() would need for the current state. */
  snapshotBytesNow(): number {
    const s = this.bodies;
    return s.f64.byteLength + s.u32.byteLength + s.u8.byteLength + debrisBytes(this.debris.n) + 256;
  }

  restore(snap: SimSnapshot): void {
    const s = this.bodies;
    s.f64.set(snap.f64);
    s.u32.set(snap.u32);
    s.u8.set(snap.u8);
    s.n = snap.n;
    s.nextId = snap.nextId;
    this.t = snap.t;
    this.stepIndex = snap.stepIndex;
    this.q0 = snap.q0;
    this.tauPrev = snap.tauPrev;
    this.forcesValid = snap.forcesValid;
    this.eventCounter = snap.eventCounter;
    this.rng.s.set(snap.rng);
    this.inputCursor = snap.inputCursor;
    Object.assign(this.ledger, snap.ledger);
    this.eta = snap.eta;
    this.hMax = snap.hMax;
    this.scale = { ...snap.scale };
    this.mFloor = snap.mFloor;
    this.debris.unpack(snap.df64, snap.du32, snap.du8, snap.dn, snap.dNextId);
    this.topology++;
  }
}
