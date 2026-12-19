import { describe, expect, it } from 'vitest';
import { Kind, trueScale } from '../../src/physics/bodies';
import { SimHost, type FromWorker } from '../../src/physics/host';
import { M_EARTH } from '../../src/physics/units';
import { solarSystemJ2000 } from '../../src/scenarios';

describe('SimHost (worker protocol)', () => {
  it('loads, advances within budget, applies inputs at the current time, reports events', () => {
    const out: { msg: FromWorker; transfer: Transferable[] }[] = [];
    const clock = 0;
    const host = new SimHost(
      (msg, transfer) => out.push({ msg, transfer }),
      () => clock,
    );
    host.handle({ type: 'load', config: { scale: trueScale() }, bodies: solarSystemJ2000() });
    const ready = out[0]!.msg;
    expect(ready.type).toBe('ready');
    if (ready.type !== 'ready') return;
    expect(ready.frame.n).toBe(9);
    expect(out[0]!.transfer.length).toBe(5);

    host.handle({ type: 'advance', tTarget: 0.1, budgetMs: 6 });
    const f1 = out[1]!.msg;
    expect(f1.type).toBe('frame');
    if (f1.type !== 'frame') return;
    expect(f1.frame.t).toBeGreaterThanOrEqual(0.1);
    expect(f1.stats.limited).toBe(false);

    // A body thrown straight at the Earth merges; the event comes back with the frame.
    const s = host.sim!.bodies;
    const tNow = host.sim!.t;
    host.handle({
      type: 'input',
      input: {
        type: 'add',
        body: {
          kind: Kind.Rocky,
          m: 0.1 * M_EARTH,
          x: s.x[3]! + 1e-4,
          y: s.y[3]!,
          z: s.z[3]!,
          vx: s.vx[3]! - 5,
          vy: s.vy[3]!,
          vz: s.vz[3]!,
        },
      },
    });
    expect(host.sim!.inputs[0]!.t).toBe(tNow);
    host.handle({ type: 'advance', tTarget: 0.2, budgetMs: 6 });
    const f2 = out[2]!.msg;
    if (f2.type !== 'frame') throw new Error('expected a frame');
    expect(f2.events.length).toBe(1);
    expect(f2.frame.n).toBe(9);

    // Budget exhaustion: a clock that jumps 1 ms per read stops early, at a step boundary.
    let ticks = 0;
    const slow = new SimHost(
      (msg) => out.push({ msg, transfer: [] }),
      () => ticks++,
    );
    slow.handle({ type: 'load', config: {}, bodies: solarSystemJ2000() });
    slow.handle({ type: 'advance', tTarget: 100, budgetMs: 4 });
    const f3 = out[out.length - 1]!.msg;
    if (f3.type !== 'frame') throw new Error('expected a frame');
    expect(f3.stats.limited).toBe(true);
    expect(f3.frame.t).toBeLessThan(100);
  });

  it('reports errors instead of throwing', () => {
    const out: FromWorker[] = [];
    const host = new SimHost((msg) => out.push(msg));
    host.handle({ type: 'advance', tTarget: 1, budgetMs: 1 });
    expect(out[0]!.type).toBe('error');
  });
});
