import { describe, expect, it } from 'vitest';
import { hash32, Rng } from '../../src/physics/rng';

describe('Rng (xoshiro128**)', () => {
  it('matches the reference generator from state (1, 2, 3, 4)', () => {
    const r = new Rng(0);
    r.s.set([1, 2, 3, 4]);
    // Reference values from the published xoshiro128** C implementation.
    expect([r.nextU32(), r.nextU32(), r.nextU32()]).toEqual([11520, 0, 5927040]);
  });
  it('is reproducible and well spread', () => {
    const a = new Rng(42);
    const b = new Rng(42);
    let sum = 0;
    for (let k = 0; k < 100_000; k++) {
      const x = a.next();
      expect(x).toBe(b.next());
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
      sum += x;
    }
    expect(Math.abs(sum / 100_000 - 0.5)).toBeLessThan(0.005);
  });
  it('event sub-streams are independent of each other', () => {
    expect(Rng.forEvent(1, 1).nextU32()).not.toBe(Rng.forEvent(1, 2).nextU32());
    expect(hash32(1, 2)).not.toBe(hash32(2, 1));
  });
});
