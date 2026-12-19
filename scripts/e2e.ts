/**
 * Browser smoke test and milestone screenshots (ROADMAP M2). Builds the app, serves it with
 * `vite preview`, drives it in headless Chromium through the `window.__gravitas` hook, and fails
 * on any console error or failed check. Screenshots go to docs/shots/<milestone>/ at DPR 2.
 *
 *   npm run e2e                 build, check, write docs/shots/m2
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
  keyboard: { press(key: string): Promise<void> };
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
const MILESTONE = 'm2';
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

    // 1. Loads and renders.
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
    await shoot(page, '01-quiet-star');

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
    await shoot(page, '02-solar-system');
    await page.evaluate(() => window.__gravitas!.view(42, 0.55, -1.25));
    await page.waitForTimeout(2500);
    await shoot(page, '03-solar-system-outer');
    await page.evaluate(() => window.__gravitas!.follow('Jupiter'));
    await page.waitForTimeout(3500);
    await shoot(page, '04-jupiter');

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
    await shoot(page, '05-neptune-true-scale');

    // 5. Figure-eight and the instrument panel.
    step('figure-eight and panel');
    await page.evaluate(() => window.__gravitas!.load('figure-eight'));
    await page.waitForTimeout(6000);
    await shoot(page, '06-figure-eight');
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
    await shoot(page, '07-instrument-panel');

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
