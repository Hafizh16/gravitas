# GRAVITAS — Design

> *A pocket universe you can throw planets into.*

Status: Phase 0 (plan). Physics lives in PHYSICS.md, delivery in ROADMAP.md, and the reasoning
behind each choice in DECISIONS.md.

---

## 1. Premise and pillars

GRAVITAS is a toy, not a simulator with a game bolted on. It should feel like an antique
observatory instrument (an orrery, a vernier, an engraved star chart) that has quietly come
alive in your hands.

1. **Throw first, read later.** The first gesture is the whole tutorial. Every panel, number
   and overlay is earned by curiosity and appears after the first throw.
2. **The prediction is a promise.** The engraved path you see while aiming is what will happen,
   computed by the same integrator from the same state (PHYSICS §5).
3. **Consequences are physical, and so is the spectacle.** Glow comes from temperature, flash
   from impact energy, ring brightness from optical depth. Nothing sparkles for its own sake.
4. **Every number is an instrument reading.** Each one has units, is tabular and aligned, and
   is trustworthy.
5. **Mistakes are free.** Rewind is always one gesture away. Curiosity should never cost
   anything.

---

## 2. The first 30 seconds (storyboard)

| t | What the player sees | What the system does |
|---|---|---|
| 0.0 s | Ink-black sky, a faint procedural starfield, and one warm star breathing slowly (granulation, limb darkening). The wordmark **GRAVITAS** fades in, small, top-left, then dims to 40%. | "The Quiet Star" scene: 1 M☉, Readable scale, warp 3·10⁶× (a 1 AU orbit ≈ 10.5 s). Time runs. |
| 1.2 s | A **ghost hand**, drawn in engraved line, presses at ~1 AU from the star, pulls back, and an engraved dotted path loops into an orbit. One italic line beside it: *drag to throw*. | The ghost path is a **real prediction** of the ghost's throw (orbit assist on). It is not an animation. |
| 3–8 s | The player presses. Time holds (a hairline "time held" tick appears on the warp dial). A rubber band stretches back from the press point. The predicted path grows forward along the engraved line, coloured by fate, with a small readout at the cursor: `24.1 km/s · 0.81 v꜀ · e 0.34`. | Prediction runs in the worker, progressively refined (PHYSICS §5). |
| ~8 s | Release. A soft whoosh. The planet is born where the press began and swings into orbit; a fading ribbon trail follows it. The throw drawer slides in from the left, and the rewind tape and warp dial settle in at the bottom. | Input applied at an exact sim time and logged (PHYSICS §5). |
| 10–20 s | The planet completes an orbit. Logbook entry: *"Orbit 1. Aster keeps time: 0.91 yr."* | Event detector §16. |
| 20–30 s | The player throws again, toward the first planet. The path turns **vermilion**, a reticle marks the predicted impact with a countdown `impact in 2.1 s`. Release: hit-stop, flash, shockwave ring, instanced debris that keeps orbiting, a glowing survivor. Logbook: *"Merger. Two worlds, one surface: 1 930 K."* A pulsing rewind glyph invites a second try. | LS12 regime, energy ledger, heat (PHYSICS §10, §14.6). |
| 30 s+ | The player drags the rewind tape. Bodies run backwards along their trails, the debris un-scatters, and the timeline shows the impact marker. Release, throw differently. | Keyframe restore + deterministic replay (PHYSICS §6). |

Definition-of-done check: within 30 s, with no instructions, a stranger has thrown, watched an
orbit, caused a collision, and rewound it.

---

## 3. Interaction design

### 3.1 Throwing (slingshot)

- **Press** on empty space marks the spawn point. It is the intersection of the pointer ray with
  the scene's reference plane (the invariable plane through the root barycentre, or the plane of
  the dominant node). A faint engraved plane grid appears only while aiming.
- **Pull back** to aim. Launch velocity is opposite the drag vector (a slingshot), so the finger
  never covers the path it is drawing (DECISIONS D-06).
- **Speed mapping.** Drag length maps to v/v꜀, where v꜀ is the local circular speed around the
  dominant node. 0–2.5 v꜀ is linear over 0–220 CSS px, with soft detents at 1.00 v꜀ (circular)
  and √2 v꜀ (escape). The detent ticks are engraved on the rubber band.
- **Inclination.** The wheel (or a two-finger vertical drag on touch) during aim tilts the
  launch out of plane in 1° steps, up to ±90°. The current inclination shows in the readout.
- **Orbit assist.** Hold **Shift**, or toggle the **Assist** chip on touch. The speed snaps to
  the circular speed around the dominant node (chosen by Hill sphere, PHYSICS §13), tangential,
  in the drag's prograde or retrograde sense. A brass ◯ badge reads `circular · around Aster
  (Hill)`.
- **Cancel** with Esc or by dragging back into the spawn point.
- **Release** spawns the body. Time resumes at the previous warp.
- **What's thrown** is chosen from the drawer: rocky, ocean, ice, gas giant, comet, star, black
  hole. Each has a mass control (log slider with sensible units). Digit keys 1–7 select.

### 3.2 Prediction display

- **Line.** The path is a single engraved line that fades toward the horizon. Colour and pattern
  both encode fate, so the line reads without colour vision:

| Fate | Token | Pattern |
|---|---|---|
| Bound, low-eccentricity (e < 0.3 around its node) | `fate.bound` (bone) | solid |
| Bound, eccentric (e ≥ 0.3), or crosses another orbit | `fate.eccentric` (blued steel) | long dash |
| Escape (leaves the node's Hill sphere with E > 0) | `fate.escape` (verdigris) | dotted, fading |
| Collision | `fate.collision` (vermilion) | solid to the impact reticle |

- **Fate changes mid-path.** When the fate changes partway (for example, a close encounter turns
  a bound path into an escape), the line changes colour at that point and a small engraved tick
  marks the encounter.
- **Impact reticle.** A collision path ends in a reticle at the predicted contact point, with the
  partner body bracketed and a countdown in *real* seconds at the current warp:
  `impact in 2.1 s · 0.64 yr`.

### 3.3 Selecting and inspecting

- **Click or tap** a body to select it. Brass corner brackets appear, along with an inspector
  plate (§6.3) and the body's engraved overlays:
  - the osculating orbit relative to its primary, graduated every 10° of true anomaly, with q
    and Q marked;
  - the Hill sphere: a dashed circle with a tick ring, and "likely stable" moon zones in hatching;
  - the Roche limit: a vermilion dotted circle, at 30% opacity unless something is inside it;
  - for stars, the habitable zone as a hatched iso-flux band.
- **Double-click** follows the body. **Tab** cycles through bodies. **Delete** removes the
  selection; removal is a logged input, so rewind restores it.

### 3.4 Camera

The camera is a custom rig, not OrbitControls.

- **Pivot.** It is defined in spherical coordinates around a focus point. Focus, distance (in log
  space), yaw and pitch are each driven by **critically damped springs** (ζ = 1, ω₀ = 9 s⁻¹ for
  user input, 3 s⁻¹ for director moves).
- **Inertia.** Releasing an orbit gesture keeps angular velocity, which decays on a 400 ms time
  constant.
- **Zoom** goes toward the cursor and is log-scaled. It spans 10⁻⁶ AU (true-scale surfaces) to
  10⁴ AU.
- **Focus changes** ease with cubic in-out, at a duration ∝ log(distance ratio), clamped to
  0.4–1.6 s.
- **Floating origin.** Rendering is camera-relative, with float64 positions converted on the CPU,
  so zooming to a moon 30 AU from the origin does not jitter.
- **Pointer and keys:** RMB drag (or Alt+LMB) orbits; MMB or Ctrl+drag pans; the wheel zooms.
- **Touch:** one finger throws; two fingers pinch to zoom and drag to orbit; tap selects;
  double-tap follows.

### 3.5 Camera director

- **When it acts.** It runs only while the user is not steering: no camera input for 4 s, and
  never during aiming.
- **Event priority.** Each event's score is log₁₀(energy) + kind weight + recency. Kind weights:
  merger > disruption > capture > ring > ejection > milestone.
- **Framing.** On a qualifying event the director frames its bounding sphere with a spring move,
  holds for 3 s of real time, and returns to the previous framing.
- **Slowing for impacts.** If the prediction system reports an impact less than 1.5 real seconds
  away and the user has not touched the warp in the last 5 s, the director eases warp down so the
  impact takes at least 1.5 s. This is a time-control choice, not physics.
- **Reduced motion.** With `prefers-reduced-motion`, director moves become 200 ms cross-fade cuts.

### 3.6 Time

- **Warp dial.** A logarithmic brass dial at the bottom right runs from 1× (real time) to 10⁹×,
  with detents at each decade. It always shows both the factor and the absolute rate:
  `×3.2·10⁶ · 37 d/s`.
- **Keys.** **Space** pauses; **, / .** step one detent; **→** while paused advances one rendered
  frame.
- **Warp limit.** When warp is auto-limited, the dial's needle splits into the requested
  position (hairline) and the achieved position (filled), and the label reads
  `WARP LIMITED · accuracy kept`.
- **Rewind tape.** A horizontal tape along the bottom edge shows the buffered history. Event
  markers are small engraved glyphs: impacts as vermilion ticks, captures, rings and milestones
  in bone.
  - **Drag** the tape (or hold **←**) to scrub. Scrubbing shows a lightweight render track
    immediately. On release, the worker restores the nearest keyframe and replays to the exact
    time.
  - **Throwing after rewinding** discards the old future. It stays visible as a faint "ghost
    future" until the next event, so the player can compare branches.

### 3.7 Scenarios, challenges, share, photo

- **Scenarios.** A brass index card menu (top-left, under the wordmark) lists them: The Quiet
  Star, Solar System J2000, Figure-Eight, Kepler-16, Theia, Shoemaker–Levy, Rogue Black Hole.
  Each card carries one italic line of context and its sources (a link to PHYSICS §18).
- **Challenges.** Each is a card with its goal, its physical success criterion in plain words
  (PHYSICS §17), and a live progress gauge, e.g. "Moon: orbit 37/100".
- **Share.** "Copy link" encodes the scene into the URL fragment (DECISIONS D-16). The dialog
  states what the link contains exactly, e.g. "4 bodies exact; 1 812 debris particles at reduced
  precision".
- **Photo mode** (**P**):
  - hides the UI;
  - adds depth of field, focused on the selection, with an f-stop control and focus distance in
    AU;
  - exports PNG at 2× (or 4×) device resolution;
  - offers an optional engraved caption plate (scene name, sim time, scale mode).

---

## 4. Art direction: "an antique observatory instrument that came alive"

### 4.1 References (spirit, not pastiche)

- Brass orreries and armillary spheres, which also exaggerate planet sizes and state it (our
  Readable scale is in that tradition).
- Vernier and transit-circle scales: graduations, fine numerals, hairline indices.
- Copperplate-engraved star atlases (Flamsteed, Bode): hatching instead of gradients, italic
  annotations.
- The typography of 18th-century *Philosophical Transactions*: Caslon.
- Heat-blued steel clock hands; verdigris on old brass; vermilion as the "red ink" of
  astronomical charts.

### 4.2 Principles

1. **Ink first.** Space is ink-black and owns at least 85% of the screen. Chrome lives at the
   edges.
2. **Engraved line, not surface.** UI is hairlines on solid ink plates. There is no blur, no
   glassmorphism, no drop shadow, no gradient fill, and corner radius is at most 2 px. Depth
   comes from hatching and line weight.
3. **One alarm colour.** Vermilion means danger or destruction (collision, Roche zone,
   catastrophic outcomes) and nothing else.
4. **Brass is attention.** Brass marks selection, focus and the active control, and nothing
   else.
5. **Numbers are instruments.** Numerals are tabular monospace and aligned on the decimal point,
   with units smaller and dimmer, and SI or astronomical prefixes chosen so mantissas stay
   readable.
6. **Light is physics.** Only physically emissive things exceed 1.0 in HDR, and only they bloom
   (stars, molten surfaces, hot ejecta, accretion disks).
7. **No decoration without a quantity.** This is the rule of PHYSICS §0, applied to visuals.

**Explicitly avoided:** purple or blue gradients, glass cards, emoji, icon-font pictograms,
rounded pill buttons, neon glows on UI, stock textures or images, "space-game" sans-serif HUDs,
default OrbitControls feel.

### 4.3 Colour tokens

These become `src/ui/tokens.ts` and `tokens.css`, written before any UI code (ROADMAP M2).

| Token | Hex | Use |
|---|---|---|
| `ink.950` | `#07070A` | Space clear colour (rendered), page background |
| `ink.900` | `#0D0D10` | Plate fill (panels) |
| `ink.800` | `#16161A` | Pressed or hover plate |
| `bone.100` | `#F1E9D6` | Primary text, primary hairlines |
| `bone.300` | `#D6CCB4` | Secondary text |
| `bone.500` | `#9C937F` | Labels, units, tertiary |
| `bone.700` | `#5F594D` | Disabled, minor graduations |
| `hairline` | `bone.100 @ 18%` | Plate borders, grid |
| `brass.400` | `#C9A44C` | Selection, focus ring, active control |
| `brass.600` | `#8E7231` | Brass pressed, brass dim |
| `vermilion.500` | `#E2432A` | Danger: collision path, Roche, impact countdown |
| `vermilion.700` | `#9E2C1B` | Danger dim (zones) |
| `fate.bound` | = `bone.100` | Prediction: bound |
| `fate.eccentric` | `#7E9CC0` (blued steel) | Prediction: eccentric or crossing |
| `fate.escape` | `#6FA393` (verdigris) | Prediction: escape |
| `fate.collision` | = `vermilion.500` | Prediction: collision |

WCAG contrast on `ink.900`, computed: `bone.100` 16.0:1, `bone.300` 12.2:1, `bone.500` 6.4:1,
`brass.400` 8.2:1, `vermilion.500` 4.7:1, `fate.eccentric` 6.8:1, `fate.escape` 6.8:1.
`bone.700` (2.8:1) is reserved for non-text graduations. Blued steel and verdigris share a
luminance, so for tritan vision the line pattern carries the difference (solid / long dash /
dotted). A script rechecks all of this under protan, deutan and tritan simulation at M5.

### 4.4 Typography

| Role | Face | Sizes / use |
|---|---|---|
| Display | **Libre Caslon Display** | Wordmark (letter-spaced 0.32em, caps), scenario titles 32/24 px |
| Text | **Libre Caslon Text** (regular + *italic*) | Logbook entries (italic 14 px), labels in letter-spaced small caps (11 px, +0.12em), body copy 15 px |
| Numerals | **Iosevka** (300/400/500) | All numbers and units; 13/12/11 px; monospace, so digits are tabular |

All three are self-hosted through `@fontsource`, with no third-party font requests at runtime.
Pairing rationale: Caslon is the face of 18th-century natural philosophy. A narrow, precise mono
reads like the engraved vernier on a brass instrument, which old-style figures would not
(DECISIONS D-13).

### 4.5 Line language and iconography

- **Weights.** Hairlines are 1 device px. Primary orbits are 1.5 px with a 1 px `ink.950`
  "engraving shadow" offset below, the subtle cut-line look of engraving.
- **Graduations** on selected orbits: a minor tick every 10° of true anomaly and a major tick
  every 30°. Periapsis and apoapsis are labelled with the astronomical *q* and *Q* in Caslon
  italic. The ascending node uses a drawn ☊ glyph (SVG).
- **Zones.**
  - Habitable zone: 45° hatching at 6 px pitch, at 12% opacity.
  - Hill sphere: a dashed circle with an outer tick ring.
  - Roche limit: a vermilion dotted circle.
  - Holman–Wiegert limit: a double hairline.
- **Icons** are a custom SVG set drawn in the same 1.5 px engraved stroke: play, pause, rewind,
  photo, share, sound and the scenario index. The throw drawer uses engraved body glyphs:
  - rocky: stippled disc
  - ocean: wave-lined disc
  - ice: cross-hatched disc
  - gas giant: banded disc
  - comet: disc with tail lines
  - star: rayed disc
  - black hole: ink disc with a ring

  There are no emoji and no icon fonts.
- **Ghost hand.** A single-weight line drawing of a hand, animated along an SVG path.

### 4.6 Rendering look per object

Every row names the physical quantity that drives it.

| Object | Look | Driven by |
|---|---|---|
| Star | Limb-darkened disc, slow granulation, glare (bloom); exposure meters the frame (D-34, D-36) | T_eff (blackbody LUT, surface brightness), R, the star's share of the frame |
| Rocky world | Multi-octave terrain, and **craters at the actual impact sites of impacts that happened** (up to 32 per body), sized D ∝ E^0.29 | Seeded terrain; the impact log; T_s state (ice / ocean / steam / lava) |
| Gas giant | Latitude bands with animated turbulence; band palette follows the Sudarsky classes (ammonia, water, clear, alkali, silicate) | T_eq; spin rate (band shear speed); composition |
| Ice world | High-albedo surface with fracture lines | T_s; f_ice |
| Molten | Emissive crust cracks that close as it cools | T_s via the blackbody LUT, E_h decay (PHYSICS §14.6) |
| Atmosphere | Rim scattering | Presence by the Jeans rule; colour from star spectrum × λ⁻⁴ (PHYSICS §14.7) |
| Rubble or comet in the Roche zone | Elongation along the tidal axis | Tidal parameter Φ |
| Debris | Instanced shards / points that keep orbiting physically; hot ejecta glow | Positions from the integrator; grain temperature cooling |
| Rings | Emerge from debris; brightness from optical depth | τ per annulus (PHYSICS §12.2) |
| Black hole | Ink shadow, Einstein-ring lensing of the background, accretion disk | M (θ_E, shadow), Ṁ and L_acc (disk brightness and temperature profile) |
| Trails | Fading ribbons in ring buffers, length = 1 orbit of the body (consistent at any warp) | Integrator positions |
| Starfield | Procedural: colours drawn from an IMF-weighted temperature distribution through the blackbody LUT; faint Hα-and-dust nebula at very low luminance | Seeded; physically coloured set dressing (DECISIONS D-22) |

**Sim-time state vs real-time flourish.** Persistent things (debris, heat glow, rings, remnants)
live in sim time and obey warp. Instantaneous events (flash, shockwave ring, hit-stop) play out
in *real* time, about 0.25–0.8 s, so they are visible at any warp. Their **magnitude** is
physical (impact energy, v_imp), but their **duration** is presentational (DECISIONS D-18).

---

## 5. Voice: the logbook

The logbook is an observer's notebook in Caslon italic: dry, precise, lightly wry, never cute.
Each line is one fact plus at most one turn of phrase, with real numbers and units. Bodies get
deterministic seeded names from a syllable table (e.g. *Aster, Pell, Orrin, Tamsa*) so the
notebook has characters.

- *Capture. Pell now answers to Aster: period 6.2 d.*
- *Merger. Two worlds, one surface: 1 930 K.*
- *Hit-and-run. Orrin grazed Aster at 1.4 vₑₛ꜀ and kept going, lighter by 8%.*
- *Roche limit. Tamsa learns about tides: 15 fragments.*
- *Ring. Debris around Aster has closed the circle.*
- *Ejected. Orrin leaves at 3.1 km/s. It will not be back.*
- *Feeding. The hole drinks 2.4·10⁻⁹ M☉/yr; it is brighter than the Sun.*
- *100 orbits. Kepler would approve.*

The logbook is a screen-reader `aria-live="polite"` region.

---

## 6. HUD layout (ASCII sketches)

Glyphs in the sketches stand in for the custom SVG icons; they are not the final art.

### 6.1 The first ten seconds

```
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ GRAVITAS                                                 READABLE · planets ×1000 ·  │
│                                                          stars ×20                   │
│                                                                                      │
│                                                                                      │
│                                     ·                                                │
│                         ·                                                            │
│                                         ( ✺ )            .  ·  ·  .                  │
│                                                       ·            ·                 │
│                                        ·             ·      ☞╌╌╌○   ·                │
│                                                       ·    drag to throw             │
│                                                          ·  .  ·  .                  │
│                                                                                      │
│                                                                                      │
│                                                                      t 0.04 yr  ▷   │
└──────────────────────────────────────────────────────────────────────────────────────┘
```

Only the wordmark, the scale badge, the star, the ghost hand with its real predicted loop, and
a minimal clock are on screen.

### 6.2 Aiming

```
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ GRAVITAS · The Quiet Star                               READABLE · ×1000 · ×20       │
│ ┌──┐                                                    TIME HELD ‖                  │
│ │◍ │ Rocky world   0.8 M⊕                                                            │
│ │◎ │ Ocean world                    ╭───────╮                                        │
│ │⊗ │ Ice world                    ╭╯       ╰─╮  ← fate.bound (solid bone)            │
│ │⊜ │ Gas giant                   │   ( ✺ )    │                                       │
│ │☄ │ Comet                       ╰╮         ╭╯                                       │
│ │✳ │ Star                         ╰──── ◉ ──╯   ◉ spawn point                         │
│ │● │ Black hole                         ╲                                            │
│ │  │ ─────────                           ╲  rubber band: ticks at 1.00 v꜀ and √2 v꜀    │
│ │◯ │ Assist  (Shift)                      ✛ cursor                                   │
│ └──┘                                      24.1 km/s · 0.98 v꜀ · e 0.03 · i 0°        │
│                                                                                      │
│ ◁◁  ‖  ┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄◆                ×3.2·10⁶ · 37 d/s   │
└──────────────────────────────────────────────────────────────────────────────────────┘
```

The collision variant has the path in vermilion ending in a ⌖ reticle labelled
`impact in 2.1 s · 0.64 yr`, with the partner bracketed in vermilion.

### 6.3 Selection with inspector

```
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ GRAVITAS · Solar System J2000                     READABLE · ×1000 · ×20   ⇪  ◫  ♪   │
│                                                                ┌─ EARTH–MOON (EMB) ─┐│
│                    .  ⋅  ⋅  ⋅  .                               │ mass    1.0123 M⊕  ││
│               ⋅  ╱  hatched HZ  ╲  ⋅                           │ radius  6 371 km   ││
│             ⋅   │   ╭───┼───╮    │   ⋅                         │ a       1.0000 AU  ││
│                 │  ┼   ( ✺ ) ┼   │                             │ e       0.0167     ││
│             ⋅   │   ╰───┼──⌜◍⌝   │   ⋅    q ←  graduations     │ i       0.00°      ││
│               ⋅  ╲          ╎   ╱  ⋅          every 10°        │ P       365.26 d   ││
│                    ⋅  ⋅  ⋅  ⋅                                  │ T_eq    254 K      ││
│                          Hill sphere ⌒ (dashed, tick ring)     │ r_H     0.0100 AU  ││
│                                                                │ state   ocean      ││
│                                                                │ primary Sun (Hill) ││
│ LOGBOOK                                                        │ fate    bound      ││
│ 12.40 yr  100 orbits. Kepler would approve.                    └────────────────────┘│
│ ◁◁  ▷  ┄┄┄┄┄▴┄┄┄┄┄┄┄┄┄┄┄┄▴┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄◆                ×3.2·10⁶ · 37 d/s   │
└──────────────────────────────────────────────────────────────────────────────────────┘
```

Inspector numbers are right-aligned on the decimal. Labels are in `bone.500` small caps and
units are one step smaller. Clicking a value (e.g. *primary*) focuses it.

### 6.4 Rewinding

```
│ ◁◁  ▷  ┄┄┄┄┄▴┄┄┄┄┄┄┄┄┄┄┄┄▼┄┄┄┄┄┄┄┄┄┄┄┄◆╌╌╌╌╌╌╌╌╌╌╌┄┄┄┄┄          REWIND −0.84 yr     │
│                          ▲ impact 11.6 yr    ◆ scrub head    ╌ ghost future          │
```

Bodies retrace their trails, debris converges back, and heat glow returns.

### 6.5 Debug panel (`` ` `` key; physics student view)

```
┌─ INSTRUMENT ───────────────────────────────────────────────┐
│ E_orb        −1.712 345 678 9 ·10⁻⁴  M☉ AU² yr⁻²           │
│ E_total      −1.712 349 012 1 ·10⁻⁴  drift  +2.1·10⁻¹¹     │
│   heat  4.4·10⁻¹⁰  radiated 1.1·10⁻¹¹  self  …  acc …      │
│ |L|           3.118 202 ·10⁻⁵         drift  −6.0·10⁻¹⁵     │
│ |P|           2.9·10⁻¹⁹                                    │
│ h   now 1.84·10⁻³ yr   min 2.2·10⁻⁶   max 3.1·10⁻³        │
│ steps/s 41 200   sym-iter 2.3 (res 4·10⁻¹³)   η 0.02 Fine   │
│ substeps/frame 687   worker 4.1 ms/tick   frame 7.9 ms     │
│ N 9 massive · 1 812 debris (6.1·10⁻⁹ of mass, one-way)     │
│ warp ×3.2·10⁶ req · ×3.2·10⁶ eff   scale READABLE ×1000/×20│
│ toy rules: none                                    fps 120 │
└────────────────────────────────────────────────────────────┘
```

### 6.6 Photo mode

```
┌──────────────────────────────────────────────────────────────────────────────────────┐
│                                                                                      │
│                       (no UI; depth of field on selection)                           │
│                                                                                      │
│                                                                    ┌──────────────┐  │
│                                                                    │ f/2.8  ◁ ▷   │  │
│                                                                    │ focus 0.42 AU│  │
│                                                                    │ caption  ☐   │  │
│                                                                    │ [ EXPORT ]   │  │
│                                                                    └──────────────┘  │
│   Theia · t 3.2 d · TRUE SCALE        ← optional engraved caption plate              │
└──────────────────────────────────────────────────────────────────────────────────────┘
```

The control plate fades out after 2 s of inactivity and is never part of the export.

### 6.7 Mobile portrait

```
┌──────────────────────────┐
│ GRAVITAS      READABLE ▾ │
│                          │
│          ( ✺ )           │
│      ◍                   │
│                          │
│  drag to throw           │
│                          │
│ ─────────────────────────│
│ ◍ ◎ ⊗ ⊜ ☄ ✳ ●  ◯Assist   │  ← throw drawer becomes a bottom strip
│ ◁◁ ▷ ┄┄┄┄┄┄◆  ×3.2·10⁶   │
└──────────────────────────┘
```

The inspector becomes a bottom sheet with a single detent. The logbook collapses to its latest
line above the strip.

---

## 7. Units and number formatting

- **Every number carries a unit**, including in the debug panel. Units are dimmer and one step
  smaller.
- **Auto-ranged units:**
  - mass: M☉ / M_J / M⊕ / kg
  - distance: AU / R⊕ / km
  - time: d / yr / kyr
  - speed: km/s
  - temperature: K
  - energy: J
  - luminosity: L☉
  - accretion: M☉/yr
- Hysteresis on unit switches prevents flicker.
- Scientific notation uses `·10ⁿ` with real superscripts. Spacing is a thin space every 3 digits
  where useful.
- HUD numbers tween over 160 ms (ease-out). Debug numbers never tween (DECISIONS D-24).

---

## 8. Juice and feel

- **Hit-stop.** Duration = clamp(60 + 15·log₁₀(E/10²⁰ J), 60, 120) ms. Only the render clock
  freezes; the simulation is untouched.
- **Camera shake.** Amplitude = clamp(0.002 · log₁₀(E/10²⁰ J), 0, 0.012) × viewport height.
  The noise is seeded (deterministic look), and decay is a critically damped spring of about
  450 ms. Shake is off under `prefers-reduced-motion`.
- **Impact flash.** HDR emissive sprite. Peak luminance ∝ log E, colour from the blackbody LUT at
  the post-impact T_s; 250 ms real time.
- **Shockwave ring.** An engraved ring expanding from the contact point, with a world-space
  radius scaling as E^{1/3}, fading over 600 ms.
- **Debris.** Instanced, and from the integrator.
- **Survivor heat glow.** Physical (PHYSICS §14.6).
- **Press and hover.** Hairline thickens and fill changes to `ink.800` within one frame; brass
  focus ring.
- **Haptics.** `navigator.vibrate(min(40, 8·log₁₀(E/10²⁰ J)))` on impacts where supported.

**Audio**: procedural Web Audio, no files.

| Sound | Synthesis | Physical driver |
|---|---|---|
| Impact thump | Sine sweep plus low-passed noise burst | f₀ = 180 Hz · (M_lr/M⊕)^{−1/3}, clamped to 35–180 Hz (bigger bodies sound lower); level ∝ log E; decay 0.4–1.5 s ∝ log M |
| Drone | Two detuned low oscillators (40–70 Hz) and a slow filter | Level ∝ normalised gravitational potential Σ GM/r at the camera focus |
| Milestone chime | Additive, inharmonic free-bar partials (1, 2.76, 5.40, 8.93) | Pitch rises with milestone tier (10 / 100 / 1000) |
| Throw whoosh | Band-passed noise sweep | Centre frequency ∝ v/v꜀ |
| Accretion hum | Filtered noise | Level ∝ log L_acc |

Controls: master volume and mute (**M**). Audio starts on the first user gesture and is
suspended while the tab is hidden.

---

## 9. Accessibility and motion

- Every function is reachable by keyboard. Focus order runs: drawer → canvas → timeline →
  inspector. The focus ring is 2 px brass.
- `prefers-reduced-motion`:
  - no shake;
  - hit-stop of 0 ms;
  - flash intensity × 0.5;
  - director cuts instead of flights;
  - throw readouts do not animate.
- Contrast is at least 4.5:1 for all text. Fate encoding is redundant, using colour plus pattern.
- The logbook is announced politely. Inspector values are an ARIA table.

---

## 10. Scenarios at a glance (details in PHYSICS §18)

| Scenario | Scale | Default warp | Hook |
|---|---|---|---|
| The Quiet Star | Readable | 3·10⁶× | First run: one star, throw anything |
| Solar System J2000 | Readable | 10⁷× | Real elements; break it |
| Figure-Eight | Readable | 3·10⁶× | A choreography; poke it and watch chaos |
| Kepler-16 | Readable | 10⁶× | Two suns; the stability ring |
| Theia | True | 10³× | Can you make a Moon? |
| Shoemaker–Levy | True | 10⁵× | String of pearls → impacts |
| Rogue Black Hole | Readable + Toy Rule | 10⁸× | An uninvited guest; lensing |

---

## 11. Performance tiers and honest degradation

Target: 60 fps on a mid-range laptop with 200 massive bodies and 5 000 debris particles. A
governor watches the p95 frame time over 3 s and moves between tiers with hysteresis.

| Tier | Render | Simulation |
|---|---|---|
| High | Everything | Debris budget 5 000+ |
| Medium | Lensing and bloom at half resolution; 3 octaves of terrain noise | — |
| Low | Simplified planet shader; no DOF outside photo mode; trails 50% shorter | Debris merged down to a 2 000 budget (PHYSICS §12.1) |

Every degradation is announced once, quietly, in the HUD, for example: *"Reduced detail: debris
merged to 2 000 super-particles to hold 60 fps."* WARP LIMITED is the simulation-side
counterpart (PHYSICS §5).
