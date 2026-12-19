/**
 * Physics benchmark (ROADMAP M1): µs per force evaluation at N = 50, 100, 200, 300 and full
 * steps per second, on a star with N − 1 planets on near-circular orbits (True scale, so nothing
 * collides). Run: npm run bench
 */
import { Kind, trueScale, type BodyInit } from '../src/physics/bodies';
import {
  computeForces,
  IO_D0SQ,
  IO_G,
  IO_H,
  IO_SIZE,
  IO_SOFT,
  trialStepQ,
} from '../src/physics/gravity';
import { Rng } from '../src/physics/rng';
import { Simulation } from '../src/physics/sim';
import { G, M_EARTH } from '../src/physics/units';

function scene(n: number): BodyInit[] {
  const rng = new Rng(n);
  const bodies: BodyInit[] = [{ kind: Kind.Star, m: 1, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 }];
  for (let k = 1; k < n; k++) {
    const r = 0.3 * Math.pow(100, rng.next());
    const phi = rng.range(0, 2 * Math.PI);
    const inc = rng.range(-0.05, 0.05);
    const v = Math.sqrt(G / r);
    bodies.push({
      kind: Kind.Rocky,
      m: rng.range(0.01, 10) * M_EARTH,
      x: r * Math.cos(phi),
      y: r * Math.sin(phi),
      z: r * inc,
      vx: -v * Math.sin(phi),
      vy: v * Math.cos(phi),
      vz: 0,
    });
  }
  return bodies;
}

function timeIt(fn: () => void, minMs = 300): number {
  for (let k = 0; k < 50; k++) fn();
  let reps = 0;
  const t0 = performance.now();
  let t = t0;
  while (t - t0 < minMs) {
    for (let k = 0; k < 20; k++) fn();
    reps += 20;
    t = performance.now();
  }
  return ((t - t0) * 1000) / reps; // µs per call
}

const rows: string[] = [];
for (const n of [50, 100, 200, 300]) {
  const sim = new Simulation({ scale: trueScale() });
  sim.load(scene(n));
  sim.ensureForces();
  const io = new Float64Array(IO_SIZE);
  io[IO_G] = sim.g;
  io[IO_SOFT] = sim.soft;
  io[IO_D0SQ] = sim.delta0 * sim.delta0;
  io[IO_H] = 1e-3;
  const s = sim.bodies;
  const tx = s.x.slice();
  const ty = s.y.slice();
  const tz = s.z.slice();
  const force = timeIt(() => computeForces(s, io));
  const trial = timeIt(() => trialStepQ(s, tx, ty, tz, s.vx, s.vy, s.vz, io));
  const step = timeIt(() => sim.step(), 1000);
  const iters = sim.iterTotal / sim.stepsTotal;
  rows.push(
    `| ${n} | ${force.toFixed(1)} | ${trial.toFixed(1)} | ${step.toFixed(1)} | ${(1e6 / step).toFixed(0)} | ${iters.toFixed(2)} | ${(step / force).toFixed(2)} |`,
  );
}
console.log(
  '| N | force eval (µs) | trial τ pass (µs) | full step (µs) | steps/s | sym. iterations | step / force |',
);
console.log('|---|---|---|---|---|---|---|');
for (const r of rows) console.log(r);
