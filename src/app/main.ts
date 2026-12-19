/**
 * Application shell: wires the worker bridge, the fixed-tick clock, the renderer, the camera
 * rig and the HUD, and runs the frame loop (PHYSICS §5).
 */
import '@fontsource/libre-caslon-display/400.css';
import '@fontsource/libre-caslon-text/400.css';
import '@fontsource/libre-caslon-text/400-italic.css';
import '../ui/fonts.css';
import '../ui/tokens.css';
import '../ui/app.css';
import { defaultScale, Kind, trueScale } from '../physics/bodies';
import { CameraRig } from '../render/camera';
import { Controls } from '../render/controls';
import { Renderer } from '../render/renderer';
import { World } from '../render/world';
import { SCENARIOS, scenario, type Scenario } from '../scenarios/registry';
import { DebugPanel } from '../ui/debug';
import { Hud } from '../ui/hud';
import { SceneAnalysis } from './analysis';
import type { Keyframe } from '../physics/host';
import { SimBridge, workerEndpoint } from './bridge';
import { FixedTickClock, TICK_S, WarpMeter } from './loop';

/** Warp detents: 1-3 per decade, 1× (real time) to 10⁹× (DECISIONS D-04). */
export const WARP_LADDER = [
  1, 3, 10, 30, 1e2, 3e2, 1e3, 3e3, 1e4, 3e4, 1e5, 3e5, 1e6, 3e6, 1e7, 3e7, 1e8, 3e8, 1e9,
];
/** The worker is asked to run this many ticks ahead of the render clock. */
const LEAD_TICKS = 3;
/** Worker compute budget per tick (ms), PHYSICS §5. */
const BUDGET_MS_PER_TICK = 6;
const ANALYSIS_EVERY_S = 0.5;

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
  current: Scenario = SCENARIOS[0]!;
  private readonly state = new Float64Array(6 * 300);
  private lastKf: Keyframe | undefined;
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
      scenario: (id) => this.load(scenario(id)),
      toggleScale: () => this.toggleScale(),
      togglePause: () => this.togglePause(),
      warpStep: (d) => this.warpStep(d),
    });
    this.debug = new DebugPanel(hudRoot);
    new Controls(canvas, this.rig, {
      picks: () => this.world.picks,
      follow: (id) => this.follow(id),
      unfollow: () => {
        this.rig.unfollow();
        this.world.focusId = 0;
      },
      interacted: () => this.hud.dismissHint(),
    });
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
    this.resize();
    this.load(this.current);
    requestAnimationFrame(this.frame);
  }

  load(s: Scenario): void {
    this.current = s;
    this.bridge.load(
      { scale: s.readable ? defaultScale() : trueScale(), fitScale: true },
      s.build(),
    );
    this.world.reset(s.names);
    this.rig.set(s.view);
    this.clock.reset(0);
    this.clock.warp = s.warp;
    this.clock.paused = false;
    this.warpMeter.clear();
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
    this.hud.setPaused(this.clock.paused);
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
    if (e.target instanceof HTMLInputElement) return;
    switch (e.key) {
      case ' ':
        e.preventDefault();
        this.togglePause();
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
        this.rig.unfollow();
        this.world.focusId = 0;
        break;
      default:
        return;
    }
    this.hud.dismissHint();
  }

  private resize(): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.renderer.resize(w, h, Math.min(window.devicePixelRatio || 1, 2));
  }

  private readonly frame = (nowMs: number): void => {
    requestAnimationFrame(this.frame);
    const t0 = performance.now();
    const dt = Math.max(0, (nowMs - this.lastFrame) / 1000);
    this.lastFrame = nowMs;
    if (dt > 0) this.fps = 0.95 * this.fps + 0.05 * Math.min(240, 1 / dt);

    const bridge = this.bridge;
    const clock = this.clock;
    const ticks = clock.frame(dt);
    const latest = bridge.buffer.latest;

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

    const meta = bridge.meta;
    if (meta) {
      this.world.sync(meta);
      this.hud.setScale(meta.scale);
    }
    const buf = bridge.buffer;
    if (buf.latest && meta) {
      const tRender = clock.renderTime(buf.latest.t);
      const kf = buf.sample(tRender, this.state);
      this.lastKf = kf;
      this.renderT = tRender;
      if (nowMs / 1000 - this.lastAnalysis > ANALYSIS_EVERY_S) {
        this.lastAnalysis = nowMs / 1000;
        this.analysis.update(buf.latest, meta);
        this.world.analyse(this.analysis, meta);
      }
      this.world.trails.ingest(buf.frames);
      this.rig.update(dt);
      if (kf) {
        this.world.update(
          kf.id,
          kf.n,
          this.state,
          this.rig,
          { width: this.renderer.width, height: this.renderer.height },
          tRender,
          nowMs / 1000,
        );
      }
      this.warpMeter.sample(nowMs / 1000, tRender);
      this.renderer.render(dt);
      this.frames++;
    }

    const effective = clock.paused ? NaN : this.warpMeter.effective();
    this.hud.setTime(this.renderT, clock.warp, effective, clock.paused);
    this.hud.setLabels(this.world.labels, this.world.focusId, dt);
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
      warpReq: clock.paused ? 0 : clock.warp,
      warpEff: effective,
      scale: meta?.scale ?? null,
      hMin: this.hMin,
      hMax: this.hMax,
    });
    if (bridge.error) document.body.dataset.error = bridge.error;
    document.body.dataset.frames = String(this.frames);
  };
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
    };
  }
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
};
