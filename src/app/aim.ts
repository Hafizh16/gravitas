/**
 * Slingshot geometry (DESIGN §3.1, PHYSICS §13). Pure functions of the held state, so they are
 * unit-tested and shared by the player's throws and the ghost hand.
 *
 * - The spawn point is where the pointer ray meets the reference plane: first the invariable
 *   plane through the barycentre, then the plane of the dominant node found there.
 * - Launch velocity is opposite the drag (D-06), relative to the node, with speed set by the
 *   drag length in CSS px: 0–2.5 v꜀ over 0–220 px, with soft detents at 1 and √2 v꜀.
 * - The wheel tilts the launch out of the plane in 1° steps.
 * - Orbit assist replaces the speed and direction with the circular velocity about the node,
 *   in the drag's sense of rotation.
 */
import { stateToElements } from '../physics/elements';
import { buildHierarchy, dominantNode, type Hierarchy } from '../physics/hierarchy';
import type { BodyStore } from '../physics/state';
import { G, KMS_PER_AU_YR } from '../physics/units';

export type Vec3 = [number, number, number];

/** Drag length (CSS px) that maps to the top speed. */
export const DRAG_PX = 220;
/** Top speed, in units of the local circular speed. */
export const MAX_VC = 2.5;
/** Half-width of each soft detent, in units of v꜀. */
export const DETENT_HALF = 0.05;
export const DETENTS = [1, Math.SQRT2] as const;
/** A release shorter than this (CSS px) is a cancel: the drag went back into the spawn point. */
export const CANCEL_PX = 8;
export const MAX_INCLINATION_DEG = 90;

/**
 * Drag length (CSS px) → v/v꜀, piecewise linear: flat across each detent, continuous and
 * increasing elsewhere, 0 at 0 and 2.5 at 220 px.
 */
export function speedFraction(px: number): number {
  const u = (Math.min(Math.max(px, 0), DRAG_PX) / DRAG_PX) * MAX_VC;
  const w = DETENT_HALF;
  // Input breakpoints and the outputs they map to.
  const xin = [0, 1 - w, 1 + w, Math.SQRT2 - w, Math.SQRT2 + w, MAX_VC];
  const xout = [0, 1, 1, Math.SQRT2, Math.SQRT2, MAX_VC];
  for (let k = 1; k < xin.length; k++) {
    if (u <= xin[k]!) {
      const a = xin[k - 1]!;
      const b = xin[k]!;
      const s = b > a ? (u - a) / (b - a) : 0;
      return xout[k - 1]! + s * (xout[k]! - xout[k - 1]!);
    }
  }
  return MAX_VC;
}

/** Drag length (CSS px) at the centre of a detent, for the ticks on the rubber band. */
export function detentPx(vc: number): number {
  return (vc / MAX_VC) * DRAG_PX;
}

/** The node a throw belongs to, with everything the throw and its readout need. */
export interface AimNode {
  /** Hierarchy node index. */
  node: number;
  /** Ids of the bodies whose barycentre is the node (all bodies for the root). */
  ids: number[];
  /** Id of the most massive member, for naming; 0 for the root. */
  primary: number;
  mass: number;
  center: Vec3;
  velocity: Vec3;
  /** Reference-plane normal: the node's orbit normal, or the invariable plane at the top. */
  normal: Vec3;
  /**
   * The system has no angular momentum, so nothing physical picks the normal's sense; it is
   * +z until the viewer turns it toward the camera (faceViewer).
   */
  free: boolean;
  rHill: number;
}

/** Hierarchy of a body store (the held state). */
export function hierarchyOf(s: BodyStore): Hierarchy {
  return buildHierarchy(s, G);
}

/**
 * Total angular momentum direction about the barycentre; null when it vanishes (a lone star,
 * bodies at rest, or a system like the figure-eight whose angular momentum is zero).
 */
export function invariableNormal(s: BodyStore): Vec3 | null {
  let m = 0;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  let cvx = 0;
  let cvy = 0;
  let cvz = 0;
  for (let i = 0; i < s.n; i++) {
    const mi = s.m[i]!;
    m += mi;
    cx += mi * s.x[i]!;
    cy += mi * s.y[i]!;
    cz += mi * s.z[i]!;
    cvx += mi * s.vx[i]!;
    cvy += mi * s.vy[i]!;
    cvz += mi * s.vz[i]!;
  }
  if (!(m > 0)) return null;
  cx /= m;
  cy /= m;
  cz /= m;
  cvx /= m;
  cvy /= m;
  cvz /= m;
  let lx = 0;
  let ly = 0;
  let lz = 0;
  // Σ m |r| |v|: the size |L| would have if every orbit turned the same way.
  let scaleL = 0;
  for (let i = 0; i < s.n; i++) {
    const mi = s.m[i]!;
    const rx = s.x[i]! - cx;
    const ry = s.y[i]! - cy;
    const rz = s.z[i]! - cz;
    const vx = s.vx[i]! - cvx;
    const vy = s.vy[i]! - cvy;
    const vz = s.vz[i]! - cvz;
    lx += mi * (ry * vz - rz * vy);
    ly += mi * (rz * vx - rx * vz);
    lz += mi * (rx * vy - ry * vx);
    scaleL += mi * Math.hypot(rx, ry, rz) * Math.hypot(vx, vy, vz);
  }
  const l = Math.hypot(lx, ly, lz);
  if (!(l > 1e-9 * scaleL) || !(l > 0)) return null;
  return [lx / l, ly / l, lz / l];
}

/** Describe hierarchy node k for aiming. */
export function aimNode(h: Hierarchy, s: BodyStore, k: number): AimNode {
  const nd = h.nodes[k]!;
  const idx: number[] = [];
  const collect = (j: number): void => {
    const n = h.nodes[j]!;
    if (n.body >= 0) idx.push(n.body);
    else for (const m of n.members) collect(m);
  };
  if (k === h.root) for (let i = 0; i < s.n; i++) idx.push(i);
  else collect(k);
  let primary = -1;
  for (const i of idx) if (primary < 0 || s.m[i]! > s.m[primary]!) primary = i;
  let normal: Vec3;
  let free = false;
  const el = nd.elements;
  if (el && k !== h.root) {
    const parent = h.nodes[nd.parent]!;
    const rx = nd.x - parent.x;
    const ry = nd.y - parent.y;
    const rz = nd.z - parent.z;
    const vx = nd.vx - parent.vx;
    const vy = nd.vy - parent.vy;
    const vz = nd.vz - parent.vz;
    normal = unit([ry * vz - rz * vy, rz * vx - rx * vz, rx * vy - ry * vx]);
  } else {
    const inv = invariableNormal(s);
    free = inv === null;
    normal = inv ?? [0, 0, 1];
  }
  return {
    node: k,
    ids: idx.map((i) => s.id[i]!),
    primary: k === h.root || primary < 0 ? 0 : s.id[primary]!,
    mass: nd.mass,
    center: [nd.x, nd.y, nd.z],
    velocity: [nd.vx, nd.vy, nd.vz],
    normal,
    free,
    rHill: nd.rHill,
  };
}

/**
 * With no angular momentum to define prograde (a lone star), the plane's normal points at the
 * viewer, so a throw that turns counter-clockwise on screen reads i = 0°. Otherwise unchanged.
 */
export function faceViewer(node: AimNode, eye: Vec3): AimNode {
  if (!node.free || dot(node.normal, sub(eye, node.center)) >= 0) return node;
  return { ...node, normal: scale(node.normal, -1) };
}

/** Intersection of the ray origin + s·dir (s > 0) with the plane through p with normal n. */
export function rayPlane(origin: Vec3, dir: Vec3, p: Vec3, n: Vec3): Vec3 | null {
  const denom = dot(dir, n);
  if (Math.abs(denom) < 1e-9) return null;
  const s = (dot(p, n) - dot(origin, n)) / denom;
  if (!(s > 0)) return null;
  return [origin[0] + s * dir[0], origin[1] + s * dir[1], origin[2] + s * dir[2]];
}

/**
 * Spawn point and node for a pointer ray: intersect the invariable plane through the
 * barycentre, find the dominant node there (PHYSICS §13), and re-intersect with that node's
 * plane through its centre. Null if the ray misses.
 */
export function pickSpawn(
  h: Hierarchy,
  s: BodyStore,
  origin: Vec3,
  dir: Vec3,
): { node: AimNode; spawn: Vec3 } | null {
  const root = aimNode(h, s, h.root);
  const p0 = rayPlane(origin, dir, root.center, root.normal);
  if (!p0) return null;
  const k = dominantNode(h, p0[0], p0[1], p0[2]);
  const node = k === h.root ? root : aimNode(h, s, k);
  const p = rayPlane(origin, dir, node.center, node.normal) ?? p0;
  return { node, spawn: p };
}

export interface ThrowSpec {
  /** Drag direction in the plane, from the spawn point toward the pointer (any length). */
  drag: Vec3;
  /** Drag length on screen (CSS px). */
  dragPx: number;
  inclinationDeg: number;
  assist: boolean;
  /** Mass of the thrown body (M☉). */
  m: number;
}

export interface ThrowState {
  position: Vec3;
  velocity: Vec3;
  /** Speed relative to the node (AU/yr) and as a fraction of v꜀. */
  speed: number;
  fraction: number;
  vc: number;
  /** Osculating e and inclination (deg, to the reference plane) about the node. */
  e: number;
  iDeg: number;
  /** +1 prograde (counter-clockwise about the plane normal), −1 retrograde. */
  sense: number;
}

/** Launch state for a throw from `spawn` about `node` (DESIGN §3.1, PHYSICS §13). */
export function launch(node: AimNode, spawn: Vec3, spec: ThrowSpec): ThrowState {
  const n = node.normal;
  const r = sub(spawn, node.center);
  const rLen = Math.hypot(r[0], r[1], r[2]);
  const rHat = rLen > 0 ? scale(r, 1 / rLen) : perpendicular(n);
  const mu = G * (node.mass + spec.m);
  const vc = rLen > 0 ? Math.sqrt(mu / rLen) : 0;
  // Pull-back: launch opposite the drag, in the plane.
  let d = scale(inPlane(spec.drag, n), -1);
  const dl = Math.hypot(d[0], d[1], d[2]);
  d = dl > 0 ? scale(d, 1 / dl) : cross(n, rHat);
  const t = cross(n, rHat);
  const sense = dot(d, t) >= 0 ? 1 : -1;
  let fraction: number;
  if (spec.assist) {
    d = scale(t, sense);
    fraction = 1;
  } else {
    fraction = speedFraction(spec.dragPx);
  }
  const inc =
    (Math.max(-MAX_INCLINATION_DEG, Math.min(MAX_INCLINATION_DEG, spec.inclinationDeg)) * Math.PI) /
    180;
  const dir = add(scale(d, Math.cos(inc)), scale(n, Math.sin(inc)));
  const speed = fraction * vc;
  const v = scale(dir, speed);
  const el = stateToElements(r[0], r[1], r[2], v[0], v[1], v[2], mu);
  const h = cross(r, v);
  const hl = Math.hypot(h[0], h[1], h[2]);
  const iDeg = hl > 0 ? (Math.acos(Math.max(-1, Math.min(1, dot(h, n) / hl))) * 180) / Math.PI : 0;
  return {
    position: spawn,
    velocity: add(node.velocity, v),
    speed,
    fraction,
    vc,
    e: el.e,
    iDeg,
    sense,
  };
}

/** Speed in km/s, for the readout. */
export function kms(auPerYr: number): number {
  return auPerYr * KMS_PER_AU_YR;
}

// -------------------------------------------------------------------------------- vectors

export function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
export function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
export function add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}
export function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
export function scale(a: Vec3, k: number): Vec3 {
  return [a[0] * k, a[1] * k, a[2] * k];
}
export function unit(a: Vec3): Vec3 {
  const l = Math.hypot(a[0], a[1], a[2]);
  return l > 0 ? scale(a, 1 / l) : [0, 0, 1];
}
/** Component of a in the plane with normal n. */
export function inPlane(a: Vec3, n: Vec3): Vec3 {
  return sub(a, scale(n, dot(a, n)));
}
/** Some unit vector perpendicular to n. */
export function perpendicular(n: Vec3): Vec3 {
  const a: Vec3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  return unit(cross(n, a));
}
