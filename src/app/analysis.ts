/**
 * Slow-rate analysis of the rendered state on the main thread: the orbital hierarchy (for trail
 * frames and periods, and later the inspector) and equilibrium temperatures (for gas-giant
 * colours). It mirrors the latest keyframe into a BodyStore and reuses the physics functions,
 * so the UI and the simulation agree on what "the primary" and "T_eq" mean.
 */
import { Kind } from '../physics/bodies';
import { buildHierarchy, type Hierarchy } from '../physics/hierarchy';
import type { BodyMeta, Keyframe } from '../physics/host';
import { ALBEDO, equilibriumTemperature, fluxAt } from '../physics/stars';
import { BodyStore } from '../physics/state';
import { G } from '../physics/units';

export interface OrbitInfo {
  /** Primary body id, or 0 when the body orbits a binary or the system barycentre. */
  ref: number;
  /** Osculating period about the primary (yr); 0 when not bound to one. */
  period: number;
}

export class SceneAnalysis {
  readonly store = new BodyStore(300);
  hierarchy: Hierarchy | null = null;
  private readonly index = new Map<number, number>();
  private readonly teqById = new Map<number, number>();
  private readonly fluxById = new Map<number, number>();

  update(kf: Keyframe, meta: BodyMeta): void {
    const s = this.store;
    s.n = 0;
    this.index.clear();
    const metaIndex = new Map<number, number>();
    for (let k = 0; k < meta.n; k++) metaIndex.set(meta.id[k]!, k);
    for (let i = 0; i < kf.n; i++) {
      const id = kf.id[i]!;
      const k = metaIndex.get(id);
      if (k === undefined) continue;
      const j = s.n++;
      s.id[j] = id;
      s.kind[j] = meta.kind[k]!;
      s.m[j] = meta.m[k]!;
      s.rTrue[j] = meta.rTrue[k]!;
      s.rColl[j] = meta.rColl[k]!;
      s.x[j] = kf.state[6 * i]!;
      s.y[j] = kf.state[6 * i + 1]!;
      s.z[j] = kf.state[6 * i + 2]!;
      s.vx[j] = kf.state[6 * i + 3]!;
      s.vy[j] = kf.state[6 * i + 4]!;
      s.vz[j] = kf.state[6 * i + 5]!;
      this.index.set(id, j);
    }
    this.hierarchy = s.n > 0 ? buildHierarchy(s, G) : null;
    this.teqById.clear();
    this.fluxById.clear();
    for (let j = 0; j < s.n; j++) {
      const f = fluxAt(s, j);
      this.fluxById.set(s.id[j]!, f);
      this.teqById.set(s.id[j]!, equilibriumTemperature(f, albedoOf(s.kind[j]!)));
    }
  }

  orbitOf(id: number): OrbitInfo {
    const h = this.hierarchy;
    const j = this.index.get(id);
    if (!h || j === undefined) return { ref: 0, period: 0 };
    const node = h.nodes[h.nodeOfBody[j]!]!;
    if (node.parent < 0) return { ref: 0, period: 0 };
    const parent = h.nodes[node.parent]!;
    const period = node.elements && Number.isFinite(node.elements.P) ? node.elements.P : 0;
    // A trail is drawn around its primary only when the primary dominates (barycentre near
    // its centre): a moon circles its planet. Comparable masses (binary stars, a figure-eight)
    // and anything whose parent is the root draw in the barycentric frame.
    const dominant =
      parent.body >= 0 && this.store.m[parent.body]! >= DOMINANT_RATIO * this.store.m[j]!;
    const ref = dominant ? this.store.id[parent.body]! : 0;
    return { ref, period: parent.index === h.root ? 0 : period };
  }

  /** Equilibrium temperature (K) with the kind's representative albedo; 0 if unknown. */
  teq(id: number): number {
    return this.teqById.get(id) ?? 0;
  }

  /** Stellar flux at the body (L☉/AU²). */
  flux(id: number): number {
    return this.fluxById.get(id) ?? 0;
  }
}

/** Mass ratio at which a primary counts as dominant for trail frames (barycentre within 9%). */
const DOMINANT_RATIO = 10;

function albedoOf(kind: number): number {
  switch (kind) {
    case Kind.Gas:
      return ALBEDO.gas;
    case Kind.Ice:
      return ALBEDO.ice;
    case Kind.Ocean:
      return ALBEDO.ocean;
    default:
      return ALBEDO.rock;
  }
}
