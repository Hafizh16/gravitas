import { describe, expect, it } from 'vitest';
import { Kind, trueScale, type BodyInit } from '../../src/physics/bodies';
import { elementsToState } from '../../src/physics/elements';
import { buildHierarchy, dominantNode, hillRadius } from '../../src/physics/hierarchy';
import { Simulation } from '../../src/physics/sim';
import { M_EARTH, M_MOON } from '../../src/physics/units';
import { solarSystemJ2000 } from '../../src/scenarios';

const G = 4 * Math.PI * Math.PI;

function orbiting(centre: BodyInit, kind: Kind, m: number, a: number, e: number): BodyInit {
  const st = new Float64Array(6);
  elementsToState(a, e, 0.01, 0.3, 0.5, 1.0, G * (centre.m + m), st);
  return {
    kind,
    m,
    x: centre.x + st[0]!,
    y: centre.y + st[1]!,
    z: centre.z + st[2]!,
    vx: centre.vx + st[3]!,
    vy: centre.vy + st[4]!,
    vz: centre.vz + st[5]!,
  };
}

describe('hierarchy', () => {
  it('Solar System with a Moon: planets orbit the Sun, the Moon orbits the Earth', () => {
    const bodies = solarSystemJ2000();
    bodies.push(orbiting(bodies[3]!, Kind.Rocky, M_MOON, 0.00257, 0.055));
    const sim = new Simulation({ scale: trueScale() });
    sim.load(bodies);
    const h = buildHierarchy(sim.bodies, sim.g);
    const parentBody = (i: number) => h.nodes[h.nodes[h.nodeOfBody[i]!]!.parent]!.body;
    for (let i = 1; i <= 8; i++) expect(parentBody(i)).toBe(0);
    expect(parentBody(9)).toBe(3);
    expect(h.nodes[h.nodeOfBody[0]!]!.parent).toBe(h.root);
    const earth = h.nodes[h.nodeOfBody[3]!]!;
    const el = earth.elements!;
    expect(earth.rHill).toBeCloseTo(hillRadius(el.a, el.e, sim.bodies.m[3]!, 1), 15);
    expect(earth.rHill / 0.0098).toBeGreaterThan(0.95); // ≈ 0.01 AU
    // Dominant node: near Jupiter → Jupiter; at 3 AU in empty space → the Sun; near Earth → Earth.
    const s = sim.bodies;
    expect(h.nodes[dominantNode(h, s.x[5]! + 0.05, s.y[5]!, s.z[5]!)]!.body).toBe(5);
    expect(h.nodes[dominantNode(h, 3, -0.2, 0)]!.body).toBe(0);
    expect(h.nodes[dominantNode(h, s.x[3]! + 0.003, s.y[3]!, s.z[3]!)]!.body).toBe(3);
  });

  it('binary star with an S-type and a circumbinary planet (Kepler-16-like)', () => {
    const A: BodyInit = { kind: Kind.Star, m: 0.6897, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 };
    const B = orbiting(A, Kind.Star, 0.20255, 0.22431, 0.15944);
    const ab: BodyInit = {
      ...A,
      x: (A.m * A.x + B.m * B.x) / (A.m + B.m),
      y: (A.m * A.y + B.m * B.y) / (A.m + B.m),
      z: (A.m * A.z + B.m * B.z) / (A.m + B.m),
      vx: (A.m * A.vx + B.m * B.vx) / (A.m + B.m),
      vy: (A.m * A.vy + B.m * B.vy) / (A.m + B.m),
      vz: (A.m * A.vz + B.m * B.vz) / (A.m + B.m),
      m: A.m + B.m,
    };
    const planet = orbiting(ab, Kind.Gas, 0.333 / 1047.35, 0.7048, 0.0069);
    const close = orbiting(A, Kind.Rocky, M_EARTH, 0.03, 0);
    const sim = new Simulation({ scale: trueScale() });
    sim.load([A, B, planet, close]);
    const h = buildHierarchy(sim.bodies, sim.g);
    const nodeOf = (i: number) => h.nodes[h.nodeOfBody[i]!]!;
    const bin = h.nodes[nodeOf(0).parent]!;
    expect(bin.members.length).toBe(2);
    expect(nodeOf(1).parent).toBe(bin.index);
    expect(nodeOf(2).parent).toBe(bin.index); // circumbinary
    expect(nodeOf(3).parent).toBe(nodeOf(0).index); // S-type around A
    expect(bin.parent).toBe(h.root);
    expect(nodeOf(2).elements!.a).toBeCloseTo(0.7048, 2);
  });
});
