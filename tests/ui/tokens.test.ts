import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { color, cssVar, font, linearRgb, size, type ColorToken } from '../../src/ui/tokens';

const css = readFileSync(new URL('../../src/ui/tokens.css', import.meta.url), 'utf8');
const prop = (name: string) => {
  const m = new RegExp(`${name}:\\s*([^;]+);`).exec(css);
  if (!m) throw new Error(`${name} missing from tokens.css`);
  return m[1]!.trim();
};

/** WCAG 2 relative luminance and contrast ratio. */
const luminance = (hex: string) => {
  const [r, g, b] = linearRgb(hex);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};

describe('design tokens', () => {
  it('tokens.css mirrors tokens.ts', () => {
    for (const k of Object.keys(color) as ColorToken[]) {
      expect(prop(cssVar(k)).toLowerCase(), k).toBe(color[k].toLowerCase());
    }
    expect(prop('--font-display')).toBe(font.display);
    expect(prop('--font-text')).toBe(font.text);
    expect(prop('--font-numeric')).toBe(font.numeric);
    expect(prop('--size-label')).toBe(`${size.label}px`);
    expect(prop('--size-num')).toBe(`${size.num}px`);
  });

  it('text colours meet WCAG AA (4.5:1) on the plate fill, as DESIGN §4.3 states', () => {
    const plate = color.ink900;
    const expected: [ColorToken, number][] = [
      ['bone100', 16.0],
      ['bone300', 12.2],
      ['bone500', 6.4],
      ['brass400', 8.2],
      ['vermilion500', 4.7],
      ['fateEccentric', 6.8],
      ['fateEscape', 6.8],
    ];
    for (const [k, ratio] of expected) {
      const c = contrast(color[k], plate);
      expect(c, k).toBeGreaterThanOrEqual(4.5);
      expect(Math.abs(c - ratio), k).toBeLessThan(0.15);
    }
    expect(contrast(color.bone700, plate)).toBeLessThan(4.5); // graduations only
  });
});
