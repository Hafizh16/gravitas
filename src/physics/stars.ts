/**
 * Stars, light and temperature (PHYSICS §14): main-sequence approximations, habitable zone,
 * equilibrium temperature. Masses in M☉, luminosities in L☉, distances in AU.
 */
import { dpow } from './dmath';
import { Kind } from './bodies';
import type { BodyStore } from './state';
import { AU_M, L_SUN_W, SIGMA_SB, T_SUN_K } from './units';

/** Main sequence, as specified: L = L☉ M^3.5 (PHYSICS §14.1). */
export function stellarLuminosity(m: number): number {
  return dpow(m, 3.5);
}

/** T_eff = T☉ (L/R²)^{1/4} = 5772 K · M^0.475 with R = R☉ M^0.8. */
export function effectiveTemperature(m: number): number {
  return T_SUN_K * dpow(m, 0.475);
}

/** Luminosity of body i in L☉: stars by the mass law, everything else 0 (accretion is M5). */
export function luminosityOf(s: BodyStore, i: number): number {
  return s.kind[i] === Kind.Star ? stellarLuminosity(s.m[i]!) : 0;
}

/** Kasting, Whitmire & Reynolds (1993) flux limits, S_eff in units of the solar constant. */
export const HZ_S_INNER = 1.1;
export const HZ_S_OUTER = 0.53;

/** Single-star habitable zone, AU (PHYSICS §14.3). */
export function habitableZone(lum: number): { inner: number; outer: number } {
  return { inner: Math.sqrt(lum / HZ_S_INNER), outer: Math.sqrt(lum / HZ_S_OUTER) };
}

/**
 * T_eq for flux 1 L☉/AU² and albedo 0: [L☉ / (16 π σ AU²)]^{1/4} = 278.33 K. A fourth root is
 * two square roots, which keeps it deterministic.
 */
export const T_EQ_1AU = Math.sqrt(Math.sqrt(L_SUN_W / (16 * Math.PI * SIGMA_SB * AU_M * AU_M)));

/** T_eq = 278.33 K · [(1 − A) Σ L_i/d_i²]^{1/4} (PHYSICS §14.4); flux in L☉/AU². */
export function equilibriumTemperature(flux: number, albedo: number): number {
  return T_EQ_1AU * Math.sqrt(Math.sqrt((1 - albedo) * flux));
}

/** Stellar flux at body i, Σ L_j/d_ij² over the other bodies, in L☉/AU². */
export function fluxAt(s: BodyStore, i: number): number {
  let f = 0;
  for (let j = 0; j < s.n; j++) {
    if (j === i || s.kind[j] !== Kind.Star) continue;
    const dx = s.x[j]! - s.x[i]!;
    const dy = s.y[j]! - s.y[i]!;
    const dz = s.z[j]! - s.z[i]!;
    f += stellarLuminosity(s.m[j]!) / (dx * dx + dy * dy + dz * dz);
  }
  return f;
}

/** Bond albedo by surface state (PHYSICS §14.5) [model; Solar System analogues]. */
export const ALBEDO = {
  ice: 0.6,
  ocean: 0.3,
  rock: 0.12,
  lava: 0.1,
  gas: 0.34,
} as const;
