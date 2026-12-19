# GRAVITAS — Roadmap

Each milestone ends with the same ritual:

1. Run the full test suite (`npm test`) and lint (`npm run lint`).
2. Run the app (Playwright smoke flow against `vite preview`) and fix everything found.
3. Report briefly: what works; a table of test numbers (max |ΔE/E|, period errors, conservation
   residuals, ms per step); known issues.
4. After M2, M5 and M6: take headless-browser screenshots at deviceScaleFactor 2 and critique
   them against DESIGN §4.

Gates are cumulative: every earlier test stays green.

---

## Repository layout (created in M1)

```
gravitas/
  CLAUDE.md  DESIGN.md  PHYSICS.md  ROADMAP.md  DECISIONS.md
  package.json  vite.config.ts  tsconfig.json (strict)  eslint.config.js  .prettierrc
  src/
    physics/     pure TS; no DOM, no three; ESLint bans Math.sin & co. and render/ui imports
      M1: units.ts dmath.ts rng.ts state.ts bodies.ts gravity.ts sim.ts (step solver, KDK,
          CCD, merge, snapshot, input log) diagnostics.ts (ledger) elements.ts hierarchy.ts
          host.ts (worker protocol) worker.ts
      later: collisions/{regimes,outcome,closure}.ts tides.ts debris.ts bhtree.ts disk.ts
          thermal.ts stars.ts blackhole.ts events.ts predict.ts
    render/      three.js scene, camera rig, materials/shaders, post, trails, debris, lensing
    audio/       Web Audio graph and procedural voices
    ui/          tokens.ts, tokens.css, HUD, drawer, inspector, logbook, timeline, debug, dialogs
    scenarios/   data (with citations) and builders
    app/         main.ts, loop.ts (accumulator), bridge.ts (worker I/O), share codec
  tests/         vitest physics suites; e2e/ Playwright flows and screenshot scripts
  scripts/       bench.ts, gen-solar-system.py (DE421), tune-sl9.ts, contrast-check.ts
```

Tooling: Vite, TypeScript strict (`exactOptionalPropertyTypes`; `noUncheckedIndexedAccess` off, D-28),
Three.js, `postprocessing` (pmndrs), Vitest, ESLint (typescript-eslint flat config), Prettier,
`@fontsource` (Libre Caslon Display and Text, Iosevka). Playwright uses the preinstalled Chromium.

---

## M0: Plan (this phase) ✔

Deliverables: DESIGN.md, PHYSICS.md, ROADMAP.md, DECISIONS.md.
Acceptance: the user has reviewed the plan.

---

## M1: Physics core and headless tests

**Scope**
- Units and constants; `dmath` (deterministic fdlibm port); xoshiro128**; struct-of-arrays state with
  capacities; direct gravity with pairwise softening.
- KDK leapfrog with the time-symmetrised adaptive step (PHYSICS §4.3), using the
  explicit-position iteration that needs no extra force evaluations.
- Swept-sphere CCD and in-step event resolution. Only the *perfect merge* outcome in this
  milestone; the full collision model is M4.
- Elements ↔ state conversion. Hierarchy, Hill radii and dominant node (needed by M3).
- Diagnostics and ledger (E_total, L, P).
- Snapshot/restore, input log, deterministic replay.
- Worker shell with transferable message protocol (no rendering yet).
- `bench.ts`.
- **CLAUDE.md** with run/test/build commands.

**Tests:** T-01, T-02, T-03, T-04, T-06, T-07, T-08, T-09, plus the merge part of T-05.

**Acceptance**
- All tests pass, with numbers reported. T-02 reports the max |ΔE/E| and the drift regression.
- Bench recorded: µs per force evaluation at N = 50, 100, 200 and 300; steps/s at N = 200.
- Lint gates active: no transcendental `Math.*` in `/physics`; no imports from
  `render|ui|audio|three` in `/physics`; no allocations in hot functions (checked by a test
  that runs 10⁵ steps under a heap snapshot delta threshold).

**Risks**
- Symmetrisation may fail to converge in tight encounters. Mitigation: iteration cap; the
  residual is logged and surfaced in the debug panel.

**Status: done (2026-12-18).** `npm test`: 10 files, 55 tests, all green (≈ 40 s wall clock, set by
T-09). `npm run typecheck` and `npm run lint` clean.

| Test | Measured |
|---|---|
| T-01 Earth period | 365.3056 d at η = 0.02 (0.015% from 365.25 d; 1.4 × 10⁻⁴ from Kepler's 365.2544 d); η → 0 extrapolation 365.25438 d, 10⁻⁸ from Kepler |
| T-02 e = 0.9, 10⁴ orbits | max \|ΔE/E\| 7.83 × 10⁻⁴; apocentre mean 7.2145 × 10⁻⁴ in the first and the last 1000 orbits; trend −1.4 × 10⁻¹⁰ per 10⁴ orbits; 504 steps/orbit, 3.7 solver passes/step. Unsymmetrised control: −8.7% after 1000 orbits |
| T-03 figure-eight, 10 periods | max distance from the curve 1.6 × 10⁻⁴; \|L\| ≤ 3.4 × 10⁻¹⁵; \|ΔE/E\| 1.1 × 10⁻⁷ |
| T-04 Kepler III, 5 values of a | error 1.401 × 10⁻⁴ at η, 3.50 × 10⁻⁵ at η/2 for every a; order 2.000; extrapolated P²/a³ ≤ 2 × 10⁻⁸ |
| T-05 perfect merge | ΔM 0; ΔP 5 × 10⁻²² relative; ΔL 1.8 × 10⁻¹⁶ relative (orbital → spin); ledger closure at the event 1.8 × 10⁻¹⁶ |
| T-06 tunnelling at 100 v_esc | 1000/1000 hits, 0/1000 false hits among near misses; 500 hits inside steps > 10× the crossing time |
| T-07 determinism | bitwise identical: 10⁴ steps with 12 merges, run twice; advanceTo granularity; snapshot → restore; inputs live vs replayed |
| T-08 flyby turn angle | 6.1 × 10⁻⁵ (11°), 2.2 × 10⁻⁵ (165°) |
| T-09 Solar System, 10⁴ yr | \|ΔL\|/\|L\| 1.6 × 10⁻¹³; \|P\| 8 × 10⁻¹⁶ M☉ AU/yr; \|ΔE/E\| 1.2 × 10⁻¹³; 13.6 M steps at 2.6 µs/step |
| Allocation | 2.5 KB of young-generation growth over 10⁵ steps of a 40-body scene (one event record); no GC |

Bench (`npm run bench`, Node 22 / V8 in the cloud container, one core; star + N − 1 planets):

| N | force pass (µs) | τ trial pass (µs) | full step (µs) | steps/s | solver passes |
|---|---|---|---|---|---|
| 50 | 9.8 | 9.9 | 47 | 21 100 | 3.0 |
| 100 | 32 | 45 | 243 | 4 100 | 3.0 |
| 200 | 130 | 244 | 1 336 | 750 | 3.7 |
| 300 | 305 | 591 | 2 951 | 340 | 3.5 |

At N = 200 a step costs ≈ 10 force passes: ≈ 900 µs in τ passes, 130 µs forces, ≈ 170 µs
all-pairs CCD. The step is set by the tightest pair: the J2000 Solar System needs 1 360
steps/yr (Mercury), so a 200-body scene with a Mercury-like orbit runs at ≈ 0.55 yr per second
of wall time on one core. Faster warp shows WARP LIMITED, as designed. The 9-body Solar System
alone runs at ≈ 280 yr/s.

**Deviations from the plan,** all recorded: encounter term added to the step criterion (D-03);
safeguarded secant solver at tolerance 10⁻⁹ (D-02); xoshiro128** instead of PCG32 (D-15);
softening on R_true (D-29); two-anchor gas-giant law (D-30); J2000 states straight from DE421
(D-31); T-02 acceptance raised from 5 × 10⁻⁴ to 10⁻³ because the bounded oscillation at
η = 0.02 is 7.8 × 10⁻⁴ (it scales as η²; the "Reference" preset, η = 0.01, cuts it four-fold).

**Known issues carried forward**
- CCD tests all pairs (≈ 13% of a step at N = 200); sweep-and-prune lands with debris in M4.
- The τ trial pass costs ≈ 2 force passes; to be optimised in M4 against the 200 + 5 000 gate.
- Readable-scale factor auto-reduction (PHYSICS §9) lands with the renderer in M2.
- URL encode/decode part of T-07 lands with sharing in M6.

---

## M2: Rendering basics, camera, fixed-timestep loop, Solar System

**Scope**
- Vite app shell. **Design tokens file first** (`ui/tokens.ts`, `tokens.css`), then the
  minimal HUD.
- three.js WebGL2 renderer: HalfFloat HDR targets, tone mapping (built as a hue-preserving
  display transform, D-35), bloom thresholded so only HDR > 1 (emissives) bloom.
- Camera rig with critically damped springs (no OrbitControls); camera-relative floating-origin
  rendering.
- Main-thread fixed-tick accumulator (1/120 s, max 4 ticks per frame) with cubic Hermite render
  interpolation.
- Scenes: The Quiet Star, and Solar System J2000 with the DE421 fixture (T-10).
- Simple but final-direction materials: blackbody star from the LUT; lit planets.
- Fading ribbon trails; procedural starfield.
- Readable/True scale with the HUD badge; clock and warp readout; debug panel v1.

**Tests:** T-10, T-11 (T_eq part), a render-loop unit test (accumulator cap; interpolation
endpoints match keyframes exactly), and a Playwright smoke test (page loads, canvas renders,
no console errors).

**Acceptance**
- 60 fps with the Solar System on the dev machine; frame and worker times shown in the debug
  panel.
- No visible jitter when zoomed to 10⁻⁴ AU around Neptune (camera-relative rendering works).
- Scale toggle and its HUD statement work.
- **Screenshots and critique** against DESIGN §4: palette discipline, hairline quality, bloom
  only on emissives, typography.


**Status: done (2026-12-19).** `npm test`: 17 files, 86 tests, all green (≈ 45 s).
`npm run typecheck`, `npm run lint` clean. `npm run e2e`: 8/8 browser checks, screenshots in
`docs/shots/m2/`.

| Check | Measured |
|---|---|
| T-10 elements vs Standish J2000 | EMB Δa/a −6 × 10⁻⁶, Δe −9 × 10⁻⁶, Δi 9 × 10⁻⁵°; worst giant Saturn Δa/a 4.75 × 10⁻³ (the Sun's reflex motion in osculating barycentric elements) |
| T-11 (T_eq part) | Earth 254.04 K; Jupiter 110 ± 3 K and Neptune 46.6 ± 1.5 K pass; HZ 0.9535–1.3736 AU for 1 L☉ |
| Render loop | accumulator cap 4 ticks, 100 ms clamp; Hermite exact at keyframes; midpoint error 1.0 × 10⁻⁵ AU vs 4.6 × 10⁻³ AU for the chord at 0.02 yr spacing |
| Trails | Hermite fill at 30° keyframe spacing stays within 2 × 10⁻⁴ of the orbit; no turn above 2° between points |
| Floating origin (Neptune, True scale, 4 × 10⁻⁴ AU) | float32 placement error 2.2 × 10⁻⁵ px; naive float32 world coordinates would be off by 5.7 px |
| Scale toggle | badge "Readable · planets ×1000 · stars ×20" ↔ "True scale · sizes as measured"; R_coll = R_true after the switch; no energy booked (eInput = 0) |
| Frame cost (software GL, 1440 × 900) | main thread 0.9 ms/frame, worker 0.07–0.08 ms/frame for the figure-eight; GPU time unmeasured here |

**Deviations from the plan,** all recorded: tone mapping is a custom curve instead of AgX
(D-35); no corona, the halo is glare (D-34); metering added (D-36); readable fit reads clearance
as D-32 states; trails sample by turning angle and fill with Hermite (D-38); label layout (D-39);
follow framing and the lit-side swing (D-40); left-drag turns until M3 (D-41).

**Known issues carried forward**
- The 60 fps gate is unverified: the container has no GPU (SwiftShader manages 2–10 fps at
  1440 × 900). CPU cost per frame is ≈ 1 ms, so the gate rests on GPU fill (bloom at full
  resolution, 96 × 64 spheres). To check on real hardware with the debug panel (backtick).
- Saturn has no rings. Rings are PHYSICS §11–12 material and land with the ring/debris work.
- Rocky worlds look alike (one regolith palette, iron and ice only) until surface states (M5).
- A planet followed from the night side swings to the lit side only at the moment of following;
  later the camera stays where the user puts it.
- T-12 (blackbody LUT vs an independent implementation) is scheduled for M5 as planned; the
  LUT is in use already and spot values look right (5772 K → (1.11, 0.98, 0.91) linear).
- `npm audit`: 0 advisories in runtime dependencies; 3 (1 moderate, 2 critical) in the test
  runner's tree (@vitest/mocker, tinypool), fixed only by a major Vitest upgrade. Not shipped.

---

## M3: Slingshot, trajectory prediction, orbit assist, time warp, rewind

**Scope**
- Throw interaction: press, pull back, release; speed detents; wheel for inclination; Esc to
  cancel; time held while aiming.
- Prediction in the worker: clone, progressive refinement, horizon rules.
- Fate classification with colour and pattern; collision reticle and real-seconds countdown;
  encounter ticks.
- Orbit assist: Shift or the touch chip; dominant node by Hill sphere; prograde/retrograde by
  drag sense.
- Warp dial 1× to 10⁹× with detents, absolute rate, auto-limit and indicator.
- Keyframe ring buffer (64 MB budget) and render track; rewind tape with event markers, scrub,
  restore and replay; ghost future.
- Ghost-hand onboarding that uses a real prediction.
- Before starting: check the Domingos et al. (2006) coefficients against the paper (needed for
  the moon-stability flag).

**Tests**
- T-13: prediction equals reality.
- T-17: **warp invariance**. The same scene run at ×10³ and ×10⁸ gives bitwise-identical state
  at matching step indices, which proves warp never changes h.
- Rewind round-trip determinism; ring-buffer eviction correctness.
- Playwright **stranger flow**: throw → orbit → second throw collides (perfect merge for now) →
  rewind → re-throw, asserted through the app's state API.

**Acceptance**
- Input-to-visible-response within one frame (measured: pointer event → rubber band drawn in the
  next rAF).
- Rewind scrub runs at 60 fps on the render track; replay to the exact target completes in
  under 250 ms for a 30 s rewind of the Solar System.

**Status: done (2026-12-19).** `npm test`: 20 files, 101 tests, all green (≈ 45 s of test
time). `npm run typecheck`, `npm run lint` clean. `npm run e2e`: 18/18 browser checks, including
the stranger flow; screenshots in `docs/shots/m3/`.

| Check | Measured |
|---|---|
| Domingos check (D-44) | the 2006 coefficients confirmed against Rosario-Franco et al. (2020, Table 1); the moon-stability flag uses that paper's all-phases fits; PHYSICS §13 updated |
| T-13 prediction equals reality | bound throw: 5725 steps over 4.196 yr, final state bitwise equal; collision predicted at t = 0.021777401 yr, real merge at the same time, bitwise |
| T-13 in the browser | predicted impact t = 0.220351861 yr, merged at 0.220351861 yr |
| T-17 warp invariance | 93 keyframes at ×10³ and ×10⁸, all bitwise equal |
| Rewind round trip | 322 replayed keyframes bitwise equal to the original |
| Ring buffer | 1165 snapshots of 300 bodies fit in 64 MB; eviction and truncation tested |
| Replay gate (30 s of Solar System at ×10⁷, 9.5 yr back) | 100 steps replayed, 0.87 ms in Node; 0.2 ms in the browser's worker for a 0.24 yr scrub (round trip 536 ms, set by software-GL frames) |
| Input to visible response | 19/19 pointer moves drawn in the next animation frame |
| Aim holds time | clock held at the rendered t0 while aiming; the throw is logged at that t0 |
| Scrubbing | main-thread frame ≤ 2.1 ms (Quiet Star) and ≤ 2.3 ms (Solar System) while scrubbing the render track |
| Allocation, 10⁵ steps | 2496 bytes (unchanged by the rewind and prediction work) |

**Deviations from the plan,** all recorded: inputs carry the time the player saw, and every
rewind pauses until the next throw (D-45); the minimal first screen (D-46); throw defaults, the
i readout and the free reference plane (D-47); trail breaks at merges (D-48); labels avoid the
aim marks (D-49).

**Known issues carried forward**
- 60 fps on the render track is unverified for the same reason as M2: SwiftShader manages 2–5
  fps at 1440 × 900 × 2. The main thread's own work while scrubbing is under 2 ms per frame.
- The browser round trip of a rewind (≈ 0.5 s here) is dominated by slow software-GL frames
  around the request; the worker's restore and replay is under 1 ms.
- Software GL limits warp to about ×2 × 10⁵ in The Quiet Star (the indicator says so), so the
  e2e looks for an impact within 0.06 yr.
- Aiming still allocates a few small vectors per frame in the launch geometry (`app/aim.ts`).
  To be pooled in the M6 performance pass.
- A body's label can sit across its own trail or a ghost path; labels avoid plates, bodies and
  the aim marks only.
- The impact is a merge with no flash or shake yet: fragmentation is M4, juice is M5.

---

## M4: Collisions, fragmentation, Roche disruption, rings, black holes

**Scope**
- Full collision model: LS12 regimes plus Genda graze-and-merge; outcome construction; P, L and
  E closure; heat ledger; composition and core model; rotational shedding; Hill-veto bounce.
- Debris super-particles with Hermite-interpolated sub-cycling; Barnes–Hut (θ = 0.6) with the
  N_BH threshold set by benchmark; debris–massive CCD.
- Tidal damage and breakup with energy debit; visual stretch parameter exposed to the renderer.
- Collisional damping (optical depth); Toomre aggregation into moonlets; ring detector.
- Black holes: r_abs, disk reservoir, L_acc with Eddington cap, tidal disruption events.
- Event detectors and logbook v1 with seeded names.

**Tests**
- T-05: every regime, plus a **property-based fuzz of 10⁴ random collisions**. Assert
  conservation tolerances and Q_heat ≥ 0, and that regime boundaries are continuous in v_imp
  where the papers say they are.
- Regime unit cases: the Theia case gives v_cr/v_esc = 1.2225 and graze-and-merge; at least two
  LS12 Table 1 cases match within LS12's stated ~10% scatter.
- T-14, T-15, T-16.

**Acceptance**
- Worker time per tick at 200 massive + 5 000 debris stays within the 6 ms budget at the
  reference warp, headless in Node; numbers reported.
- A comet driven inside a gas giant's Roche limit forms a ring that the detector reports.

---

## M5: Art-direction pass, HUD, typography, juice, audio

**Scope**
- Shaders: rocky (multi-octave terrain plus impact-log craters), gas giant (Sudarsky-class
  palette, animated band turbulence, spin-driven shear), ice, molten (emissive cracks cooling
  with E_h), Rayleigh atmosphere rim.
- Stars: limb darkening and granulation are in since M2; the corona was dropped (D-34). Blackbody
  LUT check (T-12).
- Black hole: screen-space lensing of the background, Shakura–Sunyaev disk colouring.
- Impact flourishes: flash, shockwave, instanced debris, heat glow; craters stamped on survivors.
- Final HUD: plates, SVG icon set, inspector, logbook, timeline, warp dial, scenario index.
  Number tweens.
- Hit-stop, shake, haptics; director; procedural audio; touch gestures; reduced-motion mode;
  contrast and CVD script.

**Tests:** T-12; contrast/CVD script passes; reduced-motion e2e (no shake, no hit-stop); an
audio graph unit test (node graph builds and disposes without leaks).

**Acceptance**
- **Screenshots and critique** against DESIGN §4 for: first ten seconds, aiming (each fate
  colour), collision aftermath, selection with inspector, black hole, mobile portrait.
- Every rule in DESIGN §4.2 is checked off with evidence.

---

## M6: Scenarios, challenges, share links, photo mode, performance, polish

**Scope**
- All seven scenarios. The Shoemaker–Levy initial conditions come from a committed tuning
  script (`scripts/tune-sl9.ts`); Holman–Wiegert coefficients are verified against the paper.
- The five challenges with live progress gauges and physics-defined success (PHYSICS §17).
- Share links: versioned binary format; `CompressionStream('deflate-raw')`; base64url in the URL
  fragment; massive bodies bitwise; debris quantised if within budget; size budget ≤ 8 KB
  typical, 64 KB hard cap.
- Photo mode: DOF, f-stop and focus controls, PNG export at 2×/4×, caption plate.
- Performance governor and tiers with honest notices. An in-app bench page reports p50/p95
  frame time and worker time at 200 + 5 000.
- About panel listing what is not modelled and the Toy Rules.

**Tests**
- URL round-trip bitwise (T-07 extension).
- Every scenario loads and runs 10 s without NaN, with conservation within tolerances.
- Every challenge has a scripted winning run and a scripted losing run.
- Photo export produces a PNG of the expected dimensions.

**Acceptance (definition of done)**
- **Stranger test**: the scripted Playwright flow plus a manual check on touch emulation. A
  first-time path throws, orbits, collides and rewinds in under 30 s with no instructions.
- **Physics-student test**: debug panel review. Every number has units; E_total drift and L
  drift are at the levels the tests reported; debris one-way gravity is disclosed.
- **Designer test**: final screenshots critiqued against DESIGN §4; no template look.
- **Performance**: 60 fps at 200 + 5 000 on a mid-range laptop. The final measurement needs a
  physical GPU, so it is taken with the in-app bench on the user's machine. Headless SwiftShader
  numbers are reported as CPU-only proxies and labelled as such.

---

## Cross-cutting risks

| Risk | Mitigation |
|---|---|
| O(N²) at N = 300 with symmetrisation overhead | The τ loop needs no sqrt per pair; force pass shared with CCD broad phase; bench gate in M1; WARP LIMITED is the honest fallback |
| Worker messaging cost | Ping-pong transferable buffers, no structured clone of large arrays; debris keyframes once per tick |
| Float32 GPU precision at large distances | Floating origin and camera-relative float64 → float32 on the CPU |
| LS12 model used outside its calibrated range (stars, black holes, extreme γ) | Logbook marks "extrapolated regime"; documented in PHYSICS §19 |
| Cross-engine determinism | `dmath`, integer RNG, lint bans; Chromium vs Node CI check |
| Headless WebGL is slow (SwiftShader) | Used only for screenshots and smoke tests; performance claims come from the in-app bench |
