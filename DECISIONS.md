# GRAVITAS — Decision Log

Each entry records the decision, why it was made, what else was considered, and what would make
us revisit it. These are decisions taken without asking the user, as the brief directs.

---

**D-01 · Time unit is the Gaussian year (365.256 898 d), not the Julian year.**
*Why:* G = 4π² is exact only if one year is the period of a massless body at 1 AU around 1 M☉,
given the IAU AU and GM☉. Using 365.25 d would make G = 4π² wrong by 4 × 10⁻⁵, which is small
but unnecessary. The UI converts days with 365.256 898 d/yr and says so in a tooltip.
*Alternatives:* keep the Julian year and set G = 4π²·(365.25/365.2569)²; or work in SI.
*Revisit:* never; this is bookkeeping.

**D-02 · KDK leapfrog with the Hut–Makino–McMillan time-symmetrised adaptive step, solved
through explicit KDK positions.**
*Why:* the spec demands symplectic or time-symmetric integration with adaptive steps. KDK
positions depend on h only through known quantities (x + h v + ½h² a), so the implicit
symmetric condition can be iterated with no extra force evaluations. That gives time symmetry
at about the cost of plain leapfrog.
*Alternatives:* Mikkola–Aarseth time-transformed leapfrog (explicit and symmetric, but it
needs a smooth Ω(x) and its gradient; considered more complex for collisions and debris);
power-of-two block steps (cheap but only approximately symmetric); IAS15/RK (excluded by spec).
*Solver (M1):* the implicit equation h = F(h) is solved by a safeguarded iteration: a
bracket [lo, hi] where F(h) ≥ h marks h as acceptable, secant steps on F(h) − h inside the
bracket, plain F(h) otherwise, and geometric bisection as the last resort. The start is a linear
extrapolation of τ along the trajectory. Tolerance 10⁻⁹ (relative); about 3.3–3.7 τ passes per
step. A plain fixed point diverged when an encounter fell inside a trial step (T-06 found it).
If 46 iterations do not converge the step falls back to lo, which is always acceptable; this is
counted in the debug panel. 10⁻¹² was the plan; 10⁻⁹ costs one iteration less and its drift
(−1.4 × 10⁻¹⁰ per 10⁴ orbits at e = 0.9) is far below the bounded oscillation. 10⁻⁶ drifted
−1.3 × 10⁻⁷ per 10⁴ orbits, so it was rejected.
*Revisit:* if T-02 shows drift or the iteration fails to converge in common encounters.

**D-03 · Step criterion: pairwise free-fall time plus a pairwise encounter term, η = 0.02,
δ₀ = 0.01.** *(Revised during M1; the original "free-fall only" plan failed T-08.)*
*Why:* the free-fall time is the spec's min √(r/|a|), reversal-invariant and mass-weighted. On
its own it let a fast flyby (11° deflection) be integrated in a handful of steps, missing the
conic turn angle by 2 × 10⁻³. The encounter term η·max(r/v, √δ₀ · √(r³/Gm)) uses the closest
approach r along the drift segment and the drift velocity v. The reversed step traverses the
same segment with −v, so the term stays time-symmetric. The second argument means a crossing
term never asks for less than 0.1× the pair's free-fall time, so a fast but distant pair cannot
throttle the system. Measured: T-08 error 6.1 × 10⁻⁵ (fast) and 2.2 × 10⁻⁵
(near-parabolic). δ₀ = 0.1 gives 1.8 × 10⁻⁴ for 1% less cost; δ₀ = 1 is 17% cheaper but
1.6 × 10⁻³. Contacts are still handled exactly by CCD.
*Alternatives:* crossing time r/|v| at the start point only (not symmetric under reversal, and
it misses an encounter inside the step); Aarseth's a/ȧ jerk criterion (needs ȧ, an extra pass).
*Revisit:* if a scene is dominated by slow, light, close pairs that the δ₀ floor over-resolves.

**D-04 · Warp is literal (1× = real time) and runs to 10⁹×, not 10⁶×.**
*Why:* at 10⁶× Earth takes 32 s per orbit and Neptune 1.6 hours, and the "1,000 years in the
habitable zone" challenge would take 8.8 hours. 10⁹× (31.7 yr/s) makes the outer system and
that challenge playable. Keeping 1× as real time keeps the units honest. The HUD always shows
the absolute rate too (e.g. 37 d/s). Accuracy is unaffected: warp only adds steps (PHYSICS §5).
*Alternatives:* redefine 1× as "1 day per second" (then the number on the dial is not a true
time ratio).
*Revisit:* if user testing finds the dial range confusing.

**D-05 · Time holds while aiming.**
*Why:* with time frozen, the prediction is exactly the future (bitwise, PHYSICS §5). The spawn
point's surroundings do not slide away during a careful aim at high warp.
*Alternatives:* aim in real time and re-base the prediction every frame. That costs more, and
the promise becomes "approximately".
*Revisit:* add "aim while running" as a settings toggle if players ask.

**D-06 · Slingshot is pull-back: launch velocity is opposite the drag.**
*Why:* "slingshot" in the spec; and on touch the finger sits behind the spawn point, so it does
not cover the predicted path.
*Alternatives:* flick-forward (velocity arrow along the drag, PhET style).
*Revisit:* if first-throw success in the stranger test is below 80%.

**D-07 · Debris are mass-carrying test particles with one-way gravity, Hermite-interpolated
sub-cycling, and Barnes–Hut over the massive bodies.**
*Why:* 5 000 particles with mutual gravity is out of the frame budget, and debris mass is
typically < 10⁻³ of the system. Mass, momentum and angular momentum are still exact at every
accretion and fragmentation event. Hermite interpolation keeps ring particles consistent with a
moving host (chord interpolation would be about 7 500 km off for Earth).
*Alternatives:* everything massive (too slow); debris in host-centric coordinates (more
precise, more code); fully individual block timesteps.
*Revisit:* if T-14 fails, switch to host-relative integration for bound debris.

**D-08 · Worker communication uses transferable ArrayBuffers (ping-pong), not
SharedArrayBuffer.**
*Why:* SharedArrayBuffer requires cross-origin isolation (COOP/COEP headers), which many static
hosts cannot set. Transferables work everywhere at the same zero-copy cost.
*Revisit:* if profiling shows messaging over 1 ms per frame.

**D-09 · Readable scale uses two stated factors, planets ×F_b and stars ×F_s (defaults 1000 and
20), auto-reduced per scene to avoid existing overlaps. Contact geometry is visual; impact
speed is extrapolated to true contact.**
*Why:* one global factor cannot show planets without the Sun swallowing Mercury. Orreries
exaggerate this way and say so. Visual contact geometry keeps the spec's "what you see is what
collides". Energy-correct extrapolation to true contact keeps the regime physics honest.
*Revisit:* if the HUD statement is not understood in testing.

**D-10 · Collision model: Leinhardt & Stewart 2012, with Genda et al. 2012 for grazing merges
and Benz & Asphaug 1999's strength term for km-scale bodies.**
*Why:* LS12 defines exactly the spec's Q_R and M_lr law, with Q*_RD scaling for size, mass ratio
and angle across planetesimals to planets. Genda's fit makes graze-and-merge vs hit-and-run
quantitative. All three sources were checked against the primary text in Phase 0.
Graze-and-merge is played out dynamically (bodies separate bound and re-impact) rather than
merged instantly, so moon-forming disks can emerge.
*Revisit:* if a newer calibrated model is preferred (e.g. machine-learned outcome models).

**D-11 · Radius rules: mass-weighted density for solid bodies (as specified); gas-rich bodies
use Chen & Kipping (2017) slopes anchored to Neptune and Jupiter (see D-30); stars use
R ∝ M^0.8.**
*Why:* the spec's mass-weighted density is fine for rock and ice. It would wrongly double a
10 M_J planet's radius, because giant-planet radii are nearly flat with mass. The Chen & Kipping
slopes are data-driven; anchoring to real planets avoids their hot-Jupiter inflation (+23%).
Spec divergence noted: volume-additive mixing would be the other defensible choice for solids.
We keep the spec's arithmetic mean; it differs by at most 10% in radius for ice–rock mixtures.
*Revisit:* if mixed ice–rock merges look implausible.

**D-12 · The J2000 Solar System uses an Earth–Moon barycentre body; the Moon appears in the
Theia scenario instead.**
*Why:* at Readable ×1000 the Moon's orbit (60 R⊕) lies inside the enlarged Earth. True scale
could show it, but switching scale would then force a collision.
*Revisit:* add an "Earth–Moon (true scale)" scene if requested.

**D-13 · Typefaces: Libre Caslon Display and Text, with Iosevka for numerals; all self-hosted
through @fontsource (all present on npm).**
*Why:* Caslon is the face of 18th-century natural philosophy; a narrow, precise monospace reads
like an engraved vernier and is tabular by construction. Self-hosting means no runtime calls to
third parties.
*Alternatives considered:* IBM Plex Mono (too corporate-familiar), Courier Prime (screenplay
connotation), Fraunces (fashionable editorial look).
*Revisit:* if Iosevka renders poorly at 11 px on low-DPI screens; fall back to Fragment Mono.

**D-14 · Rendering stack: three.js WebGLRenderer, pmndrs `postprocessing`, AgX tone mapping,
luminance-threshold bloom on HDR.**
*Why:* WebGL2 is required by the spec. In HDR only emissive physics exceeds 1.0, so a
threshold bloom is equivalent to emissive-only bloom without a second scene pass. AgX handles
saturated blackbody colours more gracefully than ACES.
*Revisit:* if selective bloom leaks onto lit surfaces; then use a dedicated emissive layer.
*Revised in M2:* AgX was replaced by a custom display transform (D-35).

**D-15 · Determinism: physics uses only basic IEEE operations plus a bundled deterministic libm;
xoshiro128** seeded through splitmix32; per-event RNG sub-streams.** *(PCG32 replaced in M1.)*
*Why:* share links and rewind must replay identically. `Math.sin` and similar functions may
differ between engines, while + − × ÷ and sqrt cannot. PCG32 needs a 64-bit multiply, which in
JavaScript means BigInt (slow, allocating) or a hand-split 32 × 32 product. xoshiro128** needs
only 32-bit shifts, xors and `Math.imul`, which are exact. Its state is four u32 words, so it
snapshots as a Uint32Array. Reference outputs are pinned in tests/physics/rng.test.ts.
*Revisit:* never; it is a lint-enforced invariant.

**D-16 · Share links: versioned binary state in the URL fragment, deflate-raw, base64url.
Massive bodies are bitwise; debris are quantised only if within budget; target ≤ 8 KB, hard cap
64 KB.**
*Why:* "full scene state in a URL" while staying pasteable into chat apps. The share dialog
states exactly what is included. The fragment is never sent to a server.
*Revisit:* if links routinely exceed 8 KB.

**D-17 · Rewind uses keyframes plus deterministic replay, with a separate lightweight render
track for scrubbing.**
*Why:* full snapshots with 5 000 debris are about 330 KB each, so a 64 MB budget holds roughly
200 of them. Keyframes every 0.25 s real time give at least 50 s of rewind at full load (much
more for lighter scenes). The render track makes scrubbing instant; the exact state is rebuilt
on release.
*Revisit:* if the rewind horizon feels short. Compress debris keyframes first.

**D-18 · Event flourishes (flash, shockwave, hit-stop) run in real time; persistent
consequences run in sim time.**
*Why:* at 10⁸× an impact flash in sim time would last a microsecond of screen time. Magnitude
stays physical; only the presentation duration is real-time. Documented in DESIGN §4.6.

**D-19 · No general relativity.**
*Why:* out of scope for the spec; the omission is stated (Mercury precession absent).

**D-20 · Black-hole absorption radius is 8GM/c² (4 r_s); the visibility toy rule is "slow
light", c_eff = c/√F_c.**
*Why:* 8GM/c² is the Newtonian-pericentre equivalent of the Schwarzschild capture condition for
marginally bound matter (h < 4GM/c). One toy knob that rescales c keeps horizon, shadow and
lensing mutually consistent instead of three ad-hoc multipliers.

**D-21 · Thermal model is lumped: T_s = T_eq + E_h/(c̄_p M) with radiative cooling, integrated by
implicit Euler.**
*Why:* it gives plausible magma-ocean timescales (Earth after a 10³¹ J impact cools over about
1.5 kyr) from three physical constants. Implicit Euler is fine for a stiff, non-orbital ODE. The
"No Euler" rule in the spec is about orbits.

**D-22 · Background starfield and nebula are physically coloured set dressing.**
*Why:* the spec forbids stock images and random decoration. Star colours come from an
IMF-weighted temperature draw through the blackbody LUT, and the nebula is faint Hα emission
with dust. It is labelled as backdrop, not simulated.

**D-23 · Rings and moonlets: statistical collisional damping (optical depth) and Toomre-Q
aggregation outside the Roche limit; the Hill-criterion merge veto inside it.**
*Why:* test particles without collisions cannot flatten or circularise a disk, and cannot make
moons. These kinetic-theory models make both emerge from τ, Q and the Roche limit instead of
scripts. The veto stops merge–disrupt loops for a physical reason (r_H < R).

**D-24 · HUD numbers tween over 160 ms; debug-panel numbers never tween.**
*Why:* the spec asks for tweening numbers. A physics reader needs instantaneous truth.

**D-25 · Fate colours: bone (bound), blued steel (eccentric), verdigris (escape), vermilion
(collision), each paired with a line pattern.**
*Why:* four colour-coded fates within the instrument palette. Blued steel and verdigris are
authentic instrument materials; brass stays reserved for selection, and vermilion for danger.
Patterns make the coding robust to colour-vision differences.

**D-26 · Model parameters not taken from the literature are labelled [model] in PHYSICS.md.**
These are: the fragment launch-speed excess (mean 0.4), the remnant velocity's linear dependence
on b, the tidal damage law, the fragment count 4√Φ, the dust fraction 5%, the disk drain time,
the c* interpolation band and the lumped thermal layer. They are tuned only through physical
reasoning and never to force a scenario outcome. Scenario outcomes come from initial conditions,
which are chosen and searched openly (e.g. `tune-sl9.ts`).

**D-27 · Network for source verification.** On 2026-12-18 arxiv.org and ar5iv.labs.arxiv.org
were added to the personal cloud environment's allowed hosts, with the user's approval, to check
LS12, Genda 2012, Benz & Asphaug 1999 and Chen & Kipping 2017 against primary text. JPL SSD is
not reachable, so planetary elements are verified against DE421 from PyPI (`de421`).

**D-28 · `noUncheckedIndexedAccess` is off.**
*Why:* the physics is struct-of-arrays typed-array code. Every element read would need a `!` or
a branch, which hides nothing (typed arrays never yield holes) and adds noise to every formula.
Strict mode, `exactOptionalPropertyTypes` and lint stay on. Array bounds are guaranteed by `n`
and checked by the tests.
*Revisit:* if UI code starts indexing sparse arrays or records; enable it per folder then.

**D-29 · Softening uses the true radii, ε_ij = 10⁻³ (R_true,i + R_true,j).**
*Why:* the scale mode is a display and contact choice. Gravity, and so every orbit, must not
change when the player toggles True/Readable. With R_coll in ε, Readable ×1000 would soften
planet–moon forces by a visible amount. In Readable mode contact happens at
r = R_coll,i + R_coll,j ≫ ε, so softening remains negligible there too.
*Revisit:* never.

**D-30 · Gas-giant radius law: Chen & Kipping slopes, the Neptunian branch anchored to Neptune
and the Jovian branch to Jupiter; they meet at ≈ 0.34 M_J.**
*Why:* anchoring only to Jupiter put a Neptune-mass gas body at 0.89× Neptune's radius (mean
radii throughout: 69 911 km and 24 622 km). With both anchors each branch passes through a real
planet. The crossover moves from Chen & Kipping's 0.414 M_J to 0.344 M_J, just below their
1σ range (0.349–0.471 M_J); the slopes are theirs unchanged. Below the crossover the radius is
also floored at Neptune's mean density, so a merge product with f_gas ≥ 0.2 never comes out
denser than an ice giant. Merges keep a body's measured offset from the law, so Jupiter and
Saturn keep their real radii as they grow.
*Revisit:* if puffy sub-Saturns are wanted (they need an irradiation model, which is out of
scope).

**D-31 · The J2000 Solar System comes straight from the JPL DE421 ephemeris at JD 2451545.0,
with DE421's own GM ratios.**
*Why:* JPL SSD (Horizons, the elements tables) is not reachable from the build environment,
and osculating elements from a table would be heliocentric two-body values anyway. DE421
gives barycentric ICRF states. `scripts/gen-solar-system.py` rotates them to the J2000
ecliptic (obliquity 84 381.448″) and writes `src/scenarios/data/solar-system.ts`. Using DE421's
masses makes the states self-consistent, so T-10 (elements match the source) holds by
construction; T-01 instead checks that Earth's period comes out right.
*Revisit:* if another ephemeris (DE440) is needed for a later epoch.

**D-32 · Readable-scale fit: clearance is the current separation or the bound pericentre;
pairs that touch at true size do not count.**
*Why:* PHYSICS §9 says "no pair overlaps at its osculating pericentre". For an unbound pair the
pericentre may lie in the past, so the current separation is the honest clearance; for a bound
pair the two-body q = h²/(μ(1 + e)) is the closest it will come. A pair already within
1.5 ΣR_true (a contact binary, a body grazing a star) would otherwise drag both factors to 1
and make the whole scene unreadable for one pair that would touch anyway. Of a failing pair the
factor that contributes more to ΣR_coll steps down first, so a tight binary star shrinks the star
factor and leaves planets readable. The J2000 Solar System keeps ×1000 / ×20.
*Revisit:* if a scenario needs a per-body factor.

**D-33 · Planet looks: Sudarsky classes for gas giants by T_eq, methane colours below 70 K,
reflected-light exposure ∝ S^{1/4}.**
*Why:* every colour must come from a quantity. Gas-giant cloud chemistry is set by temperature
(Sudarsky et al. 2000: ammonia clouds below 150 K, water clouds to 350 K, then clear and
alkali-dominated); band contrast grows with T_eq within class I, which is why Saturn (81 K) is
paler than Jupiter (110 K). Below 70 K methane absorbs the red (Uranus cyan, Neptune blue).
Display exposure ∝ S^{1/4} makes brightness track T_eq instead of the 900:1 flux range from
Mercury to Neptune, and is capped at 0.95 so reflected light never reaches the bloom threshold.
*Revisit:* when surface states land (M5): rocky worlds then differ by state, not only iron/ice.

**D-34 · No corona billboard; a star's halo is the bloom (instrument glare).**
*Why:* PHYSICS §14.8 planned "corona brightness ∝ L". The white-light corona is about 10⁻⁶ of
the disc's surface brightness; drawn at any visible level it is decoration, and drawn at 25% of
the disc (the M2 draft) it filled close-ups with grey fog. Glare is what a real instrument shows
around a bright source, and the bloom already derives it from surface brightness.
*Revisit:* if eclipses are added; then the corona becomes visible physics.

**D-35 · Display transform: a hue-preserving luminance curve (identity to 0.7, exponential
shoulder to 1), gamut fit by desaturation, then an ink950 floor.**
*Why:* AgX (D-14) maps everything above ≈ 1 to nearly one grey, so a star's limb darkening
(u = 0.6) vanished, and its toe crushed the ink950 clear colour to #010102, making faint bloom
read as grey discs. Khronos PBR Neutral fixed the shoulder but its toe subtracts the smallest
channel from dim colours, which turned glare wings and faint stars red. A curve on luminance
alone keeps every hue; the identity below the knee keeps surface colours token-true; the screen
blend with ink950 puts the empty sky exactly on the palette.
*Revisit:* if HDR displays are targeted (extended range would replace the shoulder).

**D-36 · Metering: exposure falls from 1 to 0.53 as stars cover 0.3–8% of the frame
(τ = 0.6 s).**
*Why:* no single star brightness works at every distance. Bright enough to glare from 3 AU,
a star filling the view is a white plate; dim enough to show its limb, it does not glare when
small. Cameras and eyes solve this by metering, which is a physical behaviour of the instrument.
It scales everything (planets and background stars dim near a star, as they would), and the
star's surface centre sits at ≈ 0.85 in close-up, inside the curve's linear range.
*Revisit:* if a scene needs a manual exposure (photo mode, M6).

**D-37 · The engraved overlay (trails, glyphs) is drawn after the display transform, straight
to the canvas, depth-tested against a depth-only redraw of the bodies.**
*Why:* hairlines must be exact token colours at exact pixel widths. Drawn in HDR they would be
tone-mapped, bloomed and antialiased by the composer's MSAA instead of analytically. The depth
redraw (bodies only, colour writes off) lets a planet hide the part of a trail behind it.
*Revisit:* if the depth redraw costs too much with 5 000 debris (they are not in it).

**D-38 · Trails: one orbital period, sampled by time (1/200 period) or turning angle (2°),
with Hermite points between keyframes; drawn around a primary only if it is ≥ 10× heavier.**
*Why:* keyframe positions alone gave visibly polygonal trails for fast bodies (figure-eight,
pericentre passages). Keyframes carry velocities, so the same cubic Hermite the renderer
interpolates with fills in points, accurate to ≈ 10⁻⁴ of the orbit at 30° spacing. A moon's
trail is only meaningful in its planet's frame, but for comparable masses (binaries, the
figure-eight) the "primary" is arbitrary and its frame draws nonsense; at a 10:1 ratio the
barycentre is within 9% of the primary's centre. Trails under one pixel across are not drawn.
*Revisit:* if trail upload cost matters at 200 bodies (M6 performance gate).

**D-39 · Labels: four candidate spots off the limb, greedy by priority (focus, stars, mass),
avoiding labels, other bodies and HUD plates; losers fade out in 0.1 s.**
*Why:* overlapping labels at system scale (four inner planets within 40 px) are illegible.
Priority by mass matches what a viewer looks for. A label keeps its spot while the spot is
free, so labels do not hop. An ink knock-out (text-shadow) keeps them legible over glare.
*Revisit:* never, unless labels become interactive.

**D-40 · Follow: frame at 15 radii, never farther than the current view; swing to the lit side
when the camera would see mostly night side.**
*Why:* 60 R left a followed planet at 5% of the screen height. At 15 R the disc spans about a
fifth. A planet seen from behind (phase angle > 100°) is a black disc, which is correct and
useless; the camera turns round by the shorter way to 50° from the star's azimuth during the
focus transition, keeping the user's pitch. This is the first piece of the camera director.
*Revisit:* in M4 when the director takes over cuts.

**D-41 · Until M3, left-drag turns the view.**
*Why:* M3 makes left-drag the slingshot. Until then a toy with an inert left button feels
broken. Middle-drag or Ctrl-drag pans in both versions; right-drag turns in both.
*Revisit:* M3 (done there).
*Done in M3:* left-drag (one finger) throws; right-drag or Alt + left-drag turns; middle-drag or
Ctrl + drag pans. A press on a body's visible disc (4 px or more) turns instead of throwing, so
a body is never born inside another by a careless press; small glyph-sized bodies can still be
thrown near. A second finger cancels a throw and pinches.

**D-42 · Iosevka is subset to the glyphs the UI uses (≈ 14 KB per weight); ☉ is drawn with
Iosevka's ⊙.**
*Why:* the full font is ≈ 1 MB per weight, too much for a numerals face. `scripts/subset-fonts.py`
keeps ASCII, superscripts, the units' symbols, Greek symbols used in physics, and arrows.
Iosevka has no U+2609 ☉, so M☉ would fall back to another face mid-number; the subset maps
U+2609 to Iosevka's ⊙ glyph, which is the same drawing (a circled dot).
*Revisit:* when the inspector (M4) needs new symbols; rerun the subset script.

**D-43 · The browser smoke test runs in software GL and takes Playwright from the
environment.**
*Why:* SwiftShader gives the same pixels with or without a GPU, so the check and the
screenshots are reproducible in CI and in the cloud container. Playwright is not a dependency
because it ships its own browsers and installing a second copy breaks the preinstalled one; the
script resolves it from NODE_PATH. Frame rates in software GL say nothing about the 60 fps
gate, which needs a real GPU.
*Revisit:* when CI with a GPU runner is available.

**D-44 · The moon-stability flag uses the all-phases fits of Rosario-Franco et al. (2020) and
Quarles et al. (2021), not Domingos et al. (2006).**
*Why:* the M3 check found that DWY06's coefficients are quoted correctly (prograde 0.4895,
1.0305, 0.2738, in Rosario-Franco et al. 2020, Table 1), but that DWY06 sampled one initial
phase. Their boundary is the upper edge of the chaotic zone. Rosario-Franco et al. and Quarles
et al. sampled many phases and fit where all of them survive: 0.4031 (1 − 1.1230 e_p −
0.1862 e_s) prograde, 0.668 (1 − 1.236 e_p) retrograde. A flag that says "likely stable" should
not mark a fifth of the zone it covers as stable when it is not. The 2006 paper is not on arXiv,
so its retrograde e_s term was not checked; it is no longer used.
*Revisit:* if a fit that includes the retrograde e_s term appears.

**D-45 · Time travel is a tape: inputs at the time the player saw, rewind replays the log,
and a new input after a rewind cuts a new branch.**
*Why:* the render trails the worker by three ticks and the player acts on what they see, so an
input applied at the worker's own time would land a few ticks late and the prediction would
not be the future. The worker rebuilds the exact state at the render time instead (restore,
replay, last step shortened) and applies inputs there. Rewind restores and replays the
recorded log, so watching a rewound stretch again shows exactly what happened, the player's
own throws included. Throwing after a rewind truncates the log there; the old future stays on
screen as a faint ghost (bodies drawn only where their old path has parted from the new one by
3 px or more) until it runs out or the next event happens.
*Details:*
- Aiming holds time at the rendered time t_0, not at the previous keyframe. A lone star takes
  steps of 0.1 yr, so snapping to a keyframe could jump the clock back by a second of real time.
  The worker's exact state at t_0 serves both the prediction and the throw; the screen shows the
  interpolation at t_0, within the Hermite error.
- Time pauses after any rewind (scrub release, held ← released, or ◁◁), so the player can throw
  differently before the recorded future replays. The next throw resumes time; play does too.
  A pause the player chose stays a pause.
- ◁◁ goes to half a second (at the current warp) before the last throw, or ten seconds back if
  there was none. It pulses vermilion for six seconds after a collision that involves a thrown
  body.
- History snapshots: every 250 ms of wall clock or 100 ms of stepping, whichever comes first,
  so a replay costs at most about 100 ms of work wherever the target is.
- Scrubbing draws from the render track (one keyframe per 1/30 s of real time at the current
  warp, both sides of each change in the body set, 48 MB), with the body metadata of each
  topology cached, so merged bodies reappear when scrubbed back past their merge.
*Alternatives:* apply inputs at the worker's time (simpler; the prediction would be wrong by
three ticks); rewind that forgets the future (then watching again is not watching again).
*Revisit:* if players expect a rewind to keep time running.

**D-46 · The first screen is minimal; the drawer, tape and dial arrive with the first throw.**
*Why:* DESIGN §1 ("throw first, read later") and §6.1. Until then the screen holds the
wordmark, the scale badge, a minimal clock with pause, the star and, in The Quiet Star, the
ghost hand. Picking a scenario from the index also reveals them: that player is already reading.
*Revisit:* if testers look for the warp control before throwing.

**D-47 · Throw defaults and controls.**
*Why:* to make the first throw succeed without reading.
- The drawer opens on a rocky world of 1 M⊕. Digits 1–7 pick the kind; the mass slider is
  logarithmic over each kind's range.
- The readout shows speed in km/s, v/v꜀, e and i about the node. i is the orbit's inclination
  to the node's plane, 0° to 180°: a retrograde throw reads 180°. The plane's sense is the
  system's angular momentum. Where there is none (a lone star, the figure-eight), nothing
  physical picks prograde, so the normal faces the viewer: counter-clockwise on screen is 0°.
- The wheel tilts the launch out of the plane in 1° steps while aiming (up to ±90°).
- With orbit assist, a press without a drag throws a prograde circular orbit; without assist, a
  release within 8 px of the spawn point cancels (the drag went back into the spawn point).
- The ghost hand throws a rocky world at 1 AU to the right of and a little below the star on
  screen, with assist on, every 7 s until the player's first press; its dotted loop is the
  worker's prediction of that throw.
*Revisit:* with stranger-test results.

**D-48 · A merge breaks the survivor's trail.**
*Why:* the merged body starts at the pair's centre of mass, so its position jumps. A trail
interpolated across the jump drew a small zigzag that no body ever flew. The trail now ends where
the survivor was and starts again where the merged body is, with no ribbon between.
*Alternatives:* clear the survivor's trail (loses the orbit that led to the impact); draw the
jump as a straight segment (a path nothing took).

**D-49 · Body labels keep clear of the aiming marks.**
*Why:* while aiming, the readout, the impact reticle and its countdown are what the player
reads. They join the HUD plates as obstacles in the label layout (D-39), every frame, so a
partner's name moves aside instead of sitting under the reticle.
