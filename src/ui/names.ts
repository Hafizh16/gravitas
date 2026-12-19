/**
 * Names for thrown bodies (DESIGN §5: the logbook's voice). Words from the instrument maker's
 * shop and the sky, given in throw order: a body's id fixes its name, so a replayed or rewound
 * throw keeps the name it had.
 */
export const THROWN_NAMES = [
  'Aster',
  'Gnomon',
  'Vernier',
  'Alidade',
  'Nadir',
  'Lumen',
  'Sextant',
  'Halcyon',
  'Quill',
  'Zenith',
  'Armilla',
  'Cinder',
  'Meridian',
  'Sable',
  'Tessera',
  'Brume',
  'Kestrel',
  'Ember',
  'Orrery',
  'Quadrant',
] as const;

/**
 * Name of body `id` in a scene whose initial bodies have `names` (ids 1…n). Bodies the player
 * threw (`thrown`) are named in order from THROWN_NAMES, with a numeral once the list wraps;
 * anything else unnamed stays unnamed.
 */
export function bodyName(names: readonly string[], id: number, thrown: boolean): string {
  if (id >= 1 && id <= names.length) return names[id - 1]!;
  const k = id - names.length - 1;
  if (k < 0 || !thrown) return '';
  const base = THROWN_NAMES[k % THROWN_NAMES.length]!;
  const round = Math.floor(k / THROWN_NAMES.length);
  return round === 0 ? base : `${base} ${roman(round + 1)}`;
}

function roman(n: number): string {
  const table: [number, string][] = [
    [10, 'X'],
    [9, 'IX'],
    [5, 'V'],
    [4, 'IV'],
    [1, 'I'],
  ];
  let out = '';
  let r = n;
  for (const [v, s] of table) {
    while (r >= v) {
      out += s;
      r -= v;
    }
  }
  return out;
}
