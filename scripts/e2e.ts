/**
 * Browser checks and milestone screenshots (ROADMAP M2, M3). Builds the app, serves it with
 * `vite preview`, drives it in headless Chromium with real pointer and key input, reads its
 * state through the `window.__gravitas` hook, and fails on any console error or failed check.
 * Screenshots go to docs/shots/<milestone>/ at DPR 2.
 *
 * The M3 stranger flow: the ghost hand shows, a throw goes into orbit, a second throw collides,
 * the tape is dragged back, and a different throw leaves the old future as a ghost.
 *
 *   npm run e2e                 build, check, write docs/shots/m3
 *   npm run e2e -- --no-build   reuse dist/
 *
 * Playwright is not a project dependency (it ships its own browsers); the script resolves it
 * from NODE_PATH or a global install, e.g. NODE_PATH=$(npm root -g) npm run e2e.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The slice of Playwright's API used here (it is not a project dependency, so no types). */
interface Page {
  goto(url: string, o?: { waitUntil?: 'load' }): Promise<unknown>;
  waitForFunction(f: () => boolean, arg: null, o?: { timeout?: number }): Promise<unknown>;
  waitForTimeout(ms: number): Promise<void>;
  evaluate<R>(f: () => R | Promise<R>): Promise<R>;
  evaluate<R, A>(f: (a: A) => R | Promise<R>, a: A): Promise<R>;
  screenshot(o?: { path?: string; type?: 'png' | 'jpeg'; quality?: number }): Promise<Buffer>;
  keyboard: {
    press(key: string): Promise<void>;
    down(key: string): Promise<void>;
    up(key: string): Promise<void>;
  };
  mouse: {
    move(x: number, y: number, o?: { steps?: number }): Promise<void>;
    down(): Promise<void>;
    up(): Promise<void>;
  };
  click(selector: string): Promise<void>;
  on(e: 'console', f: (m: { type(): string; text(): string }) => void): void;
  on(e: 'pageerror', f: (e: Error) => void): void;
}
interface Browser {
  newPage(o: {
    viewport: { width: number; height: number };
    deviceScaleFactor: number;
  }): Promise<Page>;
  close(): Promise<void>;
}
interface Playwright {
  chromium: { launch(o: { args: string[] }): Promise<Browser> };
}

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4174;
const URL = `http://localhost:${PORT}/`;
const MILESTONE = 'm3';
const SHOTS = join(ROOT, 'docs', 'shots', MILESTONE);

function loadPlaywright(): Playwright {
  const require = createRequire(import.meta.url);
  try {
    return require('playwright') as Playwright;
  } catch {
    console.error('playwright not found: set NODE_PATH to a node_modules that has it.');
    process.exit(2);
  }
}

const results: { name: string; ok: boolean; detail: string }[] = [];
/** Log progress so a stalled step is visible. */
function step(what: string): void {
  console.log(`--    ${what}`);
}

function check(name: string, ok: boolean, detail: string): void {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'pass' : 'FAIL'}  ${name.padEnd(34)} ${detail}`);
}

async function waitForServer(): Promise<void> {
  for (let k = 0; k < 100; k++) {
    try {
      const r = await fetch(URL);
      if (r.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`preview server did not start on ${URL}`);
}

/** Pixel statistics of a PNG screenshot, decoded by the page itself. */
async function pixelStats(page: Page, png: Buffer): Promise<{ lit: number; max: number }> {
  return page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const ctx = c.getContext('2d')!;
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let lit = 0;
    let max = 0;
    for (let i = 0; i < d.length; i += 4) {
      const y = 0.2126 * d[i]! + 0.7152 * d[i + 1]! + 0.0722 * d[i + 2]!;
      if (y > 40) lit++;
      if (y > max) max = y;
    }
    return { lit: lit / (d.length / 4), max };
  }, png.toString('base64'));
}

async function frames(page: Page): Promise<number> {
  return page.evaluate(() => Number(document.body.dataset.frames || 0));
}

async function shoot(page: Page, name: string): Promise<void> {
  await page.screenshot({ path: join(SHOTS, `${name}.jpg`), type: 'jpeg', quality: 88 });
}

type Status = ReturnType<NonNullable<Window['__gravitas']>['status']>;

async function status(page: Page): Promise<Status> {
  return page.evaluate(() => window.__gravitas!.status());
}

async function screenOf(page: Page, name: string): Promise<{ x: number; y: number; r: number }> {
  const p = await page.evaluate((n) => window.__gravitas!.screen(n), name);
  if (!p) throw new Error(`${name} is not on screen`);
  return p;
}

/** Poll the app's state until pred holds (or the timeout passes); returns the last state. */
async function until(page: Page, pred: (s: Status) => boolean, ms: number): Promise<Status> {
  const end = Date.now() + ms;
  let s = await status(page);
  while (!pred(s) && Date.now() < end) {
    await page.waitForTimeout(100);
    s = await status(page);
  }
  return s;
}

/** Where `aimFor` left the pointer. */
const aimAt = { x: 0, y: 0 };

/**
 * Hold the pointer down at (x, y) and sweep drag directions (from `startDeg`, screen angles
 * with y down) and lengths until the prediction satisfies want. Leaves the pointer down at the
 * first match (or the last try), at `aimAt`.
 */
async function aimFor(
  page: Page,
  x: number,
  y: number,
  want: (s: Status) => boolean,
  lengths: number[],
  startDeg = 0,
): Promise<Status | null> {
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (const len of lengths) {
    for (let k = 0; k < 24; k++) {
      // Alternate either side of the starting direction: the likely answers come first.
      const deg = startDeg + (k % 2 === 0 ? 1 : -1) * Math.ceil(k / 2) * 15;
      const a = (deg * Math.PI) / 180;
      aimAt.x = x + len * Math.cos(a);
      aimAt.y = y + len * Math.sin(a);
      await page.mouse.move(aimAt.x, aimAt.y, { steps: 2 });
      const s = await until(page, (q) => q.predictionDone, 1500);
      if (want(s)) return s;
    }
  }
  return null;
}

/**
 * Install a probe: for each pointer move on the canvas with the button held (an aim), is the
 * band at the pointer in the next animation frame?
 */
async function probeBand(page: Page): Promise<void> {
  await page.evaluate(() => {
    // No named inner functions here: the bundler would wrap them in a helper the page lacks.
    const hits: boolean[] = [];
    document.getElementById('stage')!.addEventListener('pointermove', (e: PointerEvent) => {
      if ((e.buttons & 1) === 0) return;
      const x = e.clientX;
      const y = e.clientY;
      requestAnimationFrame(() => {
        const b = document.querySelector('.aim .band')!;
        hits.push(
          Math.abs(Number(b.getAttribute('x2')) - x) < 0.6 &&
            Math.abs(Number(b.getAttribute('y2')) - y) < 0.6,
        );
      });
    });
    (window as unknown as { __band: boolean[] }).__band = hits;
  });
}

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  if (!args.has('--no-build')) {
    const b = spawnSync('npx', ['vite', 'build'], { cwd: ROOT, stdio: 'inherit' });
    if (b.status !== 0) process.exit(b.status ?? 1);
  }
  mkdirSync(SHOTS, { recursive: true });
  // Vite's own entry, not npx, so that kill() reaches the server process itself.
  const vite = join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
  const server: ChildProcess = spawn(
    process.execPath,
    [vite, 'preview', '--port', String(PORT), '--strictPort'],
    { cwd: ROOT, stdio: ['ignore', 'ignore', 'inherit'] },
  );
  const stop = () => server.kill();
  process.on('exit', stop);
  process.on('SIGINT', () => process.exit(130));
  process.on('SIGTERM', () => process.exit(143));
  const { chromium } = loadPlaywright();
  // Software GL so the run is the same on machines with and without a GPU.
  const browser = await chromium.launch({
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
  });
  try {
    await waitForServer();
    const page = await browser.newPage({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
    });
    const errors: string[] = [];
    page.on('console', (m) => {
      // Chromium's software GL logs performance notes as warnings; only errors count.
      if (m.type() === 'error') errors.push(m.text());
    });
    page.on('pageerror', (e) => errors.push(e.message));

    // 1. Loads and renders; the ghost hand demonstrates a throw.
    step('load');
    await page.goto(URL, { waitUntil: 'load' });
    await page.waitForFunction(() => Number(document.body.dataset.frames || 0) > 5, null, {
      timeout: 60_000,
    });
    const f0 = await frames(page);
    await page.waitForTimeout(2000);
    const f1 = await frames(page);
    check('frames advance', f1 > f0, `${f1 - f0} frames in 2 s (software GL at DPR 2)`);
    const quiet = await pixelStats(page, await page.screenshot());
    check(
      'canvas renders (Quiet Star)',
      quiet.max > 200 && quiet.lit > 1e-4 && quiet.lit < 0.2,
      `peak luminance ${quiet.max.toFixed(0)}, lit fraction ${quiet.lit.toExponential(1)}`,
    );
    // Catch the demonstration mid-pull: hand opaque, band stretched, before the path grows.
    await page.waitForFunction(
      () => {
        const g = document.querySelector<HTMLElement>('.ghost-hand');
        const band = g?.querySelector<SVGElement>('.ghost-band');
        return (
          !!g &&
          !!band &&
          g.style.display !== 'none' &&
          Number(g.style.opacity) > 0.9 &&
          band.style.display !== 'none'
        );
      },
      null,
      { timeout: 30_000 },
    );
    const ghost = await page.evaluate(() => {
      const g = document.querySelector<HTMLElement>('.ghost-hand')!;
      return {
        shown: g.style.display !== 'none',
        text: g.textContent,
        chrome: document.querySelector('#hud')!.classList.contains('revealed'),
      };
    });
    check(
      'ghost hand, minimal chrome',
      ghost.shown && ghost.text === 'drag to throw' && !ghost.chrome,
      `"${ghost.text}", drawer and tape hidden until the first throw`,
    );
    await shoot(page, '01-ghost-hand');

    // 2. The stranger flow (ROADMAP M3): throw, orbit, collide, rewind, throw differently.
    step('first throw');
    const sol = await screenOf(page, 'Sol');
    await probeBand(page);
    const tBefore = (await status(page)).t;
    // Pull straight down from the left of the star: the launch goes up the screen, tangential.
    const bound = await aimFor(page, sol.x - 260, sol.y, (q) => q.fate === 1, [80, 100], 90);
    // Wiggle around the chosen pull so the band probe sees a run of moves, then settle back.
    const rest = { ...aimAt };
    for (let k = 0; k < 16; k++) {
      const a = (k * Math.PI) / 4;
      await page.mouse.move(rest.x + 3 * Math.cos(a), rest.y + 3 * Math.sin(a));
      await page.waitForTimeout(30);
    }
    await page.mouse.move(rest.x, rest.y);
    await until(page, (q) => q.predictionDone && q.fate === 1, 3000);
    const held = await status(page);
    await page.waitForTimeout(400);
    const heldLater = await status(page);
    check(
      'aim holds time and predicts',
      bound !== null && held.held && heldLater.t === held.t && held.t >= tBefore,
      `held at t = ${held.t.toFixed(5)} yr; fate bound, ${bound?.predictionPoints ?? 0} path points`,
    );
    const band = await page.evaluate(() => (window as unknown as { __band: boolean[] }).__band);
    const bandHits = band.filter(Boolean).length;
    check(
      'band follows within one frame',
      band.length > 10 && bandHits === band.length,
      `${bandHits}/${band.length} pointer moves drawn in the next animation frame`,
    );
    await shoot(page, '02-aim-bound');
    await page.mouse.up();
    const thrown = await until(page, (q) => q.names.includes('Aster') && !q.busy, 3000);
    check(
      'throw applied at the held time',
      thrown.names.includes('Aster') &&
        thrown.revealed &&
        thrown.markers.length === 1 &&
        thrown.markers[0]!.t === held.t,
      `${thrown.names.join(', ')}; throw logged at t = ${thrown.markers[0]?.t.toFixed(5)} yr`,
    );
    await page.waitForTimeout(3500);
    const orbiting = await status(page);
    check(
      'orbit',
      orbiting.names.includes('Aster') && orbiting.t > held.t,
      `Aster in orbit at t = ${orbiting.t.toFixed(4)} yr`,
    );
    await shoot(page, '03-orbit');

    step('second throw collides');
    const aster = await screenOf(page, 'Aster');
    const r = Math.max(aster.r, 6) + 14;
    const dir = Math.atan2(aster.y - sol.y, aster.x - sol.x);
    // Press just outside Aster, away from Sol; the launch is opposite the pull, so pulling
    // outward throws inward at Aster. Only a prompt hit will do: warp is limited in software GL.
    const collide = await aimFor(
      page,
      aster.x + r * Math.cos(dir),
      aster.y + r * Math.sin(dir),
      (q) => q.fate === 4 && q.impactWith === 'Aster' && q.impactT - q.t < 0.06,
      [16, 30, 50, 80],
      (dir * 180) / Math.PI,
    );
    await shoot(page, '04-aim-collision');
    const impactT = collide?.impactT ?? NaN;
    await page.mouse.up();
    const merged = await until(page, (q) => q.markers.some((m) => m.kind === 'impact'), 30_000);
    const impact = merged.markers.find((m) => m.kind === 'impact');
    check(
      'collision as predicted',
      collide !== null && impact !== undefined && impact.t === impactT,
      `predicted t = ${impactT.toFixed(9)} yr, merged at ${impact?.t.toFixed(9)} yr`,
    );
    await page.waitForTimeout(600);
    const pulse = await page.evaluate(() =>
      document.querySelector('button.rewind')!.classList.contains('pulse'),
    );
    check('rewind invites', pulse, 'the rewind button pulses after the impact');
    await shoot(page, '05-after-impact');

    step('rewind');
    const throw2 = merged.markers.filter((m) => m.kind === 'throw')[1]!;
    const tape = await page.evaluate(() => {
      const head = document.querySelector('.tape-head')!.getBoundingClientRect();
      return { hx: head.x + head.width / 2, hy: head.y + head.height / 2 };
    });
    await page.mouse.move(tape.hx, tape.hy);
    await page.mouse.down();
    const scrubFrames: number[] = [];
    for (let k = 1; k <= 12; k++) {
      // The tape keeps growing until the press holds time, so aim at where the mark is now.
      const mark = await page.evaluate(() => {
        const e = document.querySelectorAll('.tape-mark.throw')[1];
        return e ? e.getBoundingClientRect().x + e.getBoundingClientRect().width / 2 : NaN;
      });
      const xTarget = (Number.isFinite(mark) ? mark : tape.hx - 100) - 14;
      await page.mouse.move(tape.hx + ((xTarget - tape.hx) * k) / 12, tape.hy);
      await page.waitForTimeout(60);
      scrubFrames.push((await status(page)).frameMs);
    }
    const scrubbing = await status(page);
    await shoot(page, '06-scrub');
    await page.mouse.up();
    const rewound = await until(page, (q) => !q.busy && !q.scrubbing, 3000);
    const scrubMs = Math.max(...scrubFrames);
    check(
      'scrub and rewind',
      scrubbing.scrubbing && rewound.t < throw2.t && rewound.paused && !rewound.busy,
      `scrubbed to t = ${rewound.t.toFixed(5)} yr (before the throw at ${throw2.t.toFixed(5)}); ` +
        `main-thread frame ≤ ${scrubMs.toFixed(1)} ms while scrubbing; ` +
        (Number.isFinite(rewound.replayMs)
          ? `worker replay ${rewound.replayMs.toFixed(1)} ms ` +
            `(round trip ${rewound.rewindMs.toFixed(0)} ms)`
          : 'inside the keyframe buffer, no replay needed'),
    );

    step('throw differently');
    await page.keyboard.down('Shift');
    await aimFor(page, sol.x + 200, sol.y + 40, (q) => q.fate === 1, [40]);
    await page.mouse.up();
    await page.keyboard.up('Shift');
    const rethrown = await until(page, (q) => !q.busy && q.n === 3, 3000);
    await page.waitForTimeout(1200);
    const branched = await status(page);
    check(
      'new branch with a ghost future',
      rethrown.n === 3 &&
        !branched.paused &&
        branched.ghostFrames > 1 &&
        !branched.markers.some((m) => m.t === throw2.t),
      `${branched.names.join(', ')}; old throw dropped from the log, ghost of ` +
        `${branched.ghostFrames} keyframes`,
    );
    await shoot(page, '07-ghost-future');

    // 2. Solar System: trails, labels, glyphs.
    step('solar system');
    await page.evaluate(() => window.__gravitas!.load('solar-system'));
    await page.waitForTimeout(4000);
    const ss = await page.evaluate(() => {
      const app = window.__gravitas!.app;
      const g = (app.world.trails as unknown as { geometry: { drawRange: { count: number } } })
        .geometry;
      const labels = [...document.querySelectorAll<HTMLElement>('.body-label')].filter(
        (e) => e.style.display !== 'none' && Number(e.style.opacity) > 0.5,
      );
      return { indices: g.drawRange.count, labels: labels.map((e) => e.textContent) };
    });
    check('trails drawn', ss.indices > 0, `${ss.indices / 6} ribbon segments`);
    check('labels shown', ss.labels.length >= 4, ss.labels.join(', '));
    await shoot(page, '08-solar-system');

    // Hold ← to scrub back through the Solar System, then release: the worker replays.
    step('solar system rewind');
    await page.waitForTimeout(4000);
    const ss0 = await status(page);
    await page.keyboard.down('ArrowLeft');
    const ssFrames: number[] = [];
    for (let k = 0; k < 10; k++) {
      await page.waitForTimeout(150);
      ssFrames.push((await status(page)).frameMs);
    }
    await page.keyboard.up('ArrowLeft');
    const ss1 = await until(page, (q) => !q.busy, 3000);
    check(
      'solar system rewind',
      ss1.t < ss0.t && Number.isFinite(ss1.replayMs) && ss1.replayMs < 250,
      `${(ss0.t - ss1.t).toFixed(3)} yr back; worker restore and replay ` +
        `${ss1.replayMs.toFixed(1)} ms (round trip ${ss1.rewindMs.toFixed(0)} ms through ` +
        `software-GL frames); main-thread frame ≤ ${Math.max(...ssFrames).toFixed(1)} ms while ` +
        `scrubbing`,
    );
    await page.keyboard.press(' ');
    await page.evaluate(() => window.__gravitas!.view(42, 0.55, -1.25));
    await page.waitForTimeout(2500);
    await shoot(page, '09-solar-system-outer');
    await page.evaluate(() => window.__gravitas!.follow('Jupiter'));
    await page.waitForTimeout(3500);
    await shoot(page, '10-jupiter');

    // 3. Scale toggle: True scale shrinks Jupiter to its real radius and the badge says so.
    step('scale toggle');
    const before = await page.evaluate(() => document.querySelector('.scale-badge')!.textContent);
    await page.keyboard.press('s');
    await page.waitForTimeout(1500);
    const after = await page.evaluate(() => {
      const m = window.__gravitas!.app.bridge.meta!;
      const k = window.__gravitas!.app.current.names.indexOf('Jupiter');
      return {
        badge: document.querySelector('.scale-badge')!.textContent,
        r: m.rColl[k]!,
        rTrue: m.rTrue[k]!,
      };
    });
    check(
      'scale toggle',
      after.r === after.rTrue && before !== after.badge,
      `"${before}" → "${after.badge}", R_Jupiter = R_true`,
    );

    // 4. Floating origin: Neptune followed at 4·10⁻⁴ AU in True scale must not shake.
    step('neptune jitter');
    await page.evaluate(() => {
      window.__gravitas!.follow('Neptune');
    });
    await page.waitForTimeout(2500);
    await page.evaluate(() => window.__gravitas!.view(4e-4));
    await page.waitForTimeout(1500);
    // What the GPU receives is float32. The mesh must be placed camera-relative, and its float32
    // rounding must be far below a pixel; a naive fround(x) − fround(camera) path is reported
    // for contrast (at 30 AU it is off by ~2·10⁻⁶ AU, several pixels at this distance).
    const jitter = await page.evaluate(async () => {
      const app = window.__gravitas!.app;
      const id = app.current.names.indexOf('Neptune') + 1;
      const views = (
        app.world as unknown as {
          views: Map<number, { mesh: { position: { x: number; y: number; z: number } } }>;
        }
      ).views;
      const pxPerRad = app.renderer.height / 2 / Math.tan((app.rig.camera.fov * Math.PI) / 360);
      let ours = 0;
      let naive = 0;
      let maxOffset = 0;
      let n = 0;
      for (let k = 0; k < 40; k++) {
        await new Promise((r) => requestAnimationFrame(r));
        const kf = (app as unknown as { lastKf: { id: Uint32Array } | null }).lastKf;
        const v = views.get(id);
        if (!kf || !v) continue;
        const i = kf.id.indexOf(id);
        const cam = app.rig.position;
        const st = (app as unknown as { state: Float64Array }).state;
        const p = v.mesh.position;
        const m = [p.x, p.y, p.z];
        let d2 = 0;
        let e2 = 0;
        let n2 = 0;
        for (let c = 0; c < 3; c++) {
          const exact = st[6 * i + c]! - cam[c]!;
          d2 += exact * exact;
          e2 += (Math.fround(m[c]!) - exact) ** 2;
          n2 += (Math.fround(st[6 * i + c]!) - Math.fround(cam[c]!) - exact) ** 2;
          maxOffset = Math.max(maxOffset, Math.abs(m[c]!));
        }
        const d = Math.sqrt(d2);
        ours = Math.max(ours, (Math.sqrt(e2) / d) * pxPerRad);
        naive = Math.max(naive, (Math.sqrt(n2) / d) * pxPerRad);
        n++;
      }
      return { ours, naive, maxOffset, n };
    });
    check(
      'no jitter at 4e-4 AU (Neptune)',
      jitter.n > 20 && jitter.maxOffset < 1e-2 && jitter.ours < 0.01,
      `float32 placement error ${jitter.ours.toExponential(1)} px ` +
        `(naive float32 world coordinates: ${jitter.naive.toFixed(1)} px)`,
    );
    await shoot(page, '11-neptune-true-scale');

    // 5. Figure-eight and the instrument panel.
    step('figure-eight and panel');
    await page.evaluate(() => window.__gravitas!.load('figure-eight'));
    await page.waitForTimeout(6000);
    await shoot(page, '12-figure-eight');
    await page.keyboard.press('Backquote');
    await page.waitForTimeout(1500);
    const panel = await page.evaluate(() => {
      const e = document.querySelector<HTMLElement>('.debug')!;
      const r = e.getBoundingClientRect();
      // Nothing may spill out of the panel.
      let spill = 0;
      for (const c of e.querySelectorAll('span')) {
        const b = c.getBoundingClientRect();
        if (b.width > 0 && (b.right > r.right + 0.5 || b.left < r.left - 0.5)) spill++;
      }
      return { hidden: e.hidden, spill };
    });
    check('debug panel', !panel.hidden && panel.spill === 0, `${panel.spill} clipped spans`);
    await shoot(page, '13-instrument-panel');

    check('no console errors', errors.length === 0, errors.slice(0, 3).join(' | ') || 'none');
  } finally {
    await browser.close();
    server.kill();
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  console.log(`screenshots: ${SHOTS}`);
  process.exit(failed.length ? 1 : 0);
}

void main();
