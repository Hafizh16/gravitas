/**
 * Barnes–Hut octree over the massive bodies, for debris forces (PHYSICS §3.2): monopole nodes,
 * opening angle θ (default 0.6), and the node holding a particle's current host always opened,
 * so the dominant attractor is exact.
 *
 * The same walk culls the swept collision test (PHYSICS §4.5): with `sweeping` set, a node is
 * only summed as a monopole if none of its bodies can be reached within the sub-step, and every
 * body that can be is listed in `cand` for the exact test.
 *
 * Nodes are stored depth-first, so a node's first child is the next node and `next` skips its
 * subtree: traversal needs no stack. Built once per sub-step time from the interpolated
 * positions. No allocation after construction.
 */

/** The body arrays a tree is built over and writes forces into (DebrisIntegrator). */
export interface TreeSource {
  readonly px: Float64Array;
  readonly py: Float64Array;
  readonly pz: Float64Array;
  readonly pm: Float64Array;
  readonly pe2: Float64Array;
  /** Collision radii. */
  readonly prc: Float64Array;
  readonly f: Float64Array;
  /** Particle position and G in slots 0–3 (scalars travel by array: V8 boxes double arguments). */
  readonly io: Float64Array;
  /** Index of the particle's current host body, or −1. */
  hint: number;
  /**
   * Swept-test culling: when set, bodies whose end positions lie within R_coll + reach of the
   * particle's are listed in cand[0 … nCand). reach is the particle's chord length plus the
   * longest body chord of the sub-step, so the list holds every possible contact.
   */
  sweeping: boolean;
  reach: number;
  readonly cand: Int32Array;
  nCand: number;
}

/** √3, a cell's diagonal over its width; with a margin for rounding in the culling bound. */
const DIAG = 1.7320508075688772 * (1 + 1e-9);
/** Relative margin on culling distances (the bound is exact; this absorbs rounding). */
export const CULL_MARGIN = 1 + 1e-9;

/** Bodies per leaf; leaves are summed directly. */
const LEAF = 2;
/** Depth cap for coincident bodies. */
const MAX_DEPTH = 40;

export class BarnesHut {
  readonly theta: number;
  private readonly theta2: number;
  private readonly perm: Int32Array;
  /** Position of each body in perm. */
  private readonly pos: Int32Array;
  private readonly tmp: Int32Array;
  private readonly oct: Uint8Array;
  private readonly counts: Int32Array;
  private readonly cx: Float64Array;
  private readonly cy: Float64Array;
  private readonly cz: Float64Array;
  private readonly mass: Float64Array;
  private readonly size2: Float64Array;
  /** Distance from the centre of mass within which a member body could be touched: cell
   *  diagonal plus the largest collision radius in the cell. */
  private readonly far: Float64Array;
  private readonly first: Int32Array;
  private readonly count: Int32Array;
  private readonly next: Int32Array;
  private readonly leaf: Uint8Array;
  private nodes = 0;
  /**
   * Cell centre and half-width by depth, [4 × depth + 0…3]: node() reads its cell here rather
   * than from double arguments, which V8 would box on every call.
   */
  private readonly cube = new Float64Array(4 * (MAX_DEPTH + 2));
  /** Node interactions in the last traversal (for the benchmark). */
  visits = 0;

  constructor(capacity: number, theta = 0.6) {
    this.theta = theta;
    this.theta2 = theta * theta;
    const nodeCap = 2 * capacity + 8;
    this.perm = new Int32Array(capacity);
    this.pos = new Int32Array(capacity);
    this.tmp = new Int32Array(capacity);
    this.oct = new Uint8Array(capacity);
    this.counts = new Int32Array(9 * (MAX_DEPTH + 2));
    this.cx = new Float64Array(nodeCap);
    this.cy = new Float64Array(nodeCap);
    this.cz = new Float64Array(nodeCap);
    this.mass = new Float64Array(nodeCap);
    this.size2 = new Float64Array(nodeCap);
    this.far = new Float64Array(nodeCap);
    this.first = new Int32Array(nodeCap);
    this.count = new Int32Array(nodeCap);
    this.next = new Int32Array(nodeCap);
    this.leaf = new Uint8Array(nodeCap);
  }

  build(src: TreeSource, n: number): void {
    const px = src.px;
    const py = src.py;
    const pz = src.pz;
    let x0 = Infinity;
    let y0 = Infinity;
    let z0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    let z1 = -Infinity;
    for (let j = 0; j < n; j++) {
      const x = px[j]!;
      const y = py[j]!;
      const z = pz[j]!;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      if (z < z0) z0 = z;
      if (z > z1) z1 = z;
      this.perm[j] = j;
    }
    let half = 0.5 * Math.max(x1 - x0, y1 - y0, z1 - z0);
    if (!(half > 0)) half = 1;
    this.nodes = 0;
    const cube = this.cube;
    cube[0] = 0.5 * (x0 + x1);
    cube[1] = 0.5 * (y0 + y1);
    cube[2] = 0.5 * (z0 + z1);
    cube[3] = half;
    if (n > 0) this.node(src, 0, n, 0);
    for (let k = 0; k < n; k++) this.pos[this.perm[k]!] = k;
  }

  private node(src: TreeSource, first: number, count: number, depth: number): void {
    const cube = this.cube;
    let cx = cube[4 * depth]!;
    let cy = cube[4 * depth + 1]!;
    let cz = cube[4 * depth + 2]!;
    let half = cube[4 * depth + 3]!;
    const perm = this.perm;
    const px = src.px;
    const py = src.py;
    const pz = src.pz;
    // While every member falls in one octant, shrink the cell instead of emitting a node with a
    // single child. Every internal node then has two or more children, so a tree has at most
    // 2N − 1 nodes however tightly bodies cluster (a planet and its moons far from the star
    // made long single-child chains that overflowed the node arrays and lost bodies), and
    // cells hug their members, which tightens the opening test.
    while (count > LEAF && depth < MAX_DEPTH) {
      const j0 = perm[first]!;
      const o0 = (px[j0]! >= cx ? 1 : 0) | (py[j0]! >= cy ? 2 : 0) | (pz[j0]! >= cz ? 4 : 0);
      let single = true;
      for (let a = first + 1; a < first + count; a++) {
        const j = perm[a]!;
        const o = (px[j]! >= cx ? 1 : 0) | (py[j]! >= cy ? 2 : 0) | (pz[j]! >= cz ? 4 : 0);
        if (o !== o0) {
          single = false;
          break;
        }
      }
      if (!single) break;
      const q = 0.5 * half;
      cx = o0 & 1 ? cx + q : cx - q;
      cy = o0 & 2 ? cy + q : cy - q;
      cz = o0 & 4 ? cz + q : cz - q;
      half = q;
      depth++;
    }
    const k = this.nodes++;
    const pm = src.pm;
    const prc = src.prc;
    let m = 0;
    let mx = 0;
    let my = 0;
    let mz = 0;
    let rMax = 0;
    for (let a = first; a < first + count; a++) {
      const j = perm[a]!;
      const mj = pm[j]!;
      m += mj;
      mx += mj * px[j]!;
      my += mj * py[j]!;
      mz += mj * pz[j]!;
      if (prc[j]! > rMax) rMax = prc[j]!;
    }
    this.mass[k] = m;
    this.cx[k] = mx / m;
    this.cy[k] = my / m;
    this.cz[k] = mz / m;
    this.size2[k] = 4 * half * half;
    this.far[k] = DIAG * 2 * half + rMax;
    this.first[k] = first;
    this.count[k] = count;
    if (count <= LEAF || depth >= MAX_DEPTH) {
      this.leaf[k] = 1;
      this.next[k] = this.nodes;
      return;
    }
    this.leaf[k] = 0;
    // Stable 8-way partition by octant.
    const cnt = this.counts;
    const base = 9 * depth;
    for (let o = 0; o < 9; o++) cnt[base + o] = 0;
    const oct = this.oct;
    for (let a = first; a < first + count; a++) {
      const j = perm[a]!;
      const o = (px[j]! >= cx ? 1 : 0) | (py[j]! >= cy ? 2 : 0) | (pz[j]! >= cz ? 4 : 0);
      oct[a - first] = o;
      cnt[base + o + 1] = cnt[base + o + 1]! + 1;
    }
    for (let o = 1; o < 9; o++) cnt[base + o] = cnt[base + o]! + cnt[base + o - 1]!;
    const tmp = this.tmp;
    for (let a = first; a < first + count; a++) {
      const o = oct[a - first]!;
      tmp[first + cnt[base + o]!] = perm[a]!;
      cnt[base + o] = cnt[base + o]! + 1;
    }
    for (let a = first; a < first + count; a++) perm[a] = tmp[a]!;
    // After the fill, cnt[base + o] is the end of octant o.
    const q = 0.5 * half;
    let start = first;
    for (let o = 0; o < 8; o++) {
      const end = first + cnt[base + o]!;
      if (end > start) {
        const c = 4 * (depth + 1);
        cube[c] = o & 1 ? cx + q : cx - q;
        cube[c + 1] = o & 2 ? cy + q : cy - q;
        cube[c + 2] = o & 4 ? cz + q : cz - q;
        cube[c + 3] = q;
        this.node(src, start, end - start, depth + 1);
      }
      start = end;
    }
    this.next[k] = this.nodes;
  }

  /**
   * Force on a test particle at src.io[0…2] (G in src.io[3]) into src.f, with the same outputs
   * as direct summation.
   */
  force(src: TreeSource): void {
    const x = src.io[0]!;
    const y = src.io[1]!;
    const z = src.io[2]!;
    const g = src.io[3]!;
    const px = src.px;
    const py = src.py;
    const pz = src.pz;
    const pm = src.pm;
    const pe2 = src.pe2;
    const prc = src.prc;
    const perm = this.perm;
    const hintPos = src.hint >= 0 ? this.pos[src.hint]! : -1;
    const theta2 = this.theta2;
    const sweeping = src.sweeping;
    const reach = src.reach;
    const cand = src.cand;
    let nc = 0;
    let ax = 0;
    let ay = 0;
    let az = 0;
    let q = Infinity;
    let pull = 0;
    let host = -1;
    let visits = 0;
    let i = 0;
    const nodes = this.nodes;
    while (i < nodes) {
      if (this.leaf[i] === 0) {
        const dx = this.cx[i]! - x;
        const dy = this.cy[i]! - y;
        const dz = this.cz[i]! - z;
        const d2 = dx * dx + dy * dy + dz * dz;
        const f = this.first[i]!;
        const holdsHost = hintPos >= f && hintPos < f + this.count[i]!;
        let near = false;
        if (sweeping) {
          const r = (this.far[i]! + reach) * CULL_MARGIN;
          near = d2 <= r * r;
        }
        if (!holdsHost && !near && this.size2[i]! < theta2 * d2) {
          const d1 = Math.sqrt(d2);
          const mi = this.mass[i]!;
          const w = mi / (d2 * d1);
          ax += w * dx;
          ay += w * dy;
          az += w * dz;
          const r3 = d2 * d1;
          if (r3 < q * mi) q = r3 / mi;
          visits++;
          i = this.next[i]!;
          continue;
        }
        i++;
        continue;
      }
      const f = this.first[i]!;
      const e = f + this.count[i]!;
      for (let a = f; a < e; a++) {
        const j = perm[a]!;
        const dx = px[j]! - x;
        const dy = py[j]! - y;
        const dz = pz[j]! - z;
        const r2 = dx * dx + dy * dy + dz * dz;
        if (sweeping) {
          const r = (prc[j]! + reach) * CULL_MARGIN;
          if (r2 <= r * r) cand[nc++] = j;
        }
        const s2 = r2 + pe2[j]!;
        const s1 = Math.sqrt(s2);
        const mj = pm[j]!;
        const w = mj / (s2 * s1);
        ax += w * dx;
        ay += w * dy;
        az += w * dz;
        const r3 = s2 * s1;
        if (r3 < q * mj) q = r3 / mj;
        const p = mj / s2;
        if (p > pull) {
          pull = p;
          host = j;
        }
        visits++;
      }
      i = this.next[i]!;
    }
    this.visits += visits;
    src.nCand = nc;
    const out = src.f;
    out[0] = g * ax;
    out[1] = g * ay;
    out[2] = g * az;
    out[3] = q;
    out[4] = host;
  }
}
