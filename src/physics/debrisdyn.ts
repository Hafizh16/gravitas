/**
 * Debris dynamics (PHYSICS §3.2, §4.4, §4.5): one-way gravity from the massive bodies, block
 * sub-cycling with h/2^k, massive positions from cubic Hermite interpolation across the global
 * step, swept contact tests against the chord of each body's path, and accretion.
 *
 * The pass runs after the massive bodies' KDK step, from their start and end states. Bodies
 * matched by id are interpolated; a body that appeared during the step (a fragment) is
 * extrapolated back along its end velocity, and a body that vanished during it (a merged
 * projectile) is left out. That approximation lasts one global step around an event [model].
 *
 * Hot path: no allocation. Scratch arrays are sized at construction (rule 3 in CLAUDE.md).
 */
import { Kind, lawRadius, setRadius, updateRadius } from './bodies';
import { CULL_MARGIN, type BarnesHut, type TreeSource } from './bhtree';
import { DebrisFlag, type DebrisStore } from './debris';
import type { Ledger } from './diagnostics';
import type { BodyStore } from './state';
import type { ScaleConfig } from './bodies';

/** Deepest sub-cycling level: h/2^10 (PHYSICS §4.4). */
export const MAX_LEVEL = 10;
/** η_d: a particle's sub-step is at most η_d × its orbital time scale. */
export const ETA_D = 0.03;

/** Results of one force evaluation, by field (V8 keeps these unboxed; see gravity.ts). */
const F_AX = 0;
const F_AY = 1;
const F_AZ = 2;
const F_Q = 3;
const F_HOST = 4;
/**
 * Slots of `io`, the scratch through which hot scalars reach non-inlined methods: V8 boxes a
 * double passed as an argument, and these calls run once per particle sub-step (CLAUDE.md).
 */
export const IO_X = 0;
export const IO_Y = 1;
export const IO_Z = 2;
export const IO_G = 3;
const IO_U = 4;
/** The step length, set by the caller of pass(). */
export const IO_H = 5;
/** Swept test: chord start (6–8) and end (9–11), sub-step length (12). */
const IO_X0 = 6;
const IO_HK = 12;

/** What the pass needs from the simulation. */
export interface DebrisHost {
  readonly bodies: BodyStore;
  readonly debris: DebrisStore;
  readonly g: number;
  readonly soft: number;
  readonly scale: ScaleConfig;
  readonly ledger: Ledger;
  readonly t: number;
}

export class DebrisIntegrator implements TreeSource {
  readonly capacity: number;
  // Start-of-step massive state, by start index.
  private readonly x0: Float64Array;
  private readonly y0: Float64Array;
  private readonly z0: Float64Array;
  private readonly vx0: Float64Array;
  private readonly vy0: Float64Array;
  private readonly vz0: Float64Array;
  private readonly ax0: Float64Array;
  private readonly ay0: Float64Array;
  private readonly az0: Float64Array;
  private readonly id0: Uint32Array;
  private n0 = 0;
  private topo0 = -1;
  /** For each end index, its start index, or −1 if the body appeared during the step. */
  private readonly map: Int32Array;
  // Massive bodies at the current sub-step time (interpolated), with mass and radii.
  readonly px: Float64Array;
  readonly py: Float64Array;
  readonly pz: Float64Array;
  readonly pm: Float64Array;
  /** Softening length ε_j = soft · R_true,j, squared. */
  readonly pe2: Float64Array;
  readonly prc: Float64Array;
  /** soft · R_true,j: massive pairs soften with ε_jk = pe_j + pe_k, as computeForces does. */
  private readonly pe: Float64Array;
  /**
   * Host-frame correction, per body at the current sub-step time: the interpolated path's
   * acceleration minus the body's physical acceleration (D-58). Added to a particle's kick, it
   * makes the particle's motion relative to its host exact, whatever the interpolant does.
   */
  private readonly cx: Float64Array;
  private readonly cy: Float64Array;
  private readonly cz: Float64Array;
  private readonly stamp: Float64Array;
  private tick = 0;
  private corrOn = false;
  /** Second derivatives of the quintic basis at the current u, in time units. */
  private qc = 0;
  private qd0 = 0;
  private qd1 = 0;
  private qe0 = 0;
  private qe1 = 0;
  /** Positions at the previous boundary of each level, [level][3 × capacity]. */
  private readonly prev: Float64Array[];
  /** Particle indices bucketed by level, and the bucket starts. */
  private order: Int32Array;
  private readonly start = new Int32Array(MAX_LEVEL + 2);
  /** Accretions found in the pass, applied after it: particle, body, contact offset, velocity. */
  private accP: Int32Array;
  private accB: Int32Array;
  private accX: Float64Array;
  private nAcc = 0;
  /** One force evaluation's results. */
  readonly f = new Float64Array(5);
  /** Inputs of force() (IO_X…IO_G) and of the other hot methods (see IO_X). */
  readonly io = new Float64Array(16);
  /** Statistics for the debug panel. */
  subSteps = 0;
  maxLevel = 0;
  accreted = 0;
  /** Barnes–Hut tree over the massive bodies, used when N ≥ nBH. */
  tree: BarnesHut | null = null;
  nBH = Number.POSITIVE_INFINITY;
  /** Index of the current particle's host body (always opened by the tree), or −1. */
  hint = -1;
  /** Swept-test culling, filled by force() (see TreeSource). */
  sweeping = false;
  reach = 0;
  readonly cand: Int32Array;
  nCand = 0;
  /** Longest body chord of each level's current sub-step. */
  private readonly chord = new Float64Array(MAX_LEVEL + 1);
  /** Open-addressing table from body id to index, rebuilt each pass. */
  private readonly hashK: Uint32Array;
  private readonly hashV: Int32Array;
  private readonly hashMask: number = 0;

  constructor(bodyCapacity: number, debrisCapacity: number) {
    const c = bodyCapacity;
    this.capacity = c;
    this.x0 = new Float64Array(c);
    this.y0 = new Float64Array(c);
    this.z0 = new Float64Array(c);
    this.vx0 = new Float64Array(c);
    this.vy0 = new Float64Array(c);
    this.vz0 = new Float64Array(c);
    this.ax0 = new Float64Array(c);
    this.ay0 = new Float64Array(c);
    this.az0 = new Float64Array(c);
    this.id0 = new Uint32Array(c);
    this.map = new Int32Array(c);
    this.px = new Float64Array(c);
    this.py = new Float64Array(c);
    this.pz = new Float64Array(c);
    this.pm = new Float64Array(c);
    this.pe2 = new Float64Array(c);
    this.prc = new Float64Array(c);
    this.pe = new Float64Array(c);
    this.cx = new Float64Array(c);
    this.cy = new Float64Array(c);
    this.cz = new Float64Array(c);
    this.stamp = new Float64Array(c);
    this.cand = new Int32Array(c);
    this.prev = [];
    for (let k = 0; k <= MAX_LEVEL; k++) this.prev.push(new Float64Array(3 * c));
    this.order = new Int32Array(debrisCapacity);
    this.accP = new Int32Array(debrisCapacity);
    this.accB = new Int32Array(debrisCapacity);
    this.accX = new Float64Array(6 * debrisCapacity);
    let size = 16;
    while (size < 4 * c) size *= 2;
    this.hashK = new Uint32Array(size);
    this.hashV = new Int32Array(size);
    this.hashMask = size - 1;
  }

  /** Rebuild the id → index table for the current body set. */
  private buildIndex(s: BodyStore): void {
    this.hashK.fill(0);
    const mask = this.hashMask;
    for (let i = 0; i < s.n; i++) {
      const id = s.id[i]!;
      let k = Math.imul(id, 0x9e3779b1) >>> 0;
      k &= mask;
      while (this.hashK[k] !== 0) k = (k + 1) & mask;
      this.hashK[k] = id;
      this.hashV[k] = i;
    }
  }

  /** Index of the body with this id, or −1 (0 is "none"). */
  private slotOf(id: number): number {
    if (id === 0) return -1;
    const mask = this.hashMask;
    let k = (Math.imul(id, 0x9e3779b1) >>> 0) & mask;
    for (;;) {
      const key = this.hashK[k]!;
      if (key === id) return this.hashV[k]!;
      if (key === 0) return -1;
      k = (k + 1) & mask;
    }
  }

  /** Record the massive state at the start of a step. */
  begin(s: BodyStore, topology: number): void {
    const n = s.n;
    this.n0 = n;
    this.topo0 = topology;
    for (let i = 0; i < n; i++) {
      this.x0[i] = s.x[i]!;
      this.y0[i] = s.y[i]!;
      this.z0[i] = s.z[i]!;
      this.vx0[i] = s.vx[i]!;
      this.vy0[i] = s.vy[i]!;
      this.vz0[i] = s.vz[i]!;
      this.ax0[i] = s.ax[i]!;
      this.ay0[i] = s.ay[i]!;
      this.az0[i] = s.az[i]!;
      this.id0[i] = s.id[i]!;
    }
  }

  /** Map end indices to start indices (identity unless the body set changed in the step). */
  private buildMap(s: BodyStore, topology: number): void {
    const n = s.n;
    const map = this.map;
    if (topology === this.topo0 && n === this.n0) {
      for (let i = 0; i < n; i++) map[i] = i;
      return;
    }
    for (let i = 0; i < n; i++) {
      const id = s.id[i]!;
      let k = -1;
      for (let j = 0; j < this.n0; j++) {
        if (this.id0[j] === id) {
          k = j;
          break;
        }
      }
      map[i] = k;
    }
  }

  /** Static per-step body data: masses, softening and collision radii from the end state. */
  private loadBodies(s: BodyStore, soft: number): void {
    const n = s.n;
    for (let i = 0; i < n; i++) {
      this.pm[i] = s.m[i]!;
      const e = soft * s.rTrue[i]!;
      this.pe[i] = e;
      this.pe2[i] = e * e;
      this.prc[i] = s.rColl[i]!;
    }
  }

  /**
   * Massive positions at fraction u ∈ [0, 1] of a step of length h into px/py/pz: quintic
   * Hermite through (x₀, v₀, a₀) and (x₁, v₁, a₁) for bodies present at both ends (PHYSICS
   * §4.4, DECISIONS D-58). Matching the accelerations makes the path's acceleration continuous
   * across steps: with cubic Hermite it jumps at every boundary, and that step-periodic forcing
   * pumps ring orbits whose period divides the step (T-14).
   */
  private interpolate(s: BodyStore): void {
    const u = this.io[IO_U]!;
    const h = this.io[IO_H]!;
    const n = s.n;
    const map = this.map;
    const u2 = u * u;
    const u3 = u2 * u;
    const u4 = u3 * u;
    const u5 = u4 * u;
    const hh = h * h;
    const c0 = 1 - 10 * u3 + 15 * u4 - 6 * u5;
    const c1 = 10 * u3 - 15 * u4 + 6 * u5;
    const d0 = (u - 6 * u3 + 8 * u4 - 3 * u5) * h;
    const d1 = (-4 * u3 + 7 * u4 - 3 * u5) * h;
    const e0 = (0.5 * u2 - 1.5 * u3 + 1.5 * u4 - 0.5 * u5) * hh;
    const e1 = (0.5 * u3 - u4 + 0.5 * u5) * hh;
    const back = (u - 1) * h;
    const half = 0.5 * back * back;
    const ih = 1 / h;
    this.qc = (60 * u - 180 * u2 + 120 * u3) * ih * ih;
    this.qd0 = (-36 * u + 96 * u2 - 60 * u3) * ih;
    this.qd1 = (-24 * u + 84 * u2 - 60 * u3) * ih;
    this.qe0 = 1 - 9 * u + 18 * u2 - 10 * u3;
    this.qe1 = 3 * u - 12 * u2 + 10 * u3;
    this.tick++;
    this.corrOn = true;
    for (let i = 0; i < n; i++) {
      const k = map[i]!;
      if (k >= 0) {
        this.px[i] =
          c0 * this.x0[k]! +
          d0 * this.vx0[k]! +
          e0 * this.ax0[k]! +
          (c1 * s.x[i]! + d1 * s.vx[i]! + e1 * s.ax[i]!);
        this.py[i] =
          c0 * this.y0[k]! +
          d0 * this.vy0[k]! +
          e0 * this.ay0[k]! +
          (c1 * s.y[i]! + d1 * s.vy[i]! + e1 * s.ay[i]!);
        this.pz[i] =
          c0 * this.z0[k]! +
          d0 * this.vz0[k]! +
          e0 * this.az0[k]! +
          (c1 * s.z[i]! + d1 * s.vz[i]! + e1 * s.az[i]!);
      } else {
        this.px[i] = s.x[i]! + back * s.vx[i]! + half * s.ax[i]!;
        this.py[i] = s.y[i]! + back * s.vy[i]! + half * s.ay[i]!;
        this.pz[i] = s.z[i]! + back * s.vz[i]! + half * s.az[i]!;
      }
    }
  }

  /** End-of-step positions into px/py/pz (exactly the store's). */
  private atEnd(s: BodyStore): void {
    const n = s.n;
    // The path's acceleration is the physical one at the step's ends: no correction.
    this.tick++;
    this.corrOn = false;
    for (let i = 0; i < n; i++) {
      this.px[i] = s.x[i]!;
      this.py[i] = s.y[i]!;
      this.pz[i] = s.z[i]!;
    }
  }

  /**
   * Acceleration on a test particle at io[IO_X…IO_Z] from the bodies in px/py/pz, by direct
   * summation (or the tree), into f: ax, ay, az, the τ quantity min r³/m_j, and the index of
   * the body with the largest pull (m/r²).
   */
  force(n: number): void {
    if (this.tree !== null && n >= this.nBH) {
      this.tree.force(this);
      return;
    }
    const io = this.io;
    const x = io[IO_X]!;
    const y = io[IO_Y]!;
    const z = io[IO_Z]!;
    const g = io[IO_G]!;
    const px = this.px;
    const py = this.py;
    const pz = this.pz;
    const pm = this.pm;
    const pe2 = this.pe2;
    const prc = this.prc;
    const sweeping = this.sweeping;
    const reach = this.reach;
    const cand = this.cand;
    let nc = 0;
    let ax = 0;
    let ay = 0;
    let az = 0;
    let q = Infinity;
    let pull = 0;
    let host = -1;
    for (let j = 0; j < n; j++) {
      const dx = px[j]! - x;
      const dy = py[j]! - y;
      const dz = pz[j]! - z;
      const r2 = dx * dx + dy * dy + dz * dz;
      if (sweeping) {
        const r = (prc[j]! + reach) * CULL_MARGIN;
        if (r2 <= r * r) cand[nc++] = j;
      }
      const s2 = r2 + pe2[j]!;
      const s1 = Math.sqrt(s2);
      const mj = pm[j]!;
      const w = mj / (s2 * s1);
      ax += w * dx;
      ay += w * dy;
      az += w * dz;
      const r3 = s2 * s1;
      if (r3 < q * mj) q = r3 / mj;
      const p = mj / s2;
      if (p > pull) {
        pull = p;
        host = j;
      }
    }
    this.nCand = nc;
    const f = this.f;
    f[F_AX] = g * ax;
    f[F_AY] = g * ay;
    f[F_AZ] = g * az;
    f[F_Q] = q;
    f[F_HOST] = host;
  }

  /**
   * Add body j's host-frame correction at the current sub-step time to the force in f
   * (computed once per body and sub-step time).
   */
  private correct(j: number, s: BodyStore): void {
    if (!this.corrOn) return;
    const g = this.io[IO_G]!;
    if (this.stamp[j] !== this.tick) {
      this.stamp[j] = this.tick;
      const k0 = this.map[j]!;
      if (k0 < 0) {
        this.cx[j] = 0;
        this.cy[j] = 0;
        this.cz[j] = 0;
      } else {
        // Physical acceleration of j from every other body at the interpolated positions.
        const n = s.n;
        const xj = this.px[j]!;
        const yj = this.py[j]!;
        const zj = this.pz[j]!;
        const ej = this.pe[j]!;
        let ax = 0;
        let ay = 0;
        let az = 0;
        for (let k = 0; k < n; k++) {
          if (k === j) continue;
          const dx = this.px[k]! - xj;
          const dy = this.py[k]! - yj;
          const dz = this.pz[k]! - zj;
          const e = ej + this.pe[k]!;
          const s2 = dx * dx + dy * dy + dz * dz + e * e;
          const w = this.pm[k]! / (s2 * Math.sqrt(s2));
          ax += w * dx;
          ay += w * dy;
          az += w * dz;
        }
        // The interpolant's acceleration: (x₁ − x₀) first, so 1 AU of position cancels exactly.
        const qc = this.qc;
        const qd0 = this.qd0;
        const qd1 = this.qd1;
        const qe0 = this.qe0;
        const qe1 = this.qe1;
        this.cx[j] =
          qc * (s.x[j]! - this.x0[k0]!) +
          qd0 * this.vx0[k0]! +
          qd1 * s.vx[j]! +
          (qe0 * this.ax0[k0]! + qe1 * s.ax[j]!) -
          g * ax;
        this.cy[j] =
          qc * (s.y[j]! - this.y0[k0]!) +
          qd0 * this.vy0[k0]! +
          qd1 * s.vy[j]! +
          (qe0 * this.ay0[k0]! + qe1 * s.ay[j]!) -
          g * ay;
        this.cz[j] =
          qc * (s.z[j]! - this.z0[k0]!) +
          qd0 * this.vz0[k0]! +
          qd1 * s.vz[j]! +
          (qe0 * this.az0[k0]! + qe1 * s.az[j]!) -
          g * az;
      }
    }
    const f = this.f;
    f[F_AX] = f[F_AX]! + this.cx[j]!;
    f[F_AY] = f[F_AY]! + this.cy[j]!;
    f[F_AZ] = f[F_AZ]! + this.cz[j]!;
  }

  /** Recompute every particle's acceleration at the current massive state (after an input). */
  refresh(host: DebrisHost): void {
    const s = host.bodies;
    const d = host.debris;
    this.loadBodies(s, host.soft);
    this.atEnd(s);
    this.buildIndex(s);
    if (this.tree !== null && s.n >= this.nBH) this.tree.build(this, s.n);
    const f = this.f;
    const io = this.io;
    io[IO_G] = host.g;
    for (let i = 0; i < d.n; i++) {
      this.hint = this.slotOf(d.host[i]!);
      io[IO_X] = d.x[i]!;
      io[IO_Y] = d.y[i]!;
      io[IO_Z] = d.z[i]!;
      this.force(s.n);
      d.ax[i] = f[F_AX]!;
      d.ay[i] = f[F_AY]!;
      d.az[i] = f[F_AZ]!;
      d.tau[i] = f[F_Q]!;
      const hb = f[F_HOST]!;
      d.host[i] = hb >= 0 ? s.id[hb]! : 0;
    }
  }

  /**
   * Advance the debris over the step [t, t + h] just taken by the massive bodies. Particles
   * with index < bornFrom are sub-cycled; those born during the step have drifted with it and
   * get their closing half-kick here.
   */
  pass(host: DebrisHost, bornFrom: number, topology: number): void {
    const s = host.bodies;
    const d = host.debris;
    const g = host.g;
    const n = s.n;
    const io = this.io;
    io[IO_G] = g;
    const h = io[IO_H]!;
    this.nAcc = 0;
    this.buildMap(s, topology);
    this.loadBodies(s, host.soft);
    this.buildIndex(s);
    const nOld = bornFrom < d.n ? bornFrom : d.n;
    if (nOld > 0) this.subCycle(host, nOld);
    // Newborn debris: closing half-kick with forces at the step's end.
    if (d.n > nOld) {
      this.atEnd(s);
      if (this.tree !== null && n >= this.nBH) this.tree.build(this, n);
      const f = this.f;
      const hh = 0.5 * h;
      for (let i = nOld; i < d.n; i++) {
        this.hint = -1;
        io[IO_X] = d.x[i]!;
        io[IO_Y] = d.y[i]!;
        io[IO_Z] = d.z[i]!;
        this.force(n);
        d.ax[i] = f[F_AX]!;
        d.ay[i] = f[F_AY]!;
        d.az[i] = f[F_AZ]!;
        d.tau[i] = f[F_Q]!;
        const hb = f[F_HOST]!;
        d.host[i] = hb >= 0 ? s.id[hb]! : 0;
        d.vx[i] = d.vx[i]! + hh * d.ax[i]!;
        d.vy[i] = d.vy[i]! + hh * d.ay[i]!;
        d.vz[i] = d.vz[i]! + hh * d.az[i]!;
        d.flags[i] = d.flags[i]! & ~DebrisFlag.Born;
        d.level[i] = 0;
        d.level[i] = this.levelFor(d, i);
      }
    }
    if (this.nAcc > 0) this.applyAccretions(host);
  }

  /**
   * Smallest k with h/2^k ≤ η_d τ for particle i, with one level of hysteresis against
   * flapping (h and G from io).
   */
  private levelFor(d: DebrisStore, i: number): number {
    const h = this.io[IO_H]!;
    const old = d.level[i]!;
    // τ = √(q/G); compare squares: (h/2^k)² ≤ η_d² q/G.
    const lim = (ETA_D * ETA_D * d.tau[i]!) / this.io[IO_G]!;
    let k = 0;
    let hk = h;
    while (k < MAX_LEVEL && hk * hk > lim) {
      k++;
      hk *= 0.5;
    }
    if (k === old - 1) return old;
    return k;
  }

  private subCycle(host: DebrisHost, nOld: number): void {
    const h = this.io[IO_H]!;
    const s = host.bodies;
    const d = host.debris;
    const n = s.n;
    // Levels for this step, and the deepest one.
    const count = this.start;
    count.fill(0);
    let kMax = 0;
    for (let i = 0; i < nOld; i++) {
      const k = this.levelFor(d, i);
      d.level[i] = k;
      count[k + 1] = count[k + 1]! + 1;
      if (k > kMax) kMax = k;
    }
    this.maxLevel = kMax;
    for (let k = 1; k <= MAX_LEVEL + 1; k++) count[k] = count[k]! + count[k - 1]!;
    // count[k] is now the start of bucket k; fill the order array (stable by index).
    const order = this.order;
    for (let i = 0; i < nOld; i++) {
      const k = d.level[i]!;
      order[count[k]!] = i;
      count[k] = count[k]! + 1;
    }
    // Restore bucket starts: bucket k spans [count[k-1], count[k]).
    for (let k = MAX_LEVEL; k >= 1; k--) count[k] = count[k - 1]!;
    count[0] = 0;
    // Start positions for every level's first chord.
    const steps = 1 << kMax;
    for (let k = 0; k <= kMax; k++) {
      const pv = this.prev[k]!;
      for (let j = 0; j < n; j++) {
        const kk = this.map[j]!;
        if (kk >= 0) {
          pv[3 * j] = this.x0[kk]!;
          pv[3 * j + 1] = this.y0[kk]!;
          pv[3 * j + 2] = this.z0[kk]!;
        } else {
          pv[3 * j] = s.x[j]! - h * s.vx[j]!;
          pv[3 * j + 1] = s.y[j]! - h * s.vy[j]!;
          pv[3 * j + 2] = s.z[j]! - h * s.vz[j]!;
        }
      }
    }
    const f = this.f;
    for (let m = 1; m <= steps; m++) {
      // Levels whose sub-step ends at m: k ≥ kMax − (trailing zeros of m).
      let tz = 0;
      while (((m >> tz) & 1) === 0 && tz < kMax) tz++;
      const kLo = kMax - tz;
      let any = false;
      for (let k = kLo; k <= kMax; k++) {
        if (count[k + 1]! > count[k]!) {
          any = true;
          break;
        }
      }
      // Nobody at these levels: their chord starts are never read.
      if (!any) continue;
      if (m === steps) this.atEnd(s);
      else {
        this.io[IO_U] = m / steps;
        this.interpolate(s);
      }
      if (this.tree !== null && n >= this.nBH) this.tree.build(this, n);
      for (let k = kLo; k <= kMax; k++) {
        const hk = h / (1 << k);
        const hh = 0.5 * hk;
        const pv = this.prev[k]!;
        const b0 = count[k]!;
        const b1 = count[k + 1]!;
        if (b1 > b0) {
          let c2 = 0;
          for (let j = 0; j < n; j++) {
            const dx = this.px[j]! - pv[3 * j]!;
            const dy = this.py[j]! - pv[3 * j + 1]!;
            const dz = this.pz[j]! - pv[3 * j + 2]!;
            const l2 = dx * dx + dy * dy + dz * dz;
            if (l2 > c2) c2 = l2;
          }
          this.chord[k] = Math.sqrt(c2);
        }
        const lb = this.chord[k]!;
        for (let o = b0; o < b1; o++) {
          const i = order[o]!;
          if (d.flags[i]! & DebrisFlag.Gone) continue; // accreted earlier in this pass
          let vx = d.vx[i]! + hh * d.ax[i]!;
          let vy = d.vy[i]! + hh * d.ay[i]!;
          let vz = d.vz[i]! + hh * d.az[i]!;
          const x0 = d.x[i]!;
          const y0 = d.y[i]!;
          const z0 = d.z[i]!;
          const x1 = x0 + hk * vx;
          const y1 = y0 + hk * vy;
          const z1 = z0 + hk * vz;
          d.x[i] = x1;
          d.y[i] = y1;
          d.z[i] = z1;
          this.subSteps++;
          // One walk gives the force at the chord's end and the bodies the chord could touch.
          this.hint = this.slotOf(d.host[i]!);
          const cx = x1 - x0;
          const cy = y1 - y0;
          const cz = z1 - z0;
          this.reach = lb + Math.sqrt(cx * cx + cy * cy + cz * cz);
          this.sweeping = true;
          const io = this.io;
          io[IO_X] = x1;
          io[IO_Y] = y1;
          io[IO_Z] = z1;
          this.force(n);
          this.sweeping = false;
          if (this.nCand > 0) {
            io[IO_X0] = x0;
            io[IO_X0 + 1] = y0;
            io[IO_X0 + 2] = z0;
            io[IO_HK] = hk;
          }
          if (this.nCand > 0 && this.sweep(i, pv)) {
            d.vx[i] = vx;
            d.vy[i] = vy;
            d.vz[i] = vz;
            d.flags[i] = d.flags[i]! | DebrisFlag.Gone;
            continue;
          }
          const hb = f[F_HOST]!;
          if (hb >= 0) this.correct(hb, s);
          const ax = f[F_AX]!;
          const ay = f[F_AY]!;
          const az = f[F_AZ]!;
          vx += hh * ax;
          vy += hh * ay;
          vz += hh * az;
          d.vx[i] = vx;
          d.vy[i] = vy;
          d.vz[i] = vz;
          d.ax[i] = ax;
          d.ay[i] = ay;
          d.az[i] = az;
          d.tau[i] = f[F_Q]!;
          d.host[i] = hb >= 0 ? s.id[hb]! : 0;
        }
      }
      if (m < steps) this.markPrev(s, kLo, kMax);
    }
  }

  /** Record the current positions as the chord start for levels kLo…kMax. */
  private markPrev(s: BodyStore, kLo: number, kMax: number): void {
    const n = s.n;
    for (let k = kLo; k <= kMax; k++) {
      const pv = this.prev[k]!;
      for (let j = 0; j < n; j++) {
        pv[3 * j] = this.px[j]!;
        pv[3 * j + 1] = this.py[j]!;
        pv[3 * j + 2] = this.pz[j]!;
      }
    }
  }

  /**
   * Swept test of particle i's sub-step chord against the chords of the bodies force() listed
   * as reachable, over the same interval (PHYSICS §4.5). Records the earliest contact as an accretion and returns true if there is
   * one.
   */
  private sweep(i: number, pv: Float64Array): boolean {
    // Chord from io[IO_X0…] to io[IO_X…], over a sub-step of io[IO_HK].
    const io = this.io;
    const x0 = io[IO_X0]!;
    const y0 = io[IO_X0 + 1]!;
    const z0 = io[IO_X0 + 2]!;
    const x1 = io[IO_X]!;
    const y1 = io[IO_Y]!;
    const z1 = io[IO_Z]!;
    const hk = io[IO_HK]!;
    const px = this.px;
    const py = this.py;
    const pz = this.pz;
    const rc = this.prc;
    let best = 2;
    let bj = -1;
    let bax = 0;
    let bay = 0;
    let baz = 0;
    let bdx = 0;
    let bdy = 0;
    let bdz = 0;
    const cand = this.cand;
    const nc = this.nCand;
    for (let c = 0; c < nc; c++) {
      const j = cand[c]!;
      // Relative position at the chord's start and end.
      const a0x = x0 - pv[3 * j]!;
      const a0y = y0 - pv[3 * j + 1]!;
      const a0z = z0 - pv[3 * j + 2]!;
      const a1x = x1 - px[j]!;
      const a1y = y1 - py[j]!;
      const a1z = z1 - pz[j]!;
      const R = rc[j]!;
      const R2 = R * R;
      const c0 = a0x * a0x + a0y * a0y + a0z * a0z - R2;
      const c1 = a1x * a1x + a1y * a1y + a1z * a1z - R2;
      const dx = a1x - a0x;
      const dy = a1y - a0y;
      const dz = a1z - a0z;
      const b = a0x * dx + a0y * dy + a0z * dz;
      let u: number;
      if (c0 <= 0) {
        if (b >= 0) continue; // inside and leaving (spawned inside); never re-captured
        u = 0;
      } else {
        if (c1 > 0) {
          if (b >= 0) continue; // moving apart over the whole chord
          const a = dx * dx + dy * dy + dz * dz;
          if (-b >= a) continue; // still approaching at the end, and outside there
          const disc = b * b - a * c0;
          if (disc < 0) continue;
          u = c0 / (-b + Math.sqrt(disc));
          if (u > 1) continue;
        } else {
          const a = dx * dx + dy * dy + dz * dz;
          const disc = b * b - a * c0;
          u = disc > 0 ? c0 / (-b + Math.sqrt(disc)) : 1;
        }
      }
      if (u < best) {
        best = u;
        bj = j;
        bax = a0x + u * dx;
        bay = a0y + u * dy;
        baz = a0z + u * dz;
        bdx = dx;
        bdy = dy;
        bdz = dz;
      }
    }
    if (bj < 0) return false;
    const k = this.nAcc++;
    this.accP[k] = i;
    this.accB[k] = bj;
    const ax = this.accX;
    ax[6 * k] = bax;
    ax[6 * k + 1] = bay;
    ax[6 * k + 2] = baz;
    // Relative velocity along the chord.
    ax[6 * k + 3] = bdx / hk;
    ax[6 * k + 4] = bdy / hk;
    ax[6 * k + 5] = bdz / hk;
    return true;
  }

  /**
   * Accrete the particles found in the pass into their bodies' end-of-step states. The particle
   * is carried to the body's end position with its contact offset and relative velocity; mass,
   * momentum and angular momentum move from the debris ledger to the body, and the energy
   * difference becomes heat, or E_acc for a black hole (PHYSICS §7, §10.8).
   */
  private applyAccretions(host: DebrisHost): void {
    const s = host.bodies;
    const d = host.debris;
    const g = host.g;
    const soft = host.soft;
    const L = host.ledger;
    for (let k = 0; k < this.nAcc; k++) {
      const i = this.accP[k]!;
      const j = this.accB[k]!;
      const a = this.accX;
      const m = d.m[i]!;
      const x = s.x[j]! + a[6 * k]!;
      const y = s.y[j]! + a[6 * k + 1]!;
      const z = s.z[j]! + a[6 * k + 2]!;
      const vx = s.vx[j]! + a[6 * k + 3]!;
      const vy = s.vy[j]! + a[6 * k + 4]!;
      const vz = s.vz[j]! + a[6 * k + 5]!;
      accreteInto(s, j, m, x, y, z, vx, vy, vz, g, soft, host.scale, L);
      this.accreted++;
    }
    // Remove accreted particles, highest index first so swap-removal does not disturb the rest.
    for (let i = d.n - 1; i >= 0; i--) {
      if (d.flags[i]! & DebrisFlag.Gone) d.remove(i);
    }
    this.nAcc = 0;
  }
}

/**
 * Merge a test particle of mass m at (x, v) into massive body j. Exact in mass, momentum and
 * angular momentum against the debris ledger; Q = E_particle − ΔE_mechanical goes to heat, or to
 * E_acc and the accretion reservoir for a black hole.
 */
export function accreteInto(
  s: BodyStore,
  j: number,
  m: number,
  x: number,
  y: number,
  z: number,
  vx: number,
  vy: number,
  vz: number,
  g: number,
  soft: number,
  scale: ScaleConfig,
  L: Ledger,
): number {
  const M = s.m[j]!;
  const Mt = M + m;
  const xj = s.x[j]!;
  const yj = s.y[j]!;
  const zj = s.z[j]!;
  const vxj = s.vx[j]!;
  const vyj = s.vy[j]!;
  const vzj = s.vz[j]!;
  // Particle energy in the massive field, as the ledger booked it at birth.
  let peD = 0;
  for (let k = 0; k < s.n; k++) {
    const dx = s.x[k]! - x;
    const dy = s.y[k]! - y;
    const dz = s.z[k]! - z;
    const e = soft * s.rTrue[k]!;
    peD += s.m[k]! / Math.sqrt(dx * dx + dy * dy + dz * dz + e * e);
  }
  const eD = 0.5 * m * (vx * vx + vy * vy + vz * vz) - g * m * peD;
  L.eDebris -= eD;
  L.mD -= m;
  L.pxD -= m * vx;
  L.pyD -= m * vy;
  L.pzD -= m * vz;
  L.lxD -= m * (y * vz - z * vy);
  L.lyD -= m * (z * vx - x * vz);
  L.lzD -= m * (x * vy - y * vx);
  // Mechanical energy of body j before: kinetic, potential with the others, spin, self.
  const rT0 = s.rTrue[j]!;
  const ePre = bodyEnergy(s, j, g, soft);
  const mu = (M * m) / Mt;
  const dx = x - xj;
  const dy = y - yj;
  const dz = z - zj;
  const dvx = vx - vxj;
  const dvy = vy - vyj;
  const dvz = vz - vzj;
  const wa = M / Mt;
  const wb = m / Mt;
  s.x[j] = wa * xj + wb * x;
  s.y[j] = wa * yj + wb * y;
  s.z[j] = wa * zj + wb * z;
  s.vx[j] = wa * vxj + wb * vx;
  s.vy[j] = wa * vyj + wb * vy;
  s.vz[j] = wa * vzj + wb * vz;
  s.sx[j] = s.sx[j]! + mu * (dy * dvz - dz * dvy);
  s.sy[j] = s.sy[j]! + mu * (dz * dvx - dx * dvz);
  s.sz[j] = s.sz[j]! + mu * (dx * dvy - dy * dvx);
  s.m[j] = Mt;
  const kind = s.kind[j]!;
  if (kind === Kind.Gas || kind === Kind.Star) {
    setRadius(s, j, rT0 * (lawRadius(kind, Mt) / lawRadius(kind, M)), scale);
  } else {
    updateRadius(s, j, scale);
  }
  const ePost = bodyEnergy(s, j, g, soft);
  const q = ePre + eD - ePost;
  if (kind === Kind.BlackHole) {
    L.eAcc += q;
    s.diskM[j] = s.diskM[j]! + m;
  } else {
    s.heat[j] = s.heat[j]! + q;
  }
  return q;
}

/** Kinetic + potential (with every other body) + spin + self energy of body j. */
function bodyEnergy(s: BodyStore, j: number, g: number, soft: number): number {
  const xj = s.x[j]!;
  const yj = s.y[j]!;
  const zj = s.z[j]!;
  const rj = s.rTrue[j]!;
  let pe = 0;
  for (let k = 0; k < s.n; k++) {
    if (k === j) continue;
    const dx = s.x[k]! - xj;
    const dy = s.y[k]! - yj;
    const dz = s.z[k]! - zj;
    const e = soft * (rj + s.rTrue[k]!);
    pe += s.m[k]! / Math.sqrt(dx * dx + dy * dy + dz * dz + e * e);
  }
  const m = s.m[j]!;
  const ke = 0.5 * m * (s.vx[j]! * s.vx[j]! + s.vy[j]! * s.vy[j]! + s.vz[j]! * s.vz[j]!);
  const I = s.kI[j]! * m * rj * rj;
  const spin =
    I > 0 ? (s.sx[j]! * s.sx[j]! + s.sy[j]! * s.sy[j]! + s.sz[j]! * s.sz[j]!) / (2 * I) : 0;
  const self = kind0(s, j) ? 0 : (-0.6 * g * m * m) / rj;
  return ke - g * m * pe + spin + self;
}

function kind0(s: BodyStore, j: number): boolean {
  return s.kind[j] === Kind.BlackHole;
}
