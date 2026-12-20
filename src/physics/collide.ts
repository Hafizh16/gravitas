/**
 * Collision outcomes (PHYSICS §10): the LS12 regime map with Genda's grazing merge criterion,
 * outcome construction (largest remnant, tail fragments, debris), and closure of momentum,
 * angular momentum and energy. Shedding (§10.7) and the Hill-veto bounce (§10.6, §11.5) are
 * part of the same machinery, so every outcome is closed once, after everything has moved.
 *
 * Collisions are rare events, so this module allocates freely. It uses only + − × ÷ and sqrt,
 * plus dmath for transcendentals and the event's own RNG stream (PHYSICS §6).
 */
import {
  Cohesion,
  GAS_RICH,
  IGNITION_MASS,
  Kind,
  kindInfo,
  lawRadius,
  radiusFromDensity,
  collisionRadius,
  gasGiantRadius,
  starRadius,
  updateRadius,
  type ScaleConfig,
} from './bodies';
import { DebrisFlag, type DebrisStore } from './debris';
import { Sum, type Ledger } from './diagnostics';
import { dacos, dcbrt, dcos, dlog, dpow, dsin } from './dmath';
import { Rng } from './rng';
import { Flag, type BodyStore } from './state';
import { AU_M, GCC_TO_INTERNAL, YEAR_S } from './units';

// ------------------------------------------------------------------------------ regimes

export const Regime = {
  Merge: 0,
  PartialAccretion: 1,
  Erosion: 2,
  Catastrophic: 3,
  SuperCatastrophic: 4,
  HitAndRun: 5,
  GrazeAndMerge: 6,
  Bounce: 7,
  Absorption: 8,
} as const;
export type Regime = (typeof Regime)[keyof typeof Regime];

/** Event-feed names (LS12's terms; PHYSICS §10.3). */
export const REGIME_NAMES: readonly string[] = [
  'merger',
  'partial accretion',
  'erosion',
  'catastrophic disruption',
  'super-catastrophic disruption',
  'hit-and-run',
  'graze-and-merge',
  'bounce',
  'absorption',
];

/** Material strength term added to Q*_RD (PHYSICS §10.2, Benz & Asphaug 1999 Table 3). */
export const Strength = { None: 0, Basalt: 1, Ice: 2 } as const;
export type Strength = (typeof Strength)[keyof typeof Strength];

// ------------------------------------------------------------------------------ constants

/** ρ₁ = 1000 kg m⁻³ in M☉ AU⁻³. */
const RHO1 = GCC_TO_INTERNAL;
const KM_AU = 1000 / AU_M;
const CM_AU = 0.01 / AU_M;
/** 1 erg g⁻¹ = 10⁻⁴ m² s⁻² in (AU/yr)². */
const ERG_PER_G = 1e-4 / ((AU_M / YEAR_S) * (AU_M / YEAR_S));
/** LS12 §3.1.4 material sets, interpolated log-linearly in R_C1 between 500 and 2000 km. */
const LN_RC1_SMALL = dlog(500 * KM_AU);
const LN_RC1_BIG = dlog(2000 * KM_AU);
const CSTAR_SMALL = 5;
const CSTAR_BIG = 1.9;
const MUBAR_SMALL = 0.37;
const MUBAR_BIG = 0.36;
/** Benz & Asphaug (1999) strength terms: basalt at 5 km/s, ice at 3 km/s. */
const Q0_BASALT = 9.0e7 * ERG_PER_G;
const A_BASALT = -0.36;
const Q0_ICE = 1.6e7 * ERG_PER_G;
const A_ICE = -0.39;
/** LS12 eq. 37: size-distribution slope and the counts at and above the SLR. */
export const BETA = 2.85;
const N_SLR = 2;
/** LS12 eq. 44 super-catastrophic slope. */
const ETA_SC = -1.5;
/** Genda, Kokubo & Ida (2012) eq. 16. */
const GENDA_C1 = 2.43;
const GENDA_C2 = -0.0408;
const GENDA_C3 = 1.86;
const GENDA_C4 = 1.08;
/** Restitution for bounces (LS12 §2, PKDGRAV particles). */
const EPS_N = 0.5;
/** Fragment launch-speed excess: exponential, mean 0.4 (PHYSICS §10.4b) [model]. */
const X_MEAN = 0.4;
/** Ejecta cone half-angle 60° (cos), and 45° for ejecta trailing a hit-and-run projectile. */
const CONE_COS = 0.5;
const CONE_COS_RUNNER = Math.SQRT1_2;
/** Placement gap: pieces start 1% beyond touching (PHYSICS §10.4c). */
const GAP = 1.01;
/** Shed parcels orbit at 1.05 × the touching distance (PHYSICS §10.7). */
const SHED_GAP = 1.05;
/**
 * The ejecta shell may widen to this many times its placement radius when the swirl that
 * carries a small remnant's excess angular momentum would cost more energy than the impact
 * brought (§10.4d). ×1.3 per try, the factor overlaps are resolved with.
 */
const MAX_SPREAD = 64;
const MAX_FRAGMENTS = 16;
const MAX_DEBRIS = 256;
const SHED_DEBRIS = 32;
/** Uncompressed densities (g cm⁻³) for density rescaling (PHYSICS §8.2); H/He as liquid. */
const RHO_UNC_FE = 7.9;
const RHO_UNC_ROCK = 3.3;
const RHO_UNC_ICE = 0.93;
const RHO_UNC_GAS = 0.07;

// ------------------------------------------------------------------------------ classification

export interface ImpactInput {
  /** Target (heavier) and projectile masses, M☉. */
  mt: number;
  mp: number;
  /** True radii, AU. */
  rt: number;
  rp: number;
  /** Impact speed at true contact (AU/yr) and impact parameter b = sin θ. */
  v: number;
  b: number;
  g: number;
  /** Strength class of the target. */
  strength: Strength;
}

export interface Verdict {
  regime: Regime;
  gamma: number;
  mu: number;
  /** Specific impact energy Q_R and the disruption thresholds Q*_RD,γ=1, Q*_RD, Q′*_RD. */
  qR: number;
  q1: number;
  qStar: number;
  qPrime: number;
  alpha: number;
  cStar: number;
  muBar: number;
  /** Mutual escape speed, V′_esc, Genda's v_cr, and the erosion and super-catastrophic onsets. */
  vEsc: number;
  vEscPrime: number;
  vCr: number;
  vEro: number;
  vSup: number;
  bCrit: number;
  /** Largest and second-largest remnant masses. */
  mLr: number;
  mSlr: number;
}

/** LS12 eqs. 5 and 44: M_lr/M_tot as a function of Q_R/Q′*_RD. */
export function lrFraction(x: number): number {
  if (x < 1.8) return 1 - 0.5 * x;
  const y = 1.8 / x;
  // (0.1/1.8^η)(x)^η with η = −1.5 is 0.1 (1.8/x)^1.5.
  return ETA_SC === -1.5 ? 0.1 * y * Math.sqrt(y) : 0.1 * dpow(y, -ETA_SC);
}

/**
 * Q*_RD for equal masses (LS12 eq. 28) plus the strength floor, with the material parameters
 * for this total mass. Writes c* and μ̄ into out.
 */
function disruptionThreshold(
  mTot: number,
  rTarget: number,
  strength: Strength,
  g: number,
  out: Verdict,
): number {
  const rC1 = dcbrt((3 * mTot) / (4 * Math.PI * RHO1));
  let f = (dlog(rC1) - LN_RC1_SMALL) / (LN_RC1_BIG - LN_RC1_SMALL);
  if (f < 0) f = 0;
  else if (f > 1) f = 1;
  out.cStar = CSTAR_SMALL + f * (CSTAR_BIG - CSTAR_SMALL);
  out.muBar = MUBAR_SMALL + f * (MUBAR_BIG - MUBAR_SMALL);
  let q = out.cStar * 0.8 * Math.PI * RHO1 * g * rC1 * rC1;
  if (strength === Strength.Basalt) q += Q0_BASALT * dpow(rTarget / CM_AU, A_BASALT);
  else if (strength === Strength.Ice) q += Q0_ICE * dpow(rTarget / CM_AU, A_ICE);
  return q;
}

function emptyVerdict(): Verdict {
  return {
    regime: Regime.Merge,
    gamma: 0,
    mu: 0,
    qR: 0,
    q1: 0,
    qStar: 0,
    qPrime: 0,
    alpha: 1,
    cStar: 0,
    muBar: 0,
    vEsc: 0,
    vEscPrime: 0,
    vCr: 0,
    vEro: 0,
    vSup: 0,
    bCrit: 0,
    mLr: 0,
    mSlr: 0,
  };
}

/** The interacting mass fraction α of the projectile (LS12 eq. 11). */
export function interactingFraction(rt: number, rp: number, b: number): number {
  const l = (rt + rp) * (1 - b);
  if (l >= 2 * rp) return 1;
  return (3 * rp * l * l - l * l * l) / (4 * rp * rp * rp);
}

/** Regime and remnant masses for an impact (PHYSICS §10.2–10.3). */
export function classify(imp: ImpactInput): Verdict {
  const out = emptyVerdict();
  const { mt, mp, rt, rp, v, b, g } = imp;
  const M = mt + mp;
  const mu = (mt * mp) / M;
  const gamma = mp / mt;
  out.gamma = gamma;
  out.mu = mu;
  out.qR = (0.5 * mu * v * v) / M;
  out.q1 = disruptionThreshold(M, rt, imp.strength, g, out);
  const r = (gamma + 1) * (gamma + 1) * (0.25 / gamma);
  out.qStar = out.q1 * dpow(r, 2 / (3 * out.muBar) - 1);
  const alpha = interactingFraction(rt, rp, b);
  out.alpha = alpha;
  const muA = (alpha * mp * mt) / (alpha * mp + mt);
  out.qPrime = alpha < 1 ? dpow(mu / muA, 2 - 1.5 * out.muBar) * out.qStar : out.qStar;
  out.vEsc = Math.sqrt((2 * g * M) / (rt + rp));
  const mPrime = mt + alpha * mp;
  const rPrime = dcbrt(((rt * rt * rt + rp * rp * rp) * mPrime) / M);
  out.vEscPrime = Math.sqrt((2 * g * mPrime) / rPrime);
  out.bCrit = rt / (rt + rp);
  const theta = 1 - b;
  const th25 = theta * theta * Math.sqrt(theta);
  const big = (mt - mp) / M;
  out.vCr = out.vEsc * (GENDA_C1 * big * th25 + GENDA_C2 * big + GENDA_C3 * th25 + GENDA_C4);
  out.vEro = Math.sqrt((2 * (2 * out.qPrime * (mp / M)) * M) / mu);
  out.vSup = Math.sqrt((2 * (1.8 * out.qPrime) * M) / mu);
  const x = out.qR / out.qPrime;
  const grazing = b > out.bCrit;
  let regime: Regime;
  let mLr = M;
  // Grazing impacts follow Genda et al. (2012) throughout: below the mutual escape speed the
  // pair cannot part, and below v_cr it parts only to fall back (graze-and-merge). LS12's V′_esc
  // exceeds v_esc for grazing geometry and would call the canonical Theia impact a perfect
  // merge (DECISIONS D-54).
  if (grazing ? v < out.vEsc : v < out.vEscPrime) {
    regime = Regime.Merge;
  } else if (!grazing) {
    mLr = M * lrFraction(x);
    if (v >= out.vSup) regime = Regime.SuperCatastrophic;
    else if (mLr > mt) regime = Regime.PartialAccretion;
    else regime = mLr < 0.5 * M ? Regime.Catastrophic : Regime.Erosion;
  } else if (v < out.vCr) {
    regime = Regime.GrazeAndMerge;
  } else if (v < out.vEro) {
    regime = Regime.HitAndRun;
    mLr = mt;
  } else {
    mLr = M * lrFraction(x);
    if (v >= out.vSup) regime = Regime.SuperCatastrophic;
    else regime = mLr < 0.5 * M ? Regime.Catastrophic : Regime.Erosion;
  }
  out.regime = regime;
  out.mLr = mLr;
  out.mSlr = mLr < M ? ((3 - BETA) * (M - mLr)) / (N_SLR * BETA) : 0;
  return out;
}

/**
 * Largest remnant of the projectile in a hit-and-run, from the reverse impact of the target's
 * interacting mass onto it (LS12 eqs. 46–52). Returns M_lr† ≤ M_p.
 */
export function reverseImpactRemnant(imp: ImpactInput, rhoT: number, strengthP: Strength): number {
  const { mp, rt, rp, v, b, g } = imp;
  const l = (rt + rp) * (1 - b);
  let c = (l - rp) / rp;
  if (c < -1) c = -1;
  else if (c > 1) c = 1;
  const phi = 2 * dacos(c);
  const area = rp * rp * (Math.PI - 0.5 * (phi - dsin(phi)));
  const half = rt - 0.5 * l;
  const chord2 = rt * rt - half * half;
  const len = chord2 > 0 ? 2 * Math.sqrt(chord2) : 0;
  const mInt = rhoT * area * len;
  if (!(mInt > 0)) return mp;
  const M = mp + mInt;
  const mu = (mp * mInt) / M;
  const scratch = emptyVerdict();
  const q1 = disruptionThreshold(M, rp, strengthP, g, scratch);
  const gamma = mInt / mp;
  const r = (gamma + 1) * (gamma + 1) * (0.25 / gamma);
  const qStar = q1 * dpow(r, 2 / (3 * scratch.muBar) - 1);
  const qR = (0.5 * mu * v * v) / M;
  const mLr = M * lrFraction(qR / qStar);
  return mLr < mp ? mLr : mp;
}

// ------------------------------------------------------------------------------ the host

/** What the collision code needs from the simulation. */
export interface CollideHost {
  readonly bodies: BodyStore;
  readonly debris: DebrisStore;
  readonly g: number;
  readonly soft: number;
  readonly scale: ScaleConfig;
  readonly ledger: Ledger;
  readonly seed: number;
  eventCounter: number;
  readonly debrisBudget: number;
  /** Toy Rule T2: every contact is a perfect merge (PHYSICS §20). */
  readonly indestructible: boolean;
  /** Lightest body kept as a massive fragment (PHYSICS §10.4a scene floor), M☉. */
  readonly mFloor: number;
}

export interface CollisionEvent {
  readonly type: 'collision';
  readonly t: number;
  readonly regime: Regime;
  /** Target (heavier body; its id survives as the largest remnant). */
  readonly idA: number;
  /** Projectile. */
  readonly idB: number;
  /** True when the projectile no longer exists (anything but bounce and hit-and-run). */
  readonly bGone: boolean;
  readonly mA: number;
  readonly mB: number;
  /** Impact speed at true contact (AU/yr), and the mutual escape speed. */
  readonly vImp: number;
  readonly vEsc: number;
  readonly b: number;
  /** Specific impact energy and the oblique disruption threshold (AU²/yr²). */
  readonly qR: number;
  readonly qStar: number;
  /** Largest remnant's mass. */
  readonly mLr: number;
  /** The touching point at contact (AU). */
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** Energy released as heat, or absorbed by a black hole (internal units). */
  readonly q: number;
  readonly absorbed: boolean;
  /** Ids of new massive bodies (fragments, moonlets). */
  readonly products: readonly number[];
  /** Debris super-particles created, and the mass they carry. */
  readonly nDebris: number;
  readonly mDebris: number;
  /** Mass shed by supercritical spin (part of the products and debris above). */
  readonly mShed: number;
}

// ------------------------------------------------------------------------------ composition

interface Comp {
  fe: number;
  rock: number;
  ice: number;
  gas: number;
}

function compOf(s: BodyStore, i: number, m: number): Comp {
  return { fe: s.fFe[i]! * m, rock: s.fRock[i]! * m, ice: s.fIce[i]! * m, gas: s.fGas[i]! * m };
}

function addComp(a: Comp, b: Comp): Comp {
  return { fe: a.fe + b.fe, rock: a.rock + b.rock, ice: a.ice + b.ice, gas: a.gas + b.gas };
}

function subComp(a: Comp, b: Comp): Comp {
  const c = (v: number): number => (v > 0 ? v : 0);
  return {
    fe: c(a.fe - b.fe),
    rock: c(a.rock - b.rock),
    ice: c(a.ice - b.ice),
    gas: c(a.gas - b.gas),
  };
}

/** Mass m taken from a body of components c, mantle first (iron last). */
function stripMantle(c: Comp, m: number): Comp {
  const mantle = c.rock + c.ice + c.gas;
  const total = mantle + c.fe;
  if (m >= total) return { ...c };
  const keepCore = m < c.fe ? m : c.fe;
  const keepMantle = m - keepCore;
  const f = mantle > 0 ? keepMantle / mantle : 0;
  return { fe: keepCore, rock: c.rock * f, ice: c.ice * f, gas: c.gas * f };
}

/** Mass m of a body's material in its own proportions. */
function scaleComp(c: Comp, m: number): Comp {
  const total = c.fe + c.rock + c.ice + c.gas;
  const f = total > 0 ? m / total : 0;
  return { fe: c.fe * f, rock: c.rock * f, ice: c.ice * f, gas: c.gas * f };
}

/** Fractions summing to 1 (falls back to rock for an empty composition). */
function fractions(c: Comp): Comp {
  const total = c.fe + c.rock + c.ice + c.gas;
  if (!(total > 0)) return { fe: 0, rock: 1, ice: 0, gas: 0 };
  return { fe: c.fe / total, rock: c.rock / total, ice: c.ice / total, gas: c.gas / total };
}

/** Uncompressed density (g cm⁻³) of a composition, by volume addition. */
function uncompressed(f: Comp): number {
  return (
    1 / (f.fe / RHO_UNC_FE + f.rock / RHO_UNC_ROCK + f.ice / RHO_UNC_ICE + f.gas / RHO_UNC_GAS)
  );
}

/**
 * Kind of a collision product (PHYSICS §8): black holes dominate, then stars; gas-rich products
 * are gas giants, igniting at 0.08 M☉; comets stay comets; solids are classed by ice.
 */
export function mergedKind(ka: number, kb: number, m: number, fGas: number, fIce: number): Kind {
  if (ka === Kind.BlackHole || kb === Kind.BlackHole) return Kind.BlackHole;
  if (ka === Kind.Star || kb === Kind.Star) return Kind.Star;
  if (fGas >= GAS_RICH) return m >= IGNITION_MASS ? Kind.Star : Kind.Gas;
  if (ka === Kind.Comet && kb === Kind.Comet) return Kind.Comet;
  if (fIce >= 0.4) return Kind.Ice;
  if (fIce >= 0.2) return Kind.Ocean;
  return Kind.Rocky;
}

/** Strength class of a body for the Q* floor (PHYSICS §10.2). */
export function strengthOf(s: BodyStore, i: number): Strength {
  if (s.cohesion[i] === Cohesion.Fluid || s.flags[i]! & Flag.Molten) return Strength.None;
  if (s.kind[i] === Kind.Comet || s.fIce[i]! >= 0.4) return Strength.Ice;
  return Strength.Basalt;
}

// ------------------------------------------------------------------------------ pieces

interface Piece {
  m: number;
  massive: boolean;
  /** 0: target side, 1: projectile side. */
  group: number;
  parent: boolean;
  /** Shed parcel (orbits its parent) rather than an ejected fragment. */
  shed: boolean;
  kind: Kind;
  comp: Comp;
  /** Density (M☉ AU⁻³), true and collision radii (AU); 0 for debris. */
  rho: number;
  rT: number;
  rC: number;
  /** Launch direction (unit), placement distance from the parent, and excess draw. */
  ex: number;
  ey: number;
  ez: number;
  dist: number;
  x: number;
  /** Launch speed at the drawn distance, and the matching true distance (§9). */
  w: number;
  dTrue: number;
  /** Position and velocity in the centre-of-mass frame. */
  px: number;
  py: number;
  pz: number;
  ux: number;
  uy: number;
  uz: number;
  /** Spin (parents only) and heat. */
  sx: number;
  sy: number;
  sz: number;
  heat: number;
  /** Debris grain cross-section per unit mass (AU² M☉⁻¹). */
  kappa: number;
  /**
   * Parents that shed: the mass before and after, so un-shedding restores it bitwise rather
   * than by adding the parcels back (which drifts by an ulp per closure iteration).
   */
  mPre: number;
  mPost: number;
  /** Shed parcels: orbital speed about the parent, and the in-plane tangent direction. */
  vOrb: number;
  tx: number;
  ty: number;
  tz: number;
}

function newPiece(m: number, massive: boolean, group: number, parent: boolean): Piece {
  return {
    m,
    massive,
    group,
    parent,
    shed: false,
    kind: Kind.Rocky,
    comp: { fe: 0, rock: 1, ice: 0, gas: 0 },
    rho: 0,
    rT: 0,
    rC: 0,
    ex: 0,
    ey: 0,
    ez: 0,
    dist: 0,
    x: 0,
    w: 0,
    dTrue: 0,
    px: 0,
    py: 0,
    pz: 0,
    ux: 0,
    uy: 0,
    uz: 0,
    sx: 0,
    sy: 0,
    sz: 0,
    heat: 0,
    kappa: 0,
    mPre: 0,
    mPost: 0,
    vOrb: 0,
    tx: 0,
    ty: 0,
    tz: 0,
  };
}

/** Pieces of one side of an outcome: its planned COM (relative) and bulk velocity. */
interface Group {
  px: number;
  py: number;
  pz: number;
  ux: number;
  uy: number;
  uz: number;
  /** Pre-impact spin carried by this side's parent (two-group outcomes only). */
  sx: number;
  sy: number;
  sz: number;
}

/** Set a solid or mass-law piece's radii from its mass, kind and density. */
function sizePiece(p: Piece, scale: ScaleConfig): void {
  if (!p.massive) return;
  let r: number;
  if (p.kind === Kind.Star) r = starRadius(p.m);
  else if (p.kind === Kind.Gas) r = gasGiantRadius(p.m);
  else r = radiusFromDensity(p.m, p.rho);
  if (p.kind === Kind.Star || p.kind === Kind.Gas) p.rho = p.m / ((4 / 3) * Math.PI * r * r * r);
  p.rT = r;
  p.rC = collisionRadius(p.kind, p.m, r, scale);
}

// ------------------------------------------------------------------------------ resolution

/** Pre-impact state of the colliding pair, gathered once. */
interface Pair {
  it: number;
  ip: number;
  mt: number;
  mp: number;
  M: number;
  mu: number;
  /** COM position and velocity. */
  X: [number, number, number];
  V: [number, number, number];
  /** Relative position (projectile − target) and drift velocity at contact. */
  r: [number, number, number];
  v: [number, number, number];
  dC: number;
  dT: number;
  vC: number;
  vImp: number;
  b: number;
  n: [number, number, number];
  /** Downrange unit vector (tangential part of v), zero for head-on. */
  t: [number, number, number];
  ePre: number;
  lPre: [number, number, number];
  third: number[];
}

/**
 * Resolve a contact between bodies i and j at their current positions and (drift) velocities.
 * Black holes absorb; Toy Rule T2 and stars merge; everything else goes through the LS12 map.
 */
export function resolveContact(h: CollideHost, i: number, j: number, t: number): CollisionEvent {
  const s = h.bodies;
  let it = i;
  let ip = j;
  if (s.m[j]! > s.m[i]! || (s.m[j] === s.m[i] && s.id[j]! < s.id[i]!)) {
    it = j;
    ip = i;
  }
  const pair = gather(h, it, ip);
  const rng = Rng.forEvent(h.seed, h.eventCounter);
  h.eventCounter++;
  const kt = s.kind[it]!;
  const kp = s.kind[ip]!;
  if (kt === Kind.BlackHole || kp === Kind.BlackHole) return absorb(h, pair, t);
  const verdict = classify({
    mt: pair.mt,
    mp: pair.mp,
    rt: s.rTrue[it]!,
    rp: s.rTrue[ip]!,
    v: pair.vImp,
    b: pair.b,
    g: h.g,
    strength: strengthOf(s, it),
  });
  let regime: Regime = verdict.regime;
  // Stars are outside LS12's calibration: whatever hits a star is swallowed (DECISIONS D-52).
  if (h.indestructible || kt === Kind.Star || kp === Kind.Star) regime = Regime.Merge;
  if (regime === Regime.Merge && hillVeto(h, pair)) regime = Regime.Bounce;

  const out = new Outcome(h, pair, verdict, rng);
  let ok = false;
  switch (regime) {
    case Regime.Merge:
      ok = out.buildMerge();
      break;
    case Regime.PartialAccretion:
    case Regime.Erosion:
    case Regime.Catastrophic:
    case Regime.SuperCatastrophic:
      ok = out.buildDisruption(regime === Regime.SuperCatastrophic);
      break;
    case Regime.HitAndRun:
    case Regime.GrazeAndMerge:
      ok = out.buildSeparation(regime === Regime.HitAndRun);
      if (!ok) {
        // Cannot separate (exit speed too low to climb apart, or no outward motion left).
        regime = Regime.GrazeAndMerge;
        ok = out.buildMerge();
      }
      break;
    case Regime.Bounce:
      ok = out.buildBounce();
      break;
  }
  if (!ok) {
    // An outcome that would create energy, with every fragment already returned: the bodies
    // part inelastically instead, which can only dissipate (PHYSICS §10.4d).
    regime = Regime.Bounce;
    out.buildBounce();
  }
  return out.commit(regime, t);
}

function gather(h: CollideHost, it: number, ip: number): Pair {
  const s = h.bodies;
  const g = h.g;
  const mt = s.m[it]!;
  const mp = s.m[ip]!;
  const M = mt + mp;
  const wt = mt / M;
  const wp = mp / M;
  const X: [number, number, number] = [
    wt * s.x[it]! + wp * s.x[ip]!,
    wt * s.y[it]! + wp * s.y[ip]!,
    wt * s.z[it]! + wp * s.z[ip]!,
  ];
  const V: [number, number, number] = [
    wt * s.vx[it]! + wp * s.vx[ip]!,
    wt * s.vy[it]! + wp * s.vy[ip]!,
    wt * s.vz[it]! + wp * s.vz[ip]!,
  ];
  const r: [number, number, number] = [
    s.x[ip]! - s.x[it]!,
    s.y[ip]! - s.y[it]!,
    s.z[ip]! - s.z[it]!,
  ];
  const v: [number, number, number] = [
    s.vx[ip]! - s.vx[it]!,
    s.vy[ip]! - s.vy[it]!,
    s.vz[ip]! - s.vz[it]!,
  ];
  const dC = len(r[0], r[1], r[2]);
  const dT = s.rTrue[it]! + s.rTrue[ip]!;
  const vC = len(v[0], v[1], v[2]);
  // Readable scale: the speed the pair would have at true contact (PHYSICS §9).
  let v2 = vC * vC;
  if (dC > dT) v2 += 2 * g * M * (1 / dT - 1 / dC);
  const vImp = Math.sqrt(v2);
  const n: [number, number, number] = dC > 0 ? [r[0] / dC, r[1] / dC, r[2] / dC] : [1, 0, 0];
  const vn = v[0] * n[0] + v[1] * n[1] + v[2] * n[2];
  const tv: [number, number, number] = [v[0] - vn * n[0], v[1] - vn * n[1], v[2] - vn * n[2]];
  const vt = len(tv[0], tv[1], tv[2]);
  let b = vC > 0 ? vt / vC : 0;
  if (b > 1) b = 1;
  const tUnit: [number, number, number] = vt > 0 ? [tv[0] / vt, tv[1] / vt, tv[2] / vt] : [0, 0, 0];
  const third: number[] = [];
  for (let k = 0; k < s.n; k++) if (k !== it && k !== ip) third.push(k);
  const eab = h.soft * (s.rTrue[it]! + s.rTrue[ip]!);
  const mu = (mt * mp) / M;
  const ePre =
    0.5 * mu * v2From(v) -
    (g * mt * mp) / Math.sqrt(dC * dC + eab * eab) +
    spinE(s, it) +
    spinE(s, ip) +
    selfE(s, it, g) +
    selfE(s, ip, g);
  // Angular momentum about the COM, in the COM frame: μ r × v plus both spins.
  const lPre: [number, number, number] = [
    mu * (r[1] * v[2] - r[2] * v[1]) + s.sx[it]! + s.sx[ip]!,
    mu * (r[2] * v[0] - r[0] * v[2]) + s.sy[it]! + s.sy[ip]!,
    mu * (r[0] * v[1] - r[1] * v[0]) + s.sz[it]! + s.sz[ip]!,
  ];
  return {
    it,
    ip,
    mt,
    mp,
    M,
    mu,
    X,
    V,
    r,
    v,
    dC,
    dT,
    vC,
    vImp,
    b,
    n,
    t: tUnit,
    ePre,
    lPre,
    third,
  };
}

/** √(x² + y² + z² + w²) with sqrt only (Math.hypot is not guaranteed bitwise across engines). */
function len(x: number, y: number, z: number, w = 0): number {
  return Math.sqrt(x * x + y * y + z * z + w * w);
}

function v2From(v: readonly number[]): number {
  return v[0]! * v[0]! + v[1]! * v[1]! + v[2]! * v[2]!;
}

function spinE(s: BodyStore, i: number): number {
  const r = s.rTrue[i]!;
  const I = s.kI[i]! * s.m[i]! * r * r;
  if (!(I > 0)) return 0;
  return (s.sx[i]! * s.sx[i]! + s.sy[i]! * s.sy[i]! + s.sz[i]! * s.sz[i]!) / (2 * I);
}

function selfE(s: BodyStore, i: number, g: number): number {
  if (s.kind[i] === Kind.BlackHole) return 0;
  const m = s.m[i]!;
  return (-0.6 * g * m * m) / s.rTrue[i]!;
}

/**
 * Hill merge veto (PHYSICS §11.5): r_p = r_H,pair/(R₁+R₂) with the host that raises the largest
 * tide on the pair. Inside a host's Roche zone a merged body would not fit in its own Hill
 * sphere, so the would-be merge becomes a bounce.
 */
function hillVeto(h: CollideHost, pair: Pair): boolean {
  const s = h.bodies;
  let best = 0;
  let host = -1;
  let d2Host = 0;
  for (const k of pair.third) {
    if (!(s.m[k]! > pair.M)) continue;
    const dx = s.x[k]! - pair.X[0];
    const dy = s.y[k]! - pair.X[1];
    const dz = s.z[k]! - pair.X[2];
    const d2 = dx * dx + dy * dy + dz * dz;
    const tide = s.m[k]! / (d2 * Math.sqrt(d2));
    if (tide > best) {
      best = tide;
      host = k;
      d2Host = d2;
    }
  }
  if (host < 0) return false;
  const rH = Math.sqrt(d2Host) * dcbrt(pair.M / (3 * s.m[host]!));
  // The host's tidal zone is drawn at the host's scale factor, as its Roche limits are (D-50).
  const f = s.kind[host] === Kind.BlackHole ? 1 : s.rColl[host]! / s.rTrue[host]!;
  return rH < f * (s.rTrue[pair.it]! + s.rTrue[pair.ip]!);
}

/** Black-hole absorption (PHYSICS §10.8): mass and momentum to the hole, energy to E_acc. */
function absorb(h: CollideHost, pair: Pair, t: number): CollisionEvent {
  const s = h.bodies;
  const g = h.g;
  let a = pair.it;
  let b = pair.ip;
  // The hole survives even if it is the lighter body.
  if (s.kind[b] === Kind.BlackHole && s.kind[a] !== Kind.BlackHole) {
    a = pair.ip;
    b = pair.it;
  }
  const ma = s.m[a]!;
  const mb = s.m[b]!;
  const M = ma + mb;
  const wa = ma / M;
  const wb = mb / M;
  const xa = s.x[a]!;
  const ya = s.y[a]!;
  const za = s.z[a]!;
  const dx = s.x[b]! - xa;
  const dy = s.y[b]! - ya;
  const dz = s.z[b]! - za;
  const dvx = s.vx[b]! - s.vx[a]!;
  const dvy = s.vy[b]! - s.vy[a]!;
  const dvz = s.vz[b]! - s.vz[a]!;
  const rTa = s.rTrue[a]!;
  const rTb = s.rTrue[b]!;
  const ePre = pair.ePre;
  const idA = s.id[a]!;
  const idB = s.id[b]!;
  const fc = s.rColl[a]! / (s.rColl[a]! + s.rColl[b]!);
  const xm = xa + fc * dx;
  const ym = ya + fc * dy;
  const zm = za + fc * dz;
  // Accretion-disk reservoir (PHYSICS §15.2): circularisation at twice the pericentre.
  const mu = (ma * mb) / M;
  const lx = dy * dvz - dz * dvy;
  const ly = dz * dvx - dx * dvz;
  const lz = dx * dvy - dy * dvx;
  const h2 = lx * lx + ly * ly + lz * lz;
  let rp = h2 / (2 * g * M);
  const rAbs = s.rColl[a]!;
  if (rp < 0.5 * rAbs) rp = 0.5 * rAbs;
  const rc = 2 * rp;
  const tv = 20 * 2 * Math.PI * Math.sqrt((rc * rc * rc) / (g * M));
  const dOld = s.diskM[a]!;
  s.tVisc[a] = dOld > 0 ? (dOld * s.tVisc[a]! + mb * tv) / (dOld + mb) : tv;
  s.diskM[a] = dOld + mb;

  s.x[a] = wa * xa + wb * s.x[b]!;
  s.y[a] = wa * ya + wb * s.y[b]!;
  s.z[a] = wa * za + wb * s.z[b]!;
  s.vx[a] = wa * s.vx[a]! + wb * s.vx[b]!;
  s.vy[a] = wa * s.vy[a]! + wb * s.vy[b]!;
  s.vz[a] = wa * s.vz[a]! + wb * s.vz[b]!;
  s.sx[a] = s.sx[a]! + s.sx[b]! + mu * lx;
  s.sy[a] = s.sy[a]! + s.sy[b]! + mu * ly;
  s.sz[a] = s.sz[a]! + s.sz[b]! + mu * lz;
  s.heat[a] = s.heat[a]! + s.heat[b]!;
  s.m[a] = M;
  s.flags[a] = s.flags[a]! | Flag.Remnant;
  // A hole keeps no composition of its own; its radius follows its mass.
  updateRadius(s, a, h.scale);
  let dPeThird = 0;
  for (const k of pair.third) {
    const xk = s.x[k]!;
    const yk = s.y[k]!;
    const zk = s.z[k]!;
    const rk = s.rTrue[k]!;
    const eA = h.soft * (rTa + rk);
    const eB = h.soft * (rTb + rk);
    const eC = h.soft * (s.rTrue[a]! + rk);
    const dA = len(xk - xa, yk - ya, zk - za, eA);
    const dB = len(xk - (xa + dx), yk - (ya + dy), zk - (za + dz), eB);
    const dCc = len(xk - s.x[a]!, yk - s.y[a]!, zk - s.z[a]!, eC);
    dPeThird += -g * s.m[k]! * (M / dCc - ma / dA - mb / dB);
  }
  const ePost = spinE(s, a) + selfE(s, a, g) + dPeThird;
  const q = ePre - ePost;
  h.ledger.eAcc += q;
  s.remove(b);
  return {
    type: 'collision',
    t,
    regime: Regime.Absorption,
    idA,
    idB,
    bGone: true,
    mA: ma,
    mB: mb,
    vImp: pair.vImp,
    vEsc: Math.sqrt((2 * g * M) / Math.max(pair.dT, 1e-300)),
    b: pair.b,
    qR: (0.5 * mu * pair.vImp * pair.vImp) / M,
    qStar: 0,
    mLr: M,
    x: xm,
    y: ym,
    z: zm,
    q,
    absorbed: true,
    products: [],
    nDebris: 0,
    mDebris: 0,
    mShed: 0,
  };
}

// ------------------------------------------------------------------------------ outcomes

/** An outcome under construction: pieces, their placement, velocities and closure. */
class Outcome {
  readonly h: CollideHost;
  readonly pair: Pair;
  readonly verdict: Verdict;
  readonly rng: Rng;
  pieces: Piece[] = [];
  groups: Group[] = [];
  /** Fragment-speed scale s ∈ [0, 1] (PHYSICS §10.4d). */
  sFrac = 1;
  q = 0;
  /**
   * Rigid rotation of the whole outcome about the centre of mass, drawn and at virtual true
   * contact, that carries the angular momentum a remnant cannot hold (§10.4d).
   */
  omega: [number, number, number] = [0, 0, 0];
  omegaV: [number, number, number] = [0, 0, 0];
  /** Whether the last evaluation swirled, and the factor the ejecta shell is widened by. */
  swirled = false;
  spread = 1;
  /** How far the last drawn layout moved its two sides apart (diagnostic). */
  parted = 0;
  mShed = 0;
  /** Parents of the two sides (indices into pieces), −1 when absent. */
  par: [number, number] = [-1, -1];
  /** Debris grain cross-section per mass for this event's debris. */
  kappa = 0;
  /** Readable scale's lever-arm angular momentum, booked to the ledger (D-55). */
  dL: [number, number, number] = [0, 0, 0];

  constructor(h: CollideHost, pair: Pair, verdict: Verdict, rng: Rng) {
    this.h = h;
    this.pair = pair;
    this.verdict = verdict;
    this.rng = rng;
  }

  private reset(): void {
    this.pieces = [];
    this.groups = [];
    this.sFrac = 1;
    this.spread = 1;
    this.mShed = 0;
    this.par = [-1, -1];
  }

  /** Mixture density and composition of the two bodies (PHYSICS §8.2, D-11). */
  private mixture(): { rho: number; comp: Comp } {
    const s = this.h.bodies;
    const { it, ip, mt, mp, M } = this.pair;
    return {
      rho: (mt * s.rho[it]! + mp * s.rho[ip]!) / M,
      comp: addComp(compOf(s, it, mt), compOf(s, ip, mp)),
    };
  }

  /** A parent piece of mass m and composition c, density rescaled from a base (§8.2). */
  private makeParent(m: number, c: Comp, group: number, base: { rho: number; comp: Comp }): Piece {
    const s = this.h.bodies;
    const p = newPiece(m, true, group, true);
    const f = fractions(c);
    p.comp = f;
    const it = group === 0 ? this.pair.it : this.pair.ip;
    const ko = s.kind[it]!;
    const other = group === 0 ? s.kind[this.pair.ip]! : ko;
    const accreted = group === 0 && m > this.pair.mt;
    p.kind = mergedKind(ko, accreted ? other : ko, m, f.gas, f.ice);
    p.rho = base.rho * (uncompressed(f) / uncompressed(fractions(base.comp)));
    sizePiece(p, this.h.scale);
    // A gas giant or star keeps its measured radius's offset from its mass law.
    if (p.kind === ko && (p.kind === Kind.Gas || p.kind === Kind.Star)) {
      const r = s.rTrue[it]! * (lawRadius(p.kind, m) / lawRadius(p.kind, s.m[it]!));
      p.rT = r;
      p.rho = m / ((4 / 3) * Math.PI * r * r * r);
      p.rC = collisionRadius(p.kind, m, r, this.h.scale);
    }
    return p;
  }

  private addGroups(two: boolean): void {
    const z = { px: 0, py: 0, pz: 0, ux: 0, uy: 0, uz: 0, sx: 0, sy: 0, sz: 0 };
    this.groups.push({ ...z });
    if (two) this.groups.push({ ...z });
  }

  // ------------------------------------------------------------------ builders

  buildMerge(): boolean {
    this.reset();
    this.addGroups(false);
    const mix = this.mixture();
    const lr = this.makeParent(this.pair.M, mix.comp, 0, mix);
    this.pieces.push(lr);
    this.par[0] = 0;
    return this.close(false);
  }

  /** Partial accretion, erosion, catastrophic and super-catastrophic outcomes (§10.4). */
  buildDisruption(superCat: boolean): boolean {
    this.reset();
    this.addGroups(false);
    const s = this.h.bodies;
    const { it, ip, mt, mp, M } = this.pair;
    const mLr = this.verdict.mLr;
    const ct = compOf(s, it, mt);
    const cp = compOf(s, ip, mp);
    let lrComp: Comp;
    let base: { rho: number; comp: Comp };
    if (mLr > mt) {
      // LS12 core Model 2: cores merge on accretion; the rest of the accreted mass is mantle.
      const coreAcc = Math.min(cp.fe, mLr - mt);
      const mantleAcc = mLr - mt - coreAcc;
      const pm = cp.rock + cp.ice + cp.gas;
      const f = pm > 0 ? mantleAcc / pm : 0;
      lrComp = addComp(ct, { fe: coreAcc, rock: cp.rock * f, ice: cp.ice * f, gas: cp.gas * f });
      base = this.mixture();
    } else {
      // Erosion strips the target's mantle first; none of the projectile is accreted.
      lrComp = stripMantle(ct, mLr);
      base = { rho: s.rho[it]!, comp: ct };
    }
    const lr = this.makeParent(mLr, lrComp, 0, base);
    this.pieces.push(lr);
    this.par[0] = 0;
    const ejecta = subComp(addComp(ct, cp), lrComp);
    const mix = this.mixture();
    const axis = this.coneAxis();
    this.addTail(0, M - mLr, this.verdict.mSlr, ejecta, mix, axis, superCat ? -1 : CONE_COS);
    return this.close(true);
  }

  /** Graze-and-merge and hit-and-run: the bodies part, and gravity decides the rest (§10.5). */
  buildSeparation(hitAndRun: boolean): boolean {
    this.reset();
    const v = this.verdict;
    const pair = this.pair;
    const g = this.h.g;
    let vOut2 = pair.vImp * pair.vImp - (v.vCr * v.vCr - v.vEsc * v.vEsc);
    if (vOut2 <= 0) return false;
    // Back out to visual contact (PHYSICS §9): it may not climb that far.
    if (pair.dC > pair.dT) vOut2 -= 2 * g * pair.M * (1 / pair.dT - 1 / pair.dC);
    if (vOut2 <= 0) return false;
    // Tangential velocity is kept, so the orbital angular momentum is exact (and a Readable-
    // scale lever arm puts nothing into spin); the normal part carries the exit speed.
    const vn = pair.v[0] * pair.n[0] + pair.v[1] * pair.n[1] + pair.v[2] * pair.n[2];
    const vt = [pair.v[0] - vn * pair.n[0], pair.v[1] - vn * pair.n[1], pair.v[2] - vn * pair.n[2]];
    const vn2 = vOut2 - v2From(vt);
    if (vn2 <= 0) return false;
    const vnOut = Math.sqrt(vn2);
    const exit = [
      vt[0]! + vnOut * pair.n[0],
      vt[1]! + vnOut * pair.n[1],
      vt[2]! + vnOut * pair.n[2],
    ];
    this.twoBodies(exit);
    if (hitAndRun) this.erodeRunner();
    return this.close(true);
  }

  /** Inelastic bounce, ε_n = 0.5, ε_t = 1 (§10.6). */
  buildBounce(): boolean {
    this.reset();
    const pair = this.pair;
    const vn = pair.v[0] * pair.n[0] + pair.v[1] * pair.n[1] + pair.v[2] * pair.n[2];
    // Approaching means vn < 0; the exit normal speed is −ε_n vn ≥ 0.
    const vnOut = vn < 0 ? -EPS_N * vn : vn;
    const exit = [
      pair.v[0] + (vnOut - vn) * pair.n[0],
      pair.v[1] + (vnOut - vn) * pair.n[1],
      pair.v[2] + (vnOut - vn) * pair.n[2],
    ];
    this.twoBodies(exit);
    return this.close(false, true);
  }

  /** Target and projectile parting with relative velocity `exit` from their contact positions. */
  private twoBodies(exit: readonly number[]): void {
    const s = this.h.bodies;
    const { it, ip, mt, mp, M, X } = this.pair;
    this.addGroups(true);
    for (const [k, idx, m] of [
      [0, it, mt],
      [1, ip, mp],
    ] as const) {
      const p = newPiece(m, true, k, true);
      p.kind = s.kind[idx]! as Kind;
      p.comp = { fe: s.fFe[idx]!, rock: s.fRock[idx]!, ice: s.fIce[idx]!, gas: s.fGas[idx]! };
      p.rho = s.rho[idx]!;
      p.rT = s.rTrue[idx]!;
      p.rC = s.rColl[idx]!;
      this.pieces.push(p);
      this.par[k] = this.pieces.length - 1;
      const gr = this.groups[k]!;
      gr.px = s.x[idx]! - X[0];
      gr.py = s.y[idx]! - X[1];
      gr.pz = s.z[idx]! - X[2];
      // In the COM frame the target moves at −(m_p/M) v and the projectile at (m_t/M) v.
      const w = k === 0 ? -mp / M : mt / M;
      gr.ux = w * exit[0]!;
      gr.uy = w * exit[1]!;
      gr.uz = w * exit[2]!;
      gr.sx = s.sx[idx]!;
      gr.sy = s.sy[idx]!;
      gr.sz = s.sz[idx]!;
    }
  }

  /** Hit-and-run projectile erosion by the reverse impact (LS12 eqs. 46–52). */
  private erodeRunner(): void {
    const s = this.h.bodies;
    const { it, ip, mt, mp } = this.pair;
    const mLr = reverseImpactRemnant(
      {
        mt,
        mp,
        rt: s.rTrue[it]!,
        rp: s.rTrue[ip]!,
        v: this.pair.vImp,
        b: this.pair.b,
        g: this.h.g,
        strength: strengthOf(s, it),
      },
      s.rho[it]!,
      strengthOf(s, ip),
    );
    if (!(mLr < mp * (1 - 1e-9))) return;
    const cp = compOf(s, ip, mp);
    const lrComp = stripMantle(cp, mLr);
    const base = { rho: s.rho[ip]!, comp: cp };
    const runner = this.makeParent(mLr, lrComp, 1, base);
    runner.kind = s.kind[ip]! as Kind;
    sizePiece(runner, this.h.scale);
    this.pieces[this.par[1]] = runner;
    const mSlr = ((3 - BETA) * (mp - mLr)) / (N_SLR * BETA);
    // The runner is stretched along its line of flight into a leading and a trailing arm
    // (DECISIONS D-57): two cones about ±t̂, whose recoils cancel on average. One cone trailing
    // away from the target would push the remnant back into it.
    this.addTail(1, mp - mLr, mSlr, subComp(cp, lrComp), base, this.pair.t, CONE_COS_RUNNER, true);
  }

  /** Ejecta axis: the outward impact normal skewed downrange by b (§10.4b). */
  private coneAxis(): [number, number, number] {
    const p = this.pair;
    const ax = p.n[0] + p.b * p.t[0];
    const ay = p.n[1] + p.b * p.t[1];
    const az = p.n[2] + p.b * p.t[2];
    const l = len(ax, ay, az);
    return [ax / l, ay / l, az / l];
  }

  /**
   * The LS12 tail of a group: rank k ≥ 2 has m_k = M_slr (k/2)^{−3/β}. The largest members
   * become massive fragments while m ≥ m_min; the rest becomes equal-mass debris (§10.4a).
   * coneCos < −0.5 means isotropic.
   */
  private addTail(
    group: number,
    mEj: number,
    mSlr: number,
    comp: Comp,
    base: { rho: number; comp: Comp },
    axis: readonly number[],
    coneCos: number,
    bipolar = false,
  ): void {
    if (!(mEj > 0)) return;
    const h = this.h;
    const s = h.bodies;
    const parent = this.pieces[this.par[group]]!;
    const f = fractions(comp);
    const rhoEj = base.rho * (uncompressed(f) / uncompressed(fractions(base.comp)));
    const mMin = Math.max(1e-4 * parent.m, h.mFloor);
    // At most half the remaining body capacity per event (§10.4a: m_min rises as N nears N_max).
    const room = Math.min(MAX_FRAGMENTS, Math.floor((s.capacity - s.n - 1) / 2));
    const kt = s.kind[this.pair.it]!;
    const kp = s.kind[this.pair.ip]!;
    let left = mEj;
    let made = 0;
    for (let k = 2; made < room; k++) {
      let m = mSlr * dpow(0.5 * k, -3 / BETA);
      if (m < mMin) break;
      if (m > left) m = left;
      const p = newPiece(m, true, group, false);
      p.comp = f;
      p.kind = mergedKind(kt, kp, m, f.gas, f.ice);
      p.rho = rhoEj;
      sizePiece(p, h.scale);
      this.pieces.push(p);
      left -= m;
      made++;
      if (!(left > 0)) break;
    }
    // Debris: grains a tenth of the diameter at the cut-off (§10.4a) [model].
    const d = h.debris;
    if (left > 1e-15 * this.pair.M) {
      const free = d.capacity - d.n;
      const want = h.debrisBudget - d.n;
      let nd = Math.min(MAX_DEBRIS, free, want > 16 ? want : 16);
      if (nd > free) nd = free;
      if (nd >= 1) {
        const dCut = 2 * dcbrt((3 * mMin) / (4 * Math.PI * rhoEj));
        const grain = 0.1 * dCut;
        // Cross-section per mass of grains of radius s: 3 / (4 s ρ).
        this.kappa = 3 / (4 * grain * rhoEj);
        const md = left / nd;
        for (let k = 0; k < nd; k++) {
          // The last particle takes the exact remainder, so the masses sum to the ejecta.
          const p = newPiece(k < nd - 1 ? md : left - (nd - 1) * md, false, group, false);
          p.comp = f;
          p.kappa = this.kappa;
          this.pieces.push(p);
        }
        left = 0;
      }
    }
    if (left > 0) {
      // No room: the remainder stays with the remnant.
      parent.m += left;
      sizePiece(parent, h.scale);
    }
    this.placeAndDraw(group, axis, coneCos, bipolar);
  }

  /**
   * Directions, placement distances and excess draws for a group's fragments and debris.
   * Massive fragments start on one shell, just clear of the largest of them, and the larger
   * excess draws go to the fragments placed farther out. With launch speeds that never fall
   * with distance (kinematics), every pair of fragments recedes from the start (§10.4c).
   * Debris keep out of the fragments' shadows, so they are not swept up at birth.
   */
  private placeAndDraw(
    group: number,
    axis: readonly number[],
    coneCos: number,
    bipolar: boolean,
  ): void {
    const rng = this.rng;
    const parent = this.pieces[this.par[group]]!;
    let rMax = 0;
    for (const p of this.pieces)
      if (!p.parent && p.group === group && !p.shed && p.massive && p.rC > rMax) rMax = p.rC;
    const back = [-axis[0]!, -axis[1]!, -axis[2]!];
    // The other side's parent, relative to this side's centre: ejecta start outside it.
    const oi = this.groups.length === 2 ? this.par[1 - group]! : -1;
    const other = oi >= 0 ? this.pieces[oi]! : null;
    const og = this.groups[1 - group];
    const gr = this.groups[group]!;
    const ox = other && og ? og.px - gr.px : 0;
    const oy = other && og ? og.py - gr.py : 0;
    const oz = other && og ? og.pz - gr.pz : 0;
    const placed: Piece[] = [];
    let arm = 0;
    for (const p of this.pieces) {
      if (p.parent || p.group !== group || p.shed) continue;
      p.x = -X_MEAN * dlog(1 - rng.next());
      let dist = GAP * (parent.rC + (p.massive ? rMax : 0));
      const ax = bipolar && (arm++ & 1) === 1 ? back : axis;
      let ok = false;
      for (let round = 0; round < 8 && !ok; round++) {
        for (let tryk = 0; tryk < 24 && !ok; tryk++) {
          this.drawDirection(p, ax, coneCos);
          ok = true;
          if (other) {
            const dx = p.ex * dist - ox;
            const dy = p.ey * dist - oy;
            const dz = p.ez * dist - oz;
            const need = GAP * (other.rC + (p.massive ? p.rC : 0));
            if (dx * dx + dy * dy + dz * dz < need * need) {
              ok = false;
              continue;
            }
          }
          for (const q of placed) {
            if (p.massive) {
              const dx = p.ex * dist - q.ex * q.dist;
              const dy = p.ey * dist - q.ey * q.dist;
              const dz = p.ez * dist - q.ez * q.dist;
              const need = GAP * (p.rC + q.rC);
              if (dx * dx + dy * dy + dz * dz < need * need) {
                ok = false;
                break;
              }
            } else {
              const c = p.ex * q.ex + p.ey * q.ey + p.ez * q.ez;
              const sn = (GAP * q.rC) / q.dist;
              if (c > 0 && c * c > 1 - sn * sn) {
                ok = false;
                break;
              }
            }
          }
        }
        if (!ok && p.massive) dist *= 1.3;
      }
      p.dist = dist;
      if (p.massive) placed.push(p);
    }
    const frag = this.launchOrder(group);
    const xs = frag.map((p) => p.x).sort((a, b) => a - b);
    frag.forEach((p, k) => {
      p.x = xs[k]!;
    });
  }

  /** A group's massive ejecta sorted by placement distance (ties in creation order). */
  private launchOrder(group: number): Piece[] {
    const idx: number[] = [];
    this.pieces.forEach((p, k) => {
      if (!p.parent && !p.shed && p.massive && p.group === group) idx.push(k);
    });
    idx.sort((a, b) => this.pieces[a]!.dist - this.pieces[b]!.dist || a - b);
    return idx.map((k) => this.pieces[k]!);
  }

  /** A unit vector within the cone about `axis`, by rejection with sqrt only. */
  private drawDirection(p: Piece, axis: readonly number[], coneCos: number): void {
    const rng = this.rng;
    for (;;) {
      const x = 2 * rng.next() - 1;
      const y = 2 * rng.next() - 1;
      const z = 2 * rng.next() - 1;
      const r2 = x * x + y * y + z * z;
      if (!(r2 > 1e-12 && r2 <= 1)) continue;
      const r = Math.sqrt(r2);
      const ex = x / r;
      const ey = y / r;
      const ez = z / r;
      if (ex * axis[0]! + ey * axis[1]! + ez * axis[2]! < coneCos) continue;
      p.ex = ex;
      p.ey = ey;
      p.ez = ez;
      return;
    }
  }

  // ------------------------------------------------------------------ closure

  /**
   * Place, set velocities, shed supercritical spin and close P, L and E (§10.4d). With
   * fragments, the speed excess is scaled down until no energy is created, and fragments are
   * returned to their parents if even that fails. Returns false if the outcome cannot close.
   */
  private close(hasFragments: boolean, bounce = false): boolean {
    for (let attempt = 0; attempt < 64; attempt++) {
      this.sFrac = 1;
      this.evaluate();
      if (this.q >= 0) return true;
      if (bounce) return false;
      if (hasFragments && this.hasLaunched()) {
        this.sFrac = 0;
        this.evaluate();
        if (this.q >= 0) {
          let lo = 0;
          let hi = 1;
          for (let k = 0; k < 30; k++) {
            const mid = 0.5 * (lo + hi);
            this.sFrac = mid;
            this.evaluate();
            if (this.q >= 0) lo = mid;
            else hi = mid;
          }
          this.sFrac = lo;
          this.evaluate();
          return this.q >= 0;
        }
        // A swirl too costly at this radius: the same outflow, drawn a little later, when the
        // cloud is wide enough to carry the angular momentum. Only then are fragments returned.
        if (this.swirled && this.spread < MAX_SPREAD) {
          this.spread *= 1.3;
          continue;
        }
        if (!this.returnSmallest()) return false;
        continue;
      }
      return false;
    }
    return false;
  }

  private hasLaunched(): boolean {
    for (const p of this.pieces) if (!p.parent && !p.shed) return true;
    return false;
  }

  /** Return the smallest ejecta to their parents: half the debris, else the lightest fragment. */
  private returnSmallest(): boolean {
    const debris = this.pieces.filter((p) => !p.massive && !p.parent && !p.shed);
    let back: Piece[];
    if (debris.length > 0) {
      back = debris.slice(0, Math.max(1, debris.length >> 1));
    } else {
      let best: Piece | null = null;
      for (const p of this.pieces) if (!p.parent && !p.shed && (!best || p.m < best.m)) best = p;
      if (!best) return false;
      back = [best];
    }
    for (const p of back) {
      const parent = this.pieces[this.par[p.group]]!;
      const total = parent.m + p.m;
      const cp = scaleComp(parent.comp, parent.m);
      const cb = scaleComp(p.comp, p.m);
      parent.comp = fractions(addComp(cp, cb));
      parent.m = total;
      if (parent.kind !== Kind.Gas && parent.kind !== Kind.Star && p.massive)
        parent.rho = (parent.rho * (total - p.m) + p.rho * p.m) / total;
      sizePiece(parent, this.h.scale);
    }
    const drop = new Set(back);
    const keep = this.pieces.filter((p) => !drop.has(p));
    this.reindex(keep);
    return true;
  }

  private reindex(keep: Piece[]): void {
    this.pieces = keep;
    this.par = [-1, -1];
    keep.forEach((p, k) => {
      if (p.parent) this.par[p.group] = k;
    });
  }

  /**
   * Positions and velocities at the current s, then shedding, then q. Every piece's state is
   * in the COM frame.
   */
  private evaluate(): void {
    // Shed parcels from a previous evaluation are rebuilt from scratch.
    const unshed = this.pieces.filter((p) => !p.shed);
    if (unshed.length !== this.pieces.length) {
      for (let k = 0; k < 2; k++) {
        const pi = this.par[k];
        if (pi < 0) continue;
        const parent = this.pieces[pi]!;
        if (parent.mPost > 0 && parent.m === parent.mPost) {
          parent.m = parent.mPre;
        } else {
          for (const p of this.pieces) if (p.shed && p.group === k) parent.m += p.m;
        }
        parent.mPre = 0;
        parent.mPost = 0;
        sizePiece(parent, this.h.scale);
      }
      this.reindex(unshed);
    }
    this.mShed = 0;
    this.omega = [0, 0, 0];
    this.omegaV = [0, 0, 0];
    this.kinematics();
    this.closeL();
    this.swirled = this.swirl();
    if (this.swirled) {
      this.kinematics();
      this.closeL();
    }
    for (let k = 0; k < this.groups.length; k++) {
      if (this.shed(k)) {
        this.kinematics();
        this.closeL();
      }
    }
    this.q = this.pair.ePre - this.energyPost();
  }

  /**
   * Launch speeds (§10.4b), placement (§10.4c) and momentum (group by group). With `virtual`,
   * the ejecta sit at their true distances with the matching true-distance speeds instead: the
   * same outcome at virtual true contact, used only to measure Readable scale's lever arm (D-55).
   */
  private kinematics(virtual = false): void {
    const g = this.h.g;
    const s = this.sFrac;
    for (let k = 0; k < this.groups.length; k++) {
      const gr = this.groups[k]!;
      const parent = this.pieces[this.par[k]]!;
      const gm = g * parent.m;
      // The parent may have grown since placement (mass returned to it), or the closure may
      // have widened the shell: either way it moves out as a whole, which keeps every
      // clearance between ejecta.
      let f = this.spread;
      for (const p of this.pieces) {
        if (p.group !== k || p.parent || p.shed) continue;
        const need = GAP * (parent.rC + p.rC);
        if (need > f * p.dist) f = need / p.dist;
      }
      for (const p of this.pieces) {
        if (p.group !== k || p.parent) continue;
        if (p.shed) {
          p.w = p.vOrb;
          continue;
        }
        // Physical launch speed at true distance, carried out to the drawn distance by
        // energy conservation (PHYSICS §9). True scale: v_esc(r)(1 + sX).
        const dist = f * p.dist;
        p.dTrue = GAP * (parent.rT + p.rT) * (dist / (GAP * (parent.rC + p.rC)));
        const e = 1 + s * p.x;
        p.w = Math.sqrt(2 * gm * ((e * e - 1) / p.dTrue + 1 / dist));
      }
      // A fragment is never slower than one on an inner shell, so none catches another.
      let inner = 0;
      let run = 0;
      let shell = -1;
      for (const p of this.launchOrder(k)) {
        if (p.dist > shell) {
          inner = run;
          shell = p.dist;
        }
        if (p.w < inner) p.w = inner;
        if (p.w > run) run = p.w;
      }
      let mg = 0;
      let dx = 0;
      let dy = 0;
      let dz = 0;
      let wx = 0;
      let wy = 0;
      let wz = 0;
      for (const p of this.pieces) {
        if (p.group !== k) continue;
        mg += p.m;
        if (p.parent) continue;
        let dd = p.shed ? p.dist : f * p.dist;
        let w = p.w;
        if (virtual && !p.shed) {
          const wv2 = w * w + 2 * gm * (1 / p.dTrue - 1 / dd);
          w = wv2 > 0 ? Math.sqrt(wv2) : 0;
          dd = p.dTrue;
        }
        const ux = p.shed ? p.tx * w : p.ex * w;
        const uy = p.shed ? p.ty * w : p.ey * w;
        const uz = p.shed ? p.tz * w : p.ez * w;
        p.ux = ux;
        p.uy = uy;
        p.uz = uz;
        p.px = p.ex * dd;
        p.py = p.ey * dd;
        p.pz = p.ez * dd;
        dx += p.m * p.px;
        dy += p.m * p.py;
        dz += p.m * p.pz;
        wx += p.m * ux;
        wy += p.m * uy;
        wz += p.m * uz;
      }
      // The parent recoils so the group keeps its momentum and its centre of mass.
      const ppx = gr.px - dx / mg;
      const ppy = gr.py - dy / mg;
      const ppz = gr.pz - dz / mg;
      const pux = gr.ux - wx / mg;
      const puy = gr.uy - wy / mg;
      const puz = gr.uz - wz / mg;
      for (const p of this.pieces) {
        if (p.group !== k) continue;
        if (p.parent) {
          p.px = ppx;
          p.py = ppy;
          p.pz = ppz;
          p.ux = pux;
          p.uy = puy;
          p.uz = puz;
        } else {
          p.px += ppx;
          p.py += ppy;
          p.pz += ppz;
          p.ux += pux;
          p.uy += puy;
          p.uz += puz;
        }
      }
    }
    if (!virtual) this.part();
    // The swirl (zero unless the remnant would spin past breakup): Ω × x for every piece but
    // shed parcels, which carry their own angular momentum and sit at drawn distances in both
    // layouts.
    const w = virtual ? this.omegaV : this.omega;
    if (w[0] !== 0 || w[1] !== 0 || w[2] !== 0) {
      for (const p of this.pieces) {
        if (p.shed) continue;
        p.ux += w[1] * p.pz - w[2] * p.py;
        p.uy += w[2] * p.px - w[0] * p.pz;
        p.uz += w[0] * p.py - w[1] * p.px;
      }
    }
    // Rounding residuals go to the main remnant (§10.4d step 1).
    let px = 0;
    let py = 0;
    let pz = 0;
    let mx = 0;
    let my = 0;
    let mz = 0;
    for (const p of this.pieces) {
      px += p.m * p.ux;
      py += p.m * p.uy;
      pz += p.m * p.uz;
      mx += p.m * p.px;
      my += p.m * p.py;
      mz += p.m * p.pz;
    }
    const lr = this.pieces[this.par[0]]!;
    lr.ux -= px / lr.m;
    lr.uy -= py / lr.m;
    lr.uz -= pz / lr.m;
    lr.px -= mx / lr.m;
    lr.py -= my / lr.m;
    lr.pz -= mz / lr.m;
  }

  /** Orbital angular momentum of the pieces about the centre of mass. */
  private orbitalL(): [number, number, number] {
    let lx = 0;
    let ly = 0;
    let lz = 0;
    for (const p of this.pieces) {
      lx += p.m * (p.py * p.uz - p.pz * p.uy);
      ly += p.m * (p.pz * p.ux - p.px * p.uz);
      lz += p.m * (p.px * p.uy - p.py * p.ux);
    }
    return [lx, ly, lz];
  }

  /** Angular momentum: the residual about the COM becomes the main remnant's spin (§10.4d). */
  private closeL(): void {
    const [lx, ly, lz] = this.orbitalL();
    this.leverArm(lx, ly, lz);
    const L = this.pair.lPre;
    let sx = L[0] - this.dL[0] - lx;
    let sy = L[1] - this.dL[1] - ly;
    let sz = L[2] - this.dL[2] - lz;
    if (this.groups.length === 2) {
      const g1 = this.groups[1]!;
      const p1 = this.pieces[this.par[1]]!;
      p1.sx = g1.sx;
      p1.sy = g1.sy;
      p1.sz = g1.sz;
      sx -= g1.sx;
      sy -= g1.sy;
      sz -= g1.sz;
    }
    const lr = this.pieces[this.par[0]]!;
    lr.sx = sx;
    lr.sy = sy;
    lr.sz = sz;
  }

  /**
   * Readable scale (DECISIONS D-55): the angular momentum this outcome would not have at true
   * contact, booked to the ledger so that the remnants spin as they would in True scale.
   * A single-remnant outcome inherits the pair's orbital angular momentum, measured at the
   * drawn contact distance d_c; at true contact the same impact (speed v_imp, the same b) has
   * μ d_t v_imp b. Ejecta are compared with the same outcome laid out at true distances.
   * Two-body outcomes keep their orbital angular momentum exactly, so only ejecta contribute.
   * (lx, ly, lz) is the drawn outcome's orbital angular momentum.
   */
  private leverArm(lx: number, ly: number, lz: number): void {
    const d = this.dL;
    d[0] = 0;
    d[1] = 0;
    d[2] = 0;
    if (!this.h.scale.readable) return;
    const p = this.pair;
    if (this.groups.length === 1) {
      const { r, v, n, t, mu } = p;
      const lv = mu * p.dT * p.vImp * p.b;
      d[0] = mu * (r[1] * v[2] - r[2] * v[1]) - lv * (n[1] * t[2] - n[2] * t[1]);
      d[1] = mu * (r[2] * v[0] - r[0] * v[2]) - lv * (n[2] * t[0] - n[0] * t[2]);
      d[2] = mu * (r[0] * v[1] - r[1] * v[0]) - lv * (n[0] * t[1] - n[1] * t[0]);
    }
    if (!this.hasLaunched()) return;
    this.kinematics(true);
    const lv = this.orbitalL();
    this.kinematics(false);
    // The drawn ejecta carry (l − l_v) more than the virtual ones; the remnant spins as in the
    // virtual outcome, so the ledger holds the difference with the opposite sign.
    d[0] -= lx - lv[0];
    d[1] -= ly - lv[1];
    d[2] -= lz - lv[2];
  }

  /**
   * Ejecta carry what the remnant cannot hold (§10.4d): if the main remnant would spin past
   * breakup, the whole outcome is given a rigid rotation Ω about the centre of mass that takes
   * the excess, leaving the remnant at 0.95 L_crit. A rigid rotation adds no momentum, keeps
   * the centre of mass, and makes no pair approach. Ω is sized separately at drawn and virtual
   * true distances, so both carry the same angular momentum (D-55). Returns true if set.
   */
  private swirl(): boolean {
    if (!this.hasLaunched()) return false;
    const g = this.h.g;
    const lr = this.pieces[this.par[0]]!;
    const S = len(lr.sx, lr.sy, lr.sz);
    const crit = kindInfo(lr.kind).kI * Math.sqrt(g * lr.m * lr.m * lr.m * lr.rT);
    if (!(S > crit)) return false;
    const f = (S - 0.95 * crit) / S;
    const dl = [f * lr.sx, f * lr.sy, f * lr.sz] as const;
    const iD = this.solveSwirl(dl, this.omega);
    if (!iD) return false;
    if (this.h.scale.readable) {
      this.kinematics(true);
      if (!this.solveSwirl(dl, this.omegaV)) this.omegaV = [0, 0, 0];
    } else {
      this.omegaV = this.omega;
    }
    return true;
  }

  /**
   * Two sides start apart: if recoil or a widened shell left anything of one side inside a
   * massive piece of the other, the sides move apart along the line between their centres,
   * each by its partner's mass fraction, which keeps the centre of mass and momentum. The
   * energy this takes is closed like any other (§10.4d). Only the drawn layout moves: the
   * spin comes from virtual true contact (D-55), so it does not depend on this.
   */
  private part(): void {
    if (this.groups.length !== 2 || this.par[1] < 0) return;
    const g0 = this.groups[0]!;
    const g1 = this.groups[1]!;
    let ex = g1.px - g0.px;
    let ey = g1.py - g0.py;
    let ez = g1.pz - g0.pz;
    const el = len(ex, ey, ez);
    if (!(el > 0)) return;
    ex /= el;
    ey /= el;
    ez /= el;
    let m0 = 0;
    let m1 = 0;
    for (const p of this.pieces) {
      if (p.group === 0) m0 += p.m;
      else m1 += p.m;
    }
    let total = 0;
    for (let round = 0; round < 8; round++) {
      // Smallest relative shift δ along ê that clears every overlapping cross pair.
      let delta = 0;
      for (const a of this.pieces) {
        if (a.group !== 0) continue;
        for (const b of this.pieces) {
          if (b.group !== 1 || (!a.massive && !b.massive)) continue;
          const need = GAP * ((a.massive ? a.rC : 0) + (b.massive ? b.rC : 0));
          const rx = b.px - a.px;
          const ry = b.py - a.py;
          const rz = b.pz - a.pz;
          const r2 = rx * rx + ry * ry + rz * rz;
          if (r2 >= need * need) continue;
          const re = rx * ex + ry * ey + rz * ez;
          const d = -re + Math.sqrt(re * re - r2 + need * need);
          if (d > delta) delta = d;
        }
      }
      if (!(delta > 0)) break;
      // A hair beyond the root, so rounding cannot leave the pair touching.
      delta *= 1 + 1e-9;
      total += delta;
      const d0 = (-m1 / (m0 + m1)) * delta;
      const d1 = (m0 / (m0 + m1)) * delta;
      for (const p of this.pieces) {
        const d = p.group === 0 ? d0 : d1;
        p.px += d * ex;
        p.py += d * ey;
        p.pz += d * ez;
      }
    }
    this.parted = total;
  }

  /**
   * Ω = I⁻¹ ΔL for the inertia tensor of the swirling pieces about the centre of mass, at their
   * current positions (Cramer's rule). Returns false if the tensor is singular.
   */
  private solveSwirl(dl: readonly number[], out: [number, number, number]): boolean {
    let ixx = 0;
    let iyy = 0;
    let izz = 0;
    let ixy = 0;
    let ixz = 0;
    let iyz = 0;
    for (const p of this.pieces) {
      if (p.shed) continue;
      const { m, px: x, py: y, pz: z } = p;
      ixx += m * (y * y + z * z);
      iyy += m * (x * x + z * z);
      izz += m * (x * x + y * y);
      ixy -= m * x * y;
      ixz -= m * x * z;
      iyz -= m * y * z;
    }
    const det =
      ixx * (iyy * izz - iyz * iyz) - ixy * (ixy * izz - iyz * ixz) + ixz * (ixy * iyz - iyy * ixz);
    const scale = ixx + iyy + izz;
    if (!(Math.abs(det) > 1e-12 * scale * scale * scale)) return false;
    const [a, b, c] = dl as [number, number, number];
    out[0] =
      (a * (iyy * izz - iyz * iyz) - ixy * (b * izz - iyz * c) + ixz * (b * iyz - iyy * c)) / det;
    out[1] =
      (ixx * (b * izz - iyz * c) - a * (ixy * izz - iyz * ixz) + ixz * (ixy * c - b * ixz)) / det;
    out[2] =
      (ixx * (iyy * c - b * iyz) - ixy * (ixy * c - b * ixz) + a * (ixy * iyz - iyy * ixz)) / det;
    return true;
  }

  /**
   * Rotational shedding (§10.7): while a parent spins faster than √(GM/R³), mass goes into
   * prograde orbit at 1.05× touching distance, as one moonlet if it is at least m_min, else as
   * a ring of debris. Returns true if anything was shed.
   */
  private shed(group: number): boolean {
    const h = this.h;
    const g = h.g;
    const pi = this.par[group];
    if (pi < 0) return false;
    const p = this.pieces[pi]!;
    if (p.kind === Kind.Star || p.kind === Kind.BlackHole) return false;
    const S = len(p.sx, p.sy, p.sz);
    const kI = kindInfo(p.kind).kI;
    const lCrit = (m: number, r: number): number => kI * Math.sqrt(g * m * m * m * r);
    if (!(S > lCrit(p.m, p.rT))) return false;
    const s = h.bodies;
    const d = h.debris;
    const mMin = Math.max(1e-4 * p.m, h.mFloor);
    const scratch = { ...p };
    // Angular momentum one unit of shed mass carries at the parcel radius, for parent mass m.
    const carry = (dm: number): number => {
      scratch.m = p.m - dm;
      sizePiece(scratch, h.scale);
      const moon = dm >= mMin && s.n < s.capacity - 1;
      const rMoon = moon ? dcbrt((3 * dm) / (4 * Math.PI * p.rho)) : 0;
      const rCm = moon ? collisionRadius(p.kind, dm, rMoon, h.scale) : 0;
      const r = SHED_GAP * (scratch.rC + rCm);
      // The parcel and the parent orbit their common centre: L = μ r v with μ = dm (1 − dm/m).
      return Math.sqrt(g * p.m * r) * dm * (1 - dm / p.m) - (S - lCrit(scratch.m, scratch.rT));
    };
    let lo = 0;
    let hi = 0.5 * p.m;
    if (carry(hi) < 0) {
      lo = hi; // cannot shed enough: shed the cap
    } else {
      for (let k = 0; k < 60; k++) {
        const mid = 0.5 * (lo + hi);
        if (carry(mid) >= 0) hi = mid;
        else lo = mid;
      }
      lo = hi;
    }
    const dm = lo;
    if (!(dm > 0)) return false;
    const moon = dm >= mMin && s.n < s.capacity - 1;
    const nd = moon ? 0 : Math.min(SHED_DEBRIS, d.capacity - d.n - this.countDebris());
    if (!moon && nd < 2) return false;
    // Equatorial basis about the spin axis.
    const ax = p.sx / S;
    const ay = p.sy / S;
    const az = p.sz / S;
    let e1x = -ay;
    let e1y = ax;
    let e1z = 0;
    if (e1x * e1x + e1y * e1y < 1e-6) {
      e1x = 0;
      e1y = -az;
      e1z = ay;
    }
    const e1 = len(e1x, e1y, e1z);
    e1x /= e1;
    e1y /= e1;
    e1z /= e1;
    const e2x = ay * e1z - az * e1y;
    const e2y = az * e1x - ax * e1z;
    const e2z = ax * e1y - ay * e1x;
    p.mPre = p.m;
    p.m -= dm;
    p.mPost = p.m;
    sizePiece(p, h.scale);
    // The smaller parent pulls its fragment shell in: the moonlet's clearance is checked
    // against the layout it will actually join.
    if (moon) this.kinematics();
    const count = moon ? 1 : nd;
    const mEach = dm / count;
    const mLast = dm - (count - 1) * mEach;
    // A moonlet starts clear of every ejected fragment: the first of 24 phases around the
    // equator that is clear, moving out by 1.3× if none is (the same rule as §10.4c).
    let phase = 0;
    let grow = 1;
    if (moon) {
      const rM = collisionRadius(p.kind, dm, dcbrt((3 * dm) / (4 * Math.PI * p.rho)), h.scale);
      const base = SHED_GAP * (p.rC + rM);
      let clear = false;
      for (let round = 0; round < 8 && !clear; round++) {
        const dist = base * grow;
        for (let k = 0; k < 24 && !clear; k++) {
          const ang = (2 * Math.PI * k) / 24;
          const c = dcos(ang);
          const sn = dsin(ang);
          const mx = p.px + dist * (c * e1x + sn * e2x);
          const my = p.py + dist * (c * e1y + sn * e2y);
          const mz = p.pz + dist * (c * e1z + sn * e2z);
          clear = true;
          for (const q of this.pieces) {
            // Clear of this side's fragments and of everything massive on the other side.
            if (!q.massive || (q.group === group && (q.parent || q.shed))) continue;
            const need = GAP * (rM + q.rC);
            const dx = q.px - mx;
            const dy = q.py - my;
            const dz = q.pz - mz;
            if (dx * dx + dy * dy + dz * dz < need * need) {
              clear = false;
              break;
            }
          }
          if (clear) phase = ang;
        }
        if (!clear) grow *= 1.3;
      }
    }
    for (let k = 0; k < count; k++) {
      const q = newPiece(k < count - 1 ? mEach : mLast, moon, group, false);
      q.shed = true;
      q.comp = p.comp;
      if (moon) {
        q.kind = p.kind;
        q.rho = p.rho;
        sizePiece(q, h.scale);
      } else {
        q.kappa = this.kappa > 0 ? this.kappa : 3 / (4 * (1e3 / AU_M) * p.rho);
      }
      const ang = phase + (2 * Math.PI * k) / count;
      const c = dcos(ang);
      const sn = dsin(ang);
      q.ex = c * e1x + sn * e2x;
      q.ey = c * e1y + sn * e2y;
      q.ez = c * e1z + sn * e2z;
      // Prograde: spin axis × radial direction.
      q.tx = ay * q.ez - az * q.ey;
      q.ty = az * q.ex - ax * q.ez;
      q.tz = ax * q.ey - ay * q.ex;
      q.dist = SHED_GAP * (p.rC + q.rC) * grow;
      q.vOrb = Math.sqrt((g * (p.m + dm)) / q.dist);
      this.pieces.push(q);
    }
    this.mShed += dm;
    return true;
  }

  private countDebris(): number {
    let n = 0;
    for (const p of this.pieces) if (!p.massive) n++;
    return n;
  }

  /**
   * Post-event energy over the same terms as ePre: kinetic (COM frame), mutual potential of
   * the pieces (massive pairs, debris with massive pieces), spin, self-binding, and the change
   * of potential energy with third bodies.
   */
  private energyPost(): number {
    const h = this.h;
    const g = h.g;
    const soft = h.soft;
    const s = h.bodies;
    const P = this.pieces;
    let ke = 0;
    let pe = 0;
    let spin = 0;
    let self = 0;
    for (let a = 0; a < P.length; a++) {
      const p = P[a]!;
      ke += 0.5 * p.m * (p.ux * p.ux + p.uy * p.uy + p.uz * p.uz);
      if (!p.massive) continue;
      self += (-0.6 * g * p.m * p.m) / p.rT;
      if (p.parent) {
        const I = kindInfo(p.kind).kI * p.m * p.rT * p.rT;
        if (I > 0) spin += (p.sx * p.sx + p.sy * p.sy + p.sz * p.sz) / (2 * I);
      }
      let row = 0;
      for (let b = 0; b < P.length; b++) {
        if (b === a) continue;
        const q = P[b]!;
        if (q.massive && b < a) continue; // massive pairs once
        const dx = q.px - p.px;
        const dy = q.py - p.py;
        const dz = q.pz - p.pz;
        const e = soft * (p.rT + q.rT);
        row += q.m / Math.sqrt(dx * dx + dy * dy + dz * dz + e * e);
      }
      pe -= g * p.m * row;
    }
    // Third bodies: the change only, per body, to keep the cancellation local.
    const { it, ip, mt, mp, X } = this.pair;
    let dThird = 0;
    for (const k of this.pair.third) {
      const xk = s.x[k]! - X[0];
      const yk = s.y[k]! - X[1];
      const zk = s.z[k]! - X[2];
      const rk = s.rTrue[k]!;
      let post = 0;
      for (const p of P) {
        const dx = xk - p.px;
        const dy = yk - p.py;
        const dz = zk - p.pz;
        const e = soft * (rk + p.rT);
        post += p.m / Math.sqrt(dx * dx + dy * dy + dz * dz + e * e);
      }
      const et = soft * (rk + s.rTrue[it]!);
      const ep = soft * (rk + s.rTrue[ip]!);
      const dt = len(s.x[k]! - s.x[it]!, s.y[k]! - s.y[it]!, s.z[k]! - s.z[it]!, et);
      const dp = len(s.x[k]! - s.x[ip]!, s.y[k]! - s.y[ip]!, s.z[k]! - s.z[ip]!, ep);
      dThird += -g * s.m[k]! * (post - mt / dt - mp / dp);
    }
    return ke + pe + spin + self + dThird;
  }

  // ------------------------------------------------------------------ commit

  commit(regime: Regime, t: number): CollisionEvent {
    const h = this.h;
    const s = h.bodies;
    const d = h.debris;
    const g = h.g;
    const pair = this.pair;
    const { it, ip, X, V } = pair;
    const idA = s.id[it]!;
    const idB = s.id[ip]!;
    const flagsT = s.flags[it]!;
    const flagsP = s.flags[ip]!;
    const dampT = s.damage[it]!;
    const dampP = s.damage[ip]!;
    // Impact point: the touching point on the line of centres at contact.
    const fc = s.rColl[it]! / (s.rColl[it]! + s.rColl[ip]!);
    const xm = s.x[it]! + fc * pair.r[0];
    const ym = s.y[it]! + fc * pair.r[1];
    const zm = s.z[it]! + fc * pair.r[2];
    const heatIn = s.heat[it]! + s.heat[ip]! + this.q;
    let mMassive = 0;
    for (const p of this.pieces) if (p.massive) mMassive += p.m;
    // Debris energy, momentum and angular momentum leave the massive books (PHYSICS §7).
    const L = h.ledger;
    L.lxR += this.dL[0];
    L.lyR += this.dL[1];
    L.lzR += this.dL[2];
    let nDebris = 0;
    let mDebris = 0;
    // Up to 256 particles go to the books: compensated sums keep the totals to one rounding.
    const sm = new Sum();
    const spx = new Sum();
    const spy = new Sum();
    const spz = new Sum();
    const slx = new Sum();
    const sly = new Sum();
    const slz = new Sum();
    const se = new Sum();
    const products: number[] = [];
    const two = this.groups.length === 2 && this.par[1] >= 0;
    for (const p of this.pieces) {
      const x = X[0] + p.px;
      const y = X[1] + p.py;
      const z = X[2] + p.pz;
      const vx = V[0] + p.ux;
      const vy = V[1] + p.uy;
      const vz = V[2] + p.uz;
      if (!p.massive) {
        const k = d.push();
        if (k < 0) continue; // capacity was checked; unreachable in practice
        d.x[k] = x;
        d.y[k] = y;
        d.z[k] = z;
        d.vx[k] = vx;
        d.vy[k] = vy;
        d.vz[k] = vz;
        d.m[k] = p.m;
        d.kappa[k] = p.kappa;
        d.flags[k] = DebrisFlag.Born;
        sm.add(p.m);
        spx.add(p.m * vx);
        spy.add(p.m * vy);
        spz.add(p.m * vz);
        slx.add(p.m * (y * vz - z * vy));
        sly.add(p.m * (z * vx - x * vz));
        slz.add(p.m * (x * vy - y * vx));
        // KE + PE with every massive body after the event.
        let pe = 0;
        for (const q of this.pieces) {
          if (!q.massive) continue;
          const dx = q.px - p.px;
          const dy = q.py - p.py;
          const dz = q.pz - p.pz;
          const e = h.soft * q.rT;
          pe += q.m / Math.sqrt(dx * dx + dy * dy + dz * dz + e * e);
        }
        for (const k3 of pair.third) {
          const dx = s.x[k3]! - x;
          const dy = s.y[k3]! - y;
          const dz = s.z[k3]! - z;
          const e = h.soft * s.rTrue[k3]!;
          pe += s.m[k3]! / Math.sqrt(dx * dx + dy * dy + dz * dz + e * e);
        }
        se.add(0.5 * p.m * (vx * vx + vy * vy + vz * vz) - g * p.m * pe);
        nDebris++;
        mDebris += p.m;
      }
    }
    if (nDebris > 0) {
      L.mD += sm.value;
      L.pxD += spx.value;
      L.pyD += spy.value;
      L.pzD += spz.value;
      L.lxD += slx.value;
      L.lyD += sly.value;
      L.lzD += slz.value;
      L.eDebris += se.value;
    }
    // Massive pieces: the main remnant takes the target's slot; a surviving projectile keeps its
    // own; fragments and moonlets get new slots after the projectile's slot is freed.
    const write = (k: number, p: Piece): void => {
      s.x[k] = X[0] + p.px;
      s.y[k] = X[1] + p.py;
      s.z[k] = X[2] + p.pz;
      s.vx[k] = V[0] + p.ux;
      s.vy[k] = V[1] + p.uy;
      s.vz[k] = V[2] + p.uz;
      s.m[k] = p.m;
      s.kind[k] = p.kind;
      const info = kindInfo(p.kind);
      s.cohesion[k] = info.cohesion;
      s.kI[k] = info.kI;
      s.fFe[k] = p.comp.fe;
      s.fRock[k] = p.comp.rock;
      s.fIce[k] = p.comp.ice;
      s.fGas[k] = p.comp.gas;
      s.rho[k] = p.rho;
      s.rTrue[k] = p.rT;
      s.rColl[k] = p.rC;
      s.sx[k] = p.sx;
      s.sy[k] = p.sy;
      s.sz[k] = p.sz;
      s.heat[k] = mMassive > 0 ? heatIn * (p.m / mMassive) : 0;
      s.phi[k] = 0;
    };
    const lr = this.pieces[this.par[0]]!;
    write(it, lr);
    s.damage[it] = dampT;
    s.flags[it] = flagsT | (regime === Regime.Bounce ? 0 : Flag.Remnant);
    if (two) {
      const runner = this.pieces[this.par[1]]!;
      write(ip, runner);
      s.damage[ip] = dampP;
      s.flags[ip] = flagsP;
    } else {
      s.remove(ip);
    }
    for (const p of this.pieces) {
      if (!p.massive || p.parent) continue;
      const k = s.push();
      write(k, p);
      s.flags[k] = Flag.Fragment;
      products.push(s.id[k]!);
    }
    return {
      type: 'collision',
      t,
      regime,
      idA,
      idB,
      bGone: !two,
      mA: pair.mt,
      mB: pair.mp,
      vImp: pair.vImp,
      vEsc: this.verdict.vEsc,
      b: pair.b,
      qR: this.verdict.qR,
      qStar: this.verdict.qPrime,
      mLr: lr.m,
      x: xm,
      y: ym,
      z: zm,
      q: this.q,
      absorbed: false,
      products,
      nDebris,
      mDebris,
      mShed: this.mShed,
    };
  }
}
