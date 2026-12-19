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
  rewind: svg('<path d="M8 3.75 L3.25 8 L8 12.25 Z M13.25 3.75 L8.5 8 L13.25 12.25 Z"/>'),
} as const;

/**
 * The ghost hand (DESIGN §4.5): one engraved line, index finger raised, 24 × 24 with the
 * fingertip at (9.5, 1.75): the point it presses.
 */
export const HAND_PATH =
  'M8 11.5 V3.25 a1.5 1.5 0 0 1 3 0 V9.5 V8 a1.5 1.5 0 0 1 3 0 V10 V8.9 a1.5 1.5 0 0 1 3 0' +
  ' V10.6 V10.1 a1.4 1.4 0 0 1 2.8 0 V15.5 c0 3.6 -2.3 6.75 -6.2 6.75 h-1.6 c-2.6 0 -4 -1.3' +
  ' -5.4 -3.3 L3.7 14.2 a1.45 1.45 0 0 1 2.2 -1.9 L8 14.6 Z';
export const HAND_TIP = { x: 9.5, y: 1.75 } as const;
