import { describe, expect, it } from 'vitest';
import { LabelLayout, type Label, type Rect } from '../../src/ui/labels';

const measure = (t: string) => 8 * t.length;

function label(id: number, name: string, x: number, y: number, priority: number, r = 5): Label {
  return { id, name, x, y, r, priority, lx: 0, ly: 0, alpha: 0 };
}

/** Run enough frames for fades to settle. */
function settle(layout: LabelLayout, labels: Label[], obstacles: Rect[] = []): void {
  for (let k = 0; k < 60; k++) layout.layout(labels, obstacles, 1 / 30);
}

describe('label layout', () => {
  it('places a lone label up and to the right of its body, clear of the limb', () => {
    const l = label(1, 'Sol', 400, 300, 0, 20);
    settle(new LabelLayout(measure), [l]);
    expect(l.alpha).toBeGreaterThan(0.99);
    expect(l.lx).toBeGreaterThan(400 + 20);
    expect(l.ly + 14).toBeLessThan(300);
  });

  it('moves the less important of two colliding labels to another spot', () => {
    const star = label(1, 'Sun', 400, 300, 100);
    const planet = label(2, 'Mercury', 402, 302, -6);
    settle(new LabelLayout(measure), [planet, star]);
    expect(star.alpha).toBeGreaterThan(0.99);
    expect(planet.alpha).toBeGreaterThan(0.99);
    // The star keeps the preferred spot; the planet's box does not overlap it.
    expect(star.ly).toBeLessThan(300);
    const overlap =
      star.lx < planet.lx + 8 * 7 &&
      planet.lx < star.lx + 8 * 3 &&
      Math.abs(star.ly - planet.ly) < 14;
    expect(overlap).toBe(false);
  });

  it('hides a label that has no free spot and fades it rather than popping', () => {
    const block: Rect = { x0: 0, y0: 0, x1: 1000, y1: 1000 };
    const l = label(1, 'Neptune', 500, 500, 0);
    const layout = new LabelLayout(measure);
    settle(layout, [l]);
    expect(l.alpha).toBeGreaterThan(0.99);
    layout.layout([l], [block], 1 / 60);
    expect(l.alpha).toBeGreaterThan(0.5);
    expect(l.alpha).toBeLessThan(1);
    settle(layout, [l], [block]);
    expect(l.alpha).toBeLessThan(0.01);
  });

  it('does not cover another body with a label', () => {
    // A big body sits where the small body's preferred label would go.
    const small = label(1, 'Io', 300, 300, 0, 3);
    const big = label(2, 'Jupiter', 340, 280, 10, 20);
    settle(new LabelLayout(measure), [small, big]);
    if (small.alpha > 0.5) {
      const x = Math.min(Math.max(big.x, small.lx), small.lx + 16);
      const y = Math.min(Math.max(big.y, small.ly), small.ly + 14);
      expect(Math.hypot(x - big.x, y - big.y)).toBeGreaterThanOrEqual(big.r);
    }
  });
});
