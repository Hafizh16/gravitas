/**
 * Design tokens (DESIGN §4.3–§4.5). The single source for colour, type, line and motion
 * values: tokens.css mirrors them for the DOM (a test keeps the two in step), and the renderer
 * reads the linear-light versions for shaders.
 */

export const color = {
  ink950: '#07070A',
  ink900: '#0D0D10',
  ink800: '#16161A',
  bone100: '#F1E9D6',
  bone300: '#D6CCB4',
  bone500: '#9C937F',
  bone700: '#5F594D',
  brass400: '#C9A44C',
  brass600: '#8E7231',
  vermilion500: '#E2432A',
  vermilion700: '#9E2C1B',
  /** Prediction fates (DESIGN §3.2): bound = bone, collision = vermilion. */
  fateEccentric: '#7E9CC0',
  fateEscape: '#6FA393',
} as const;

export type ColorToken = keyof typeof color;

/** Opacity of the hairline token: bone.100 at 18 %. */
export const HAIRLINE_ALPHA = 0.18;

export const font = {
  display: "'Libre Caslon Display', 'Libre Caslon Text', Georgia, serif",
  text: "'Libre Caslon Text', Georgia, serif",
  numeric: "'Iosevka', ui-monospace, 'SFMono-Regular', Menlo, monospace",
} as const;

/** Type sizes in CSS px (DESIGN §4.4). */
export const size = {
  display: 32,
  displaySmall: 24,
  body: 15,
  logbook: 14,
  num: 13,
  numSmall: 12,
  label: 11,
} as const;

/** Line weights in device px (DESIGN §4.5). */
export const line = {
  hairline: 1,
  orbit: 1.5,
} as const;

export const motion = {
  /** HUD number tween (DECISIONS D-24). */
  tweenMs: 160,
  /** Wordmark fade-in and dim (DESIGN §2). */
  wordmarkInMs: 1200,
  wordmarkDim: 0.4,
} as const;

/** sRGB hex → linear-light RGB triple in [0, 1], for shader uniforms. */
export function linearRgb(hex: string): [number, number, number] {
  const v = parseInt(hex.slice(1), 16);
  const c = (k: number) => {
    const s = ((v >> k) & 255) / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return [c(16), c(8), c(0)];
}

/** CSS custom property name for a colour token: bone100 → --bone-100. */
export function cssVar(token: ColorToken): string {
  return (
    '--' + token.replace(/([a-z])(\d)/, '$1-$2').replace(/([A-Z])/g, (m) => '-' + m.toLowerCase())
  );
}
