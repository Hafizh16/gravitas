# GRAVITAS — Physics Specification

Status: M1 built §1, §2, §3.1, §4.1–4.3, §4.5 (perfect merge only), §6, §7, §13 and §18a–b. M2 added
the loop and render interpolation of §5 (warp without the prediction), §9, §14.1–14.4 and §14.8. The
rest is the plan for M3–M6. This is the contract the physics core is built and tested against. Every
formula used by the simulation appears here with its units, its source, and whether it is
established physics, a GRAVITAS model (a documented, physically motivated parameterisation), or a
**Toy Rule** (a deliberate departure from reality, off unless shown in the HUD).

Source status markers used below:

- **[verified]**: checked against the primary text during Phase 0 (equation numbers quoted).
- **[std]**: textbook result; checked again when the milestone that uses it lands.
- **[model]**: a GRAVITAS modelling choice. The reason is given here and in DECISIONS.md.

---

## 0. The honesty contract

1. **All motion comes from the integrator.** Analytic Kepler orbits are used only to
   (a) build initial conditions from orbital elements, (b) *display* osculating elements,
   (c) compute the orbit-assist launch *velocity* (a single vector handed to the integrator),
   and (d) classify fates. No body's position is ever written from a formula.
2. Visual effects read physical quantities (energy, temperature, mass, infall rate, tidal
   parameter). §14–§16 list each one and what drives it.
3. Departures from reality are either listed in §19 ("Not modelled") or are Toy Rules (§20),
   which are visible in the HUD whenever they are active.
4. Collisions and tidal events conserve mass, linear momentum and angular momentum to
   rounding error. Energy is never created: every collision's mechanical-energy loss goes into
   an explicit ledger (heat, radiated, binding), which is shown in the debug panel.

---

## 1. Units and constants

Internal units: **length AU, mass M☉, time yr_G**, all IEEE-754 Float64.

| Quantity | Value | Source |
|---|---|---|
| 1 AU | 149 597 870 700 m (exact) | IAU 2012 Res. B2 [std] |
| GM☉ | 1.327 124 400 41 × 10²⁰ m³ s⁻² | IAU 2015 B3 nominal / JPL DE440 [std] |
| **yr_G** (time unit) | 2π √(AU³/GM☉) = **365.256 898 d** = 31 558 196.0 s | derived |
| **G** | **4π²** AU³ M☉⁻¹ yr_G⁻² (exact, by construction) | derived |
| 1 AU/yr_G | 4.740 381 km s⁻¹ | derived |
| c | 63 242.27 AU/yr_G | derived from 299 792 458 m s⁻¹ |
| r_s(1 M☉) = 2GM/c² | 1.974 126 × 10⁻⁸ AU = 2953.25 m | derived |
| L☉, R☉, T☉ | 3.828 × 10²⁶ W, 695 700 km, 5772 K | IAU 2015 B3 [std] |
| σ_SB | 5.670 374 419 × 10⁻⁸ W m⁻² K⁻⁴ | CODATA 2018 [std] |

**Why yr_G and not the Julian year.** With the IAU AU and GM☉, G = 4π² holds exactly only if
the year is the period of a massless body at 1 AU: 365.256 898 d (the Gaussian year). It differs
from the Julian year (365.25 d) by 1.9 × 10⁻⁵. The UI converts with 365.256 898 d/yr. "yr" in
the UI means yr_G, and its tooltip says so. (DECISIONS D-01.)

Planetary GM ratios come from DE440 (Park et al. 2021) and radii from the IAU WGCCRE report
(Archinal et al. 2018). They are listed in `src/scenarios/data/solar-system.ts` with citations
when M2 lands.

---

## 2. State representation

Struct-of-arrays, preallocated, zero allocation in the hot loop.

**Massive bodies** (capacity N_max = 300): `id u32, kind u8, cohesion u8, flags u8`;
`x y z vx vy vz ax ay az` (Float64); `m`, `R_true`, `R_coll`, `rho`;
composition mass fractions `f_iron f_rock f_ice f_gas`; spin angular momentum `Sx Sy Sz`;
stored heat `Eh`; tidal damage `D`; moment-of-inertia factor `k_I`.

**Debris super-particles** (capacity 8192, budget 5000): `x y z vx vy vz m s T level host`.
A super-particle stands for a swarm of grains of representative radius `s`. It carries mass,
but it is a **test particle**: it is pulled by massive bodies and pulls on nothing (§3.2).

Removal uses swap-remove with stable `id`s. Order changes are deterministic (§6).

---

## 3. Gravity

### 3.1 Massive bodies: direct summation, O(N²)

  **a**_i = Σ_{j≠i} G m_j **r**_ij / (|**r**_ij|² + ε_ij²)^{3/2},  **r**_ij = **x**_j − **x**_i

Plummer softening ε_ij = 10⁻³ · (R_true,i + R_true,j) [model]. It exists only as numerical
safety. It uses the true radii so gravity is identical in True and Readable scale (D-29). Contact (and therefore a collision) happens at |r| = R_coll,i + R_coll,j, where the
force differs from Newtonian by a relative 1.5 × 10⁻⁶. The potential −Gm_im_j/√(r²+ε_ij²) is
symmetric in i,j, so the forces stay pairwise, central and conservative: P, L and E remain
well defined.

### 3.2 Debris: one-way gravity, Barnes–Hut where it pays

Debris feel all massive bodies. Massive bodies do not feel debris, and debris do not feel each
other. When N_massive ≥ N_BH (default 48; set by benchmark at M4), debris forces use a
Barnes–Hut octree built over the massive bodies with opening angle **θ = 0.6** and monopole
nodes. The node containing a particle's current host is always opened, so the dominant
attractor is always exact. Below N_BH, debris use direct summation.

Consequence (stated in the debug panel): total momentum and energy *including* debris are not
conserved, because action ≠ reaction. Conservation claims are made for the massive subsystem.
Debris mass is reported as a fraction of the total (typically < 10⁻³ of the system and
< 10⁻² of the host).

---

## 4. Integrator

### 4.1 Kick–drift–kick leapfrog

  **v**_{n+½} = **v**_n + (h/2) **a**(**x**_n)
  **x**_{n+1} = **x**_n + h **v**_{n+½}
  **v**_{n+1} = **v**_{n+½} + (h/2) **a**(**x**_{n+1})

Each step costs one force evaluation, because **a**(**x**_{n+1}) is reused as the next
step's opening kick. With fixed h the scheme is symplectic and time-reversible. **For any
sequence of h**, every kick and drift individually conserves total **P** and **L** exactly in
exact arithmetic: drifts add h**v**×**v** = 0, and kicks are sums of antisymmetric central
pair terms. No Euler or RK4 is used anywhere for orbits.

### 4.2 Step-size function

Two pairwise time scales, both invariant under **v** → −**v** (a precondition for time
symmetry) and both mass-weighted, so two light pebbles passing each other do not throttle the
whole system; their contact is still caught exactly by §4.5.

**Free-fall time** at a set of positions **x**:

  τ_ff(**x**) = η · min_{i<j} ( (r_ij² + ε_ij²)³ / (G (m_i + m_j))² )^{1/4}

This is the spec's min √(r/|a|), with |a| the pairwise relative acceleration. The loop
minimises (r²+ε²)³/(Gm)² with a multiply-compare (no division or root per pair) and takes the
4th root once.

**Encounter time** over a drift segment of length h (D-03):

  τ_enc(h) = η · min_{i<j} ( max( r_min⁴ / v⁴ , δ₀² r_min⁶ / (G (m_i + m_j))² ) )^{1/4}

Here v = |Δ**v**_{½}| is the pair's drift velocity and r_min its closest approach along the
segment Δ**x**_n + s Δ**v**_{½}, s ∈ [0, h] (the start, the end, or the interior minimum). The
first term is the crossing time r/v. The second, with δ₀ = 0.01, caps it at √δ₀ = 0.1 times
the pair's free-fall time at r_min, so a crossing term can tighten the step by at most 10×. Reversing the step traverses
the same segment with −Δ**v**, so τ_enc is the same both ways. Because r_min covers the whole
segment, an encounter that would happen *inside* a step shortens that step.

The step is

  h = min( h_max, ½ [ τ_ff(**x**_n) + τ_ff(**x**_{n+1}(h)) ], τ_enc(h) )

Accuracy presets: η = 0.01 "Reference", **0.02 "Fine" (default)**, 0.04 "Fast". A scene
constant h_max (default 0.1 yr) caps the step for degenerate cases (a single body, widely
separated unbound bodies) so render keyframes stay dense enough. h_max only ever shortens steps.
The debug panel shows which term limited the last step.

Measured at the default η (T-08): an 11° flyby turns within 6.1 × 10⁻⁵ of the conic angle and
a 165° near-parabolic one within 2.2 × 10⁻⁵. Without the encounter term the 11° case missed by
2 × 10⁻³.

### 4.3 Time symmetrisation (Hut, Makino & McMillan 1995)

The step is chosen implicitly, h = F(h) with F the right-hand side above, so the map is
reversible. KDK positions depend on h explicitly through quantities that are already known:
**x**_{n+1}(h) = **x**_n + h (**v**_n + ½h **a**_n), evaluated with exactly the arithmetic of the
real kick and drift, so a trial position is bitwise the position the step would produce.
**The iteration therefore needs no extra force evaluations**, only τ passes (a multiply-add pair
loop).

Solver (D-02): a safeguarded fixed point.
- Keep a bracket [lo, hi]: if F(h) ≥ h, a step of h meets the criteria and lo = h; else hi = h.
- Next h: a secant step on F(h) − h if it lands inside the bracket; otherwise F(h) if that is
  inside; otherwise the geometric mean of the bracket.
- Start from a linear extrapolation of τ_ff along the trajectory, 1.5 τ_n − 0.5 τ_{n−1},
  clamped to [½, 2] τ_n.
- Stop when |F(h) − h| / F(h) ≤ 10⁻⁹ and take h = F(h). If 46 passes do not converge, take lo,
  which is always acceptable, and count the event for the debug panel.

The bracket matters: with an encounter inside a trial step, plain iteration oscillates between
a tiny and a huge step and can leave on the huge one. Measured cost: 3.3–3.7 τ passes per step.

Reversing a step from (**x**_{n+1}, −**v**_{n+1}) produces the same equation for h, so the scheme
is time-symmetric to the solver tolerance. This removes the secular energy drift that a naive
adaptive leapfrog shows on eccentric orbits (T-02: the unsymmetrised control loses 8.7% of its
energy in 1000 orbits at e = 0.9; the symmetric scheme shows no measurable trend over 10⁴).

### 4.4 Debris sub-cycling

Debris share the global step h but may sub-cycle with h/2^k, k ∈ [0, 10]. Level k_i is chosen
at the start of each global step as the smallest k with h/2^k ≤ η_d · τ_i, where
τ_i = min_j √(r_ij³/(G m_j)) over the near massive bodies, η_d = 0.03, and a hysteresis of one
level suppresses flapping. Inside a step, massive-body positions at sub-step times come from
**cubic Hermite interpolation** of (**x**_n, **v**_n, **x**_{n+1}, **v**_{n+1}). The error is
O(h⁴ ∂⁴x/384), about 150 m for Earth at the default step, against 7,500 km for straight-chord
interpolation. That accuracy keeps ring particles at 2 R_p consistent with their planet
(test T-14).

### 4.5 Continuous collision detection (no tunnelling, by construction)

During a KDK step every massive body moves along the straight segment **x**_n → **x**_{n+1} at
the constant velocity **v**_{n+½}. That segment *is* the integrator's trajectory, not an
approximation of it. For a pair with relative position **p**(s) = Δ**x**_n + s Δ**v**_{½},
s ∈ [0, h], contact occurs at the smallest root of

  |Δ**v**|² s² + 2 (Δ**x**·Δ**v**) s + |Δ**x**|² − (R_coll,i + R_coll,j)² = 0, with Δ**x**·Δ**v** < 0.

The root is exact for any speed and any step, so a body at 100 × v_esc can never pass through a
target (test T-06). The broad phase is sweep-and-prune on swept AABBs along the axis of largest
spread. Debris sub-steps are tested the same way against the chord of the massive body's
Hermite path over the sub-step.

**In-step resolution.** Collect all events in the drift, sort them by s*, and resolve the
earliest at its contact positions and velocities (§10). Drift the resulting bodies for the
remaining h − s*, re-test the new bodies over that interval, and repeat until no event is
left. Then evaluate forces and apply the closing kick. Momentum stays exact because every
operation is pairwise or explicitly conserving. Time symmetry is broken only at the event,
which is physically irreversible anyway.

---

## 5. Time, game loop, warp, prediction

- **Real-time loop (main thread).** requestAnimationFrame, with the real frame Δt clamped to
  100 ms. A fixed real-time tick Δ_tick = 1/120 s feeds an accumulator. Each tick raises the
  sim-time target by Δ_tick × warp. At most 4 ticks are processed per frame (spiral-of-death
  guard); excess real time is dropped and shows as lowered effective warp.
- **Sim (worker).** The worker advances with its own adaptive steps until t ≥ t_target. It
  **never shortens a step to land on a tick boundary**, which keeps steps a function of state
  only (§6). Each tick has a compute budget (6 ms by default, lower on low tiers); when it runs
  out, the worker stops at a step boundary.
- **Warp.** Warp is literal: 1× is real time. The range runs from 1× to 10⁹× (DECISIONS D-04).
  Higher warp means more steps per tick, **never a larger h**. If the budget cannot keep up,
  the effective warp (measured over the last 1 s) drops below 0.97 × requested and the HUD
  shows **WARP LIMITED · ×3.1·10⁷ of ×10⁸ · accuracy kept**.
- **Render interpolation.** The worker posts keyframes (t, **x**, **v**) at step boundaries:
  massive bodies at up to 2 per tick (at most 8 per message, evenly spaced, plus one after any
  topology change), debris once per tick. The main thread asks the worker for t_target plus 3
  ticks of lead, and renders one tick behind the target,
  t_render = min(t_target − (1 − α) Δ_tick × warp, t_latest), where α is the accumulator's
  fraction of a tick. It uses cubic Hermite interpolation between the two keyframes that bracket
  t_render, exact at both ends. Hermite rather than linear keeps orbits round at extreme warp.
  Across a topology change (a merge) the old body set is not interpolated into the new one; the
  frame before the change is held until t_render passes it.
- **Hit-stop** freezes t_target for 60–120 ms (DESIGN §8). The simulation state is untouched.
- **Inputs** (throw, delete, edit, rule toggle) apply at an exact sim time t_in. The worker keeps
  the state at the start of the current step, takes a partial "input step" of length t_in − t_n,
  applies the input, and continues. The input log stores (t_in as Float64, step index, payload).
- **Inputs carry the time the player saw** (DECISIONS D-45). The render time trails the worker
  by a few ticks, so t_in is usually in the worker's recent past. The worker then restores the
  newest snapshot at or before t_in, replays the log to exactly t_in (the last step shortened,
  as for an input step), drops the future it had computed, and applies the input there. The
  main thread drops its keyframes after t_in when the worker answers.
- **Aiming holds time** (warp → 0 while dragging; DECISIONS D-05) at the rendered time t_0. The
  worker rebuilds the exact state at t_0 once and caches it. The prediction and the committed
  throw both start from that state, and the prediction applies the candidate through the same
  input path, so **the predicted path is the future**: bitwise, final state and collision time
  included (T-13), except where debris accretion changes a body's mass, which the prediction
  omits (it simulates without debris). The screen shows the interpolated state at t_0, within
  the Hermite error of the exact one (≈ 10⁻⁵ AU at the sparsest keyframes, M2).
- **Prediction.** The prediction runs a private copy of the massive bodies plus the candidate in
  the worker, about 8 ms per frame, and is extended each frame until its horizon while the drag
  is steady; a new launch state restarts it. Its path is recorded relative to the dominant node
  at the spawn point (by Hill sphere, §13), as up to 2048 points kept at every 2° of turning.
  The horizon is reached when one of these happens: the candidate collides; it is unbound
  (E ≥ 0, or beyond the node's Hill radius) and more than 2 r_H or 2× the system's extent away;
  3 osculating periods pass; or 20 000 steps.
- **Fates** (DESIGN §3.2): *collision* when it merges (the whole path is drawn vermilion, with
  the impact point and time); *escape* when unbound from the node; *eccentric* when e ≥ 0.3
  (with 0.01 hysteresis) or when its [q, Q] crosses a sibling's; *bound* otherwise. Closest
  approaches inside other bodies' Hill spheres are marked as encounter ticks.

---

## 6. Determinism

The simulation is a pure function of (initial state, seed, input log).

- Arithmetic is limited to + − × ÷ and `Math.sqrt`. These are correctly rounded in every
  JavaScript engine, and JS never fuses a×b+c into an FMA.
- **Transcendentals** (sin, cos, acos, atan2, exp, log, pow, cbrt) are *not* guaranteed
  identical across engines. `/physics` uses a bundled deterministic port of fdlibm/musl
  (`physics/dmath.ts`), and an ESLint rule bans `Math.sin` and similar calls inside `/physics`.
- RNG: xoshiro128** seeded through splitmix32, on 32-bit integer operations (`Math.imul`)
  (D-15). Each collision or tidal event draws from a sub-stream seeded by (scene seed, event
  counter), so outcomes never depend on unrelated RNG use.
- Summation order is fixed by index. No iteration over non-deterministically ordered containers.
- A snapshot is a bitwise copy of all arrays, the RNG state, the event counter, the input-log
  cursor, the ledgers and the step solver's start state (the previous τ, §4.3), because the
  converged step depends on its start in the last bits.
- Player inputs carry an exact simulation time t_in. A step that would cross t_in is shortened
  to end exactly at t_in and the input is applied there, so live play, replay from a snapshot
  and replay from scratch take identical steps (T-07). `advanceTo` never shortens a step to land
  on a requested time, so the trajectory does not depend on frame timing.
- Rewind restores the newest snapshot at or before the target time and replays the input log
  as recorded, so the future, earlier throws included, replays bitwise (DESIGN §3.6, DECISIONS
  D-17, D-45). Snapshots are kept in two rings: the end of each of the last 16 advances, and a
  64 MB history taken every 250 ms of wall clock or 100 ms of stepping, whichever comes first,
  which bounds the replay to about 100 ms of work. An input after a rewind truncates the log
  after t_in: the old future becomes the ghost.
- **Warp invariance** (T-17): the same scene run at ×10³ and ×10⁸ gives bitwise-identical states
  at matching step indices, because warp only changes how many steps run per tick, never h.
- Scope of the guarantee: bitwise within one engine and version, which is tested. Across engines
  it is guaranteed by the rules above and tested Node/V8 against Chromium; Firefox is added to
  the check when a Firefox build is available in CI.

---

## 7. Conservation and diagnostics (massive subsystem)

- **P** = Σ m_i **v**_i (zero in the barycentric frame used by every scenario)
- **L** = Σ m_i **x**_i × **v**_i + Σ **S**_i (orbital plus spin)
- E_orb = Σ ½ m_i v_i² − Σ_{i<j} G m_i m_j / √(r_ij² + ε_ij²)
- E_spin = Σ |**S**_i|² / (2 I_i),  I_i = k_I m_i R_true,i²
- E_self = Σ −(3/5) G m_i² / R_true,i (uniform-sphere binding energy; it changes only at events)
- Ledger: E_heat (stored heat, Σ Eh), E_rad (cumulative radiated by cooling),
  E_acc (energy of matter absorbed by black holes), E_debris (net energy carried
  into or out of the debris population at accretion and fragmentation events).

  **E_total = E_orb + E_spin + E_self + E_heat + E_rad + E_acc + E_debris**

E_total is conserved through every event by construction, so its drift measures **integrator
error alone**. The debug panel shows: E_orb; E_total; ΔE_total/|E_total| since t₀ (integrator
drift); each ledger term; |**L**| and |Δ**L**|/|**L**|; |**P**|; h (current and min/max over
the last second); steps/s; force evaluations/s; mean symmetrisation iterations; sub-steps per
frame; worker ms per tick; FPS and frame ms; N_massive, N_debris and the debris mass fraction;
requested and effective warp; η; scale mode; active Toy Rules. Debug readouts are raw values,
never tweened (DECISIONS D-24).

---

## 8. Bodies

### 8.1 Kinds and defaults

| Kind | Cohesion | Default density (g cm⁻³) | k_I | Composition (Fe/rock/ice/gas) |
|---|---|---|---|---|
| Rocky world | monolith | 5.51 (Earth) | 0.33 | 0.32/0.68/0/0 |
| Ocean world | monolith | 3.0 | 0.33 | 0.15/0.55/0.30/0 |
| Ice world | monolith | 1.6 | 0.35 | 0.05/0.45/0.50/0 |
| Gas giant | fluid | 1.33 (Jupiter) | 0.25 | 0.01/0.04/0.05/0.90 |
| Comet / rubble pile | rubble | 0.5 | 0.40 | 0/0.6/0.4/0 |
| Star | fluid | from R(M) | 0.07 | — |
| Black hole | — | — | — | — |

A body melts to cohesion class *fluid* while T_s > 1400 K (§14.6), and it returns to its base
class once it cools. Bodies with R_true < 1 km of class monolith are strength-dominated and
exempt from tidal disruption (§11).

### 8.2 Radius

- **Solid and icy bodies** use R = (3M / (4πρ))^{1/3}. **Merges use a mass-weighted density**,
  ρ = (m₁ρ₁ + m₂ρ₂)/(m₁ + m₂), as specified (DECISIONS D-11). When erosion changes composition
  (§10.4f), ρ is rescaled by the ratio of composition-weighted uncompressed densities
  (Fe 7.9, rock 3.3, ice 0.93), which preserves each body's self-compression factor.
- **Gas-rich bodies** (f_gas ≥ 0.2) follow the slopes of Chen & Kipping (2017) [verified,
  Table 1]: R ∝ M^0.589 for 2.04 M⊕ ≤ M < 0.414 M_J (Neptunian) and R ∝ M^−0.044 for
  0.414 M_J ≤ M < 0.0800 M☉ (Jovian). The Jovian branch is anchored to Jupiter's measured radius
  rather than to the exoplanet-fitted constant, because that fit is inflated by hot Jupiters
  (it gives 1.23 R_J for Jupiter). DECISIONS D-11.
- **Stars** (§14.1): R = R☉ (M/M☉)^0.8.
- **Ignition.** A gas-rich body reaching 0.0800 M☉ (Chen & Kipping's Jovian→stellar transition)
  becomes a star. Main sequence is reached instantly; no stellar evolution is modelled (§19).

### 8.3 Spin

Spin is stored as angular momentum **S** and rendered as rotation, with ω = **S**/I. Rotational
breakup occurs above ω_crit = √(GM/R_true³). Spin receives every angular-momentum residual from
events (§10.4d) and is shed by §10.7 when supercritical. Spin–orbit tidal coupling is not
modelled (§19).

---

## 9. Scale modes (always shown in the HUD)

- **True scale.** R_coll = R_true. At system scale, planets are drawn as engraved reticles
  that mark a position (UI glyphs, not bodies). The reticles have no physical size.
- **Readable scale (default).** R_coll = F_b · R_true for planets, moons and comets, and
  F_s · R_true for stars. Defaults are F_b = 1000 and F_s = 20 ("orrery proportions"). On
  scene load, or when switching into Readable, the factors step down the 1-2-5 sequence until no
  existing pair would overlap at its osculating pericentre with a 1.5× margin. They are then
  constant for the scene, stored in share links, and printed in the HUD: `READABLE · planets
  ×1000 · stars ×20`. Precisely (D-32): a pair's clearance is its current separation, or for a
  bound pair the two-body pericentre q = h²/(μ(1 + e)) if smaller; it must be at least
  1.5 (R_coll,i + R_coll,j). Pairs already within 1.5 (R_true,i + R_true,j), which would touch at
  true size too, do not constrain the factors. Of a failing pair, the factor that contributes
  more to its ΣR_coll steps down first.

**What changes in Readable scale** is collision geometry, i.e. *what you see is what collides*:
the contact time, the contact point and the impact parameter b come from the visual radii.
Every length derived from radius uses R_coll consistently: the Roche limits (§11.1) and the
Hill merge veto (§11.5).

**What does not change:** gravity (bodies stay point masses outside contact); masses and
densities; v_esc, Q*_RD and binding energies (all from R_true); thermal physics.

**Virtual-true-contact speed.** Visual contact at d_c = ΣR_coll happens before true contact at
d_t = ΣR_true. The impact speed handed to the collision model is the speed the bodies would have
reached at true contact, by two-body energy conservation:
v_imp² = v_c² + 2G M_tot (1/d_t − 1/d_c). Fragment launch speeds are mapped back the same way
(§10.4b). A fragment that could not climb from R_true to R_coll is re-accreted.

---

## 10. Collisions

### 10.1 Inputs at contact

Target t is the more massive body and projectile p the less massive. Work in the
centre-of-mass frame. Quantities: masses, positions, velocities, spins, radii (true and
collision), densities, compositions, heat. Impact speed v_imp (§9). Impact parameter
b = sin θ = |Δ**x** × Δ**v**| / (|Δ**x**| |Δ**v**|) at contact.

### 10.2 Quantities (Leinhardt & Stewart 2012, hereafter LS12 [verified])

| Symbol | Definition | LS12 |
|---|---|---|
| M_tot, μ, γ | M_t + M_p; M_pM_t/M_tot; M_p/M_t ≤ 1 | eq. 1, 20 |
| Q_R | ½ μ v_imp² / M_tot | eq. 1 |
| v_esc | √(2 G M_tot / (R_t + R_p)), mutual escape speed (spec; true radii) | — |
| R_C1 | (3 M_tot / (4π ρ₁))^{1/3}, ρ₁ = 1000 kg m⁻³ | §3 |
| b_crit | R_t / (R_t + R_p); grazing if b > b_crit | eq. 6 |
| l | (R_t + R_p)(1 − b) | eq. 7 |
| α | (3 R_p l² − l³)/(4 R_p³); α = 1 if l ≥ 2R_p | eq. 11 |
| μ_α | α M_p M_t / (α M_p + M_t) | eq. 12 |
| Q*_RD,γ=1 | c* · (4/5) π ρ₁ G R_C1² ("principal disruption curve") | eq. 28 |
| Q*_RD (γ) | Q*_RD,γ=1 · [ (γ+1)² / (4γ) ]^{2/(3μ̄) − 1} | eqs. 22–23 |
| Q′*_RD | (μ/μ_α)^{2 − 3μ̄/2} · Q*_RD (oblique correction) | eq. 15 |
| V′_esc | √(2 G M′/R′), M′ = M_t + α M_p, R′ = (3M′/(4πρ̄))^{1/3} | eq. 53 |

Material parameters (LS12 §3.1.4): **c* = 1.9, μ̄ = 0.36** for planet-sized "hydrodynamic"
bodies, and **c* = 5, μ̄ = 0.37** for small bodies. LS12 distinguishes the two around
R_C1 ≈ 1000 km. GRAVITAS interpolates log-linearly in R_C1 between 500 and 2000 km to avoid a
discontinuity [model].

**Strength floor for km-scale bodies.** Benz & Asphaug (1999) [verified, Table 3] fit
Q*_D = Q₀ (R/1 cm)^a + B ρ (R/1 cm)^b. GRAVITAS adds only their strength term, Q₀ (R_t/1 cm)^a,
to Q*_RD,γ=1. The constants are basalt at 5 km/s (Q₀ = 9.0×10⁷ erg g⁻¹, a = −0.36) for rocky
and iron-rich bodies, and ice at 3 km/s (Q₀ = 1.6×10⁷ erg g⁻¹, a = −0.39) for icy bodies and
comets. Their definition (projectile kinetic energy per target mass) matches Q_R when γ ≪ 1,
which is the only case where the term matters (R ≲ 1 km).

### 10.3 Regime decision (LS12 Appendix §8.1, with Genda et al. 2012 for grazing merges)

1. **Perfect merge** if v_imp < V′_esc, subject to the Hill veto in §11.5.
2. Compute V_erosion, the impact speed at which M_lr = M_t
   (Q_R = 2 Q′*_RD (1 − M_t/M_tot), v = √(2 Q_R M_tot/μ)). Compute V_supercat, the impact speed
   at which Q_R = 1.8 Q′*_RD.
3. **Non-grazing** (b ≤ b_crit): for v_imp < V_supercat the universal law gives M_lr. If
   M_lr > M_t the outcome is **partial accretion**. If M_lr < M_t it is **erosion**, labelled
   **catastrophic disruption** when M_lr < ½ M_tot. For v_imp ≥ V_supercat the outcome is
   **super-catastrophic disruption**.
4. **Grazing** (b > b_crit). Genda, Kokubo & Ida (2012) eq. 16 [verified] gives the critical
   speed

   v_cr / v_esc = c₁ Γ Θ^{c₅} + c₂ Γ + c₃ Θ^{c₅} + c₄,
   Γ = (M_t − M_p)/M_tot, Θ = 1 − sin θ,
   c₁ = 2.43, c₂ = −0.0408, c₃ = 1.86, c₄ = 1.08, c₅ = 5/2.

   The outcomes are:
   - V′_esc ≤ v_imp < v_cr: **graze-and-merge** (§10.5).
   - v_cr ≤ v_imp < V_erosion: **hit-and-run** (§10.5).
   - V_erosion ≤ v_imp < V_supercat: erosion, using the universal law with M_lr < M_t only.
   - v_imp ≥ V_supercat: super-catastrophic disruption.

   Hit-and-run in this list is the spec's "graze-and-run". The event feed uses the LS12 names.

**Largest remnant** (LS12 [verified]):

- M_lr/M_tot = 1 − ½ Q_R/Q′*_RD for Q_R/Q′*_RD < 1.8 (eq. 5, the "universal law"; the spec's
  formula, clamped to [0.1, 1]).
- M_lr/M_tot = (0.1/1.8^η)(Q_R/Q′*_RD)^η with η = −1.5 above that (eq. 44).

Worked check, the canonical Theia impact (M_p/M_t = 0.11/0.89, θ = 45°): v_cr = 1.22 v_esc.
An impact at 1.05 v_esc is therefore graze-and-merge, consistent with Canup & Asphaug (2001).

### 10.4 Outcome construction (all fragmenting regimes)

**(a) Masses.**
- Second-largest remnant (LS12 eq. 37 [verified], β = 2.85, N_lr = 1, N_slr = 2):
  M_slr/M_tot = (3 − β)(1 − M_lr/M_tot) / (N_slr β).
- The remaining tail follows the cumulative power law N(>D) ∝ D^{−β} below D_slr
  (LS12 eqs. 31–35). The largest tail members are emitted as explicit massive fragments while
  m ≥ m_min and the body budget allows, with at most 16 per event. m_min = max(10⁻⁴ M_lr, the
  scene floor), raised if N would exceed N_max.
- The rest becomes equal-mass debris super-particles, up to 256 per event, scaled to the debris
  budget. Their grain radius s is the tail diameter at the cutoff divided by 10 [model].

**(b) Velocities**, in the centre-of-mass frame.
- Largest remnant (LS12 Appendix, disruption step 3): u_lr = 0 for b = 0; u_lr = u_t (the
  target's pre-impact COM velocity) for b ≥ 0.7; linear in b between [model, implementing
  LS12's "quasi-linear"].
- Fragments: LS12 §3.3 finds that mass binned by velocity falls off exponentially. Fragments
  are unbound from the largest remnant by definition (M_lr is the bound mass), so their launch
  speed relative to it is u_k = v_esc,lr(r_launch) · (1 + X_k), where X_k is drawn from an
  exponential distribution with mean 0.4 [model]. This is the spec's "ejected around v_esc".
- Directions lie within a 60° cone about the outward normal at the impact point, skewed
  downrange by the projectile's tangential velocity. Sampling is by deterministic rejection and
  uses only sqrt.
- Readable scale: launch speeds are mapped from R_true to R_coll by energy conservation (§9).

**(c) Positions.** Fragments are placed outside the remnant at (R_coll,lr + R_coll,k)(1 + 0.01)
along their launch directions, with rejection sampling to prevent overlaps. **x**_lr is then set
so that Σm**x** equals the pre-impact COM exactly.

**(d) Closure**, applied in this order and checked with compensated summation:
1. Momentum: the largest remnant takes the residual, u_lr ← u_lr − (Σ_all m**u**)/M_lr.
2. Angular momentum about the COM: ΔL = L_pre − L_post,orbital, where L_pre includes both spins,
   and S_lr = ΔL. Fragments are spinless at birth. Supercritical spin then goes through §10.7.
3. Energy: Q_heat = E_pre − E_post over orbital, spin and self-binding terms. If Q_heat < 0
   (the outcome would create energy), scale every X_k by s ∈ [0, 1], found by bisection. If
   Q_heat is still negative at s = 0, return the smallest fragments to the remnant (re-closing
   P and L each time) until Q_heat ≥ 0. Heat is deposited into the remnants in proportion to
   mass and shows as glow (§14.6).

**(e) Tolerances asserted in tests (T-05):** |ΔM|/M ≤ 10⁻¹⁴; |Δ**P**| ≤ 10⁻¹² · M_tot v_imp;
|Δ**L**| ≤ 10⁻¹² · |L_scale|; COM displacement ≤ 10⁻¹² · ΣR; Q_heat ≥ 0.

**(f) Composition.** Mixing is mass-weighted. For cores, GRAVITAS follows LS12 Appendix core
Model 2 ("cores only merge on accretion"): M_core = M_core,t + min(M_core,p, M_lr − M_t) when
M_lr > M_t. Erosion strips mantle first. This lets iron-rich, Mercury-like remnants emerge from
erosive impacts.

### 10.5 Graze-and-merge and hit-and-run (dynamic)

The bodies separate and gravity decides what happens next [model]:

- Exit direction: the tangential part of the relative velocity is kept, and the normal part is
  reflected with restitution ε_n = 0.5, the normal coefficient LS12 §2 used for PKDGRAV
  particles.
- Exit speed: v_out² = v_imp² − (v_cr² − v_esc²). The constant per-unit-reduced-mass loss is
  chosen so that **v_out = v_esc exactly at v_imp = v_cr**. The merge/hit-and-run boundary is
  then continuous with Genda's criterion: below v_cr the pair leaves bound and re-impacts later,
  which is how graze-and-merge works in SPH (LS12 §4.2). Above v_cr it escapes. If
  v_out² ≤ 0, the result is a perfect merge.
- Projectile erosion in hit-and-run uses LS12's reverse impact (eqs. 46–48):
  A = r²(π − (φ − sin φ)/2), φ = 2 arccos((l − r)/r), L = 2√(R² − (R − l/2)²),
  M_interact = ρ_t A L. The impact M_interact → M_p is evaluated with §10.2–10.3 to get the
  projectile's largest remnant. The target keeps M_lr = M_t.
- Dissipated energy becomes heat (§10.4d).

On a molten Theia returning inside its fluid Roche limit, this sequence can tidally shred the
projectile (§11) before the second contact. **The moon-forming disk is meant to emerge from the
dynamics, not be scripted.**

### 10.6 Inelastic bounce

Bounces apply only under the Hill veto of §11.5: a would-be merge inside a host's Roche zone.
The bodies separate with ε_n = 0.5 and ε_t = 1 (LS12 §2 values), and the lost energy becomes
heat.

### 10.7 Rotational shedding

If ω > ω_crit after any event, mass is shed equatorially into prograde orbit at 1.05 R_coll. It
becomes debris, or a massive fragment if it is at least m_min. Shedding continues until
ω ≤ ω_crit. Each parcel carries specific angular momentum r v_parcel, and P, L and E are closed
as in §10.4d. The physical reference point: Earth's breakup period is 1.41 h
(L_crit ≈ 9.95 × 10³⁴ kg m² s⁻¹).

### 10.8 Black-hole absorption

A body or debris particle whose swept path reaches R_coll + r_abs (§15.1) is absorbed. Its
mass and momentum are added to the hole, its orbital angular momentum goes into the hole's spin
(bookkept only), and its mechanical energy goes to E_acc. Stars and planets approaching within
the tidal radius are disrupted first (§11, §15.5).

---

## 11. Tides, Roche limits, rings

### 11.1 Roche limits (spec formulas, written in mass form so they also apply to black holes)

  d_rigid = 1.26 R_p (ρ_p/ρ_s)^{1/3} = 1.26 R_s (M_p/m_s)^{1/3}
  d_fluid = 2.44 R_p (ρ_p/ρ_s)^{1/3} = 2.44 R_s (M_p/m_s)^{1/3}

(The two forms are identical because R_p (ρ_p/ρ_s)^{1/3} = R_s (M_p/m_s)^{1/3}.)

Chandrasekhar's fluid coefficient is 2.455; the spec's 2.44 is used. R_s is R_coll (§9).
Monoliths use d_rigid. Rubble piles, fluids, molten bodies and stars use d_fluid.

### 11.2 Tidal parameter

Φ = (d_R / d)³ is 1 at the Roche limit. Equivalently, Φ ∝ (tidal stretch across the body) /
(self-gravity).

### 11.3 Tidal damage [model]

  D ← D + (h / t_dyn) · max(0, Φ − 1),  t_dyn = √(R_true³ / (G m_s))

D relaxes with e-folding time 10 t_dyn while Φ < 1, and the body disrupts at D ≥ 1.

The rationale is that tidal disruption needs the excess tidal stretch to act for about one
dynamical time of the body. For a 1 km comet with ρ = 0.5 g cm⁻³, t_dyn ≈ 45 min, comparable to
the hours a perijove passage spends inside the Roche limit, as in Shoemaker–Levy 9.

### 11.4 Tidal breakup

- **Fragment count:** N_f = clamp(round(4 √Φ_max), 2, 24) [model]. A Shoemaker–Levy 9-like
  passage at 1.4 R_J (fluid limit ≈ 3.4 R_J for a 0.5 g cm⁻³ comet, Φ ≈ 14) gives 15
  fragments; about 21 were observed.
- **Masses:** lognormal with σ = 0.3 (deterministic RNG), normalised to the parent mass. 5% of
  the mass becomes dust super-particles for the visible stream [model].
- **Positions:** along the tidal axis, spread over 2 R_s Φ^{1/3}, with Σm**δ** = 0 enforced.
- **Velocities:** **v**_c + **ω**_s × **δ**_k, where **ω**_s is the parent's spin. This
  conserves **P** exactly, and any residual **L** goes into fragment spins.
- **Energy:** the separated pieces have less binding energy (Σ E_self,k + mutual PE minus
  E_self,parent > 0). That energy is debited from the fragments' kinetic energy relative to the
  primary, which takes a momentum-conserving recoil: the tidal field does the work, and the
  books close.
- The string-of-pearls spreading then emerges from differential orbits under the integrator.

### 11.5 Hill merge veto

Ohtsuki (1993) and Canup & Esposito (1995) define, for two bodies orbiting a host of mass M_h at
distance d,

  r_p = r_H,pair / (R₁ + R₂),  r_H,pair = d ((m₁ + m₂)/(3 M_h))^{1/3}.

If r_p < 1, the merged body would not fit inside its own Hill sphere, so a would-be merge
becomes a bounce (§10.6). This is the physical reason rings persist inside the Roche zone, and
it also prevents merge–disrupt loops [std].

### 11.6 Visual stretch (render only)

The axis ratio along the tidal axis is 1 + 0.15 Φ, smoothly clamped. This is the "stretching"
the spec asks for, and it is driven directly by Φ.

---

## 12. Debris disks and rings

### 12.1 Super-particles

Each super-particle carries mass m and stands for grains of radius s and density ρ_s. Its
number of grains is n = m / ((4/3)π s³ ρ_s).

When the performance governor (DESIGN §11) must shrink the debris population, it merges pairs
of nearest super-particles bound to the same host. The merged particle sits at the pair's COM
with the COM velocity, so mass and momentum are exact. The pair's relative angular momentum
(small for neighbours) is recorded in the E_debris/L ledger, and the HUD says it happened.

### 12.2 Collisional damping [model, after ring kinetic theory]

Debris bound to a host are binned in semi-major axis (Δa = 0.05 d_fluid) and in 16 azimuthal
sectors.

- Optical depth: τ = Σ n π s² / A_bin.
- Collision rate per particle: ω_c ≈ 3Ωτ (thin-ring estimate; Wisdom & Tremaine 1988).
- Each sub-step, a particle's velocity relative to its sector's mass-weighted mean velocity is
  multiplied by exp(−½ ω_c (1 − ε_n²) Δt), with ε_n = 0.5.
- Relaxing toward the mass-weighted mean conserves each sector's momentum exactly. The lost
  energy goes to the ledger.

The effect: dense disks such as a lunar-forming disk circularise and flatten quickly, while a
tenuous comet stream barely changes. Both outcomes follow from τ, with no switch between them.

### 12.3 Gravitational instability: moonlets

Outside d_fluid, each annulus has a Toomre parameter (Toomre 1964):

  Q = σ_r Ω / (3.36 G Σ).

- If Q < 1 for one orbital period, the annulus aggregates into clumps spaced by
  λ_c = 4π² G Σ / Ω².
- Each clump becomes a massive moonlet if its mass is at least m_min, and otherwise a merged
  super-particle. **P** is exact and the residual **L** goes into moonlet spin.
- Inside d_fluid, nothing aggregates: rings stay rings (Canup & Esposito 1995).

### 12.4 Ring detection

See §16.

---

## 13. Hierarchy, Hill spheres, orbit assist

- **Hill radius** (spec): r_H ≈ a(1 − e)(m / 3M)^{1/3}, using osculating elements relative to
  the body's primary.
- **Primary assignment.** Process bodies in descending mass (ties broken by id). A body's
  primary is the *lightest* heavier body whose Hill sphere contains it; otherwise the root
  barycentre.
- **Binary nodes.** A mutually bound pair whose separation is less than 0.5 × the distance to
  the nearest third body becomes a binary node, with its COM acting as a pseudo-body.
- **Dominant node for a point** (throw origin, prediction). Descend from the root, entering a
  child node whenever the point lies inside its Hill sphere. **Nearest distance is never used.**
- **Osculating elements.** a, e, i, Ω, ω, ν, P, q, Q are computed relative to the node with
  μ = G(M_node + m). They are displayed only (§0).
- **Orbit assist:** **v** = **v**_node + √(G(M_node + m)/r) · **t̂**, with
  **t̂** = ±(**n̂**_ref × **r̂**). **n̂**_ref is the node's orbital-plane normal (the invariable
  plane at the root), and the sign follows the drag's prograde or retrograde sense. The thrown
  mass m is included in μ.
- **Moon stability flag** [verified, D-44]. A moon is "likely stable" when its semi-major axis
  about the planet is below a_crit, in units of the planet's Hill radius r_H:
  - prograde: a_crit/r_H = 0.4031 (1 − 1.1230 e_p − 0.1862 e_s) (Rosario-Franco et al. 2020,
    Table 1: all sampled initial phases stable for 10⁵ planetary orbits);
  - retrograde: a_crit/r_H = 0.668 (1 − 1.236 e_p), for e_p ≤ 0.8 (Quarles et al. 2021, eq. 9;
    fitted for circular moons, so e_s is not in it).

  Domingos, Winter & Yokoyama (2006) give 0.4895 (1 − 1.0305 e_p − 0.2738 e_s) for prograde
  moons (coefficients confirmed in Rosario-Franco et al. 2020, Table 1). Their fits used one
  initial phase and mark the upper edge of the chaotic transition: about 20% too far out for
  prograde moons, and about 0.93 r_H against 0.67 r_H for retrograde ones. The flag uses the
  later fits, which mark where every phase survives. It is a label only; the integration decides.
- **Circumbinary stability limit** (Holman & Wiegert 1999, P-type):
  a_c/a_b = 1.60 + 5.10e − 2.22e² + 4.12μ − 4.27eμ − 5.09μ² + 4.61e²μ², with μ = m₂/(m₁+m₂).
  Kepler-16 gives 0.646 AU, and its planet sits at 0.705 AU. The limit is drawn as an engraved
  ring around binary nodes. The coefficients are checked against the paper before M6.

---

## 14. Stars, light, temperature

### 14.1 Main sequence (spec approximations)

- L = L☉ M^3.5
- R = R☉ M^0.8
- T_eff = T☉ (L/R²)^{1/4} = **5772 K · M^0.475** (M in M☉)

These are deliberately crude, as specified. Below about 0.43 M☉ real stars follow roughly
L ∝ M^2.3. The inspector labels these values "MS approx."

### 14.2 Blackbody colour

The CIE 1931 2° colour-matching functions (the multi-lobe Gaussian fit of Wyman, Sloan & Shirley
2013) are integrated against the Planck spectrum, converted to linear sRGB (Rec. 709 primaries,
D65), and normalised in chromaticity; brightness comes from physics. A 256-entry LUT covers
1000–40 000 K, log-spaced, and is built at startup. Out-of-gamut colours desaturate toward the
white point at constant luminance. Above 40 000 K blackbody chromaticity has converged, so
clamping there is physically faithful. The LUT is checked against an independent Python
implementation in test T-12.

### 14.3 Habitable zone

For a single star the band runs from √(L/1.1) to √(L/0.53) AU, with L in L☉. The bounds are the
flux limits S_eff = 1.1 (moist greenhouse) and 0.53 (maximum greenhouse) of Kasting, Whitmire &
Reynolds (1993). For several stars, GRAVITAS draws iso-flux contours of
S(**x**) = Σ L_i/|**x** − **x**_i|² between 0.53 and 1.1. A binary therefore shows its true
peanut-shaped zone, rendered as a soft hatched band.

### 14.4 Equilibrium temperature

  T_eq = [ (1 − A) Σ L_i / (16 π σ d_i²) ]^{1/4} = **278.33 K** · [(1 − A) Σ L_i/d_i²]^{1/4}

with L in L☉ and d in AU. This assumes a fast rotator with full redistribution and emissivity 1.
Check: Earth with A = 0.306 gives 254 K.

### 14.5 Bond albedo by surface state [model; Solar System analogues]

| Surface state | A |
|---|---|
| Ice-covered | 0.60 |
| Temperate / ocean | 0.30 |
| Bare rock | 0.12 |
| Lava | 0.10 |
| Gas giant | 0.34 |

The ice ↔ ocean transition has 10 K hysteresis (263/273 K). The ice–albedo feedback is real
physics, and the hysteresis prevents flicker.

### 14.6 Surface temperature and impact heat (lumped model) [model]

- Surface temperature: T_s = T_eq + E_h / (c̄_p M).
- Mass-weighted heat capacity c̄_p, in J kg⁻¹ K⁻¹: iron 450, rock 1200, ice 2100, H/He 14 300.
- Cooling: dE_h/dt = −4π R_true² σ (T_s⁴ − T_eq⁴). This is a stiff thermal ODE, not an orbit, so
  it is integrated with implicit Euler. Radiated energy goes to E_rad.
- Order of magnitude: 10³¹ J deposited in Earth gives T_s ≈ 1650 K, which cools over roughly
  1.5 kyr. At 10⁹× warp that is visible in about a minute.

Surface states:

| T_s | State |
|---|---|
| > 1400 K | Molten: fluid cohesion, lava shader, emission from the blackbody at T_s |
| < 273 K (water-bearing) | Ice |
| 273–373 K | Ocean (1-bar approximation) |
| 373–647 K | Steam, no surface water |
| > 647 K | Supercritical |

### 14.7 Atmosphere and rim colour

A body retains an atmosphere if v_esc > 6 √(3kT_eq/m_N₂). This is the standard Jeans-escape
rule of thumb [std].

The rim scattering colour is the host star's blackbody spectrum × λ⁻⁴ (Rayleigh) folded through
the CIE functions. M-dwarf worlds therefore get warmer skies. Rim strength grows with log(M).

### 14.8 Stellar surface (render)

- Linear limb darkening, I(μ)/I(1) = 1 − u(1 − μ) with u = 0.6, a representative visible-band
  solar value.
- Granulation cell scale and animation rate are tied to R and T_eff.
- Surface brightness in HDR is 1.6 (T_eff/5772 K)^1.2, clamped to [1.2, 5]: monotonic in T_eff
  (physically ∝ T⁴, compressed for display) and always above 1, so every star blooms.
- No corona is drawn. The white-light corona is about 10⁻⁶ of the disc's surface brightness and
  would be invisible; a visible halo would be decoration. The halo seen around a star is the
  instrument's glare (the bloom), driven by the surface brightness (D-34).
- Metering (D-36): the display exposure falls from 1 to 0.53 as star discs cover 0.3% to 8%
  of the frame, adapting with a 0.6 s time constant, so a star that fills the view shows its
  limb-darkened surface instead of a white plate. It scales everything, planets and background
  stars included, as a camera's auto-exposure would.

---

## 15. Black holes

### 15.1 Absorption radius

**r_abs = 8 G M / c² = 4 r_s.** In Schwarzschild spacetime a marginally bound particle is
captured if its specific angular momentum is below 4GM/c, the capture cross-section
σ = 16π(GM/c²)²(c/v_∞)² of Shapiro & Teukolsky (1983). That corresponds to a Newtonian parabolic
pericentre r_p = h²/(2GM) = 8GM/c². Outside r_abs the hole is a Newtonian point mass (§19).
For 1 M☉, r_abs = 7.90 × 10⁻⁸ AU.

### 15.2 Accretion luminosity

- L_acc = ε Ṁ c², with ε = 1 − √(8/9) = 0.0572 (thin-disk efficiency at the Schwarzschild ISCO).
- Absorbed mass enters a disk reservoir: dM_d/dt = Ṁ_in − M_d/t_v, so Ṁ = M_d/t_v.
- t_v = 20 × the orbital period at the circularisation radius 2 r_p of the infalling matter
  [model].
- L is capped at L_Edd = 1.257 × 10³¹ W (M/M☉), and the HUD shows "super-Eddington, capped".
- **Glow, bloom and audio intensity are driven by L_acc**, as the spec requires.

### 15.3 Disk temperature

The Shakura & Sunyaev (1973) profile:
T(r) = [3GMṀ/(8πσr³) (1 − √(r_in/r))]^{1/4}, with r_in = r_ISCO = 6GM/c². Colour comes from the
LUT in §14.2.

### 15.4 Lensing (screen space, background layer only)

A point lens with the source at infinity: θ_E = √(4GM/(c² D_L)). Each background pixel at
angular offset θ samples the sky at β = θ − θ_E²/θ. The shadow radius is √27 GM/c²
(2.60 r_s). At F_c = 1 the effect is physically correct and almost invisible; the slow-light
Toy Rule (§20) makes it visible.

### 15.5 Tidal disruption by a black hole

The same Roche machinery applies with M_p = M_BH (mass form, §11.1), giving the r_t ∝
R_*(M_BH/M_*)^{1/3} scaling of Hills (1975) and Rees (1988). Rees's result, roughly half the
debris bound, is an *emergent check* in test T-16, not an imposed rule.

---

## 16. Event detectors (physics definitions)

| Event | Condition |
|---|---|
| Capture | A body's primary changes to node X, its two-body energy relative to X is < 0, and its apocentre is < r_H(X) for one full orbit |
| Ejection | Energy relative to the root barycentre is > 0, r > 3× the system extent, and radial velocity is > 0. Reports v_∞ = √(2E/m) |
| Merger / partial accretion / erosion / catastrophic / super-catastrophic / hit-and-run / graze-and-merge / bounce | The §10.3 regime |
| Roche disruption | §11.4 fires |
| Ring formed | ≥ 64 debris bound to a host with a ∈ [R_coll, 2.5 d_fluid], azimuthal coverage ≥ 330° (33 of 36 bins), held for 3 orbital periods at the median a |
| Moonlet formed | §12.3 fires |
| Black-hole feeding | Ṁ > 10⁻¹² M☉/yr_G, sustained over 1 t_v; "feeding frenzy" at L > 0.1 L_Edd |
| Star ignition | §8.2 |
| Stable for N orbits | N ∈ {10, 100, 1000} consecutive passages through the ascending node in the primary's frame, with the same primary and bound throughout |
| Enters / leaves HZ; freezes; boils | §14.3–14.6 state changes |

---

## 17. Challenge success criteria (evaluated on state only)

1. **Moon that survives 100 orbits.** A body whose primary is not a star reaches the
   stable-for-100 milestone (§16).
2. **Build a ring.** The "Ring formed" event fires for any planet.
3. **A world in the habitable zone for 1,000 years.** A thrown body's local flux S stays in
   [0.53, 1.1] continuously for 1000 yr_G.
4. **Tame a three-body system.** Start from Burrau's Pythagorean problem (masses 3, 4, 5 at rest
   on a 3-4-5 triangle, which classically ends in an ejection). With at most two throws of
   ≤ 0.5 M☉, no star is ejected (§16) for 100 crossing times of the initial configuration.
5. **Cosmic billiards.** With exactly one throw, a pre-existing planet collides with a star. The
   thrown body itself does not count.

---

## 18. Scenarios: initial conditions and sources

**(a) Solar System, J2000.** Barycentric states at JD 2451545.0 TDB from the JPL DE421
ephemeris (PyPI `de421` + `jplephem`, read offline by `scripts/gen-solar-system.py`), rotated
from ICRF to the J2000 ecliptic with obliquity 84 381.448″. GM ratios are DE421's own, so states
and masses are self-consistent (D-31); radii from IAU WGCCRE 2015. Earth+Moon form a single EMB
body, because Readable scale cannot separate the Moon (DECISIONS D-12). The scene is re-centred
on its own barycentre after loading. The derived EMB elements, a = 0.999 996 AU and
e = 0.016 702, match the Standish J2000 table (Table 1: 1.000 002 61 AU, 0.016 711 23) to the
size of the Moon's and planets' perturbations.

**(b) Figure-eight** (Chenciner & Montgomery 2000; initial conditions as tabulated by Simó):

- G = m = 1, **x**₁ = −**x**₂ = (0.97000436, −0.24308753), **x**₃ = 0
- **v**₃ = (−0.93240737, −0.86473146), **v**₁ = **v**₂ = −**v**₃/2
- T = 6.32591398
- Scene units (1 M☉ each, 1 AU): positions unchanged, velocities × 2π, period
  T/(2π) = 1.0068 yr.

**(c) Binary star + circumbinary planet.** Kepler-16 parameters from Doyle et al. (2011):
- Stars: M_A = 0.6897, M_B = 0.20255 M☉; a = 0.22431 AU, e = 0.15944
- Planet: 0.333 M_J, a = 0.7048 AU, e = 0.0069, coplanar

Stellar R and L come from the §14.1 relations, labelled as such. The Holman–Wiegert ring at
0.646 AU is shown.

**(d) Theia giant impact.** Proto-Earth 0.89 M⊕, Theia 0.11 M⊕ (Canup & Asphaug 2001 class).
The initial conditions put the pair on a two-body approach chosen backwards so that contact
occurs at v_imp = 1.05 v_esc and b = 0.71, with the Sun included at 1 AU and True scale. Genda
predicts graze-and-merge.

**(e) Comet shredded by a gas giant.** A rubble-pile comet (R = 1 km, ρ = 0.5 g cm⁻³) is
captured on a jovicentric orbit with apojove of about 0.3 AU and perijove 1.4 R_J (fluid Roche
limit ≈ 3.4 R_J), with Sun and Jupiter included. A committed search script, using the same
integrator, chooses an initial phase for which solar perturbation lowers the *next* perijove
below R_J, as in SL9 1992→1994. The script tunes initial conditions only; the physics is never
adjusted.

**(f) Rogue black hole.** 10 M☉, v_∞ = 50 km s⁻¹, impact parameter 8 AU, inclined 30° to the
ecliptic, starting from 300 AU through the J2000 Solar System. The slow-light Toy Rule is on at
F_c = 10⁵, and the HUD says so.

---

## 19. Not modelled (stated in the About panel)

- General relativity: Mercury's 43″/century perihelion precession is absent, and black holes are
  Newtonian outside r_abs.
- Tidal evolution of orbits and spins.
- Stellar evolution (stars are instantly on the main sequence).
- Radiation pressure, Poynting–Robertson drag, Yarkovsky effect, gas drag, cometary
  non-gravitational forces.
- Planetary oblateness (J2). Rings therefore form in the parent's orbital plane, not the
  planet's equator.
- Debris self-gravity, apart from the Toomre aggregation of §12.3. Debris–debris collisions are
  treated statistically (§12.2).
- Material strength beyond the Q* strength floor.
- Atmospheric dynamics; light-travel time; mass loss from accretion luminosity.

---

## 20. Toy Rules (off unless a scenario enables them; always shown in the HUD)

| # | Rule | Effect | Default |
|---|---|---|---|
| T1 | **Slow light ×F_c** | c_eff = c/√F_c, so r_abs, the shadow and θ_E² scale by F_c. Nothing else uses c, and accretion efficiency uses real c. | Off; Rogue BH: 10⁵ (c/316) |
| T2 | **Indestructible worlds** | Every contact is a perfect merge. P and L are still conserved, and heat is still ledgered. | Off |

Readable scale is not a Toy Rule, because it is a declared measurement mode. It does change
collision cross-sections, so it is listed here for completeness and is always shown in the HUD.

---

## 21. Verification matrix (runs at every milestone; numbers reported in ROADMAP status)

| ID | Test | Acceptance |
|---|---|---|
| T-01 | Earth (EMB) around the Sun, DE421 J2000 state; period from interpolated node crossings over 10 orbits, at η and η/2 | At the default η within 0.05% of 365.25 d (Gaussian-year Kepler value 365.254 d) and within 2 × 10⁻⁴ of Kepler (the leapfrog phase error); the Richardson extrapolation η → 0 within 10⁻⁶ of Kepler |
| T-02 | Two-body orbit with e = 0.9, 10 000 orbits, default η | Max \|ΔE/E\| reported, < 10⁻³ (the bounded O(η²) oscillation through pericentre). No secular drift: mean \|ΔE/E\| at apocentre over the last 1000 orbits within 10% of the first 1000; regression slope × 10⁴ orbits < 0.1 × max. Control: the same orbit without symmetrisation must drift > 10⁻² in 1000 orbits |
| T-03 | Figure-eight (G = m = 1), 10 periods | Max distance from the reference choreography curve < 10⁻³; L_total stays 0 to 10⁻¹³; energy reported |
| T-04 | Kepler III at a ∈ {0.1, 0.5, 1, 5, 30} AU, at η and η/2 | Error ratio between η and η/2 gives order 2 ± 0.1 (second-order scheme); the extrapolated P²/a³ = 1/(M + m) within 10⁻⁶ |
| T-05 | Every collision regime, tidal breakup, shedding, absorption, aggregation (M1: perfect merge and absorption; the rest at M3) | Tolerances of §10.4e; Q_heat ≥ 0; regime map matches hand-computed LS12/Genda boundary cases |
| T-06 | Tunnelling: 1000 seeded trials at 100 × v_esc, including steps 10× longer than the crossing time | 1000/1000 collisions registered |
| T-07 | Determinism: 10k steps twice with merges; advanceTo granularity; snapshot → restore → replay; inputs at exact times, live vs replayed; URL encode/decode (M6) | Bitwise-identical state |
| T-08 | Hyperbolic flyby (11° and 165°) from a finite start: the simulated velocity turn vs the conic's φ(ν₁) − φ(ν₀), ending where the conic says | Relative error < 10⁻⁴ |
| T-09 | Solar System for 10⁴ yr | \|Δ**L**\|/\|**L**\| < 10⁻¹²; \|**P**\| < 10⁻¹⁴ M☉ AU/yr |
| T-10 | J2000 states vs DE421; derived heliocentric elements vs the Standish J2000 table | States and masses are DE421's own (D-31). Elements: terrestrial planets \|Δa/a\| < 10⁻⁴, \|Δe\| < 2 × 10⁻⁴, \|Δi\| < 10⁻³°; giants 10⁻², 5 × 10⁻³, 10⁻²° (osculating barycentric states differ from the mean elements by the Sun's reflex motion); the scene's barycentre at rest at the origin |
| T-11 | Thermal | Earth T_eq = 254 ± 1 K; cooling energy closes the ledger |
| T-12 | Blackbody LUT vs independent Python implementation | ΔE₀₀ < 1 |
| T-13 | Prediction = reality | Released throw follows the predicted path bitwise over the horizon (no debris) |
| T-14 | Ring test particle at 2 R_p around a planet orbiting the Sun, 100 orbits | Relative drift in a < 10⁻⁴ |
| T-15 | Barnes–Hut vs direct for debris | Median relative force error < 10⁻³; 99th percentile < 10⁻² |
| T-16 | Star tidally disrupted by a black hole | Bound fraction 0.5 ± 0.15 (emergent check) |

---

## 22. References

- Archinal, B. A. et al. 2018, Celest. Mech. Dyn. Astron. 130, 22: IAU WGCCRE 2015 [std]
- Benz, W. & Asphaug, E. 1999, Icarus 142, 5: Catastrophic disruptions revisited [verified, Table 3]
- Canup, R. M. & Asphaug, E. 2001, Nature 412, 708: Moon-forming impact [std]
- Canup, R. M. & Esposito, L. W. 1995, Icarus 113, 331: Accretion in the Roche zone [std]
- Chandrasekhar, S. 1969, *Ellipsoidal Figures of Equilibrium* [std]
- Chen, J. & Kipping, D. 2017, ApJ 834, 17: Probabilistic mass–radius relation [verified, Table 1]
- Chenciner, A. & Montgomery, R. 2000, Ann. Math. 152, 881: Figure-eight [std]
- Domingos, R. C., Winter, O. C. & Yokoyama, T. 2006, MNRAS 373, 1227 [checked via RF20]
- Rosario-Franco, M., Quarles, B., Musielak, Z. E. & Cuntz, M. 2020, arXiv:2005.06521
  [verified]
- Quarles, B., Eggl, S., Rosario-Franco, M. & Li, G. 2021, arXiv:2105.00034
  [verified]
- Doyle, L. R. et al. 2011, Science 333, 1602: Kepler-16 [std]
- Genda, H., Kokubo, E. & Ida, S. 2012, ApJ 744, 137: Merging criteria for giant impacts [verified, eq. 16]
- Hills, J. G. 1975, Nature 254, 295 [std]
- Holman, M. J. & Wiegert, P. A. 1999, AJ 117, 621 [check before M6]
- Hut, P., Makino, J. & McMillan, S. 1995, ApJ 443, L93: Building a better leapfrog [std]
- Kasting, J. F., Whitmire, D. P. & Reynolds, R. T. 1993, Icarus 101, 108 [std]
- Leinhardt, Z. M. & Stewart, S. T. 2012, ApJ 745, 79: Collisions between gravity-dominated
  bodies I [verified, eqs. 1, 5–7, 11–12, 15, 22–23, 28, 30, 37, 44, 46–48, 53; Appendix §8.1]
- Ohtsuki, K. 1993, Icarus 106, 228 [std]
- Park, R. S. et al. 2021, AJ 161, 105: JPL DE440/DE441 [std]
- Rees, M. J. 1988, Nature 333, 523 [std]
- Shakura, N. I. & Sunyaev, R. A. 1973, A&A 24, 337 [std]
- Shapiro, S. L. & Teukolsky, S. A. 1983, *Black Holes, White Dwarfs, and Neutron Stars* [std]
- Standish, E. M., *Keplerian Elements for Approximate Positions of the Major Planets*, JPL SSD [std]
- Toomre, A. 1964, ApJ 139, 1217 [std]
- Wisdom, J. & Tremaine, S. 1988, AJ 95, 925 [std]
- Wyman, C., Sloan, P.-P. & Shirley, P. 2013, JCGT 2(2): Analytic CIE matching functions [std]
