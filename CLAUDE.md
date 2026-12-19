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
| `npm run dev` | Vite dev server on :5173 (`npm run build` + `npm run preview` serve `dist/` on :4173) |
| `npm test` | Full Vitest suite (≈ 45 s, set by T-09: 10⁴ yr of Solar System) |
| `npx vitest run tests/physics/kepler.test.ts` | One file |
| `npm run typecheck` | `tsc --noEmit` over src, tests and scripts |
| `npm run lint` | ESLint, then `prettier --check .` (Markdown is excluded; docs are wrapped by hand at 100 columns) |
| `npm run format` | Prettier write |
| `npm run bench` | Physics cost per force pass, τ pass and step at N = 50…300 |
| `npm run e2e` | Build, serve on :4174, drive headless Chromium (software GL), write `docs/shots/m3/` |

`npm run e2e` needs Playwright from the environment, not the project (D-43):
`NODE_PATH=$(npm root -g) npm run e2e`, or point NODE_PATH at any `node_modules` that has it.
Vite 8 refuses a second `vite preview` for the project, so stop any running preview first. The
page exposes `window.__gravitas` (load, follow, view, screen, status, the `App`) for scripts and
debugging.

Tests print their measured numbers on lines starting `[M1]`, `[M2]`, …; those numbers go into
the milestone report and `ROADMAP.md`. A milestone is done only when test, typecheck, lint and
(from M2) e2e are all clean.

## Layout

- `src/physics/`: pure TypeScript simulation. It runs in a Web Worker (`worker.ts` → `host.ts`).
  No DOM, no three.js, no imports from render, ui, audio or app (lint-enforced).
  - `sim.ts`: the `Simulation` class: time-symmetric adaptive KDK, step solver, swept-sphere
    CCD, perfect merge, snapshot/restore, input log.
  - `gravity.ts`: force pass and the τ trial pass. `state.ts`: struct-of-arrays `BodyStore`.
  - `bodies.ts`: kinds, radius laws, scale modes. `elements.ts`, `hierarchy.ts`,
    `diagnostics.ts` (conserved quantities, energy ledger), `dmath.ts`, `rng.ts`, `units.ts`.
  - `scale.ts`: the Readable-scale fit (D-32). `stars.ts`: L, T_eff, HZ, T_eq.
  - `predict.ts`: the throw prediction (fates, horizon, path, encounter ticks, impact).
    `ring.ts`: snapshot rings for rewind. `host.ts` keeps both rings, rebuilds exact past
    states, applies inputs at the time the player saw, and answers rewinds (D-45).
- `src/app/`: the main thread. `main.ts` (the `App`: frame loop, keys, hooks, time travel),
  `loop.ts` (fixed 1/120 s ticks, time hold, warp meter), `bridge.ts` (worker messages, one
  advance and one prediction in flight), `interp.ts` (Hermite keyframes), `track.ts` (render
  track for scrubbing, ghost future), `aim.ts` (slingshot geometry: spawn, node, launch),
  `throw.ts` (the aim controller), `ghost.ts` (the ghost hand's demonstration throw),
  `analysis.ts` (hierarchy, T_eq and trail frames, twice a second).
- `src/render/`: three.js. `renderer.ts` (composer, bloom, display transform, overlay pass),
  `world.ts` (per-body views, glyphs, labels' inputs, metering), `camera.ts` (spring rig,
  follow), `controls.ts` (left throws, right turns), `trails.ts`, `lines.ts` (screen-space
  ribbons with dash patterns), `marks.ts` (predicted path, polar grid, ghost paths),
  `starfield.ts`, `blackbody.ts`, `palette.ts`, `shaders.ts`. Everything is placed
  camera-relative in float64, then handed to the GPU.
- `src/ui/`: DOM HUD. `tokens.ts` is the source of colours, type and motion, mirrored by
  `tokens.css` (a test checks they agree); `format.ts` renders every number with its unit;
  `hud.ts`, `labels.ts`, `debug.ts` (the instrument panel, backtick), `icons.ts`, fonts;
  `aimhud.ts` (band, readout, reticle), `timeline.ts` (rewind tape, warp dial), `drawer.ts`
  (what to throw), `ghosthand.ts`, `names.ts` (thrown bodies' names).
- `src/scenarios/`: scene builders and `registry.ts`; `data/solar-system.ts` is generated.
- `tests/`: `physics/` one file per verification-matrix group (T-01 … in PHYSICS §21); `app/`,
  `render/`, `ui/` for the loop, trails, camera, labels, formatting and tokens.
- `scripts/`: `bench.ts`, `e2e.ts`, `gen-solar-system.py`, `subset-fonts.py`.

## Rules for `src/render` and `src/ui`

1. Every colour comes from `ui/tokens.ts`; every visual effect from a physical quantity
   (DESIGN §4.6). Overlay marks (trails, glyphs) are drawn after the display transform so
   they land on screen in exact token colours (D-37).
2. Nothing is placed in world coordinates on the GPU: subtract the camera in float64 first.
3. Only emitters exceed 1.0 in HDR. Reflected light is capped below the bloom threshold (D-33).
4. Per-frame paths reuse buffers and objects; a 60 fps allocation is a GC pause later.
5. After a visual change, run `npm run e2e` and look at the screenshots.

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

## Regenerating the Iosevka subset

`src/ui/fonts/*.woff2` hold only the glyphs the HUD uses (D-42). After adding a symbol to the
UI, add it to `TEXT` in `scripts/subset-fonts.py` and rerun it (needs `fonttools` and `brotli`).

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
