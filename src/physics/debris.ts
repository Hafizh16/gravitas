/**
 * Debris super-particles (PHYSICS §2, §12.1): struct-of-arrays storage with stable ids.
 *
 * A super-particle stands for a swarm of grains of radius s. It carries mass but is a test
 * particle: massive bodies pull on it and it pulls on nothing (PHYSICS §3.2). Removal is
 * swap-remove, as for massive bodies, so the order is a deterministic function of history.
 */

/** Float64 fields, in buffer order. Accelerations are kept so each sub-step costs one force. */
export const DEBRIS_F64 = [
  'x',
  'y',
  'z',
  'vx',
  'vy',
  'vz',
  'ax',
  'ay',
  'az',
  'm',
  'kappa',
  'tau',
] as const;
/** u32 fields: the id, and the id of the massive body it is bound to (0: none). */
const DEBRIS_U32 = 2;
/** u8 fields: the sub-cycling level k (step h/2^k), and flags. */
const DEBRIS_U8 = 2;

export const DebrisFlag = {
  /** Created inside the current step: it joins the sub-cycled pass from the next step. */
  Born: 1,
  /** Accreted during the current debris pass; removed at its end. */
  Gone: 2,
} as const;

export class DebrisStore {
  readonly capacity: number;
  n = 0;
  nextId = 1;
  readonly f64: Float64Array;
  readonly u32: Uint32Array;
  readonly u8: Uint8Array;
  readonly x: Float64Array;
  readonly y: Float64Array;
  readonly z: Float64Array;
  readonly vx: Float64Array;
  readonly vy: Float64Array;
  readonly vz: Float64Array;
  /** Acceleration at the current position and time. */
  readonly ax: Float64Array;
  readonly ay: Float64Array;
  readonly az: Float64Array;
  readonly m: Float64Array;
  /**
   * Grain cross-section per unit mass, κ = 3/(4 s ρ_s) for grains of radius s and density ρ_s
   * (AU² M☉⁻¹). The optical depth of a patch is κ Σ (PHYSICS §12.2).
   */
  readonly kappa: Float64Array;
  /** Orbital time scale min_j √(r³/(G m_j)) at the last force evaluation (PHYSICS §4.4). */
  readonly tau: Float64Array;
  readonly id: Uint32Array;
  /** Id of the massive body this particle is bound to (rings, damping, Toomre), 0 if none. */
  readonly host: Uint32Array;
  readonly level: Uint8Array;
  readonly flags: Uint8Array;

  constructor(capacity: number) {
    this.capacity = capacity;
    this.f64 = new Float64Array(capacity * DEBRIS_F64.length);
    this.u32 = new Uint32Array(capacity * DEBRIS_U32);
    this.u8 = new Uint8Array(capacity * DEBRIS_U8);
    const f = (k: number): Float64Array => this.f64.subarray(k * capacity, (k + 1) * capacity);
    this.x = f(0);
    this.y = f(1);
    this.z = f(2);
    this.vx = f(3);
    this.vy = f(4);
    this.vz = f(5);
    this.ax = f(6);
    this.ay = f(7);
    this.az = f(8);
    this.m = f(9);
    this.kappa = f(10);
    this.tau = f(11);
    this.id = this.u32.subarray(0, capacity);
    this.host = this.u32.subarray(capacity, 2 * capacity);
    this.level = this.u8.subarray(0, capacity);
    this.flags = this.u8.subarray(capacity, 2 * capacity);
  }

  /** Append a zeroed particle with a fresh id; returns its index, or −1 when full. */
  push(): number {
    if (this.n >= this.capacity) return -1;
    const i = this.n++;
    this.clearSlot(i);
    this.id[i] = this.nextId++;
    return i;
  }

  remove(i: number): void {
    const last = this.n - 1;
    if (i !== last) this.copySlot(last, i);
    this.clearSlot(last);
    this.n = last;
  }

  /** Total debris mass (for the debug panel; plain summation is fine there). */
  totalMass(): number {
    let m = 0;
    for (let i = 0; i < this.n; i++) m += this.m[i]!;
    return m;
  }

  copySlot(from: number, to: number): void {
    const c = this.capacity;
    for (let k = 0; k < DEBRIS_F64.length; k++) this.f64[k * c + to] = this.f64[k * c + from]!;
    for (let k = 0; k < DEBRIS_U32; k++) this.u32[k * c + to] = this.u32[k * c + from]!;
    for (let k = 0; k < DEBRIS_U8; k++) this.u8[k * c + to] = this.u8[k * c + from]!;
  }

  private clearSlot(i: number): void {
    const c = this.capacity;
    for (let k = 0; k < DEBRIS_F64.length; k++) this.f64[k * c + i] = 0;
    for (let k = 0; k < DEBRIS_U32; k++) this.u32[k * c + i] = 0;
    for (let k = 0; k < DEBRIS_U8; k++) this.u8[k * c + i] = 0;
  }

  /**
   * Copy the live particles into packed arrays (field after field, n entries each), growing
   * them when needed. Returns the arrays, which may be new. Snapshots use this so a scene with
   * little debris costs little memory in the rewind ring.
   */
  pack(
    f64: Float64Array,
    u32: Uint32Array,
    u8: Uint8Array,
  ): { f64: Float64Array; u32: Uint32Array; u8: Uint8Array } {
    const n = this.n;
    const c = this.capacity;
    if (f64.length < DEBRIS_F64.length * n) f64 = new Float64Array(DEBRIS_F64.length * n);
    if (u32.length < DEBRIS_U32 * n) u32 = new Uint32Array(DEBRIS_U32 * n);
    if (u8.length < DEBRIS_U8 * n) u8 = new Uint8Array(DEBRIS_U8 * n);
    for (let k = 0; k < DEBRIS_F64.length; k++) f64.set(this.f64.subarray(k * c, k * c + n), k * n);
    for (let k = 0; k < DEBRIS_U32; k++) u32.set(this.u32.subarray(k * c, k * c + n), k * n);
    for (let k = 0; k < DEBRIS_U8; k++) u8.set(this.u8.subarray(k * c, k * c + n), k * n);
    return { f64, u32, u8 };
  }

  /** Inverse of pack for n particles. */
  unpack(f64: Float64Array, u32: Uint32Array, u8: Uint8Array, n: number, nextId: number): void {
    const c = this.capacity;
    this.f64.fill(0);
    this.u32.fill(0);
    this.u8.fill(0);
    for (let k = 0; k < DEBRIS_F64.length; k++)
      this.f64.set(f64.subarray(k * n, (k + 1) * n), k * c);
    for (let k = 0; k < DEBRIS_U32; k++) this.u32.set(u32.subarray(k * n, (k + 1) * n), k * c);
    for (let k = 0; k < DEBRIS_U8; k++) this.u8.set(u8.subarray(k * n, (k + 1) * n), k * c);
    this.n = n;
    this.nextId = nextId;
  }
}

/** Bytes a packed snapshot of n particles takes. */
export function debrisBytes(n: number): number {
  return n * (8 * DEBRIS_F64.length + 4 * DEBRIS_U32 + DEBRIS_U8);
}
