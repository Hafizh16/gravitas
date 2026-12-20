/**
 * Conserved quantities and the energy ledger (PHYSICS §7). Not on the hot path: allocation and
 * compensated summation are fine here.
 */
import { selfEnergy, spinEnergy } from './bodies';
import type { BodyStore } from './state';

/** Neumaier's improved Kahan–Babuška summation. */
export class Sum {
  private s = 0;
  private c = 0;
  add(v: number): void {
    const t = this.s + v;
    if (Math.abs(this.s) >= Math.abs(v)) this.c += this.s - t + v;
    else this.c += v - t + this.s;
    this.s = t;
  }
  get value(): number {
    return this.s + this.c;
  }
}

export interface Ledger {
  /** Cumulative energy radiated by cooling. */
  eRad: number;
  /** Energy of matter absorbed by black holes. */
  eAcc: number;
  /** Net energy carried into or out of the debris population. */
  eDebris: number;
  /** Net energy added by player edits (throws, deletions); excluded from drift. */
  eInput: number;
  /**
   * Net momentum and angular momentum (about the origin) carried into the debris population.
   * Debris feel gravity but exert none, so the massive subsystem's P and L are conserved by
   * themselves; adding these closes the books across the events that create or absorb debris.
   */
  /** Mass carried into the debris population. */
  mD: number;
  pxD: number;
  pyD: number;
  pzD: number;
  lxD: number;
  lyD: number;
  lzD: number;
  /**
   * Readable scale's lever arm (PHYSICS §9, DECISIONS D-55): contact at the drawn radii happens
   * up to 10³ times farther apart than true contact, so an impact there carries up to 10³ times
   * the orbital angular momentum the same impact has at true contact. Outcomes are closed at
   * virtual true contact and the difference is booked here. Zero in True scale.
   */
  lxR: number;
  lyR: number;
  lzR: number;
}

export function emptyLedger(): Ledger {
  return {
    eRad: 0,
    eAcc: 0,
    eDebris: 0,
    eInput: 0,
    mD: 0,
    pxD: 0,
    pyD: 0,
    pzD: 0,
    lxD: 0,
    lyD: 0,
    lzD: 0,
    lxR: 0,
    lyR: 0,
    lzR: 0,
  };
}

export interface Conserved {
  eKin: number;
  ePot: number;
  eOrb: number;
  eSpin: number;
  eSelf: number;
  eHeat: number;
  /** E_orb + E_spin + E_self + E_heat + E_rad + E_acc + E_debris. */
  eTotal: number;
  px: number;
  py: number;
  pz: number;
  /**
   * Total angular momentum about the origin, orbital plus spin. P, L and mass include what the
   * ledger says was carried into the debris, so they close across fragmentation and accretion.
   */
  lx: number;
  ly: number;
  lz: number;
  mass: number;
}

/** Softened pairwise potential energy, matching computeForces exactly. */
export function potentialEnergy(s: BodyStore, g: number, soft: number): number {
  const sum = new Sum();
  const n = s.n;
  for (let i = 0; i < n; i++) {
    const row = new Sum();
    for (let j = i + 1; j < n; j++) {
      const dx = s.x[j]! - s.x[i]!;
      const dy = s.y[j]! - s.y[i]!;
      const dz = s.z[j]! - s.z[i]!;
      const e = soft * (s.rTrue[i]! + s.rTrue[j]!);
      row.add(s.m[j]! / Math.sqrt(dx * dx + dy * dy + dz * dz + e * e));
    }
    sum.add(-g * s.m[i]! * row.value);
  }
  return sum.value;
}

export function measure(s: BodyStore, g: number, soft: number, ledger: Ledger): Conserved {
  const n = s.n;
  const kin = new Sum();
  const spin = new Sum();
  const self = new Sum();
  const heat = new Sum();
  const px = new Sum();
  const py = new Sum();
  const pz = new Sum();
  const lx = new Sum();
  const ly = new Sum();
  const lz = new Sum();
  const mass = new Sum();
  for (let i = 0; i < n; i++) {
    const m = s.m[i]!;
    const x = s.x[i]!;
    const y = s.y[i]!;
    const z = s.z[i]!;
    const vx = s.vx[i]!;
    const vy = s.vy[i]!;
    const vz = s.vz[i]!;
    kin.add(0.5 * m * (vx * vx + vy * vy + vz * vz));
    spin.add(spinEnergy(s, i));
    self.add(selfEnergy(s, i, g));
    heat.add(s.heat[i]!);
    px.add(m * vx);
    py.add(m * vy);
    pz.add(m * vz);
    lx.add(m * (y * vz - z * vy));
    ly.add(m * (z * vx - x * vz));
    lz.add(m * (x * vy - y * vx));
    lx.add(s.sx[i]!);
    ly.add(s.sy[i]!);
    lz.add(s.sz[i]!);
    mass.add(m);
  }
  px.add(ledger.pxD);
  py.add(ledger.pyD);
  pz.add(ledger.pzD);
  lx.add(ledger.lxD);
  ly.add(ledger.lyD);
  lz.add(ledger.lzD);
  lx.add(ledger.lxR);
  ly.add(ledger.lyR);
  lz.add(ledger.lzR);
  mass.add(ledger.mD);
  const ePot = potentialEnergy(s, g, soft);
  const eKin = kin.value;
  const total = new Sum();
  total.add(eKin);
  total.add(ePot);
  total.add(spin.value);
  total.add(self.value);
  total.add(heat.value);
  total.add(ledger.eRad);
  total.add(ledger.eAcc);
  total.add(ledger.eDebris);
  return {
    eKin,
    ePot,
    eOrb: eKin + ePot,
    eSpin: spin.value,
    eSelf: self.value,
    eHeat: heat.value,
    eTotal: total.value,
    px: px.value,
    py: py.value,
    pz: pz.value,
    lx: lx.value,
    ly: ly.value,
    lz: lz.value,
    mass: mass.value,
  };
}
