/**
 * Critically damped spring (ζ = 1), integrated exactly: for x → target with angular frequency
 * ω, the step is frame-rate independent and never overshoots (DESIGN §3.4).
 */
export class Spring {
  value: number;
  target: number;
  velocity = 0;
  constructor(
    initial: number,
    public omega: number,
  ) {
    this.value = initial;
    this.target = initial;
  }

  step(dt: number): number {
    const w = this.omega;
    const y = this.value - this.target;
    const c = this.velocity + w * y;
    const e = Math.exp(-w * dt);
    this.value = this.target + (y + c * dt) * e;
    this.velocity = (this.velocity - w * c * dt) * e;
    return this.value;
  }

  snap(v: number): void {
    this.value = v;
    this.target = v;
    this.velocity = 0;
  }

  get settled(): boolean {
    return Math.abs(this.value - this.target) < 1e-9 && Math.abs(this.velocity) < 1e-9;
  }
}

/** Cubic in-out easing on [0, 1]. */
export function easeInOutCubic(u: number): number {
  const x = u < 0 ? 0 : u > 1 ? 1 : u;
  return x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2;
}
