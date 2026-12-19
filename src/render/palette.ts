/**
 * Surface colours by kind and physical state (DESIGN §4.6, DECISIONS D-33). Reflectance colours
 * are linear sRGB. Gas giants follow the Sudarsky classes by equilibrium temperature, with cold
 * (< 70 K) giants showing methane absorption (Uranus, Neptune) instead of ammonia-cloud bands.
 */
import { Kind } from '../physics/bodies';
import { linearRgb } from '../ui/tokens';

export interface SurfaceLook {
  colA: [number, number, number];
  colB: [number, number, number];
  /** Band contrast for gas giants, 0–1. */
  contrast: number;
  /** Number of zonal bands (frequency in sin(z · bands)). */
  bands: number;
}

const L = linearRgb;

export function surfaceLook(
  kind: number,
  teq: number,
  comp: ArrayLike<number>,
  o = 0,
): SurfaceLook {
  const fFe = comp[o] ?? 0;
  const fIce = comp[o + 2] ?? 0;
  switch (kind) {
    case Kind.Gas: {
      if (teq < 50) return { colA: L('#7E9AD6'), colB: L('#5C78BC'), contrast: 0.18, bands: 10 };
      if (teq < 70) return { colA: L('#B7DDE2'), colB: L('#9CC6D1'), contrast: 0.12, bands: 10 };
      if (teq < 150) {
        // Class I, ammonia clouds; band contrast grows with temperature (Saturn muted, Jupiter not).
        const c = Math.min(0.85, Math.max(0.2, (teq - 60) / 60));
        return { colA: L('#E6D8BB'), colB: L('#A97E58'), contrast: c, bands: 22 };
      }
      if (teq < 350) return { colA: L('#F1F0EA'), colB: L('#CFCDC2'), contrast: 0.3, bands: 18 };
      if (teq < 900) return { colA: L('#5E93D2'), colB: L('#3C6BAE'), contrast: 0.25, bands: 14 };
      if (teq < 1400) return { colA: L('#3D3538'), colB: L('#2A2326'), contrast: 0.3, bands: 14 };
      return { colA: L('#BDB5AC'), colB: L('#8F877F'), contrast: 0.35, bands: 14 };
    }
    case Kind.Ocean:
      return { colA: L('#1F3D5E'), colB: L('#6D6553'), contrast: 0, bands: 0 };
    case Kind.Ice:
      return { colA: L('#E4EBEE'), colB: L('#8FA6B3'), contrast: 0, bands: 0 };
    case Kind.Comet:
      return { colA: L('#4B4642'), colB: L('#35312E'), contrast: 0, bands: 0 };
    case Kind.BlackHole:
      return { colA: [0, 0, 0], colB: [0, 0, 0], contrast: 0, bands: 0 };
    default: {
      // Rocky: iron darkens, ice brightens the regolith.
      const k = 1 - 0.6 * Math.max(0, fFe - 0.3) + 0.8 * fIce;
      const a = L('#948A7E').map((v) => v * k) as [number, number, number];
      const b = L('#5D554D').map((v) => v * k) as [number, number, number];
      return { colA: a, colB: b, contrast: 0, bands: 0 };
    }
  }
}

/**
 * Display exposure for reflected light: proportional to S^{1/4} (so brightness tracks
 * equilibrium temperature), 0.85 at Earth's flux, capped below 1 so that only emitters bloom.
 */
export function exposure(flux: number): number {
  return Math.min(0.95, 0.85 * Math.sqrt(Math.sqrt(flux)));
}
