/**
 * Body kinds, defaults and radius rules (PHYSICS §8, §9, §15.1).
 */
import { dcbrt, dexp, dlog, dpow } from './dmath';
import type { BodyStore } from './state';
import { AU_M, C_AU_YR, G, GCC_TO_INTERNAL, M_JUPITER, R_JUPITER_AU, R_SUN_AU } from './units';

export const Kind = {
  Rocky: 0,
  Ocean: 1,
  Ice: 2,
  Gas: 3,
  Comet: 4,
  Star: 5,
  BlackHole: 6,
} as const;
export type Kind = (typeof Kind)[keyof typeof Kind];

export const Cohesion = {
  Monolith: 0,
  Rubble: 1,
  Fluid: 2,
  None: 3,
} as const;
export type Cohesion = (typeof Cohesion)[keyof typeof Cohesion];

export interface KindInfo {
  readonly name: string;
  readonly cohesion: Cohesion;
  /** Default mean density, g cm⁻³ (0 where the radius comes from a mass law). */
  readonly rhoGcc: number;
  readonly kI: number;
  /** Fe, rock, ice, gas mass fractions. */
  readonly comp: readonly [number, number, number, number];
}

/** PHYSICS §8.1. */
export const KIND_INFO: readonly KindInfo[] = [
  {
    name: 'rocky world',
    cohesion: Cohesion.Monolith,
    rhoGcc: 5.51,
    kI: 0.33,
    comp: [0.32, 0.68, 0, 0],
  },
  {
    name: 'ocean world',
    cohesion: Cohesion.Monolith,
    rhoGcc: 3.0,
    kI: 0.33,
    comp: [0.15, 0.55, 0.3, 0],
  },
  {
    name: 'ice world',
    cohesion: Cohesion.Monolith,
    rhoGcc: 1.6,
    kI: 0.35,
    comp: [0.05, 0.45, 0.5, 0],
  },
  {
    name: 'gas giant',
    cohesion: Cohesion.Fluid,
    rhoGcc: 1.33,
    kI: 0.25,
    comp: [0.01, 0.04, 0.05, 0.9],
  },
  { name: 'comet', cohesion: Cohesion.Rubble, rhoGcc: 0.5, kI: 0.4, comp: [0, 0.6, 0.4, 0] },
  { name: 'star', cohesion: Cohesion.Fluid, rhoGcc: 0, kI: 0.07, comp: [0, 0, 0, 1] },
  { name: 'black hole', cohesion: Cohesion.None, rhoGcc: 0, kI: 0, comp: [0, 0, 0, 0] },
];

export function kindInfo(k: number): KindInfo {
  const info = KIND_INFO[k];
  if (!info) throw new Error(`unknown kind ${k}`);
  return info;
}

/** Gas-rich threshold for the giant-planet radius law (PHYSICS §8.2). */
export const GAS_RICH = 0.2;
/** Chen & Kipping (2017) Jovian → stellar transition: ignition mass. */
export const IGNITION_MASS = 0.08;

// ---------------------------------------------------------------- gas-giant radius law

/** Neptune: GM☉/GM_N = 19 412.26 (DE440); mean radius 24 622 km (Archinal et al. 2018). */
const M_NEPTUNE = 1 / 19_412.26;
const R_NEPTUNE_AU = 24_622e3 / AU_M;
/** Chen & Kipping (2017) Table 1 slopes. */
const S_NEPTUNIAN = 0.589;
const S_JOVIAN = -0.044;
/** Neptune's bulk density, used as a floor for small gas-rich bodies. */
const RHO_NEPTUNE = M_NEPTUNE / ((4 / 3) * Math.PI * R_NEPTUNE_AU * R_NEPTUNE_AU * R_NEPTUNE_AU);

/**
 * Mass at which the Neptune-anchored and Jupiter-anchored branches meet (≈ 0.34 M_J; Chen &
 * Kipping's fitted transition is 0.41 M_J). Anchoring both branches to real planets keeps the
 * law continuous (DECISIONS D-30).
 */
export const M_NEPTUNIAN_JOVIAN = dexp(
  (dlog(R_JUPITER_AU / R_NEPTUNE_AU) + S_NEPTUNIAN * dlog(M_NEPTUNE) - S_JOVIAN * dlog(M_JUPITER)) /
    (S_NEPTUNIAN - S_JOVIAN),
);

export function gasGiantRadius(m: number): number {
  if (m >= M_NEPTUNIAN_JOVIAN) return R_JUPITER_AU * dpow(m / M_JUPITER, S_JOVIAN);
  const law = R_NEPTUNE_AU * dpow(m / M_NEPTUNE, S_NEPTUNIAN);
  const floor = dcbrt((3 * m) / (4 * Math.PI * RHO_NEPTUNE));
  return law > floor ? law : floor;
}

// ---------------------------------------------------------------- other radius laws

/** Main sequence (PHYSICS §14.1): R = R☉ (M/M☉)^0.8. */
export function starRadius(m: number): number {
  return R_SUN_AU * dpow(m, 0.8);
}

/** Schwarzschild radius 2GM/c². */
export function schwarzschildRadius(m: number): number {
  return (2 * G * m) / (C_AU_YR * C_AU_YR);
}

/** Black-hole absorption radius 8GM/c² = 4 r_s (PHYSICS §15.1, DECISIONS D-21). */
export function absorptionRadius(m: number): number {
  return 4 * schwarzschildRadius(m);
}

export function radiusFromDensity(m: number, rho: number): number {
  return dcbrt((3 * m) / (4 * Math.PI * rho));
}

// ---------------------------------------------------------------- scale modes

/** PHYSICS §9. */
export interface ScaleConfig {
  readable: boolean;
  /** Factor for planets, moons and comets. */
  fBody: number;
  /** Factor for stars. */
  fStar: number;
  /** Toy Rule T1 (slow light): absorption radius × fC. 1 when off. */
  fAbsorb: number;
}

export function defaultScale(): ScaleConfig {
  return { readable: true, fBody: 1000, fStar: 20, fAbsorb: 1 };
}

export function trueScale(): ScaleConfig {
  return { readable: false, fBody: 1, fStar: 1, fAbsorb: 1 };
}

/**
 * Collision (and display) radius for a body of this kind and true radius in the given scale
 * mode (PHYSICS §9). Black holes ignore Readable scale: their radius is the absorption radius.
 */
export function collisionRadius(
  kind: number,
  m: number,
  rTrue: number,
  scale: ScaleConfig,
): number {
  if (kind === Kind.BlackHole) return absorptionRadius(m) * scale.fAbsorb;
  if (!scale.readable) return rTrue;
  return rTrue * (kind === Kind.Star ? scale.fStar : scale.fBody);
}

/**
 * Recompute rTrue, rho (for mass-law kinds) and rColl of body i from its kind, mass, density and
 * composition. Solid bodies keep their density; gas giants, stars and black holes derive it.
 */
export function updateRadius(s: BodyStore, i: number, scale: ScaleConfig): void {
  const m = s.m[i]!;
  const k = s.kind[i]!;
  let r: number;
  switch (k) {
    case Kind.BlackHole:
      s.rTrue[i] = schwarzschildRadius(m);
      s.rho[i] = 0;
      s.rColl[i] = collisionRadius(k, m, s.rTrue[i]!, scale);
      return;
    case Kind.Star:
      r = starRadius(m);
      break;
    case Kind.Gas:
      r = gasGiantRadius(m);
      break;
    default:
      r = radiusFromDensity(m, s.rho[i]!);
      s.rTrue[i] = r;
      s.rColl[i] = collisionRadius(k, m, r, scale);
      return;
  }
  s.rTrue[i] = r;
  s.rho[i] = m / ((4 / 3) * Math.PI * r * r * r);
  s.rColl[i] = collisionRadius(k, m, r, scale);
}

/**
 * Set a measured radius (scenario data) instead of the kind's law. Density follows from it.
 * Merges then keep the body's offset from its law (see lawRadius).
 */
export function setRadius(s: BodyStore, i: number, r: number, scale: ScaleConfig): void {
  const k = s.kind[i]!;
  if (k === Kind.BlackHole) return;
  s.rTrue[i] = r;
  s.rho[i] = s.m[i]! / ((4 / 3) * Math.PI * r * r * r);
  s.rColl[i] = collisionRadius(k, s.m[i]!, r, scale);
}

/** Recompute every collision radius for a new scale mode; true radii are untouched. */
export function applyScale(s: BodyStore, scale: ScaleConfig): void {
  for (let i = 0; i < s.n; i++)
    s.rColl[i] = collisionRadius(s.kind[i]!, s.m[i]!, s.rTrue[i]!, scale);
}

/** The mass-radius law of a mass-law kind (star or gas giant); NaN for the others. */
export function lawRadius(kind: number, m: number): number {
  if (kind === Kind.Star) return starRadius(m);
  if (kind === Kind.Gas) return gasGiantRadius(m);
  return NaN;
}

export interface BodyInit {
  kind: Kind;
  m: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  /** Density in g cm⁻³; defaults to the kind's. Ignored for mass-law kinds. */
  rhoGcc?: number;
  /** Fe, rock, ice, gas fractions; default from kind. */
  comp?: readonly [number, number, number, number];
  /** Spin angular momentum; default zero. */
  spin?: readonly [number, number, number];
  /** Measured radius (AU), overriding the kind's density or mass law. */
  radius?: number;
  flags?: number;
}

/** Append a body; returns its index. */
export function addBody(s: BodyStore, b: BodyInit, scale: ScaleConfig): number {
  if (!(b.m > 0)) throw new Error('a massive body needs m > 0');
  const info = kindInfo(b.kind);
  const i = s.push();
  s.kind[i] = b.kind;
  s.cohesion[i] = info.cohesion;
  s.flags[i] = b.flags ?? 0;
  s.x[i] = b.x;
  s.y[i] = b.y;
  s.z[i] = b.z;
  s.vx[i] = b.vx;
  s.vy[i] = b.vy;
  s.vz[i] = b.vz;
  s.m[i] = b.m;
  s.rho[i] = (b.rhoGcc ?? info.rhoGcc) * GCC_TO_INTERNAL;
  const comp = b.comp ?? info.comp;
  s.fFe[i] = comp[0];
  s.fRock[i] = comp[1];
  s.fIce[i] = comp[2];
  s.fGas[i] = comp[3];
  if (b.spin) {
    s.sx[i] = b.spin[0];
    s.sy[i] = b.spin[1];
    s.sz[i] = b.spin[2];
  }
  s.kI[i] = info.kI;
  if (b.radius !== undefined) setRadius(s, i, b.radius, scale);
  else updateRadius(s, i, scale);
  return i;
}

/** Moment of inertia I = kI m R² (0 for black holes). */
export function inertia(s: BodyStore, i: number): number {
  const r = s.rTrue[i]!;
  return s.kI[i]! * s.m[i]! * r * r;
}

/** Uniform-sphere self-binding energy −(3/5) G m² / R (0 for black holes); PHYSICS §7. */
export function selfEnergy(s: BodyStore, i: number, g: number): number {
  if (s.kind[i] === Kind.BlackHole) return 0;
  const m = s.m[i]!;
  return (-0.6 * g * m * m) / s.rTrue[i]!;
}

/** Spin kinetic energy |S|² / (2I). */
export function spinEnergy(s: BodyStore, i: number): number {
  const I = inertia(s, i);
  if (I <= 0) return 0;
  const sx = s.sx[i]!;
  const sy = s.sy[i]!;
  const sz = s.sz[i]!;
  return (sx * sx + sy * sy + sz * sz) / (2 * I);
}
