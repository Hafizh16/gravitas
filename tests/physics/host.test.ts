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
    expect(ready.meta.n).toBe(9);
    expect(ready.meta.topo).toBe(ready.frame.topo);
    expect(ready.diag.mass).toBeCloseTo(1.00134, 5);
    expect(out[0]!.transfer.length).toBe(13);

    host.handle({ type: 'advance', tTarget: 0.1, budgetMs: 6, keyframes: 4, diag: true });
    const f1 = out[1]!.msg;
    expect(f1.type).toBe('frame');
    if (f1.type !== 'frame') return;
    // Four keyframes, increasing in time, the last at or past the target; no meta (unchanged).
    expect(f1.frames.length).toBe(4);
    for (let k = 1; k < 4; k++) expect(f1.frames[k]!.t).toBeGreaterThan(f1.frames[k - 1]!.t);
    expect(f1.frames[1]!.t).toBeGreaterThanOrEqual(0.05);
    expect(f1.frames[3]!.t).toBeGreaterThanOrEqual(0.1);
    expect(f1.meta).toBeNull();
    expect(f1.diag!.t).toBe(f1.frames[3]!.t);
    expect(f1.stats.hMin).toBeLessThanOrEqual(f1.stats.hMax);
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
    // A tenth of an Earth mass head-on at ~2 v_esc: a fragmenting impact on the Earth.
    expect(f2.events.length).toBeGreaterThanOrEqual(1);
    const hit = f2.events[0]!;
    expect(hit.type).toBe('collision');
    expect(hit.idA).toBe(s.id[3]);
    // The body set changed (add, impact): new metadata comes with the frame, and a keyframe
    // was taken right after the impact.
    const n = host.sim!.bodies.n;
    expect(n).toBe(10 + hit.products.length - (hit.bGone ? 1 : 0));
    expect(f2.frames[f2.frames.length - 1]!.n).toBe(n);
    expect(f2.meta!.n).toBe(n);
    expect(f2.meta!.topo).toBe(host.sim!.topology);
    expect(f2.frames.length).toBeGreaterThanOrEqual(2);
    expect(f2.diag).toBeNull();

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
    expect(f3.frames[f3.frames.length - 1]!.t).toBeLessThan(100);
  });

  it('switches scale mode as an input, re-fitting Readable factors', () => {
    const out: FromWorker[] = [];
    const host = new SimHost((msg) => out.push(msg));
    host.handle({ type: 'load', config: { fitScale: true }, bodies: solarSystemJ2000() });
    const ready = out[0]!;
    if (ready.type !== 'ready') throw new Error('expected ready');
    expect(ready.meta.scale).toMatchObject({ readable: true, fBody: 1000, fStar: 20 });
    host.handle({ type: 'input', input: { type: 'scale', readable: false } });
    host.handle({ type: 'advance', tTarget: 0.01, budgetMs: 50 });
    const f = out[1]!;
    if (f.type !== 'frame') throw new Error('expected a frame');
    expect(f.meta!.scale.readable).toBe(false);
    for (let i = 0; i < f.meta!.n; i++) expect(f.meta!.rColl[i]).toBe(f.meta!.rTrue[i]);
    expect(Math.abs(host.sim!.ledger.eInput)).toBe(0);
  });

  it('reports errors instead of throwing', () => {
    const out: FromWorker[] = [];
    const host = new SimHost((msg) => out.push(msg));
    host.handle({ type: 'advance', tTarget: 1, budgetMs: 1 });
    expect(out[0]!.type).toBe('error');
  });
});
