/**
 * Procedural background sky (DESIGN §4.6, DECISIONS D-22): set dressing, but physically
 * coloured. Spectral types follow the mix of naked-eye stars; colours come from the blackbody
 * LUT; brightness follows a magnitude distribution N(<m) ∝ 10^{0.5 m}. Faint stars are drawn
 * less saturated, as the dark-adapted eye sees them. 40 % of stars crowd a band along a
 * galactic plane inclined 60.2° to the ecliptic, as the real one is.
 */
import { AdditiveBlending, BufferAttribute, BufferGeometry, Points, ShaderMaterial } from 'three';
import { Rng } from '../physics/rng';
import type { BlackbodyLut } from './blackbody';
import { STARFIELD } from './shaders';

/** Naked-eye spectral mix (fraction, T_min, T_max): B A F G K M. */
const TYPES: readonly [number, number, number][] = [
  [0.1, 10000, 25000],
  [0.22, 7500, 10000],
  [0.19, 6000, 7500],
  [0.14, 5200, 6000],
  [0.31, 3900, 5200],
  [0.04, 3000, 3900],
];
const GALACTIC_TILT = (60.2 * Math.PI) / 180;

export function makeStarfield(lut: BlackbodyLut, seed = 7, count = 4500): Points {
  const rng = new Rng(seed);
  const pos = new Float32Array(3 * count);
  const col = new Float32Array(3 * count);
  const size = new Float32Array(count);
  const ct = Math.cos(GALACTIC_TILT);
  const st = Math.sin(GALACTIC_TILT);
  const rgb: [number, number, number] = [0, 0, 0];
  for (let k = 0; k < count; k++) {
    // Direction: uniform, or within ~±12° of the galactic plane.
    let x: number;
    let y: number;
    let z: number;
    if (rng.next() < 0.4) {
      const lon = rng.range(0, 2 * Math.PI);
      const lat = 0.21 * (rng.next() + rng.next() + rng.next() - 1.5);
      const gx = Math.cos(lat) * Math.cos(lon);
      const gy = Math.cos(lat) * Math.sin(lon);
      const gz = Math.sin(lat);
      // Rotate the galactic frame about x by the tilt.
      x = gx;
      y = gy * ct - gz * st;
      z = gy * st + gz * ct;
    } else {
      z = rng.range(-1, 1);
      const phi = rng.range(0, 2 * Math.PI);
      const r = Math.sqrt(1 - z * z);
      x = r * Math.cos(phi);
      y = r * Math.sin(phi);
    }
    pos.set([x, y, z], 3 * k);

    // Spectral type → temperature → colour.
    let u = rng.next();
    let T = 5800;
    for (const [f, lo, hi] of TYPES) {
      if (u < f) {
        T = lo * (hi / lo) ** rng.next();
        break;
      }
      u -= f;
    }
    lut.at(T, rgb);
    // Magnitude from N(<m) ∝ 10^{0.5 m} on [−1, 6.5]; displayed brightness ∝ √flux.
    const span = 10 ** (0.5 * 7.5);
    const m = -1 + Math.log10(1 + rng.next() * (span - 1)) / 0.5;
    const b = 10 ** (-0.2 * (m + 1));
    const intensity = 0.05 + 1.1 * b;
    const sat = Math.min(1, 0.25 + 0.9 * b);
    for (let c = 0; c < 3; c++) col[3 * k + c] = intensity * (1 + sat * (rgb[c]! - 1));
    size[k] = 1.3 + 1.8 * b;
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(pos, 3));
  g.setAttribute('aColor', new BufferAttribute(col, 3));
  g.setAttribute('aSize', new BufferAttribute(size, 1));
  const mat = new ShaderMaterial({
    vertexShader: STARFIELD.vertex,
    fragmentShader: STARFIELD.fragment,
    uniforms: { uPixelRatio: { value: 1 }, uExposure: { value: 1 } },
    blending: AdditiveBlending,
    depthTest: false,
    depthWrite: false,
    transparent: true,
  });
  const pts = new Points(g, mat);
  pts.frustumCulled = false;
  pts.renderOrder = -10;
  return pts;
}
