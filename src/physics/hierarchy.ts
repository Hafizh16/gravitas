/**
 * Orbital hierarchy, Hill spheres and the dominant node (PHYSICS §13). Rebuilt on demand by the
 * UI and the prediction (a few times per second at most), so it may allocate.
 */
import { dcbrt } from './dmath';
import { stateToElements, type Elements } from './elements';
import type { BodyStore } from './state';

export interface HNode {
  /** Index into Hierarchy.nodes. */
  readonly index: number;
  /** Body index for a body node; −1 for binary nodes and the root. */
  readonly body: number;
  /** For binary nodes: the two member nodes. */
  readonly members: readonly number[];
  parent: number;
  readonly children: number[];
  mass: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  /** Hill radius about this node's own position; Infinity for top-level nodes. */
  rHill: number;
  /** Osculating elements relative to the parent node, if bound to it. */
  elements: Elements | null;
}

export interface Hierarchy {
  readonly nodes: HNode[];
  /** The system barycentre. */
  readonly root: number;
  /** Node index of each body's own node. */
  readonly nodeOfBody: Int32Array;
}

/** Hill radius r_H ≈ a(1 − e)(m / 3M)^{1/3} (spec). */
export function hillRadius(a: number, e: number, m: number, M: number): number {
  return a * (1 - e) * dcbrt(m / (3 * M));
}

/** Mass ratio above which a bound pair is a binary rather than a body and its satellite. */
export const BINARY_MASS_RATIO = 0.1;

function makeNode(nodes: HNode[], body: number, members: number[]): HNode {
  const node: HNode = {
    index: nodes.length,
    body,
    members,
    parent: -1,
    children: [],
    mass: 0,
    x: 0,
    y: 0,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    rHill: Infinity,
    elements: null,
  };
  nodes.push(node);
  return node;
}

function relElements(a: HNode, b: HNode, g: number): Elements {
  return stateToElements(
    a.x - b.x,
    a.y - b.y,
    a.z - b.z,
    a.vx - b.vx,
    a.vy - b.vy,
    a.vz - b.vz,
    g * (a.mass + b.mass),
  );
}

function dist(a: HNode, b: HNode): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/**
 * Build the hierarchy:
 * 1. Bodies in descending mass (ties by id). Each body's primary is the lightest heavier body
 *    whose Hill sphere contains it and to which it is bound; otherwise it is top-level.
 * 2. A body and its primary form a binary node when m ≥ 0.1 m_primary and their separation is
 *    under half the distance to the nearest body outside the pair's satellite systems. Bodies
 *    outside the pair separation that are bound to the pair become circumbinary (children of
 *    the binary node); closer satellites stay with their star.
 */
export function buildHierarchy(s: BodyStore, g: number): Hierarchy {
  const n = s.n;
  const nodes: HNode[] = [];
  const root = makeNode(nodes, -1, []);
  const nodeOfBody = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const nd = makeNode(nodes, i, []);
    nd.mass = s.m[i]!;
    nd.x = s.x[i]!;
    nd.y = s.y[i]!;
    nd.z = s.z[i]!;
    nd.vx = s.vx[i]!;
    nd.vy = s.vy[i]!;
    nd.vz = s.vz[i]!;
    nodeOfBody[i] = nd.index;
  }
  const order: number[] = [];
  for (let i = 0; i < n; i++) order.push(i);
  order.sort((p, q) => s.m[q]! - s.m[p]! || s.id[p]! - s.id[q]!);

  // 1. Primaries.
  const primary = new Int32Array(n).fill(-1);
  for (let k = 1; k < order.length; k++) {
    const bk = order[k]!;
    const nk = nodes[nodeOfBody[bk]!]!;
    for (let j = k - 1; j >= 0; j--) {
      const bj = order[j]!;
      const nj = nodes[nodeOfBody[bj]!]!;
      if (dist(nk, nj) >= nj.rHill) continue;
      const el = relElements(nk, nj, g);
      if (el.e >= 1) continue;
      primary[bk] = bj;
      nk.elements = el;
      nk.rHill = hillRadius(el.a, el.e, nk.mass, nj.mass);
      break;
    }
    if (primary[bk] < 0) {
      // Top-level but not the heaviest: a Hill radius about the heaviest body's tidal field.
      const heaviest = nodes[nodeOfBody[order[0]!]!]!;
      nk.rHill = dist(nk, heaviest) * dcbrt(nk.mass / (3 * heaviest.mass));
    }
  }
  for (const b of order) {
    const p = primary[b]!;
    const nd = nodes[nodeOfBody[b]!]!;
    nd.parent = p < 0 ? root.index : nodeOfBody[p]!;
  }

  // 2. Binary nodes, most massive pairs first.
  for (const bk of order) {
    const bj = primary[bk]!;
    if (bj < 0) continue;
    const nk = nodes[nodeOfBody[bk]!]!;
    const nj = nodes[nodeOfBody[bj]!]!;
    if (nk.mass < BINARY_MASS_RATIO * nj.mass) continue;
    if (nk.parent !== nj.index) continue;
    if (nodes[nj.parent]!.members.length > 0) continue; // already in a heavier binary
    const sep = dist(nk, nj);
    let nearest = Infinity;
    for (let b = 0; b < n; b++) {
      if (b === bk || b === bj || primary[b] === bk || primary[b] === bj) continue;
      const d = dist(nodes[nodeOfBody[b]!]!, nj);
      if (d < nearest) nearest = d;
    }
    if (!(sep < 0.5 * nearest)) continue;

    const bin = makeNode(nodes, -1, [nj.index, nk.index]);
    const M = nj.mass + nk.mass;
    bin.mass = M;
    bin.x = (nj.mass * nj.x + nk.mass * nk.x) / M;
    bin.y = (nj.mass * nj.y + nk.mass * nk.y) / M;
    bin.z = (nj.mass * nj.z + nk.mass * nk.z) / M;
    bin.vx = (nj.mass * nj.vx + nk.mass * nk.vx) / M;
    bin.vy = (nj.mass * nj.vy + nk.mass * nk.vy) / M;
    bin.vz = (nj.mass * nj.vz + nk.mass * nk.vz) / M;
    bin.parent = nj.parent;
    bin.rHill = nj.rHill;
    // Members of a binary: Hill radius against the companion.
    const el = relElements(nk, nj, g);
    nj.rHill = hillRadius(el.a, el.e, nj.mass, nk.mass);
    nk.rHill = hillRadius(el.a, el.e, nk.mass, nj.mass);
    nj.parent = bin.index;
    nk.parent = bin.index;
    // Circumbinary bodies move to the binary node: satellites of the primary, or bodies at the
    // binary's own level, that lie outside the pair, inside its Hill sphere, and are bound to it.
    const level = bin.parent;
    for (let b = 0; b < n; b++) {
      if (b === bj || b === bk) continue;
      const nb = nodes[nodeOfBody[b]!]!;
      if (primary[b] !== bj && nb.parent !== level) continue;
      const d = dist(nb, bin);
      if (d <= sep || d >= bin.rHill) continue;
      if (relElements(nb, bin, g).e < 1) nb.parent = bin.index;
    }
  }

  // Children lists, elements relative to the final parent, and the root barycentre.
  let M = 0;
  for (const nd of nodes) {
    if (nd.index === root.index) continue;
    const parent = nodes[nd.parent]!;
    parent.children.push(nd.index);
    if (nd.parent !== root.index) {
      const el = relElements(nd, parent, g);
      nd.elements = el.e < 1 ? el : null;
    }
    if (nd.body >= 0) {
      M += nd.mass;
      root.x += nd.mass * nd.x;
      root.y += nd.mass * nd.y;
      root.z += nd.mass * nd.z;
      root.vx += nd.mass * nd.vx;
      root.vy += nd.mass * nd.vy;
      root.vz += nd.mass * nd.vz;
    }
  }
  if (M > 0) {
    root.mass = M;
    root.x /= M;
    root.y /= M;
    root.z /= M;
    root.vx /= M;
    root.vy /= M;
    root.vz /= M;
  }
  for (const nd of nodes) if (nd.parent === root.index) nd.elements = null;
  return { nodes, root: root.index, nodeOfBody };
}

/**
 * The node that dominates a point: descend from the root, entering the child whose Hill sphere
 * contains the point (the smallest, if several do). Nearest distance is never used.
 */
export function dominantNode(h: Hierarchy, x: number, y: number, z: number): number {
  let cur = h.root;
  for (;;) {
    const node = h.nodes[cur]!;
    let next = -1;
    let best = Infinity;
    for (const c of node.children) {
      const ch = h.nodes[c]!;
      const dx = x - ch.x;
      const dy = y - ch.y;
      const dz = z - ch.z;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d < ch.rHill && (next < 0 || ch.rHill < best)) {
        best = ch.rHill;
        next = c;
      }
    }
    if (next < 0) return cur;
    cur = next;
  }
}
