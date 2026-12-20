/**
 * Struct-of-arrays body storage (PHYSICS §2).
 *
 * All Float64 fields live in one ArrayBuffer and all small integer fields in another, so a
 * snapshot is two `set` calls and a transfer to or from the worker is two buffers. Removal is
 * swap-remove: the last body moves into the hole. That keeps arrays dense, the order of bodies a
 * deterministic function of history, and `id`s stable for the UI.
 */

/** Float64 fields, in buffer order. */
export const F64_FIELDS = [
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
  'rTrue',
  'rColl',
  'rho',
  'fFe',
  'fRock',
  'fIce',
  'fGas',
  'sx',
  'sy',
  'sz',
  'heat',
  'damage',
  'kI',
  'phi',
  'diskM',
  'tVisc',
  'lAcc',
] as const;
export type F64Field = (typeof F64_FIELDS)[number];

/** Body flags (bit set). */
export const Flag = {
  /** Thrown by the player (used by challenges and the logbook). */
  Player: 1,
  /** Created by an event (merge remnant). */
  Remnant: 2,
  /** A fragment of a collision, tidal breakup or shedding. */
  Fragment: 4,
  /** Surface above 1400 K: fluid cohesion until it cools (PHYSICS §8.1, §14.6). */
  Molten: 8,
} as const;

/** u32 fields per body: the id, and the id of the body raising its largest tide (0: none). */
const U32_FIELDS = 2;

export class BodyStore {
  readonly capacity: number;
  /** Number of live bodies; indices [0, n) are valid. */
  n = 0;
  /** Next id to hand out. Ids are never reused within a scene. */
  nextId = 1;

  readonly f64: Float64Array;
  readonly u32: Uint32Array;
  readonly u8: Uint8Array;

  readonly id: Uint32Array;
  /** Id of the body whose tide on this one is largest (PHYSICS §11.2), 0 for none. */
  readonly tideHost: Uint32Array;
  readonly kind: Uint8Array;
  readonly cohesion: Uint8Array;
  readonly flags: Uint8Array;

  readonly x: Float64Array;
  readonly y: Float64Array;
  readonly z: Float64Array;
  readonly vx: Float64Array;
  readonly vy: Float64Array;
  readonly vz: Float64Array;
  /** Acceleration at the current positions (the next opening kick reuses it). */
  readonly ax: Float64Array;
  readonly ay: Float64Array;
  readonly az: Float64Array;
  readonly m: Float64Array;
  /** Physical radius (AU). */
  readonly rTrue: Float64Array;
  /** Collision radius: rTrue × scale factor, or the absorption radius for black holes. */
  readonly rColl: Float64Array;
  /** Mean density (M☉ AU⁻³). */
  readonly rho: Float64Array;
  /** Composition mass fractions. */
  readonly fFe: Float64Array;
  readonly fRock: Float64Array;
  readonly fIce: Float64Array;
  readonly fGas: Float64Array;
  /** Spin angular momentum (M☉ AU² yr⁻¹). */
  readonly sx: Float64Array;
  readonly sy: Float64Array;
  readonly sz: Float64Array;
  /** Stored heat (internal energy units). */
  readonly heat: Float64Array;
  /** Accumulated tidal damage, 0…1. */
  readonly damage: Float64Array;
  /** Moment-of-inertia factor, I = kI m R². */
  readonly kI: Float64Array;
  /** Largest tidal parameter Φ = (d_R/d)³ on this body (PHYSICS §11.2); drives the stretch. */
  readonly phi: Float64Array;
  /** Black holes: mass in the accretion-disk reservoir (PHYSICS §15.2). */
  readonly diskM: Float64Array;
  /** Black holes: viscous time t_v of the reservoir (yr). */
  readonly tVisc: Float64Array;
  /** Black holes: accretion luminosity, Eddington-capped (L☉). */
  readonly lAcc: Float64Array;

  constructor(capacity: number) {
    this.capacity = capacity;
    this.f64 = new Float64Array(capacity * F64_FIELDS.length);
    this.u32 = new Uint32Array(capacity * U32_FIELDS);
    this.u8 = new Uint8Array(capacity * 3);
    this.id = this.u32.subarray(0, capacity);
    this.tideHost = this.u32.subarray(capacity, 2 * capacity);
    this.kind = this.u8.subarray(0, capacity);
    this.cohesion = this.u8.subarray(capacity, 2 * capacity);
    this.flags = this.u8.subarray(2 * capacity, 3 * capacity);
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
    this.rTrue = f(10);
    this.rColl = f(11);
    this.rho = f(12);
    this.fFe = f(13);
    this.fRock = f(14);
    this.fIce = f(15);
    this.fGas = f(16);
    this.sx = f(17);
    this.sy = f(18);
    this.sz = f(19);
    this.heat = f(20);
    this.damage = f(21);
    this.kI = f(22);
    this.phi = f(23);
    this.diskM = f(24);
    this.tVisc = f(25);
    this.lAcc = f(26);
  }

  /** Field view by name (for generic code: snapshots, tests, encoders). */
  field(name: F64Field): Float64Array {
    const k = F64_FIELDS.indexOf(name);
    return this.f64.subarray(k * this.capacity, (k + 1) * this.capacity);
  }

  /** Append a zeroed body with a fresh id; returns its index. */
  push(): number {
    if (this.n >= this.capacity) throw new Error(`body capacity ${this.capacity} reached`);
    const i = this.n++;
    this.clearSlot(i);
    this.id[i] = this.nextId++;
    return i;
  }

  /** Remove body i by moving the last body into its slot. */
  remove(i: number): void {
    const last = this.n - 1;
    if (i !== last) this.copySlot(last, i);
    this.clearSlot(last);
    this.n = last;
  }

  /** Index of the body with this id, or −1. Linear scan: N ≤ 300 and it is not on a hot path. */
  indexOf(id: number): number {
    const ids = this.id;
    for (let i = 0; i < this.n; i++) if (ids[i] === id) return i;
    return -1;
  }

  /** Copy every field of slot `from` into slot `to`. */
  copySlot(from: number, to: number): void {
    const c = this.capacity;
    const f = this.f64;
    for (let k = 0; k < F64_FIELDS.length; k++) f[k * c + to] = f[k * c + from]!;
    for (let k = 0; k < U32_FIELDS; k++) this.u32[k * c + to] = this.u32[k * c + from]!;
    for (let k = 0; k < 3; k++) this.u8[k * c + to] = this.u8[k * c + from]!;
  }

  private clearSlot(i: number): void {
    const c = this.capacity;
    for (let k = 0; k < F64_FIELDS.length; k++) this.f64[k * c + i] = 0;
    for (let k = 0; k < U32_FIELDS; k++) this.u32[k * c + i] = 0;
    for (let k = 0; k < 3; k++) this.u8[k * c + i] = 0;
  }

  /** Bitwise copy of another store with the same capacity. */
  copyFrom(other: BodyStore): void {
    if (other.capacity !== this.capacity) throw new Error('capacity mismatch');
    this.f64.set(other.f64);
    this.u32.set(other.u32);
    this.u8.set(other.u8);
    this.n = other.n;
    this.nextId = other.nextId;
  }

  clone(): BodyStore {
    const s = new BodyStore(this.capacity);
    s.copyFrom(this);
    return s;
  }
}
