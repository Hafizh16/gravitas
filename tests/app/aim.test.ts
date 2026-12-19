import { describe, expect, it } from 'vitest';
import {
  CANCEL_PX,
  detentPx,
  DRAG_PX,
  aimNode,
  faceViewer,
  invariableNormal,
  launch,
  pickSpawn,
  speedFraction,
  type Vec3,
} from '../../src/app/aim';
import { addBody, Kind, trueScale } from '../../src/physics/bodies';
import { buildHierarchy } from '../../src/physics/hierarchy';
import { BodyStore } from '../../src/physics/state';
import { G, M_EARTH } from '../../src/physics/units';
import { solarSystemJ2000 } from '../../src/scenarios';

function solarStore(): BodyStore {
  const s = new BodyStore(300);
  for (const b of solarSystemJ2000()) addBody(s, b, trueScale());
  return s;
}

describe('slingshot speed mapping (DESIGN §3.1)', () => {
  it('is 0 at rest, 2.5 v꜀ at 220 px, increasing, continuous, flat on the detents', () => {
    expect(speedFraction(0)).toBe(0);
    expect(speedFraction(DRAG_PX)).toBe(2.5);
    expect(speedFraction(2 * DRAG_PX)).toBe(2.5);
    let prev = 0;
    for (let px = 0; px <= DRAG_PX; px += 0.25) {
      const v = speedFraction(px);
      expect(v).toBeGreaterThanOrEqual(prev);
      expect(v - prev).toBeLessThan(0.01);
      prev = v;
    }
    // A few pixels either side of a detent's centre give exactly the detent.
    for (const d of [1, Math.SQRT2]) {
      const c = detentPx(d);
      expect(speedFraction(c)).toBeCloseTo(d, 12);
      expect(speedFraction(c - 3)).toBeCloseTo(d, 12);
      expect(speedFraction(c + 3)).toBeCloseTo(d, 12);
      expect(speedFraction(c + 8)).toBeGreaterThan(d);
    }
    expect(CANCEL_PX).toBeLessThan(detentPx(1) / 4);
  });
});

describe('throw launch (PHYSICS §13)', () => {
  const s = solarStore();
  const h = buildHierarchy(s, G);

  it('picks the dominant node by Hill sphere, never by distance', () => {
    const e = s.indexOf(4);
    const earth: Vec3 = [s.x[e]!, s.y[e]!, s.z[e]!];
    // A ray straight down onto the plane 0.004 AU from the Earth–Moon barycentre: inside its
    // Hill sphere (0.0100 AU).
    const near = pickSpawn(h, s, [earth[0] + 0.004, earth[1], 1], [0, 0, -1]);
    expect(near!.node.ids).toEqual([4]);
    // 0.02 AU away: outside it, so the Sun's node, even though the Earth is far nearer.
    const far = pickSpawn(h, s, [earth[0] + 0.02, earth[1], 1], [0, 0, -1]);
    expect(far!.node.ids).toEqual([1]);
    // A ray parallel to the plane misses.
    expect(pickSpawn(h, s, [0, 0, 1], [1, 0, 0])).toBeNull();
  });

  it('assist gives a circular orbit in the drag sense; inclination tilts it', () => {
    const pick = pickSpawn(h, s, [1.3, 0.2, 2], [0, 0, -1])!;
    const { node, spawn } = pick;
    const r: Vec3 = [spawn[0] - node.center[0], spawn[1] - node.center[1], 0];
    // Drag pointing along −(n × r̂) means launch along +(n × r̂): prograde.
    const t: Vec3 = [-r[1], r[0], 0];
    const pro = launch(node, spawn, {
      drag: [-t[0], -t[1], 0],
      dragPx: 30,
      inclinationDeg: 0,
      assist: true,
      m: M_EARTH,
    });
    expect(pro.sense).toBe(1);
    expect(pro.fraction).toBe(1);
    expect(pro.e).toBeLessThan(1e-9);
    expect(pro.iDeg).toBeLessThan(0.5);
    const retro = launch(node, spawn, {
      drag: t,
      dragPx: 30,
      inclinationDeg: 0,
      assist: true,
      m: M_EARTH,
    });
    expect(retro.sense).toBe(-1);
    expect(retro.iDeg).toBeGreaterThan(179.5);
    const tilted = launch(node, spawn, {
      drag: [-t[0], -t[1], 0],
      dragPx: 30,
      inclinationDeg: 30,
      assist: true,
      m: M_EARTH,
    });
    expect(tilted.e).toBeLessThan(1e-9);
    expect(tilted.iDeg).toBeCloseTo(30, 6);
  });

  it('without assist, speed follows the drag length and points away from the drag', () => {
    const { node, spawn } = pickSpawn(h, s, [-2, 0.5, 3], [0, 0, -1])!;
    const drag: Vec3 = [0.3, -0.1, 0];
    const st = launch(node, spawn, {
      drag,
      dragPx: detentPx(Math.SQRT2),
      inclinationDeg: 0,
      assist: false,
      m: M_EARTH,
    });
    expect(st.fraction).toBeCloseTo(Math.SQRT2, 12);
    const rel: Vec3 = [
      st.velocity[0] - node.velocity[0],
      st.velocity[1] - node.velocity[1],
      st.velocity[2] - node.velocity[2],
    ];
    const cos =
      -(rel[0] * drag[0] + rel[1] * drag[1] + rel[2] * drag[2]) /
      (Math.hypot(...rel) * Math.hypot(...drag));
    expect(cos).toBeGreaterThan(0.999);
    // √2 v꜀ is the local escape speed.
    expect(st.speed).toBeCloseTo(Math.SQRT2 * st.vc, 12);
  });
});

describe('reference plane sense', () => {
  it('follows the system where it has angular momentum, and faces the viewer where not', () => {
    // A lone star: no angular momentum, so nothing physical picks prograde.
    const star = new BodyStore(4);
    addBody(star, { kind: Kind.Star, m: 1, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 }, trueScale());
    expect(invariableNormal(star)).toBeNull();
    const h1 = buildHierarchy(star, G);
    const lone = aimNode(h1, star, h1.root);
    expect(lone.free).toBe(true);
    const below = faceViewer(lone, [0, 0, -3]);
    expect(below.normal[2]).toBe(-1);
    // Seen from below, a throw that turns counter-clockwise on screen reads i = 0°.
    const st = launch(below, [1, 0, 0], {
      drag: [0, 1, 0],
      dragPx: 88,
      inclinationDeg: 0,
      assist: true,
      m: M_EARTH,
    });
    expect(st.iDeg).toBeCloseTo(0, 9);

    // The Solar System: the plane's sense is its angular momentum, wherever the camera is.
    const s = solarStore();
    const h = buildHierarchy(s, G);
    const root = aimNode(h, s, h.root);
    expect(root.free).toBe(false);
    expect(faceViewer(root, [0, 0, -50])).toBe(root);
    expect(root.normal[2]).toBeGreaterThan(0.99);
  });
});
