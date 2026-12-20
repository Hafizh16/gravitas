/**
 * Rewind keyframes (PHYSICS §6, DECISIONS D-17): a ring of full simulation snapshots in time
 * order. Restoring the newest snapshot at or before a time and stepping forward reproduces the
 * recorded trajectory bitwise, because the simulation is a pure function of its state and input
 * log.
 *
 * Snapshots are allocated on first use and recycled once the ring is full, so a long session
 * costs no allocation per keyframe. The oldest snapshot is evicted first: when the ring holds
 * `capacity` snapshots, or when the next one would take the held bytes over `budgetBytes`.
 * Debris make snapshots variable in size (from tens of kB to about a MB), so the byte budget is
 * what bounds memory; an evicted snapshot's debris arrays are released (DECISIONS D-51).
 */
import { releaseDebris, snapshotBytes, type SimSnapshot, type Simulation } from './sim';

export class SnapshotRing {
  /** Ring storage; slots [0, size) hold snapshots, oldest at `head`. */
  private readonly slots: SimSnapshot[] = [];
  private head = 0;
  private size = 0;
  /** Wall-clock time of the newest snapshot (ms), for spacing. */
  private lastMs = Number.NEGATIVE_INFINITY;
  /** Bytes held by the live snapshots. */
  private held = 0;

  /**
   * @param capacity most snapshots kept
   * @param spacingMs least wall-clock time between kept snapshots (0 keeps every one)
   * @param budgetBytes most bytes the live snapshots may hold (the newest is always kept)
   */
  constructor(
    readonly capacity: number,
    readonly spacingMs = 0,
    readonly budgetBytes = Number.POSITIVE_INFINITY,
  ) {
    if (!(capacity >= 1)) throw new Error('ring capacity must be at least 1');
  }

  /** Bytes held by the live snapshots. */
  get bytes(): number {
    return this.held;
  }

  /** Snapshots that fit in a byte budget, for a simulation of this body capacity. */
  static capacityFor(budgetBytes: number, sim: Simulation): number {
    const s = sim.bodies;
    const bytes = s.f64.byteLength + s.u32.byteLength + s.u8.byteLength + 256;
    return Math.max(1, Math.floor(budgetBytes / bytes));
  }

  get length(): number {
    return this.size;
  }

  /** Time of the oldest snapshot, or NaN when empty. */
  get earliest(): number {
    return this.size > 0 ? this.at(0).t : NaN;
  }

  /** Time of the newest snapshot, or NaN when empty. */
  get latest(): number {
    return this.size > 0 ? this.at(this.size - 1).t : NaN;
  }

  /** The k-th snapshot, oldest first. */
  at(k: number): SimSnapshot {
    return this.slots[(this.head + k) % this.capacity]!;
  }

  /**
   * Record the simulation's state, unless the newest snapshot is younger than spacingMs (wall
   * clock) or not older in simulation time. Returns true if a snapshot was taken.
   */
  push(sim: Simulation, nowMs: number): boolean {
    if (this.size > 0) {
      if (nowMs - this.lastMs < this.spacingMs) return false;
      if (!(sim.t > this.latest)) return false;
    }
    const need = sim.snapshotBytesNow();
    while (this.size > 0 && (this.size >= this.capacity || this.held + need > this.budgetBytes)) {
      // The slot about to be reused keeps its arrays; any other evicted slot releases them.
      const reuse = this.size >= this.capacity;
      this.evictOldest(!reuse);
    }
    const k = (this.head + this.size) % this.capacity;
    let slot: SimSnapshot;
    if (this.slots.length <= k) {
      slot = sim.snapshot();
      this.slots.push(slot);
    } else {
      slot = this.slots[k]!;
      sim.snapshotInto(slot);
    }
    this.size++;
    this.held += snapshotBytes(slot);
    this.lastMs = nowMs;
    return true;
  }

  private evictOldest(release: boolean): void {
    const slot = this.slots[this.head]!;
    this.held -= snapshotBytes(slot);
    if (release) releaseDebris(slot);
    this.head = (this.head + 1) % this.capacity;
    this.size--;
  }

  /** The newest snapshot with t ≤ time, or null if every snapshot is later. */
  atOrBefore(time: number): SimSnapshot | null {
    let lo = 0;
    let hi = this.size - 1;
    let best = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (this.at(mid).t <= time) {
        best = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return best >= 0 ? this.at(best) : null;
  }

  /** Drop snapshots with t ≥ time: they belong to a future that an input has replaced. */
  dropFrom(time: number): void {
    while (this.size > 0 && this.at(this.size - 1).t >= time) {
      const slot = this.at(this.size - 1);
      this.held -= snapshotBytes(slot);
      releaseDebris(slot);
      this.size--;
    }
    this.lastMs = Number.NEGATIVE_INFINITY;
  }

  clear(): void {
    for (const slot of this.slots) releaseDebris(slot);
    this.size = 0;
    this.head = 0;
    this.held = 0;
    this.lastMs = Number.NEGATIVE_INFINITY;
  }
}
