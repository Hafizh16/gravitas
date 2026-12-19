/**
 * The main-thread clock (PHYSICS §5): requestAnimationFrame drives a fixed real-time tick of
 * 1/120 s through an accumulator. Each tick raises the simulation-time target by
 * tick × warp. At most 4 ticks run per frame and a frame counts for at most 100 ms, so a stall
 * never makes the simulation sprint to catch up; the dropped real time shows as lower effective
 * warp instead.
 */
import { YEAR_S } from '../ui/format';

export const TICK_S = 1 / 120;
export const MAX_TICKS = 4;
export const MAX_FRAME_S = 0.1;

export class FixedTickClock {
  /** Real time not yet turned into ticks (s). */
  acc = 0;
  /** Simulation-time target (yr). */
  tTarget = 0;
  /** Simulation seconds per real second; 0 holds time. */
  warp = 1;
  paused = false;
  /** Time held for aiming or scrubbing (DECISIONS D-05); separate from the player's pause. */
  held = false;
  /** Real time discarded by the frame clamp and the tick cap (s), for the debug panel. */
  droppedS = 0;

  /** Feed one real frame interval (s); returns the number of ticks it produced. */
  frame(dtReal: number): number {
    let dt = dtReal > 0 ? dtReal : 0;
    if (dt > MAX_FRAME_S) {
      this.droppedS += dt - MAX_FRAME_S;
      dt = MAX_FRAME_S;
    }
    this.acc += dt;
    let ticks = 0;
    while (this.acc >= TICK_S && ticks < MAX_TICKS) {
      this.acc -= TICK_S;
      ticks++;
      this.tTarget += this.tickYears();
    }
    if (this.acc >= TICK_S) {
      const excess = this.acc - (this.acc % TICK_S);
      this.droppedS += excess;
      this.acc -= excess;
    }
    return ticks;
  }

  /** Simulation time one tick covers at the current warp (yr). */
  tickYears(): number {
    return this.paused || this.held ? 0 : (TICK_S * this.warp) / YEAR_S;
  }

  /**
   * The time to render: one tick behind the target, advanced by the accumulator fraction, so
   * motion is continuous at any display refresh rate and never runs past simulated time.
   */
  renderTime(tLatest: number): number {
    const alpha = this.acc / TICK_S;
    const t = this.tTarget - (1 - alpha) * this.tickYears();
    return t < tLatest ? t : tLatest;
  }

  /** Jump the clock (scene load, rewind). */
  reset(t: number): void {
    this.tTarget = t;
    this.acc = 0;
  }
}

/** Measures the achieved warp over a sliding window of real time. */
export class WarpMeter {
  private readonly real: number[] = [];
  private readonly sim: number[] = [];
  constructor(private readonly windowS = 1) {}

  sample(realS: number, simYr: number): void {
    this.real.push(realS);
    this.sim.push(simYr);
    while (this.real.length > 2 && realS - this.real[0]! > this.windowS) {
      this.real.shift();
      this.sim.shift();
    }
  }

  /** Simulation seconds per real second over the window; NaN until two samples exist. */
  effective(): number {
    const n = this.real.length;
    if (n < 2) return NaN;
    const dr = this.real[n - 1]! - this.real[0]!;
    return dr > 0 ? ((this.sim[n - 1]! - this.sim[0]!) * YEAR_S) / dr : NaN;
  }

  clear(): void {
    this.real.length = 0;
    this.sim.length = 0;
  }
}
