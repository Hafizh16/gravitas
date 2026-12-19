/**
 * Scenario index (DESIGN §3.7, §10; PHYSICS §18). Each entry says what it is, where its numbers
 * come from, and how it starts: scale mode, warp and camera.
 */
import { Kind, type BodyInit } from '../physics/bodies';
import { SOLAR_SYSTEM_J2000 } from './data/solar-system';
import { figureEight, solarSystemJ2000 } from './index';

export interface ScenarioView {
  /** Camera distance from the focus (AU). */
  distance: number;
  /** Elevation above the reference plane (rad). */
  pitch: number;
  /** Azimuth (rad). */
  yaw: number;
}

export interface Scenario {
  readonly id: string;
  readonly title: string;
  /** One italic line of context. */
  readonly line: string;
  /** Where the initial conditions come from. */
  readonly source: string;
  readonly readable: boolean;
  /** Default warp (simulation seconds per real second). */
  readonly warp: number;
  readonly view: ScenarioView;
  build(): BodyInit[];
  /** Display names in body order; bodies without one are unnamed. */
  readonly names: readonly string[];
}

export const SCENARIOS: readonly Scenario[] = [
  {
    id: 'quiet-star',
    title: 'The Quiet Star',
    line: 'One star of one solar mass, and room to throw.',
    source: 'Main-sequence laws, PHYSICS §14.1',
    readable: true,
    warp: 3e6,
    view: { distance: 3.2, pitch: 0.42, yaw: -0.6 },
    build: () => [{ kind: Kind.Star, m: 1, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 }],
    names: ['Sol'],
  },
  {
    id: 'solar-system',
    title: 'Solar System J2000',
    line: 'The planets as they stood on 1 January 2000. Break it.',
    source: 'JPL DE421 ephemeris; IAU WGCCRE radii, PHYSICS §18a',
    readable: true,
    warp: 1e7,
    view: { distance: 4.5, pitch: 0.5, yaw: -1.2 },
    build: solarSystemJ2000,
    names: SOLAR_SYSTEM_J2000.map((b) => (b.name === 'Earth' ? 'Earth–Moon' : b.name)),
  },
  {
    id: 'figure-eight',
    title: 'Figure-Eight',
    line: 'Three equal suns chasing one another along one curve. Poke it.',
    source: 'Chenciner & Montgomery 2000; Simó’s initial conditions, PHYSICS §18b',
    readable: true,
    warp: 3e6,
    view: { distance: 3.6, pitch: 0.9, yaw: -1.5707963267948966 },
    build: () => figureEight(),
    names: ['Alpha', 'Beta', 'Gamma'],
  },
];

export function scenario(id: string): Scenario {
  const s = SCENARIOS.find((x) => x.id === id);
  if (!s) throw new Error(`unknown scenario ${id}`);
  return s;
}
