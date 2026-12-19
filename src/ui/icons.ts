/**
 * Engraved icon set (DESIGN §4.5): 16 × 16, a single 1.5 px stroke in currentColor, no fills
 * except where the glyph is solid by meaning. No icon fonts, no emoji.
 */
const svg = (body: string) =>
  `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="none" ` +
  `stroke="currentColor" stroke-width="1.5" stroke-linecap="butt" stroke-linejoin="miter">${body}</svg>`;

export const icon = {
  play: svg('<path d="M5 3.25 L12.75 8 L5 12.75 Z"/>'),
  pause: svg('<path d="M5.5 3.5 V12.5 M10.5 3.5 V12.5"/>'),
  slower: svg('<path d="M8 4 L4 8 L8 12 M12.5 4 L8.5 8 L12.5 12"/>'),
  faster: svg('<path d="M3.5 4 L7.5 8 L3.5 12 M8 4 L12 8 L8 12"/>'),
  index: svg('<path d="M2.5 4.25 H13.5 M2.5 8 H13.5 M2.5 11.75 H9.5"/>'),
  close: svg('<path d="M4 4 L12 12 M12 4 L4 12"/>'),
} as const;
