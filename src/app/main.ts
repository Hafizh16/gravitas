/**
 * Application shell: wires the worker bridge, the fixed-tick clock, the renderer, the camera
 * rig and the HUD, and runs the frame loop (PHYSICS §5). It also owns time travel on the main
 * thread (DESIGN §3.6, DECISIONS D-45): the render track for scrubbing, the tape's markers,
 * and the ghost future after a branch.
 */
import '@fontsource/libre-caslon-display/400.css';
import '@fontsource/libre-caslon-text/400.css';
import '@fontsource/libre-caslon-text/400-italic.css';
import '../ui/fonts.css';
import '../ui/tokens.css';
import '../ui/app.css';
import { defaultScale, Kind, trueScale } from '../physics/bodies';
import type { BodyMeta, Keyframe } from '../physics/host';
import { Flag } from '../physics/state';
import { CameraRig } from '../render/camera';
import { Controls } from '../render/controls';
import { Renderer } from '../render/renderer';
import { World } from '../render/world';
import { SCENARIOS, scenario, type Scenario } from '../scenarios/registry';
import { AimHud } from '../ui/aimhud';
import { DebugPanel } from '../ui/debug';
import { YEAR_S } from '../ui/format';
import { GhostHandView } from '../ui/ghosthand';
import { Hud } from '../ui/hud';
import { bodyName } from '../ui/names';
import type { TapeMarker, TapeState } from '../ui/timeline';
import { SceneAnalysis } from './analysis';
import { SimBridge, workerEndpoint } from './bridge';
import { GhostHand } from './ghost';
import { FixedTickClock, TICK_S, WarpMeter } from './loop';
import { ThrowController } from './throw';
import { RenderTrack, sampleFrames } from './track';

/** Warp detents: 1-3 per decade, 1× (real time) to 10⁹× (DECISIONS D-04). */
export const WARP_LADDER = [
  1, 3, 10, 30, 1e2, 3e2, 1e3, 3e3, 1e4, 3e4, 1e5, 3e5, 1e6, 3e6, 1e7, 3e7, 1e8, 3e8, 1e9,
];
/** The worker is asked to run this many ticks ahead of the render clock. */
const LEAD_TICKS = 3;
/** Worker compute budget per tick (ms), PHYSICS §5. */
const BUDGET_MS_PER_TICK = 6;
const ANALYSIS_EVERY_S = 0.5;
/** Render-track spacing: one keyframe per this much real time at the current warp (s). */
const TRACK_SPACING_S = 1 / 30;
/** Holding ← scrubs back at this multiple of the warp. */
const SCRUB_RATE = 2;
/** ◁◁ lands this long (real seconds at the current warp) before the last throw. */
const BEFORE_THROW_S = 0.5;
/** ◁◁ with no throw to go back to steps back this far (real seconds at the current warp). */
const JUMP_BACK_S = 10;
/** The rewind button pulses this long after a collision involving a thrown body (s). */
const PULSE_S = 6;
/** Ghost paths: at most this many bodies, each with at most this many points. */
const GHOST_BODIES = 16;
const GHOST_POINTS = 256;
/** A ghost path is drawn once its body has drifted this far from the present one (CSS px). */
const GHOST_APART_PX = 3;

class App {
  readonly bridge = new SimBridge(workerEndpoint());
  readonly clock = new FixedTickClock();
  readonly warpMeter = new WarpMeter(1);
  readonly world = new World();
  readonly rig: CameraRig;
  readonly renderer: Renderer;
  readonly analysis = new SceneAnalysis();
  readonly hud: Hud;
  readonly debug: DebugPanel;
  readonly aimHud: AimHud;
  readonly throws: ThrowController;
  readonly ghostHand: GhostHand;
  readonly controls: Controls;
  readonly track = new RenderTrack();
  current: Scenario = SCENARIOS[0]!;
  private readonly state = new Float64Array(6 * 301);
  private readonly ghostState = new Float64Array(6 * 301);
  private lastKf: Keyframe | undefined;
  /** Body metadata by topology, so a scrubbed frame shows the bodies it had. */
  private readonly metas = new Map<number, BodyMeta>();
  private readonly playerIds = new Set<number>();
  /** Tape markers on the present branch, and on the ghost future. */
  readonly markers: TapeMarker[] = [];
  private ghostMarkers: TapeMarker[] = [];
  /** Latest time shown on this branch: the end of the recorded future after a rewind. */
  private maxSeenT = 0;
  scrubbing = false;
  private leftHeld = false;
  scrubT = 0;
  /** A rewind was sent; render the track at its target until the worker answers. */
  private pendingRewind = false;
  private rewindTarget = 0;
  /** Paused by a rewind rather than by the player: the next throw resumes time. */
  private rewindPaused = false;
  private pulseUntilS = -Infinity;
  private readonly trailFrames: Keyframe[] = [];
  private readonly tape: TapeState = {
    start: 0,
    end: 0,
    head: 0,
    recordedEnd: NaN,
    ghostEnd: NaN,
    markers: [],
    ghostMarkers: [],
    rewound: NaN,
  };
  private lastFrame = performance.now();
  private lastAnalysis = -Infinity;
  private lastDiag = -Infinity;
  private fps = 60;
  private frameMs = 0;
  private stepsPerS = 0;
  private stepsPerFrame = 0;
  private workerMsPerFrame = 0;
  private hMin = Infinity;
  private hMax = 0;
  frames = 0;
  renderT = 0;

  constructor(
    readonly canvas: HTMLCanvasElement,
    hudRoot: HTMLElement,
  ) {
    this.rig = new CameraRig(canvas.clientWidth / Math.max(1, canvas.clientHeight));
    this.renderer = new Renderer(canvas, this.world, this.rig);
    this.hud = new Hud(hudRoot, SCENARIOS, {
      scenario: (id) => {
        this.hud.reveal();
        this.load(scenario(id));
      },
      toggleScale: () => this.toggleScale(),
      togglePause: () => this.togglePause(),
      warpStep: (d) => this.warpStep(d),
      warpSet: (w) => this.setWarp(w),
      scrubStart: () => this.scrubStart(),
      scrub: (t) => {
        if (this.scrubbing) this.scrubT = t;
      },
      scrubEnd: (t) => this.scrubEnd(t),
      rewindJump: () => this.rewindJump(),
      drawerChanged: () => undefined,
    });
    this.debug = new DebugPanel(hudRoot);
    this.aimHud = new AimHud(hudRoot);
    const viewport = () => ({ width: this.renderer.width, height: this.renderer.height });
    this.throws = new ThrowController({
      bridge: this.bridge,
      clock: this.clock,
      rig: this.rig,
      world: this.world,
      drawer: this.hud.drawer,
      hud: this.aimHud,
      viewport,
      renderT: () => this.renderT,
      warp: () => this.clock.warp,
    });
    this.ghostHand = new GhostHand({
      bridge: this.bridge,
      rig: this.rig,
      world: this.world,
      view: new GhostHandView(hudRoot),
      viewport,
      renderT: () => this.renderT,
    });
    this.controls = new Controls(canvas, this.rig, {
      picks: () => this.world.picks,
      follow: (id) => this.follow(id),
      unfollow: () => {
        this.rig.unfollow();
        this.world.focusId = 0;
      },
      interacted: () => this.hud.dismissHint(),
      aimStart: (x, y) => this.aimStart(x, y),
      aimMove: (x, y) => this.throws.move(x, y),
      aimEnd: () => this.aimEnd(),
      aimCancel: () => this.throws.cancel(),
      aimTilt: (d) => this.throws.tilt(d),
      aiming: () => this.throws.active,
    });
    this.bridge.onBranch((t, rewind) => this.branched(t, rewind));
    this.bridge.onUpdate(() => {
      const s = this.bridge.stats;
      if (s) {
        if (s.steps > 0) {
          this.hMin = Math.min(this.hMin * 1.01, s.hMin);
          this.hMax = Math.max(this.hMax * 0.99, s.hMax);
        }
        this.stepsPerFrame = 0.9 * this.stepsPerFrame + 0.1 * s.steps;
        this.workerMsPerFrame = 0.9 * this.workerMsPerFrame + 0.1 * s.workerMs;
      }
    });
    window.addEventListener('resize', () => this.resize());
    window.addEventListener('keydown', (e) => this.key(e));
    window.addEventListener('keyup', (e) => this.keyUp(e));
    window.addEventListener('blur', () => {
      this.throws.shift = false;
      if (this.leftHeld) this.keyUp(new KeyboardEvent('keyup', { key: 'ArrowLeft' }));
    });
    this.resize();
    this.load(this.current);
    requestAnimationFrame(this.frame);
  }

  load(s: Scenario): void {
    this.current = s;
    this.throws.cancel();
    this.controls.endAim();
    this.bridge.load(
      { scale: s.readable ? defaultScale() : trueScale(), fitScale: true },
      s.build(),
    );
    this.world.reset((id, flags) => bodyName(s.names, id, (flags & Flag.Player) !== 0));
    this.rig.set(s.view);
    this.clock.reset(0);
    this.clock.warp = s.warp;
    this.clock.paused = false;
    this.clock.held = false;
    this.warpMeter.clear();
    this.track.clear();
    this.metas.clear();
    this.playerIds.clear();
    this.markers.length = 0;
    this.ghostMarkers = [];
    this.maxSeenT = 0;
    this.scrubbing = false;
    this.leftHeld = false;
    this.pendingRewind = false;
    this.rewindPaused = false;
    this.pulseUntilS = -Infinity;
    this.hud.pulseRewind(false);
    this.ghostHand.reset(s.id === 'quiet-star' && !this.hud.revealed, performance.now() / 1000);
    this.lastAnalysis = -Infinity;
    this.hMin = Infinity;
    this.hMax = 0;
    this.hud.setScenario(s);
    this.hud.resetLabels();
    this.hud.setPaused(false);
  }

  follow(id: number): void {
    this.world.focusId = id;
    const radius = (): number => {
      const m = this.bridge.meta;
      if (!m) return 0;
      const k = m.id.indexOf(id);
      return k >= 0 ? m.rColl[k]! : 0;
    };
    this.rig.follow(() => this.positionOf(id), radius() || undefined, this.lightOn(id));
  }

  /** Direction from a body to the most massive (so brightest) star, if it is not that star. */
  private lightOn(id: number): number[] | undefined {
    const m = this.bridge.meta;
    if (!m) return undefined;
    let star = -1;
    for (let k = 0; k < m.n; k++) {
      if (m.kind[k] === Kind.Star && (star < 0 || m.m[k]! > m.m[star]!)) star = k;
    }
    if (star < 0 || m.id[star] === id) return undefined;
    const a = this.positionOf(id);
    const b = this.positionOf(m.id[star]!);
    if (!a || !b) return undefined;
    return [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  }

  /** Current interpolated position of a body, or null. */
  positionOf(id: number): [number, number, number] | null {
    const kf = this.lastKf;
    if (!kf) return null;
    const i = kf.id.indexOf(id);
    if (i < 0) return null;
    return [this.state[6 * i]!, this.state[6 * i + 1]!, this.state[6 * i + 2]!];
  }

  toggleScale(): void {
    const m = this.bridge.meta;
    if (!m) return;
    this.bridge.input({ type: 'scale', readable: !m.scale.readable });
  }

  togglePause(): void {
    this.clock.paused = !this.clock.paused;
    this.rewindPaused = false;
    this.hud.setPaused(this.clock.paused);
  }

  setWarp(w: number): void {
    this.clock.warp = Math.min(1e9, Math.max(1, w));
    this.warpMeter.clear();
  }

  // ------------------------------------------------------------------------------ throwing

  private aimStart(x: number, y: number): boolean {
    if (this.scrubbing || this.leftHeld || this.pendingRewind) return false;
    if (!this.throws.begin(x, y)) return false;
    this.ghostHand.stop();
    this.hud.dismissHint();
    return true;
  }

  private aimEnd(): void {
    const t0 = this.throws.t0;
    const body = this.throws.release();
    if (!body) return;
    addMarker(this.markers, { t: t0, kind: 'throw' });
    if (this.rewindPaused) this.togglePause();
    this.hud.reveal();
    this.hud.pulseRewind(false);
    this.pulseUntilS = -Infinity;
  }

  // ------------------------------------------------------------------------------ time travel

  /** Earliest time the tape can reach: restorable by the worker and shown by the track. */
  private tapeStart(): number {
    const a = this.bridge.history;
    const b = this.track.start;
    return Number.isNaN(b) ? a : Math.max(a, b);
  }

  private scrubStart(): void {
    if (this.throws.active || this.pendingRewind) return;
    this.scrubbing = true;
    this.scrubT = this.renderT;
  }

  private scrubEnd(t: number): void {
    if (!this.scrubbing) return;
    this.scrubbing = false;
    this.seek(t);
  }

  /**
   * Go to time t on the present branch. Within the keyframes the worker already sent, the clock
   * simply moves; further back, the worker restores and replays (bitwise, DECISIONS D-45).
   */
  seek(t: number): void {
    const buf = this.bridge.buffer;
    t = Math.max(this.tapeStart(), Math.min(t, Math.max(this.maxSeenT, this.renderT)));
    this.world.trails.cut(t);
    // Time waits after a rewind, so the player can throw differently before the recorded
    // future replays (play resumes it; a throw resumes it too).
    if (!this.clock.paused) {
      this.clock.paused = true;
      this.rewindPaused = true;
      this.hud.setPaused(true);
    }
    const first = buf.earliest;
    const last = buf.latest;
    if (first && last && t >= first.t && t <= last.t) {
      this.clock.reset(t);
      this.renderT = t;
      return;
    }
    this.pendingRewind = true;
    this.rewindTarget = t;
    this.scrubT = t;
    this.bridge.rewind(t);
  }

  /** ◁◁: to just before the last throw, or back a little if there is none. */
  private rewindJump(): void {
    if (this.throws.active || this.pendingRewind) return;
    const warpYr = this.clock.warp / YEAR_S;
    let target = this.renderT - JUMP_BACK_S * warpYr;
    for (let k = this.markers.length - 1; k >= 0; k--) {
      const m = this.markers[k]!;
      if (m.kind === 'throw' && m.t < this.renderT - 1e-12) {
        target = m.t - BEFORE_THROW_S * warpYr;
        break;
      }
    }
    this.hud.pulseRewind(false);
    this.pulseUntilS = -Infinity;
    this.seek(target);
  }

  /** The worker branched (an input at a past time) or rewound. */
  private branched(t: number, rewind: boolean): void {
    if (rewind) {
      const target = this.pendingRewind ? this.rewindTarget : t;
      this.pendingRewind = false;
      this.clock.reset(target);
      this.renderT = target;
      this.world.trails.cut(target);
      return;
    }
    // The future after t is discarded. If the player had seen more than the worker's lead of
    // it (they rewound first), it stays as a ghost to compare with (DESIGN §3.6).
    const lead = (2 * LEAD_TICKS * TICK_S * Math.max(1, this.clock.warp)) / YEAR_S;
    const seen = this.maxSeenT;
    this.track.branch(t);
    const ghost = this.track.ghost;
    if (ghost.length < 2 || seen - t <= lead) this.track.clearGhost();
    let k = this.markers.length;
    while (k > 0 && this.markers[k - 1]!.t > t) k--;
    this.ghostMarkers = this.track.ghost.length > 0 ? this.markers.slice(k) : [];
    this.markers.length = k;
    this.maxSeenT = t;
    this.clock.tTarget = t;
    this.clock.acc = 0;
    this.world.trails.cut(t);
  }

  /** For scripts: the end of the recorded future. */
  status(): { maxSeenT: number; frameMs: number } {
    return { maxSeenT: this.maxSeenT, frameMs: this.frameMs };
  }

  /** Metadata for a keyframe's bodies (cached by topology; the latest if unknown). */
  private metaFor(kf: Keyframe): BodyMeta | null {
    const m = this.metas.get(kf.topo);
    if (m && m.n === kf.n) return m;
    return this.bridge.meta;
  }

  private remember(meta: BodyMeta): void {
    if (this.metas.get(meta.topo) === meta) return;
    this.metas.set(meta.topo, meta);
    if (this.metas.size > 512) this.metas.delete(this.metas.keys().next().value!);
    for (let k = 0; k < meta.n; k++)
      if (meta.flags[k]! & Flag.Player) this.playerIds.add(meta.id[k]!);
  }

  /** New events: impact markers on the tape; a collision with a thrown body pulses ◁◁. */
  private consumeEvents(nowS: number): void {
    const events = this.bridge.events;
    for (const ev of events) {
      if (ev.type !== 'collision') continue;
      addMarker(this.markers, { t: ev.t, kind: 'impact' });
      if (this.playerIds.has(ev.idA) || this.playerIds.has(ev.idB))
        this.pulseUntilS = nowS + PULSE_S;
      // The ghost future lasts until the next event on the present branch.
      if (this.track.ghost.length > 0 && ev.t > this.track.ghost[0]!.t) {
        this.track.clearGhost();
        this.ghostMarkers = [];
      }
    }
    events.length = 0;
  }

  /** Draw ghost paths for bodies whose old future has parted from the present one. */
  private drawGhostFuture(tRender: number): void {
    const G = this.track.ghost;
    if (G.length < 2) return;
    if (tRender >= G[G.length - 1]!.t) {
      this.track.clearGhost();
      this.ghostMarkers = [];
      return;
    }
    const kg = sampleFrames(G, tRender, this.ghostState);
    const kf = this.lastKf;
    if (!kg) return;
    const cam = this.rig.position;
    const pxPerRad = this.renderer.height / 2 / Math.tan((this.rig.camera.fov * Math.PI) / 360);
    // First ghost keyframe after the present.
    let lo = 0;
    let hi = G.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (G[mid]!.t <= tRender) lo = mid + 1;
      else hi = mid;
    }
    const first = lo;
    const step = Math.max(1, Math.ceil((G.length - first) / (GHOST_POINTS - 1)));
    const marks = this.world.marks;
    let drawn = 0;
    for (let i = 0; i < kg.n && drawn < GHOST_BODIES; i++) {
      const id = kg.id[i]!;
      const gx = this.ghostState[6 * i]!;
      const gy = this.ghostState[6 * i + 1]!;
      const gz = this.ghostState[6 * i + 2]!;
      const j = kf ? kf.id.indexOf(id) : -1;
      if (j >= 0) {
        const apart = Math.hypot(
          this.state[6 * j]! - gx,
          this.state[6 * j + 1]! - gy,
          this.state[6 * j + 2]! - gz,
        );
        const r = Math.hypot(gx - cam[0]!, gy - cam[1]!, gz - cam[2]!);
        if ((apart / Math.max(r, 1e-30)) * pxPerRad < GHOST_APART_PX) continue;
      }
      const P = marks.ghostBuffer(GHOST_POINTS);
      P[0] = gx;
      P[1] = gy;
      P[2] = gz;
      let c = 1;
      for (let k = first; k < G.length && c < GHOST_POINTS; k += step) {
        const f = G[k]!;
        const q = f.id.indexOf(id);
        if (q < 0) break;
        P[3 * c] = f.state[6 * q]!;
        P[3 * c + 1] = f.state[6 * q + 1]!;
        P[3 * c + 2] = f.state[6 * q + 2]!;
        c++;
      }
      marks.ghost(P, c);
      drawn++;
    }
  }

  warpStep(dir: 1 | -1): void {
    const w = this.clock.warp;
    let k = WARP_LADDER.findIndex((v) => v >= w * 0.999);
    if (k < 0) k = WARP_LADDER.length - 1;
    if (dir > 0 && WARP_LADDER[k]! <= w * 1.001) k++;
    if (dir < 0) k--;
    k = Math.max(0, Math.min(WARP_LADDER.length - 1, k));
    this.clock.warp = WARP_LADDER[k]!;
    this.warpMeter.clear();
  }

  private key(e: KeyboardEvent): void {
    if (e.key === 'Shift') this.throws.shift = true;
    if (e.target instanceof HTMLInputElement) return;
    if (e.key >= '1' && e.key <= '7' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      this.hud.drawer.select(Number(e.key) - 1);
      return;
    }
    switch (e.key) {
      case ' ':
        e.preventDefault();
        this.togglePause();
        break;
      case 'ArrowLeft':
        e.preventDefault();
        if (!this.leftHeld && !this.throws.active && !this.pendingRewind) {
          this.leftHeld = true;
          this.scrubT = this.renderT;
        }
        break;
      case 'ArrowRight':
        // One rendered frame forward while paused (DESIGN §3.6).
        e.preventDefault();
        if (this.clock.paused && !this.throws.active)
          this.clock.tTarget += (TICK_S * this.clock.warp) / YEAR_S;
        break;
      case ',':
        this.warpStep(-1);
        break;
      case '.':
        this.warpStep(1);
        break;
      case '`':
        this.debug.toggle();
        break;
      case 's':
      case 'S':
        this.toggleScale();
        break;
      case 'Escape':
        if (this.throws.active) {
          this.throws.cancel();
          this.controls.endAim();
        } else {
          this.rig.unfollow();
          this.world.focusId = 0;
        }
        break;
      default:
        return;
    }
    this.hud.dismissHint();
  }

  private keyUp(e: KeyboardEvent): void {
    if (e.key === 'Shift') this.throws.shift = false;
    if (e.key === 'ArrowLeft' && this.leftHeld) {
      this.leftHeld = false;
      this.seek(this.scrubT);
    }
  }

  private resize(): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.renderer.resize(w, h, Math.min(window.devicePixelRatio || 1, 2));
  }

  private readonly frame = (nowMs: number): void => {
    requestAnimationFrame(this.frame);
    const t0 = performance.now();
    const nowS = nowMs / 1000;
    const dt = Math.max(0, (nowMs - this.lastFrame) / 1000);
    this.lastFrame = nowMs;
    if (dt > 0) this.fps = 0.95 * this.fps + 0.05 * Math.min(240, 1 / dt);

    const bridge = this.bridge;
    const clock = this.clock;
    const aiming = this.throws.active;
    // Time holds while aiming, scrubbing, or waiting for the worker to branch (DECISIONS D-05).
    const fromTrack = this.scrubbing || this.leftHeld || this.pendingRewind;
    clock.held = aiming || fromTrack || bridge.awaitingBranch;
    const ticks = clock.frame(dt);
    const latest = bridge.buffer.latest;

    if (this.leftHeld) {
      const back = (SCRUB_RATE * Math.max(1, clock.warp) * dt) / YEAR_S;
      this.scrubT = Math.max(this.tapeStart(), this.scrubT - back);
    }

    if (bridge.ready && latest) {
      // If the worker has fallen behind, drop the excess instead of sprinting later: the
      // shortfall shows as lower effective warp (WARP LIMITED).
      const lead = LEAD_TICKS * clock.tickYears();
      if (clock.tTarget > latest.t + lead) clock.tTarget = latest.t + lead;
      const wantDiag = this.debug.open && nowMs - this.lastDiag > 250;
      const asked = bridge.advance(
        clock.tTarget + lead,
        BUDGET_MS_PER_TICK * Math.max(1, ticks),
        Math.max(1, 2 * ticks),
        wantDiag,
      );
      if (asked && wantDiag) this.lastDiag = nowMs;
    }

    const buf = bridge.buffer;
    if (bridge.meta) this.remember(bridge.meta);
    this.track.add(buf.frames, (TRACK_SPACING_S * Math.max(1, clock.warp)) / YEAR_S);
    this.track.trimBefore(bridge.history);
    this.consumeEvents(nowS);
    const pulse = nowS < this.pulseUntilS;
    this.hud.pulseRewind(pulse);

    let kf: Keyframe | undefined;
    let tRender = this.renderT;
    if (fromTrack && this.track.frames.length > 0) {
      tRender = this.scrubT;
      kf = this.track.sample(tRender, this.state);
    } else if (buf.latest) {
      tRender = clock.renderTime(buf.latest.t);
      kf = buf.sample(tRender, this.state);
    }
    const meta = kf ? this.metaFor(kf) : bridge.meta;
    if (meta) {
      this.world.sync(meta);
      this.hud.setScale(meta.scale);
    }
    if (kf && meta) {
      this.lastKf = kf;
      this.renderT = tRender;
      if (!fromTrack && !aiming) this.maxSeenT = Math.max(this.maxSeenT, tRender);
      if (nowS - this.lastAnalysis > ANALYSIS_EVERY_S) {
        this.lastAnalysis = nowS;
        this.analysis.update(fromTrack ? kf : (buf.latest ?? kf), meta);
        this.world.analyse(this.analysis, meta);
      }
      this.feedTrails(fromTrack, tRender);
      this.rig.update(dt);
      this.world.update(
        kf.id,
        kf.n,
        this.state,
        this.rig,
        { width: this.renderer.width, height: this.renderer.height },
        tRender,
        nowS,
      );

      const marks = this.world.marks;
      marks.begin(this.rig.camera, this.rig.position);
      if (this.throws.update()) {
        const node = this.throws.node!;
        marks.grid(node.center, node.normal, this.throws.radius);
        const p = this.throws.current();
        if (p && this.throws.armed) marks.path(p, this.throws.origin);
      }
      this.ghostHand.frame(nowS, aiming, (id) => this.positionOf(id));
      this.drawGhostFuture(tRender);
      marks.end();

      this.warpMeter.sample(nowS, tRender);
      this.renderer.render(dt);
      this.throws.draw((id) => this.world.displayName(id));
      this.frames++;
    }
    this.aimHud.setHeld(aiming || fromTrack);

    const held = clock.held;
    const effective = clock.paused || held ? NaN : this.warpMeter.effective();
    this.hud.setTime(this.renderT, clock.warp, effective, clock.paused, held);
    const recorded = this.maxSeenT - this.renderT > (2 * TICK_S * Math.max(1, clock.warp)) / YEAR_S;
    const ghost = this.track.ghost;
    const tape = this.tape;
    tape.start = this.tapeStart();
    tape.end = this.renderT;
    tape.head = this.renderT;
    tape.recordedEnd = recorded ? this.maxSeenT : NaN;
    tape.ghostEnd = ghost.length > 0 ? ghost[ghost.length - 1]!.t : NaN;
    tape.markers = this.markers;
    tape.ghostMarkers = this.ghostMarkers;
    tape.rewound = recorded ? this.renderT - this.maxSeenT : NaN;
    this.hud.setTape(tape);
    this.hud.setLabels(this.world.labels, this.world.focusId, dt, this.aimHud.obstacles());
    const s = bridge.stats;
    if (s)
      this.stepsPerS = 0.95 * this.stepsPerS + 0.05 * (dt > 0 ? s.steps / Math.max(dt, 1e-3) : 0);
    this.frameMs = 0.9 * this.frameMs + 0.1 * (performance.now() - t0);
    this.debug.update({
      diag: bridge.diag,
      diag0: bridge.diag0,
      stats: s,
      stepsPerS: this.stepsPerS,
      stepsPerFrame: this.stepsPerFrame,
      workerMsPerFrame: this.workerMsPerFrame,
      frameMs: this.frameMs,
      fps: this.fps,
      n: meta?.n ?? 0,
      warpReq: clock.paused || held ? 0 : clock.warp,
      warpEff: effective,
      scale: meta?.scale ?? null,
      hMin: this.hMin,
      hMax: this.hMax,
    });
    if (bridge.error) document.body.dataset.error = bridge.error;
    document.body.dataset.frames = String(this.frames);
  };

  /**
   * Trails follow the rendered time. In play they take keyframes as they arrive; while
   * scrubbing they are cut back to the scrub head, and regrow from the track going forward.
   */
  private feedTrails(fromTrack: boolean, tRender: number): void {
    const trails = this.world.trails;
    if (!fromTrack) {
      trails.ingest(this.bridge.buffer.frames);
      return;
    }
    trails.cut(tRender);
    const F = this.track.frames;
    const out = this.trailFrames;
    out.length = 0;
    // Track frames newer than the trails' last and not after the head (usually none).
    for (let k = F.length - 1; k >= 0 && out.length < 64; k--) {
      const f = F[k]!;
      if (f.t > tRender) continue;
      if (f.t <= trails.lastT) break;
      out.push(f);
    }
    out.reverse();
    if (out.length > 0) trails.ingest(out);
  }
}

/** Insert a marker in time order, once (replays report the same events again, bitwise). */
function addMarker(list: TapeMarker[], m: TapeMarker): void {
  let k = list.length;
  while (k > 0 && list[k - 1]!.t > m.t) k--;
  for (let j = k - 1; j >= 0 && list[j]!.t === m.t; j--) if (list[j]!.kind === m.kind) return;
  list.splice(k, 0, m);
}

const canvas = document.getElementById('stage') as HTMLCanvasElement;
const hud = document.getElementById('hud') as HTMLElement;
const app = new App(canvas, hud);

/** Test and debugging hook (used by scripts/e2e.ts). */
declare global {
  interface Window {
    __gravitas?: {
      app: App;
      tick: number;
      load(id: string): void;
      /** Follow a body by display name; returns false if there is none. */
      follow(name: string): boolean;
      view(distance: number, pitch?: number, yaw?: number): void;
      samples(): number;
      maxSamples(): number;
      /** Screen position (CSS px) and radius of a body by display name, or null. */
      screen(name: string): { x: number; y: number; r: number } | null;
      /** What the time machinery and the aim are doing, for scripts. */
      status(): AppStatus;
    };
  }
}

interface AppStatus {
  t: number;
  n: number;
  names: string[];
  aiming: boolean;
  held: boolean;
  paused: boolean;
  warp: number;
  fate: number;
  predictionDone: boolean;
  predictionPoints: number;
  impactT: number;
  /** Display name of the body the prediction collides with ('' if none). */
  impactWith: string;
  revealed: boolean;
  markers: TapeMarker[];
  ghostFrames: number;
  history: number;
  maxSeenT: number;
  busy: boolean;
  rewindMs: number;
  replayMs: number;
  frameMs: number;
  scrubbing: boolean;
}
window.__gravitas = {
  app,
  tick: TICK_S,
  load: (id) => app.load(scenario(id)),
  follow: (name) => {
    const k = app.current.names.indexOf(name);
    if (k < 0) return false;
    app.follow(k + 1);
    return true;
  },
  view: (distance, pitch, yaw) => {
    app.rig.logDist.snap(Math.log(distance));
    if (pitch !== undefined) app.rig.pitch.snap(pitch);
    if (yaw !== undefined) app.rig.yaw.snap(yaw);
  },
  samples: () =>
    app.renderer.gl.getContext().getParameter(WebGL2RenderingContext.SAMPLES) as number,
  maxSamples: () => app.renderer.gl.capabilities.maxSamples,
  screen: (name) => {
    for (const p of app.world.picks) {
      if (app.world.displayName(p.id) === name) return { x: p.x, y: p.y, r: p.rPx };
    }
    return null;
  },
  status: () => {
    const p = app.throws.current();
    const m = app.bridge.meta;
    return {
      t: app.renderT,
      n: m?.n ?? 0,
      names: m ? Array.from(m.id, (id) => app.world.displayName(id)) : [],
      aiming: app.throws.active,
      held: app.clock.held,
      paused: app.clock.paused,
      warp: app.clock.warp,
      fate: p ? p.fate : -1,
      predictionDone: app.throws.fresh && (p?.done ?? false),
      predictionPoints: p?.n ?? 0,
      impactT: p?.impact ? p.impact.t : NaN,
      impactWith: p?.impact ? app.world.displayName(p.impact.partner) : '',
      revealed: app.hud.revealed,
      markers: app.markers.slice(),
      ghostFrames: app.track.ghost.length,
      history: app.bridge.history,
      maxSeenT: app.status().maxSeenT,
      busy: app.bridge.awaitingBranch,
      rewindMs: app.bridge.lastRewindMs,
      replayMs: app.bridge.lastReplayMs,
      frameMs: app.status().frameMs,
      scrubbing: app.scrubbing,
    };
  },
};
