# GRAVITAS: notes for working in this repository

A browser toy: a pocket universe you can throw planets into. Vite + TypeScript (strict) +
Three.js. The physics is real and tested. Read these before changing anything:

- `PHYSICS.md`: the specification. Code follows it; if code must deviate, update it and log why.
- `DECISIONS.md`: every choice made without asking the user, with reasons (D-01 …). Add a new
  entry rather than silently changing a decided behaviour.
- `DESIGN.md`: experience and visual direction. `ROADMAP.md`: milestones, gates and status.

## Commands

| Command | What it does |
|---|---|
| `npm test` | Full Vitest suite (≈ 40 s, set by T-09: 10⁴ yr of Solar System) |
| `npx vitest run tests/physics/kepler.test.ts` | One file |
| `npm run typecheck` | `tsc --noEmit` over src, tests and scripts |
| `npm run lint` | ESLint, then `prettier --check .` (Markdown is excluded; docs are wrapped by hand at 100 columns) |
| `npm run format` | Prettier write |
| `npm run bench` | Physics cost per force pass, τ pass and step at N = 50…300 |

Tests print their measured numbers on lines starting `[M1]`; those numbers go into the milestone
report and `ROADMAP.md`. A milestone is done only when test, typecheck and lint are all clean.

## Layout

- `src/physics/`: pure TypeScript simulation. It runs in a Web Worker (`worker.ts` → `host.ts`).
  No DOM, no three.js, no imports from render, ui, audio or app (lint-enforced).
  - `sim.ts`: the `Simulation` class: time-symmetric adaptive KDK, step solver, swept-sphere
    CCD, perfect merge, snapshot/restore, input log.
  - `gravity.ts`: force pass and the τ trial pass. `state.ts`: struct-of-arrays `BodyStore`.
  - `bodies.ts`: kinds, radius laws, scale modes. `elements.ts`, `hierarchy.ts`,
    `diagnostics.ts` (conserved quantities, energy ledger), `dmath.ts`, `rng.ts`, `units.ts`.
- `src/scenarios/`: scene builders; `data/solar-system.ts` is generated (see below).
- `tests/physics/`: one file per verification-matrix group (T-01 … in PHYSICS §21).
- `scripts/`: `bench.ts`, `gen-solar-system.py`.

## Rules for `src/physics` (each one has bitten before)

1. **Units:** AU, M☉, Gaussian year; G = 4π². Float64 everywhere.
2. **Determinism:** only + − × ÷ and `Math.sqrt` (also `Math.abs`, `Math.min/max`, `Math.imul`).
   Transcendentals come from `dmath.ts`, randomness from `rng.ts`. `Math.sin`, `Math.random`,
   `**` and `Date` are lint errors here. Never iterate a `Map`/`Set` in a way that affects results.
3. **No allocation in the step loop.** `tests/physics/alloc.test.ts` guards it. In V8:
   - Doubles passed to or returned from a non-inlined function are boxed. Hot scalars travel
     through a `Float64Array` (`io` in `gravity.ts`) or object fields, not return values.
   - Numeric class fields must have an initialiser (`eta = 0`), even if the constructor sets
     them. Without one the field starts `undefined`, V8 tags it, and every double written to it
     is boxed. This was the last 76 bytes/step.
   - Scratch arrays are allocated once at capacity.
4. **Trial positions in the step solver use exactly the arithmetic of `kdk()`**, so they are
   bitwise the step's real end positions. Keep the two in sync.
5. **Every energy change is booked:** merges to heat or the ledger, player edits to
   `ledger.eInput`. `measure()` must close to round-off.
6. New state that affects the trajectory must go into `SimSnapshot`, or replay breaks (T-07).

## Regenerating the Solar System data

JPL's web services are not reachable from the cloud container; the ephemeris comes from PyPI.

```sh
python -m venv .venv && . .venv/bin/activate
pip install numpy "jplephem==1.2" de421
python scripts/gen-solar-system.py > src/scenarios/data/solar-system.ts
npx prettier --write src/scenarios/data/solar-system.ts
```

## Conventions

- Prettier: single quotes, width 100, trailing commas. Comments explain *why*; no TODOs.
- UI numbers always carry units. Anything non-physical sits behind the labelled Toy Rules toggle.
- Docs are written in plain English with short sentences.
