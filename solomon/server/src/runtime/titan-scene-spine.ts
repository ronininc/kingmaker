// TITAN SCENE SPINE — a USD-like unified scene document for Titan: prims at paths, layered opinions with
// strongest-wins composition, a flatten step, and three consumers of the SAME composed truth:
//   toGlb()            → one multi-mesh glTF 2.0 binary with the prim hierarchy as node transforms (glb-writer)
//   toBabylonObjects() → a plain-data descriptor a Babylon.js viewer can instantiate (no Babylon import here)
//   simulatePhysics()  → a small deterministic rigid-body preview (gravity, oriented-box contacts)
//
// "USD-like", honestly scoped. It borrows these USD ideas and nothing else:
//   - hierarchical prim PATHS and LAYER composition where the strongest layer's opinion wins per attribute
//     (layers are ordered strongest-first, like a USD sublayer stack);
//   - VARIANT SETS: a prim declares named sets of alternative opinions ({ lod: { high, low } }); the
//     strongest `variantSelection` picks one, else the set's `default`, else none. Variant opinions may target
//     the prim itself ('') or its descendants (relative paths);
//   - REFERENCES: a prim references another SceneDoc BY ITS SHA-256 (hashSceneDoc) from a scene registry, and
//     that doc's composed subtree (its defaultPrim / named prim) is grafted under the referencing prim. An
//     unresolved sha, a cycle, or an ambiguous root is REFUSED — nothing is invented. A referencing doc's
//     `variantSelection` on a grafted path overrides the referenced asset's own selection (asset + pick a
//     variant, the classic use);
//   - TIME SAMPLES on xform components (keyframes), evaluated with linear interpolation (translation/scale)
//     and spherical-linear interpolation (rotation, shortest arc), held constant outside the sampled range.
//   Strength order per attribute: Local layers > Variants > References (USD's L-V-R; no inherits,
//   payloads, specializes, list-editing of arcs, or instancing). Within a category the prim's OWN arcs beat
//   an ancestor's; within one prim the first-listed reference / alphabetically-first variant set wins.
//   As in USD value resolution, the strongest opinion that states a component (a default value OR samples)
//   wins it; when one opinion states both, samples answer timed queries and the default answers untimed
//   ones. An untimed query on a samples-only component answers with the EARLIEST sample (stated, not USD).
// A prim's meshRef is the sha256 of a single-mesh GLB (glb-writer output), so a scene names geometry by
// content, and toGlb refuses a meshRef it cannot resolve instead of inventing geometry.
//
// Physics is a PREVIEW integrator: fixed-step semi-implicit Euler over ORIENTED boxes. Box/box contact is
// found with the separating-axis test (15 axes); the ground is a plane. Each touching pair gets one
// aggregated contact (centroid of the penetrating vertices) solved with sequential impulses — normal,
// restitution and two-axis Coulomb friction — applied AT the contact point, so an off-centre hit produces
// angular velocity (a tilted box tips over and settles on a face). Positional correction is linear only.
// Deterministic (fixed dt, fixed iteration order by prim path) — the same scene always settles to the same
// numbers. It is for blocking out a shot, not an engineering simulation.

import { canonicalJson } from '../utils/canonical-json.js';
import { sha256 as sha256Json } from '../utils/hashing.js';
import { decodeGlb, glbSha256, writeGlb, type GlbMaterial, type GlbNodeSpec, type MeshData, type Quat, type Vec3 } from './glb-writer.js';

export const TITAN_SCENE_SCHEMA = 'solomon-titan-scene-v1' as const;

export interface Xform { translation: Vec3; rotation: Quat; scale: Vec3 }

export interface PhysicsSpec {
  /** 0 = static collider; > 0 = dynamic body. */
  mass: number;
  restitution?: number;
  friction?: number;
  /** Collision half extents along the body's own axes; defaults to the mesh bounds × scale. */
  halfExtents?: Vec3;
}

export interface Keyframe<T> { time: number; value: T }

/** Time samples per xform component. Times strictly increase; each component competes independently. */
export interface XformSamples {
  translation?: Array<Keyframe<Vec3>>;
  rotation?: Array<Keyframe<Quat>>;
  scale?: Array<Keyframe<Vec3>>;
}

/** Graft another SceneDoc (named by its hashSceneDoc sha) under this prim. */
export interface ReferenceArc {
  sceneSha: string;
  /** The prim of the referenced doc to graft; defaults to its defaultPrim, else its single root prim. */
  primPath?: string;
}

/** An opinion inside a variant. `path` is RELATIVE to the prim that owns the variant set ('' = the prim). */
export interface VariantOpinion {
  path: string;
  xform?: Partial<Xform>;
  xformSamples?: XformSamples;
  meshRef?: string;
  material?: GlbMaterial;
  physics?: PhysicsSpec;
  active?: boolean;
}

export interface VariantSet {
  variants: Record<string, VariantOpinion[]>;
  /** Used when no layer states a selection for this set. Without it, an unselected set contributes nothing. */
  default?: string;
}

/** One layer's opinion about one prim. Every field is optional — only stated fields compete. */
export interface PrimOpinion {
  path: string;
  xform?: Partial<Xform>;
  xformSamples?: XformSamples;
  meshRef?: string;
  material?: GlbMaterial;
  physics?: PhysicsSpec;
  /** USD "active": false removes the prim (and its subtree) from the composed stage. */
  active?: boolean;
  /** Strongest layer stating `references` wins the whole list (first entry strongest). */
  references?: ReferenceArc[];
  /** Variant-set DEFINITIONS; per set name the strongest layer's definition wins. */
  variantSets?: Record<string, VariantSet>;
  /** Variant SELECTIONS; per set name the strongest layer's selection wins. */
  variantSelection?: Record<string, string>;
}

export interface SceneLayer { id: string; opinions: PrimOpinion[] }

export interface SceneDoc {
  schemaVersion: typeof TITAN_SCENE_SCHEMA;
  name: string;
  /** The prim a reference grafts when the arc names none (USD defaultPrim). */
  defaultPrim?: string;
  /** STRONGEST FIRST (index 0 wins). */
  layers: SceneLayer[];
}

/** Scene docs addressable by content (hashSceneDoc). References resolve here and nowhere else. */
export type SceneRegistry = Map<string, SceneDoc>;

export interface FlattenOptions {
  /** Where `references` resolve. A reference with no registry entry is refused. */
  scenes?: SceneRegistry;
  /** Evaluate time-sampled xforms at this time. Omitted = the untimed (default) value. */
  time?: number;
}

export interface FlatPrim {
  path: string;
  parent: string | null;
  xform: Xform;
  /** Row-major 4x4 world matrix. */
  world: number[];
  meshRef: string | null;
  material: GlbMaterial | null;
  physics: PhysicsSpec | null;
  /** Which layer/arc supplied each attribute's winning opinion. */
  provenance: Record<string, string>;
  /** The winning time samples per xform component ({} for a static prim). */
  samples: XformSamples;
  /** Resolved variant selections on this prim (set → variant). */
  variantSelections: Record<string, string>;
}

export interface ComposedScene {
  prims: FlatPrim[];
  /** Non-fatal composition notes, e.g. a selection for a set nothing on the prim defines. */
  diagnostics: string[];
}

const IDENTITY: Xform = { translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
const PATH_RE = /^(\/[A-Za-z_][A-Za-z0-9_]*)+$/;
const REL_PATH_RE = /^([A-Za-z_][A-Za-z0-9_]*)(\/[A-Za-z_][A-Za-z0-9_]*)*$/;
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SHA_RE = /^[a-f0-9]{64}$/;
const MAX_REFERENCE_DEPTH = 8;
const MAX_SAMPLES = 10_000;

export function parentPath(path: string): string | null {
  const i = path.lastIndexOf('/');
  return i <= 0 ? null : path.slice(0, i);
}

function depthOf(path: string): number { return path.split('/').length - 1; }

function joinRelative(owner: string, rel: string): string { return rel === '' ? owner : `${owner}/${rel}`; }

function validateSamples(where: string, samples: XformSamples | undefined, errors: string[]): void {
  if (!samples) return;
  for (const [component, keys] of Object.entries(samples) as Array<[keyof XformSamples, Array<Keyframe<number[]>> | undefined]>) {
    if (keys === undefined) continue;
    if (!['translation', 'rotation', 'scale'].includes(component) || !Array.isArray(keys) || keys.length === 0 || keys.length > MAX_SAMPLES) { errors.push(`TIME_SAMPLES_INVALID:${where}:${component}`); continue; }
    const width = component === 'rotation' ? 4 : 3;
    let last = -Infinity;
    for (const k of keys) {
      if (!Number.isFinite(k?.time) || k.time <= last) { errors.push(`TIME_SAMPLES_NOT_INCREASING:${where}:${component}`); break; }
      last = k.time;
      if (!Array.isArray(k.value) || k.value.length !== width || !k.value.every(Number.isFinite)) { errors.push(`TIME_SAMPLES_VALUE_INVALID:${where}:${component}`); break; }
      if (component === 'rotation' && Math.hypot(...k.value) < 1e-12) { errors.push(`TIME_SAMPLES_VALUE_INVALID:${where}:${component}`); break; }
    }
  }
}

function validateAttrs(where: string, o: Omit<VariantOpinion, 'path'>, errors: string[]): void {
  if (o.meshRef !== undefined && !SHA_RE.test(o.meshRef)) errors.push(`MESH_REF_NOT_SHA256:${where}`);
  if (o.physics && !(o.physics.mass >= 0 && Number.isFinite(o.physics.mass))) errors.push(`PHYSICS_MASS_INVALID:${where}`);
  for (const v of [...(o.xform?.translation ?? []), ...(o.xform?.rotation ?? []), ...(o.xform?.scale ?? [])]) if (!Number.isFinite(v)) errors.push(`XFORM_NON_FINITE:${where}`);
  validateSamples(where, o.xformSamples, errors);
}

export function validateSceneDoc(doc: SceneDoc): string[] {
  const errors: string[] = [];
  if (doc.schemaVersion !== TITAN_SCENE_SCHEMA) errors.push('SCHEMA_UNSUPPORTED');
  if (doc.defaultPrim !== undefined && !PATH_RE.test(doc.defaultPrim)) errors.push(`DEFAULT_PRIM_INVALID:${doc.defaultPrim}`);
  const layerIds = new Set<string>();
  for (const layer of doc.layers) {
    if (!layer.id || layerIds.has(layer.id)) errors.push(`LAYER_ID_INVALID_OR_DUPLICATE:${layer.id}`);
    layerIds.add(layer.id);
    const seen = new Set<string>();
    for (const o of layer.opinions) {
      if (!PATH_RE.test(o.path)) errors.push(`PRIM_PATH_INVALID:${o.path}`);
      if (seen.has(o.path)) errors.push(`PRIM_DUPLICATE_IN_LAYER:${layer.id}:${o.path}`);
      seen.add(o.path);
      validateAttrs(o.path, o, errors);
      for (const ref of o.references ?? []) {
        if (!SHA_RE.test(String(ref?.sceneSha))) errors.push(`REFERENCE_NOT_SHA256:${o.path}`);
        if (ref?.primPath !== undefined && !PATH_RE.test(ref.primPath)) errors.push(`REFERENCE_PRIM_INVALID:${o.path}:${ref.primPath}`);
      }
      for (const [setName, set] of Object.entries(o.variantSets ?? {})) {
        if (!NAME_RE.test(setName) || !set || typeof set.variants !== 'object') { errors.push(`VARIANT_SET_INVALID:${o.path}:${setName}`); continue; }
        const names = Object.keys(set.variants);
        if (!names.length) errors.push(`VARIANT_SET_EMPTY:${o.path}:${setName}`);
        if (set.default !== undefined && !names.includes(set.default)) errors.push(`VARIANT_DEFAULT_UNKNOWN:${o.path}:${setName}=${set.default}`);
        for (const [variantName, opinions] of Object.entries(set.variants)) {
          if (!NAME_RE.test(variantName) || !Array.isArray(opinions)) { errors.push(`VARIANT_INVALID:${o.path}:${setName}=${variantName}`); continue; }
          const rels = new Set<string>();
          for (const vo of opinions) {
            const where = `${o.path}{${setName}=${variantName}}${vo.path ? `/${vo.path}` : ''}`;
            if (vo.path !== '' && !REL_PATH_RE.test(vo.path)) errors.push(`VARIANT_PATH_INVALID:${where}`);
            if (rels.has(vo.path)) errors.push(`VARIANT_PATH_DUPLICATE:${where}`);
            rels.add(vo.path);
            for (const forbidden of ['references', 'variantSets', 'variantSelection']) if (forbidden in (vo as object)) errors.push(`VARIANT_NESTED_ARC_UNSUPPORTED:${where}`);
            validateAttrs(where, vo, errors);
          }
        }
      }
      for (const [setName, sel] of Object.entries(o.variantSelection ?? {})) if (!NAME_RE.test(setName) || !NAME_RE.test(String(sel))) errors.push(`VARIANT_SELECTION_INVALID:${o.path}:${setName}`);
    }
  }
  return [...new Set(errors)];
}

export function hashSceneDoc(doc: SceneDoc): string { return sha256Json(doc); }

/** Register a doc by content so other docs can reference it. Returns its sha (the ReferenceArc.sceneSha). */
export function registerScene(registry: SceneRegistry, doc: SceneDoc): string {
  const errors = validateSceneDoc(doc);
  if (errors.length) throw new Error(`SCENE_INVALID:${errors.join(',')}`);
  const sha = hashSceneDoc(doc);
  registry.set(sha, doc);
  return sha;
}

// ── math ─────────────────────────────────────────────────────────────────────────────────────────────

function normalizeQuat(q: Quat): Quat {
  const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}

/** Row-major TRS matrix (glTF convention: M = T * R * S). */
export function trsMatrix(x: Xform): number[] {
  const [qx, qy, qz, qw] = normalizeQuat(x.rotation);
  const [sx, sy, sz] = x.scale;
  const [tx, ty, tz] = x.translation;
  const r = [
    1 - 2 * (qy * qy + qz * qz), 2 * (qx * qy - qz * qw), 2 * (qx * qz + qy * qw),
    2 * (qx * qy + qz * qw), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz - qx * qw),
    2 * (qx * qz - qy * qw), 2 * (qy * qz + qx * qw), 1 - 2 * (qx * qx + qy * qy),
  ];
  return [
    r[0] * sx, r[1] * sy, r[2] * sz, tx,
    r[3] * sx, r[4] * sy, r[5] * sz, ty,
    r[6] * sx, r[7] * sy, r[8] * sz, tz,
    0, 0, 0, 1,
  ];
}

export function mulMat4(a: number[], b: number[]): number[] {
  const out = new Array<number>(16).fill(0);
  for (let i = 0; i < 4; i += 1) for (let j = 0; j < 4; j += 1) {
    let s = 0;
    for (let k = 0; k < 4; k += 1) s += a[i * 4 + k] * b[k * 4 + j];
    out[i * 4 + j] = s;
  }
  return out;
}

function lerp3(a: Vec3, b: Vec3, t: number): Vec3 { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; }

/** Spherical-linear interpolation along the shortest arc (normalised inputs). */
export function slerp(a: Quat, b: Quat, t: number): Quat {
  const qa = normalizeQuat(a); let qb = normalizeQuat(b);
  let dot = qa[0] * qb[0] + qa[1] * qb[1] + qa[2] * qb[2] + qa[3] * qb[3];
  if (dot < 0) { qb = [-qb[0], -qb[1], -qb[2], -qb[3]]; dot = -dot; }
  if (dot > 0.9995) return normalizeQuat([qa[0] + (qb[0] - qa[0]) * t, qa[1] + (qb[1] - qa[1]) * t, qa[2] + (qb[2] - qa[2]) * t, qa[3] + (qb[3] - qa[3]) * t]);
  const theta = Math.acos(dot); const s = Math.sin(theta);
  const wa = Math.sin((1 - t) * theta) / s; const wb = Math.sin(t * theta) / s;
  return [qa[0] * wa + qb[0] * wb, qa[1] * wa + qb[1] * wb, qa[2] * wa + qb[2] * wb, qa[3] * wa + qb[3] * wb];
}

/** Evaluate keyframes at `time`: held before the first / after the last key, interpolated between. */
export function sampleKeyframes<V extends Vec3 | Quat>(keys: Array<Keyframe<V>>, time: number, mode: 'linear' | 'slerp'): V {
  if (time <= keys[0].time) return [...keys[0].value] as V;
  const last = keys[keys.length - 1];
  if (time >= last.time) return [...last.value] as V;
  let lo = 0; let hi = keys.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (keys[mid].time <= time) lo = mid; else hi = mid; }
  const a = keys[lo]; const b = keys[hi];
  const t = (time - a.time) / (b.time - a.time);
  return (mode === 'slerp' ? slerp(a.value as Quat, b.value as Quat, t) : lerp3(a.value as Vec3, b.value as Vec3, t)) as V;
}

// ── composition ──────────────────────────────────────────────────────────────────────────────────────

type AttrOpinion = Omit<VariantOpinion, 'path'>;
interface Entry { path: string; op: AttrOpinion; rank: [number, number, number, number]; source: string }
interface Comp<V> { value?: V; samples?: Array<Keyframe<V>>; source: string }
interface RawPrim {
  path: string;
  translation?: Comp<Vec3>; rotation?: Comp<Quat>; scale?: Comp<Vec3>;
  meshRef: string | null; material: GlbMaterial | null; physics: PhysicsSpec | null; active: boolean;
  provenance: Record<string, string>;
  variantSelections: Record<string, string>;
}

/** Lexicographic: larger rank = WEAKER opinion. */
function compareRank(a: Entry['rank'], b: Entry['rank']): number {
  for (let i = 0; i < 4; i += 1) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

/**
 * The composition engine. Returns the composed prims with their RAW winning components (defaults + samples,
 * not yet evaluated at a time) so a referencing doc can graft them with their animation intact.
 */
function composeRaw(doc: SceneDoc, registry: SceneRegistry | undefined, stack: string[], selectionOverrides: Map<string, Record<string, string>>): { prims: RawPrim[]; diagnostics: string[] } {
  const errors = validateSceneDoc(doc);
  if (errors.length) throw new Error(`SCENE_INVALID:${errors.join(',')}`);
  const diagnostics: string[] = [];
  const entries: Entry[] = [];

  // 1. local opinions — category 0, stronger layers have a lower index
  doc.layers.forEach((layer, li) => {
    for (const o of layer.opinions) entries.push({ path: o.path, op: o, rank: [0, 0, 0, li], source: layer.id });
  });

  // 2. arcs, composed from LOCAL opinions only (strongest layer first)
  const refsOf = new Map<string, ReferenceArc[]>();
  const setsOf = new Map<string, Map<string, VariantSet>>();
  const selectionOf = new Map<string, Map<string, { variant: string; source: string }>>();
  for (const layer of doc.layers) for (const o of layer.opinions) {
    if (o.references && !refsOf.has(o.path)) refsOf.set(o.path, o.references);
    for (const [name, set] of Object.entries(o.variantSets ?? {})) {
      const sets = setsOf.get(o.path) ?? new Map<string, VariantSet>();
      if (!sets.has(name)) sets.set(name, set);
      setsOf.set(o.path, sets);
    }
    for (const [name, variant] of Object.entries(o.variantSelection ?? {})) {
      const sel = selectionOf.get(o.path) ?? new Map<string, { variant: string; source: string }>();
      if (!sel.has(name)) sel.set(name, { variant, source: layer.id });
      selectionOf.set(o.path, sel);
    }
  }
  // A referencing doc's selection is stronger than this doc's own.
  for (const [path, sels] of selectionOverrides) {
    const sel = selectionOf.get(path) ?? new Map<string, { variant: string; source: string }>();
    for (const [name, variant] of Object.entries(sels)) sel.set(name, { variant, source: 'referencing-doc' });
    selectionOf.set(path, sel);
  }

  // 3. variants — category 1
  const resolvedSelections = new Map<string, Record<string, string>>();
  for (const [owner, sets] of [...setsOf.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const names = [...sets.keys()].sort();
    names.forEach((name, setIndex) => {
      const set = sets.get(name)!;
      const selected = selectionOf.get(owner)?.get(name)?.variant ?? set.default;
      if (selected === undefined) return;
      const body = set.variants[selected];
      if (!body) throw new Error(`SCENE_VARIANT_UNKNOWN:${owner}:${name}=${selected}`);
      resolvedSelections.set(owner, { ...(resolvedSelections.get(owner) ?? {}), [name]: selected });
      for (const vo of body) {
        const target = joinRelative(owner, vo.path);
        entries.push({ path: target, op: vo, rank: [1, depthOf(target) - depthOf(owner), setIndex, 0], source: `variant:${owner}{${name}=${selected}}` });
      }
    });
  }
  for (const [owner, sels] of selectionOf) for (const [name] of sels) {
    if (setsOf.get(owner)?.has(name)) continue;
    if (refsOf.has(owner) || [...refsOf.keys()].some((r) => owner.startsWith(`${r}/`))) continue; // forwarded into a reference
    diagnostics.push(`VARIANT_SELECTION_UNUSED:${owner}:${name}`);
  }

  // 4. references — category 2 (weakest). The grafted doc composes with any selections this doc states
  //    on the grafted paths, so "reference the asset, pick its variant" works.
  for (const [owner, refs] of [...refsOf.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    refs.forEach((ref, refIndex) => {
      if (stack.includes(ref.sceneSha)) throw new Error(`SCENE_REFERENCE_CYCLE:${[...stack, ref.sceneSha].map((s) => s.slice(0, 12)).join('>')}`);
      if (stack.length >= MAX_REFERENCE_DEPTH) throw new Error('SCENE_REFERENCE_TOO_DEEP');
      const target = registry?.get(ref.sceneSha);
      if (!target) throw new Error(`SCENE_REFERENCE_UNRESOLVED:${owner}:${ref.sceneSha}`);
      if (hashSceneDoc(target) !== ref.sceneSha) throw new Error(`SCENE_REFERENCE_HASH_MISMATCH:${owner}:${ref.sceneSha}`);
      let root = ref.primPath ?? target.defaultPrim;
      const overrides = new Map<string, Record<string, string>>();
      const graftBase = () => root!;
      // selections this doc states at/below the owner, re-addressed into the referenced doc
      const collect = () => {
        for (const [path, sels] of selectionOf) {
          if (path !== owner && !path.startsWith(`${owner}/`)) continue;
          const mapped = graftBase() + path.slice(owner.length);
          overrides.set(mapped, Object.fromEntries([...sels.entries()].map(([k, v]) => [k, v.variant])));
        }
      };
      if (root) collect();
      const composed = composeRaw(target, registry, [...stack, ref.sceneSha], overrides);
      if (!root) {
        const roots = composed.prims.filter((p) => parentPath(p.path) === null);
        if (roots.length !== 1) throw new Error(`SCENE_REFERENCE_AMBIGUOUS_ROOT:${owner}:${ref.sceneSha.slice(0, 12)} has ${roots.length} root prims and no defaultPrim`);
        root = roots[0].path;
        collect();
        if (overrides.size) Object.assign(composed, composeRaw(target, registry, [...stack, ref.sceneSha], overrides));
      }
      const grafted = composed.prims.filter((p) => p.path === root || p.path.startsWith(`${root}/`));
      if (!grafted.some((p) => p.path === root)) throw new Error(`SCENE_REFERENCE_PRIM_MISSING:${owner}:${root}`);
      for (const d of composed.diagnostics) diagnostics.push(`ref:${ref.sceneSha.slice(0, 12)}:${d}`);
      const source = `ref:${ref.sceneSha.slice(0, 12)}${root}`;
      for (const p of grafted) {
        const path = owner + p.path.slice(root.length);
        const op: AttrOpinion = {};
        const xform: Partial<Xform> = {}; const xformSamples: XformSamples = {};
        if (p.translation?.value) xform.translation = p.translation.value;
        if (p.rotation?.value) xform.rotation = p.rotation.value;
        if (p.scale?.value) xform.scale = p.scale.value;
        if (p.translation?.samples) xformSamples.translation = p.translation.samples;
        if (p.rotation?.samples) xformSamples.rotation = p.rotation.samples;
        if (p.scale?.samples) xformSamples.scale = p.scale.samples;
        if (Object.keys(xform).length) op.xform = xform;
        if (Object.keys(xformSamples).length) op.xformSamples = xformSamples;
        if (p.meshRef) op.meshRef = p.meshRef;
        if (p.material) op.material = p.material;
        if (p.physics) op.physics = p.physics;
        entries.push({ path, op, rank: [2, depthOf(path) - depthOf(owner), refIndex, 0], source });
        if (Object.keys(p.variantSelections).length) resolvedSelections.set(path, { ...p.variantSelections, ...(resolvedSelections.get(path) ?? {}) });
      }
    });
  }

  // 5. apply weakest → strongest
  entries.sort((a, b) => compareRank(b.rank, a.rank));
  const acc = new Map<string, RawPrim>();
  const ensure = (path: string): RawPrim => {
    let a = acc.get(path);
    if (!a) { a = { path, meshRef: null, material: null, physics: null, active: true, provenance: {}, variantSelections: {} }; acc.set(path, a); }
    return a;
  };
  for (const e of entries) {
    for (let p: string | null = e.path; p; p = parentPath(p)) ensure(p);
    const a = ensure(e.path);
    const o = e.op;
    if (o.xform?.translation || o.xformSamples?.translation) { a.translation = { value: o.xform?.translation ? [...o.xform.translation] as Vec3 : undefined, samples: o.xformSamples?.translation, source: e.source }; a.provenance['xform.translation'] = e.source; }
    if (o.xform?.rotation || o.xformSamples?.rotation) { a.rotation = { value: o.xform?.rotation ? normalizeQuat(o.xform.rotation) : undefined, samples: o.xformSamples?.rotation, source: e.source }; a.provenance['xform.rotation'] = e.source; }
    if (o.xform?.scale || o.xformSamples?.scale) { a.scale = { value: o.xform?.scale ? [...o.xform.scale] as Vec3 : undefined, samples: o.xformSamples?.scale, source: e.source }; a.provenance['xform.scale'] = e.source; }
    if (o.meshRef !== undefined) { a.meshRef = o.meshRef; a.provenance.meshRef = e.source; }
    if (o.material) { a.material = { ...o.material }; a.provenance.material = e.source; }
    if (o.physics) { a.physics = { ...o.physics }; a.provenance.physics = e.source; }
    if (o.active !== undefined) { a.active = o.active; a.provenance.active = e.source; }
  }
  for (const [path, sels] of resolvedSelections) if (acc.has(path)) acc.get(path)!.variantSelections = { ...sels };
  const inactive = (path: string): boolean => {
    for (let p: string | null = path; p; p = parentPath(p)) if (acc.get(p)?.active === false) return true;
    return false;
  };
  const prims = [...acc.keys()].sort().filter((p) => !inactive(p)).map((p) => acc.get(p)!);
  return { prims, diagnostics };
}

function evaluateComp<V extends Vec3 | Quat>(comp: Comp<V> | undefined, fallback: V, time: number | undefined, mode: 'linear' | 'slerp'): V {
  if (!comp) return [...fallback] as V;
  if (comp.samples && (time !== undefined || comp.value === undefined)) return sampleKeyframes(comp.samples, time ?? comp.samples[0].time, mode);
  return [...(comp.value ?? fallback)] as V;
}

/**
 * Compose the stage: local layers (strongest wins per attribute; xform components compete independently),
 * then selected variants, then references — see the header for the exact strength rules. A prim
 * deactivated by its winning `active` opinion removes its whole subtree. Ancestors with no opinion of their
 * own exist implicitly as identity transforms. Time-sampled components are evaluated at `opts.time`.
 */
export function composeScene(doc: SceneDoc, opts: FlattenOptions = {}): ComposedScene {
  if (opts.time !== undefined && !Number.isFinite(opts.time)) throw new Error('SCENE_TIME_INVALID');
  const raw = composeRaw(doc, opts.scenes, [], new Map());
  const worldOf = new Map<string, number[]>();
  const prims: FlatPrim[] = [];
  for (const r of raw.prims) { // sorted ⇒ a parent is always processed before its children
    const xform: Xform = {
      translation: evaluateComp(r.translation, IDENTITY.translation, opts.time, 'linear'),
      rotation: normalizeQuat(evaluateComp(r.rotation, IDENTITY.rotation, opts.time, 'slerp')),
      scale: evaluateComp(r.scale, IDENTITY.scale, opts.time, 'linear'),
    };
    const parent = parentPath(r.path);
    const local = trsMatrix(xform);
    const world = parent ? mulMat4(worldOf.get(parent)!, local) : local;
    worldOf.set(r.path, world);
    const samples: XformSamples = {};
    if (r.translation?.samples) samples.translation = r.translation.samples;
    if (r.rotation?.samples) samples.rotation = r.rotation.samples;
    if (r.scale?.samples) samples.scale = r.scale.samples;
    prims.push({ path: r.path, parent, xform, world, meshRef: r.meshRef, material: r.material, physics: r.physics, provenance: r.provenance, samples, variantSelections: r.variantSelections });
  }
  return { prims, diagnostics: raw.diagnostics };
}

export function flattenScene(doc: SceneDoc, opts: FlattenOptions = {}): FlatPrim[] {
  return composeScene(doc, opts).prims;
}

/** Every distinct sample time on the composed stage (sorted), plus its range; null when nothing animates. */
export function sceneTimeRange(doc: SceneDoc, opts: Omit<FlattenOptions, 'time'> = {}): { start: number; end: number; times: number[] } | null {
  const times = new Set<number>();
  for (const p of flattenScene(doc, opts)) for (const keys of [p.samples.translation, p.samples.rotation, p.samples.scale]) for (const k of keys ?? []) times.add(k.time);
  if (!times.size) return null;
  const sorted = [...times].sort((a, b) => a - b);
  return { start: sorted[0], end: sorted[sorted.length - 1], times: sorted };
}

// ── mesh library ─────────────────────────────────────────────────────────────────────────────────────

export type MeshLibrary = Map<string, MeshData>;

/** Register a mesh by the sha256 of its canonical single-mesh GLB. Returns that sha (the meshRef). */
export function registerMesh(library: MeshLibrary, mesh: MeshData): string {
  const sha = glbSha256(writeGlb({ meshes: [mesh] }));
  library.set(sha, mesh);
  return sha;
}

/** Register an existing GLB's first mesh under the GLB's own sha256. */
export function registerGlb(library: MeshLibrary, glb: Buffer): string {
  const decoded = decodeGlb(glb);
  const prim = decoded.primitives[0];
  if (!prim) throw new Error('SCENE_MESH_GLB_EMPTY');
  const sha = glbSha256(glb);
  library.set(sha, { name: decoded.gltf.meshes?.[prim.mesh]?.name, positions: prim.positions, normals: prim.normals ?? undefined, indices: prim.indices });
  return sha;
}

export function meshBounds(mesh: MeshData): { min: Vec3; max: Vec3 } {
  const min: Vec3 = [Infinity, Infinity, Infinity]; const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < mesh.positions.length; i += 3) for (let k = 0; k < 3; k += 1) {
    min[k] = Math.min(min[k], mesh.positions[i + k]); max[k] = Math.max(max[k], mesh.positions[i + k]);
  }
  return { min, max };
}

// ── consumers ────────────────────────────────────────────────────────────────────────────────────────

/**
 * Compose → one GLB (the pose at `opts.time`, or the untimed pose). Each prim becomes a glTF node with its
 * LOCAL TRS and its children, so the file's node hierarchy reproduces the composed world transforms. An
 * unresolved meshRef is refused. (Time samples are evaluated, not exported as glTF animation channels.)
 */
export function sceneToGlb(doc: SceneDoc, library: MeshLibrary, opts: FlattenOptions = {}): { glb: Buffer; sha256: string; nodeCount: number; meshCount: number } {
  const flat = flattenScene(doc, opts);
  const unresolved = flat.filter((p) => p.meshRef && !library.has(p.meshRef)).map((p) => p.path);
  if (unresolved.length) throw new Error(`SCENE_MESH_REF_UNRESOLVED:${unresolved.join(',')}`);
  const meshes: MeshData[] = [];
  const meshIndex = new Map<string, number>();
  const nodeIndex = new Map<string, number>();
  flat.forEach((p, i) => nodeIndex.set(p.path, i));
  const nodes: GlbNodeSpec[] = flat.map((p) => {
    let mesh: number | undefined;
    if (p.meshRef) {
      const key = `${p.meshRef}|${canonicalJson(p.material)}`;
      if (!meshIndex.has(key)) {
        const base = library.get(p.meshRef)!;
        meshes.push({ ...base, name: base.name ?? p.meshRef.slice(0, 12), material: p.material ?? base.material });
        meshIndex.set(key, meshes.length - 1);
      }
      mesh = meshIndex.get(key);
    }
    const children = flat.filter((c) => c.parent === p.path).map((c) => nodeIndex.get(c.path)!);
    return { name: p.path, ...(mesh !== undefined ? { mesh } : {}), ...(children.length ? { children } : {}), translation: p.xform.translation, rotation: p.xform.rotation, scale: p.xform.scale };
  });
  if (!meshes.length) throw new Error('SCENE_HAS_NO_MESHES');
  const glb = writeGlb({ meshes, nodes, generator: `solomon-titan-scene-spine (${doc.name})` });
  return { glb, sha256: glbSha256(glb), nodeCount: nodes.length, meshCount: meshes.length };
}

export interface BabylonObjectDescriptor {
  name: string;
  path: string;
  parent: string | null;
  kind: 'mesh' | 'transform';
  meshRef: string | null;
  position: { x: number; y: number; z: number };
  rotationQuaternion: { x: number; y: number; z: number; w: number };
  scaling: { x: number; y: number; z: number };
  material: { diffuseColor: { r: number; g: number; b: number }; alpha: number; metallic: number; roughness: number } | null;
  physics: { mass: number; impostor: 'BoxImpostor'; restitution: number; friction: number } | null;
  /** Keyframes per animated component (seconds; rotation keys are quaternions [x,y,z,w]). */
  animation?: XformSamples;
  /** Variant selections resolved on this prim. */
  variants?: Record<string, string>;
}

/**
 * Plain-data descriptor for a Babylon.js viewer (no Babylon dependency here — the viewer lives in app/,
 * TitanSceneEvidenceCanvas). Coordinates are glTF right-handed: the consumer must set
 * scene.useRightHandedSystem = true (or load via the glTF loader) for positions to match toGlb().
 */
export function toBabylonObjects(doc: SceneDoc, opts: FlattenOptions = {}): { handedness: 'right'; note: string; timeRange: { start: number; end: number } | null; objects: BabylonObjectDescriptor[] } {
  const flat = flattenScene(doc, opts);
  const range = sceneTimeRange(doc, { scenes: opts.scenes });
  return {
    handedness: 'right',
    note: 'glTF right-handed coordinates — set scene.useRightHandedSystem = true. meshRef names a GLB by sha256; resolve it from the scene mesh library. animation keys: linear translation/scale, slerp rotation, held outside the range.',
    timeRange: range ? { start: range.start, end: range.end } : null,
    objects: flat.map((p) => ({
      name: p.path.split('/').pop()!,
      path: p.path,
      parent: p.parent,
      kind: p.meshRef ? 'mesh' as const : 'transform' as const,
      meshRef: p.meshRef,
      position: { x: p.xform.translation[0], y: p.xform.translation[1], z: p.xform.translation[2] },
      rotationQuaternion: { x: p.xform.rotation[0], y: p.xform.rotation[1], z: p.xform.rotation[2], w: p.xform.rotation[3] },
      scaling: { x: p.xform.scale[0], y: p.xform.scale[1], z: p.xform.scale[2] },
      material: p.material ? { diffuseColor: { r: p.material.baseColor[0], g: p.material.baseColor[1], b: p.material.baseColor[2] }, alpha: p.material.baseColor[3], metallic: p.material.metallic ?? 0, roughness: p.material.roughness ?? 0.8 } : null,
      physics: p.physics ? { mass: p.physics.mass, impostor: 'BoxImpostor' as const, restitution: p.physics.restitution ?? 0.2, friction: p.physics.friction ?? 0.5 } : null,
      ...(Object.keys(p.samples).length ? { animation: p.samples } : {}),
      ...(Object.keys(p.variantSelections).length ? { variants: p.variantSelections } : {}),
    })),
  };
}

// ── physics preview (oriented boxes) ─────────────────────────────────────────────────────────────────

export interface PhysicsBody {
  path: string;
  dynamic: boolean;
  invMass: number;
  /** World-space box centre. */
  center: Vec3;
  /** Half extents along the body's own axes. */
  half: Vec3;
  /** World orientation [x,y,z,w]. */
  orientation: Quat;
  velocity: Vec3;
  /** World-space angular velocity (rad/s). */
  angularVelocity: Vec3;
  /** Body-frame inverse inertia diagonal (solid box); 0 for static colliders. */
  invInertia: Vec3;
  restitution: number;
  friction: number;
  /** Body-frame offset from the prim's origin to the box centre (mesh not centred on its origin), scaled. */
  offset: Vec3;
  /** World translation of the parent (translation-only ancestry). */
  parentTranslation: Vec3;
  /** Orientation at build time — the write-back layer only states a rotation when it changed. */
  initialOrientation: Quat;
  sleeping: boolean;
  /** Consecutive steps at rest (still, touching something, not being corrected); islands sleep on it. */
  restSteps: number;
}

/** Accumulated impulses of one contact pair, carried to the next step (warm starting). */
export interface CachedContact {
  centre: { jn: number; jt: Vec3 };
  /** Per-point rows, keyed by the point's position in body B's frame (matched by distance next step). */
  points: Array<{ local: Vec3; jn: number; jt: Vec3 }>;
}

export interface PhysicsWorld {
  bodies: PhysicsBody[]; gravity: Vec3; groundY: number; time: number; steps: number; unsupported: string[];
  /** Warm-start cache: last step's contact impulses per pair (`A|B`, ground as `#ground`). Internal state. */
  contactCache?: Map<string, CachedContact>;
}

type M3 = [number, number, number, number, number, number, number, number, number];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scl = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);

function quatToMat3(q: Quat): M3 {
  const [x, y, z, w] = normalizeQuat(q);
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
    2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
    2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y),
  ];
}
const mulM3 = (m: M3, v: Vec3): Vec3 => [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[6] * v[0] + m[7] * v[1] + m[8] * v[2]];
const mulM3T = (m: M3, v: Vec3): Vec3 => [m[0] * v[0] + m[3] * v[1] + m[6] * v[2], m[1] * v[0] + m[4] * v[1] + m[7] * v[2], m[2] * v[0] + m[5] * v[1] + m[8] * v[2]];
const axesOf = (m: M3): [Vec3, Vec3, Vec3] => [[m[0], m[3], m[6]], [m[1], m[4], m[7]], [m[2], m[5], m[8]]];

function quatMul(a: Quat, b: Quat): Quat {
  const [ax, ay, az, aw] = a; const [bx, by, bz, bw] = b;
  return [aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz];
}

/** Rotation matrix (row-major, orthonormal) → quaternion [x,y,z,w]. */
function mat3ToQuat(m: M3): Quat {
  const tr = m[0] + m[4] + m[8];
  let q: Quat;
  if (tr > 0) { const s = Math.sqrt(tr + 1) * 2; q = [(m[7] - m[5]) / s, (m[2] - m[6]) / s, (m[3] - m[1]) / s, 0.25 * s]; }
  else if (m[0] > m[4] && m[0] > m[8]) { const s = Math.sqrt(1 + m[0] - m[4] - m[8]) * 2; q = [0.25 * s, (m[1] + m[3]) / s, (m[2] + m[6]) / s, (m[7] - m[5]) / s]; }
  else if (m[4] > m[8]) { const s = Math.sqrt(1 + m[4] - m[0] - m[8]) * 2; q = [(m[1] + m[3]) / s, 0.25 * s, (m[5] + m[7]) / s, (m[2] - m[6]) / s]; }
  else { const s = Math.sqrt(1 + m[8] - m[0] - m[4]) * 2; q = [(m[2] + m[6]) / s, (m[5] + m[7]) / s, 0.25 * s, (m[3] - m[1]) / s]; }
  return normalizeQuat(q);
}

function isTranslationOnly(x: Xform): boolean {
  const [qx, qy, qz, qw] = normalizeQuat(x.rotation);
  return Math.abs(qx) < 1e-9 && Math.abs(qy) < 1e-9 && Math.abs(qz) < 1e-9 && Math.abs(Math.abs(qw) - 1) < 1e-9 && x.scale.every((s) => s === 1);
}

/**
 * Build the physics world from the composed scene. Colliders are ORIENTED boxes (the prim's world rotation
 * is used). Dynamic bodies must have translation-only ancestry so the result can be written back as a
 * local translation/rotation layer; a static collider under a rotated/scaled parent uses its world matrix
 * (shear is not representable by a box and is stated in `unsupported`).
 */
export function buildPhysicsWorld(doc: SceneDoc, library: MeshLibrary, opts: { gravity?: Vec3; groundY?: number; scenes?: SceneRegistry; time?: number } = {}): PhysicsWorld {
  const flat = flattenScene(doc, { scenes: opts.scenes, time: opts.time });
  const byPath = new Map(flat.map((p) => [p.path, p] as const));
  const bodies: PhysicsBody[] = [];
  const unsupported: string[] = [];
  for (const p of flat) {
    if (!p.physics) continue;
    let parentTranslation: Vec3 = [0, 0, 0];
    let ancestryOk = true;
    for (let a = p.parent; a; a = parentPath(a)) {
      const ap = byPath.get(a)!;
      if (!isTranslationOnly(ap.xform)) ancestryOk = false;
      parentTranslation = add(parentTranslation, ap.xform.translation);
    }
    const dynamic = p.physics.mass > 0;
    if (dynamic && !ancestryOk) { unsupported.push(`${p.path}: dynamic body under a rotated/scaled parent is not simulated`); continue; }
    let orientation: Quat; let scale: Vec3; let origin: Vec3;
    if (ancestryOk) {
      orientation = normalizeQuat(p.xform.rotation); scale = [...p.xform.scale] as Vec3;
      origin = add(parentTranslation, p.xform.translation);
    } else {
      const w = p.world;
      const cols: [Vec3, Vec3, Vec3] = [[w[0], w[4], w[8]], [w[1], w[5], w[9]], [w[2], w[6], w[10]]];
      const lens = cols.map(len) as Vec3;
      const n = cols.map((c, i) => scl(c, 1 / (lens[i] || 1))) as [Vec3, Vec3, Vec3];
      const skew = Math.max(Math.abs(dot(n[0], n[1])), Math.abs(dot(n[0], n[2])), Math.abs(dot(n[1], n[2])));
      if (skew > 1e-6) unsupported.push(`${p.path}: world transform is sheared — collider uses its nearest box`);
      if (dot(cross(n[0], n[1]), n[2]) < 0) { n[2] = scl(n[2], -1); unsupported.push(`${p.path}: mirrored world transform — collider unmirrored`); }
      orientation = mat3ToQuat([n[0][0], n[1][0], n[2][0], n[0][1], n[1][1], n[2][1], n[0][2], n[1][2], n[2][2]]);
      scale = lens; origin = [w[3], w[7], w[11]];
    }
    let half: Vec3; let offset: Vec3 = [0, 0, 0];
    if (p.physics.halfExtents) half = [...p.physics.halfExtents] as Vec3;
    else if (p.meshRef && library.has(p.meshRef)) {
      const b = meshBounds(library.get(p.meshRef)!);
      half = [0, 1, 2].map((k) => ((b.max[k] - b.min[k]) / 2) * Math.abs(scale[k])) as Vec3;
      offset = [0, 1, 2].map((k) => ((b.max[k] + b.min[k]) / 2) * scale[k]) as Vec3;
    } else { unsupported.push(`${p.path}: no halfExtents and no resolvable mesh — skipped`); continue; }
    const m = p.physics.mass;
    const invInertia: Vec3 = dynamic
      ? [3 / (m * (half[1] ** 2 + half[2] ** 2) || 1), 3 / (m * (half[0] ** 2 + half[2] ** 2) || 1), 3 / (m * (half[0] ** 2 + half[1] ** 2) || 1)]
      : [0, 0, 0];
    bodies.push({
      path: p.path, dynamic, invMass: dynamic ? 1 / m : 0,
      center: add(origin, mulM3(quatToMat3(orientation), offset)), half, orientation, velocity: [0, 0, 0], angularVelocity: [0, 0, 0], invInertia,
      restitution: p.physics.restitution ?? 0.2, friction: p.physics.friction ?? 0.5, offset, parentTranslation, initialOrientation: [...orientation] as Quat,
      sleeping: false, restSteps: 0,
    });
  }
  bodies.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { bodies, gravity: opts.gravity ?? [0, -9.81, 0], groundY: opts.groundY ?? 0, time: 0, steps: 0, unsupported };
}

const SLOP = 1e-4;
const TOUCH = 1e-4;
/** Vertices within this band of the deepest one join the contact feature, so a nearly-flat face rests on its
 *  centroid instead of rocking between opposite edges (which positional correction would keep pumping). */
const FEATURE_BAND = 1e-2;
// Below this approach speed a contact is inelastic (Box2D's velocity threshold). Lower values let the positional
// correction feed a micro-bounce limit cycle on resting bodies.
const REST_BOUNCE_SPEED = 1.0;
const SOLVER_ITERATIONS = 12;
const ANGULAR_DAMPING = 0.985;
const MAX_ANGULAR_SPEED = 50;
const SLEEP_LINEAR = 0.03;
const SLEEP_ANGULAR = 0.03;
const SLEEP_STEPS = 20;

function vertices(b: PhysicsBody): Vec3[] {
  const [a0, a1, a2] = axesOf(quatToMat3(b.orientation));
  const out: Vec3[] = [];
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) out.push(add(b.center, add(scl(a0, sx * b.half[0]), add(scl(a1, sy * b.half[1]), scl(a2, sz * b.half[2])))));
  return out;
}

function insideBox(b: PhysicsBody, axes: [Vec3, Vec3, Vec3], p: Vec3, tol: number): boolean {
  const d = sub(p, b.center);
  return Math.abs(dot(d, axes[0])) <= b.half[0] + tol && Math.abs(dot(d, axes[1])) <= b.half[1] + tol && Math.abs(dot(d, axes[2])) <= b.half[2] + tol;
}

function support(b: PhysicsBody, axes: [Vec3, Vec3, Vec3], dir: Vec3): Vec3 {
  let p = b.center;
  for (let i = 0; i < 3; i += 1) { const s = dot(dir, axes[i]); if (Math.abs(s) > 1e-6) p = add(p, scl(axes[i], Math.sign(s) * b.half[i])); }
  return p;
}

/** Which feature produced the SAT axis: a face of A, a face of B, or an edge × edge cross product. */
export type SatFeature = { kind: 'faceA' | 'faceB'; axis: 0 | 1 | 2 } | { kind: 'edge' };

/** Separating-axis test over the 15 OBB axes. Returns the minimum-overlap axis (pointing A → B) or null. */
export function obbOverlap(A: PhysicsBody, B: PhysicsBody): { normal: Vec3; depth: number; feature: SatFeature } | null {
  const a = axesOf(quatToMat3(A.orientation)); const b = axesOf(quatToMat3(B.orientation));
  const d = sub(B.center, A.center);
  const candidates: Array<{ axis: Vec3; feature: SatFeature }> = [
    ...a.map((axis, i) => ({ axis, feature: { kind: 'faceA', axis: i } as SatFeature })),
    ...b.map((axis, i) => ({ axis, feature: { kind: 'faceB', axis: i } as SatFeature })),
  ];
  for (const ai of a) for (const bj of b) { const c = cross(ai, bj); const l = len(c); if (l > 1e-6) candidates.push({ axis: scl(c, 1 / l), feature: { kind: 'edge' } }); }
  let best: { normal: Vec3; depth: number; feature: SatFeature } | null = null; let bestScore = Infinity;
  for (const { axis, feature } of candidates) {
    const rA = A.half[0] * Math.abs(dot(axis, a[0])) + A.half[1] * Math.abs(dot(axis, a[1])) + A.half[2] * Math.abs(dot(axis, a[2]));
    const rB = B.half[0] * Math.abs(dot(axis, b[0])) + B.half[1] * Math.abs(dot(axis, b[1])) + B.half[2] * Math.abs(dot(axis, b[2]));
    const dist = dot(axis, d);
    const overlap = rA + rB - Math.abs(dist);
    if (overlap < -TOUCH) return null; // a separating axis exists
    const score = feature.kind === 'edge' ? overlap * 1.05 + 1e-5 : overlap; // prefer face axes on near-ties (stable resting contacts)
    if (score < bestScore) { bestScore = score; best = { normal: dist >= 0 ? axis : scl(axis, -1), depth: overlap, feature }; }
  }
  return best;
}

/**
 * FACE CONTACT MANIFOLD by clipping (the standard box/box manifold). The reference face is the face of `ref`
 * whose normal is `n` (pointing out of ref, toward inc); the incident face is inc's face most opposed to n. The
 * incident face is clipped to the reference face's four side planes (Sutherland–Hodgman), so the manifold is the
 * real overlap polygon — including the points where one face's edge crosses the other's — not only the corners
 * that happen to lie inside the other box. Without those crossing points a plank overhanging a block on two
 * sides is "supported" along a single line and rocks forever. Depth is measured below the reference face.
 */
function clipFaceManifold(ref: PhysicsBody, refAxis: number, inc: PhysicsBody, n: Vec3): Array<{ p: Vec3; depth: number }> {
  const ra = axesOf(quatToMat3(ref.orientation)); const ia = axesOf(quatToMat3(inc.orientation));
  const faceCentre = add(ref.center, scl(n, ref.half[refAxis]));
  // incident face: inc's axis most (anti)parallel to n, on the side facing ref
  let m = 0; for (let k = 1; k < 3; k += 1) if (Math.abs(dot(ia[k], n)) > Math.abs(dot(ia[m], n))) m = k;
  const incNormal = scl(ia[m], dot(ia[m], n) > 0 ? -1 : 1);
  const incCentre = add(inc.center, scl(incNormal, inc.half[m]));
  const [u, v] = [0, 1, 2].filter((k) => k !== m);
  let poly: Vec3[] = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([su, sv]) => add(incCentre, add(scl(ia[u], su * inc.half[u]), scl(ia[v], sv * inc.half[v]))));
  for (const k of [0, 1, 2]) {
    if (k === refAxis) continue;
    for (const sign of [1, -1]) {
      const axis = scl(ra[k], sign); const limit = ref.half[k] + dot(ref.center, axis);
      const out: Vec3[] = [];
      for (let i = 0; i < poly.length; i += 1) {
        const P = poly[i]; const Q = poly[(i + 1) % poly.length];
        const dp = dot(P, axis) - limit; const dq = dot(Q, axis) - limit;
        if (dp <= 0) out.push(P);
        if ((dp < 0 && dq > 0) || (dp > 0 && dq < 0)) out.push(add(P, scl(sub(Q, P), dp / (dp - dq))));
      }
      poly = out;
      if (!poly.length) return [];
    }
  }
  return poly.map((p) => ({ p, depth: dot(sub(faceCentre, p), n) })).filter((pt) => pt.depth > -FEATURE_BAND);
}

/** A touching pair: the pair's SAT (or ground) normal A → B, its deepest penetration, and the manifold points. */
interface Contact {
  a: PhysicsBody | null; b: PhysicsBody; normal: Vec3; depth: number; points: Array<{ p: Vec3; depth: number }>;
  /** Per-contact inverse-mass (and inverse-inertia) scales for A and B — see contactMassScales. */
  scale: [number, number];
}

/**
 * BEARING-CONTACT MASS-RATIO CAP. Sequential impulses and inverse-mass-split positional correction both converge
 * at a rate set by the mass ratio across a contact: under a body 300× heavier, a light box absorbs almost every
 * correction, the heavy one barely moves, and the pair is pushed THROUGH the ground (1000:1 sank 11 cm; 10000:1
 * ended fully interpenetrated, half below the ground, never settling). So in a BEARING contact (normal mostly
 * along gravity) whose LOWER body is more than MAX_CONTACT_MASS_RATIO times lighter than the load it carries
 * there (the upper body plus everything resting on it), the lower body is solved, in that contact only, as if it
 * were exactly that many times lighter than the load — its inverse mass and inverse inertia scaled down, the
 * per-contact mass scaling PhysX exposes. Its own gravity, its other contacts, sideways contacts (a heavy box
 * sliding into a light one keeps exact momentum) and every ratio up to the cap are untouched, so a 10 kg block
 * still topples a 1 kg plank, and so do 100 kg and 1000 kg ones (a cap cannot hold up an overhang: past the
 * support edge no contact force has the lever arm). Past the cap, momentum exchanged in that bearing contact is
 * approximate — stated in the preview note; this is a preview, not an engineering simulation.
 */
const MAX_CONTACT_MASS_RATIO = 10;
function assignBearingScales(contacts: Contact[], gravity: Vec3): void {
  const g = len(gravity);
  if (g < 1e-9) return;
  const down = scl(gravity, 1 / g);
  // bearing contacts: [lower, upper, contact]; a body's CARRIED mass is itself plus everything resting on it
  const bearing: Array<{ lower: PhysicsBody; upper: PhysicsBody; c: Contact; lowerIsA: boolean }> = [];
  for (const c of contacts) {
    if (!c.a) continue;
    const along = dot(c.normal, down); // normal points A → B; along < 0 ⇒ B sits above A
    if (along < -0.5) bearing.push({ lower: c.a, upper: c.b, c, lowerIsA: true });
    else if (along > 0.5) bearing.push({ lower: c.b, upper: c.a, c, lowerIsA: false });
  }
  const above = new Map<PhysicsBody, PhysicsBody[]>();
  for (const e of bearing) if (effInvMass(e.upper) > 0) above.set(e.lower, [...(above.get(e.lower) ?? []), e.upper]);
  const carried = (top: PhysicsBody): number => {
    const seen = new Set<PhysicsBody>([top]); const queue = [top]; let m = 0;
    for (let i = 0; i < queue.length; i += 1) { const b = queue[i]; m += 1 / b.invMass; for (const u of above.get(b) ?? []) if (!seen.has(u)) { seen.add(u); queue.push(u); } }
    return m;
  };
  for (const e of bearing) {
    const iLower = effInvMass(e.lower);
    if (iLower === 0 || effInvMass(e.upper) === 0) continue;
    const iLoad = 1 / carried(e.upper);
    if (iLower <= iLoad * MAX_CONTACT_MASS_RATIO) continue;
    const s = (iLoad * MAX_CONTACT_MASS_RATIO) / iLower;
    e.c.scale = e.lowerIsA ? [s, 1] : [1, s];
  }
}

const effInvMass = (x: PhysicsBody | null) => (x && x.dynamic && !x.sleeping ? x.invMass : 0);
function applyInvInertia(x: PhysicsBody | null, v: Vec3): Vec3 {
  if (!x || !x.dynamic || x.sleeping) return [0, 0, 0];
  const m = quatToMat3(x.orientation);
  const local = mulM3T(m, v);
  return mulM3(m, [local[0] * x.invInertia[0], local[1] * x.invInertia[1], local[2] * x.invInertia[2]]);
}
const velocityAt = (x: PhysicsBody | null, r: Vec3): Vec3 => (x ? add(x.velocity, cross(x.angularVelocity, r)) : [0, 0, 0]);

function projectionRadius(b: PhysicsBody, axes: [Vec3, Vec3, Vec3], n: Vec3): number {
  return b.half[0] * Math.abs(dot(n, axes[0])) + b.half[1] * Math.abs(dot(n, axes[1])) + b.half[2] * Math.abs(dot(n, axes[2]));
}

/**
 * Contact manifolds. Box/box: SAT normal, and every vertex of either box that lies inside the other (within
 * FEATURE_BAND) as a point with its own depth along the normal; an edge/edge touch with no vertex inside
 * falls back to the midpoint of the two support features. Ground: every vertex within FEATURE_BAND of the
 * lowest one. Points slightly outside (negative depth) are SPECULATIVE — they allow the approach that
 * closes the gap within one step and resist anything faster, so a face lands on its whole face.
 */
function detectContacts(world: PhysicsWorld): Contact[] {
  const out: Contact[] = [];
  const bodies = world.bodies;
  for (let i = 0; i < bodies.length; i += 1) for (let j = i + 1; j < bodies.length; j += 1) {
    const A = bodies[i]; const B = bodies[j];
    if (effInvMass(A) === 0 && effInvMass(B) === 0) continue;
    const hit = obbOverlap(A, B);
    if (!hit) continue;
    const n = hit.normal;
    const aAxes = axesOf(quatToMat3(A.orientation)); const bAxes = axesOf(quatToMat3(B.orientation));
    const rA = projectionRadius(A, aAxes, n); const rB = projectionRadius(B, bAxes, n);
    const points: Contact['points'] = hit.feature.kind === 'faceA' ? clipFaceManifold(A, hit.feature.axis, B, n)
      : hit.feature.kind === 'faceB' ? clipFaceManifold(B, hit.feature.axis, A, scl(n, -1))
      : [
        ...vertices(B).filter((p) => insideBox(A, aAxes, p, FEATURE_BAND)).map((p) => ({ p, depth: rA - dot(sub(p, A.center), n) })),
        ...vertices(A).filter((q) => insideBox(B, bAxes, q, FEATURE_BAND)).map((q) => ({ p: q, depth: rB + dot(sub(q, B.center), n) })),
      ].filter((pt) => pt.depth > -FEATURE_BAND);
    if (!points.length) points.push({ p: scl(add(support(A, aAxes, n), support(B, bAxes, scl(n, -1))), 0.5), depth: hit.depth });
    out.push({ a: A, b: B, normal: n, depth: hit.depth, points, scale: [1, 1] });
  }
  for (const b of bodies) {
    if (!b.dynamic || b.sleeping) continue;
    const verts = vertices(b);
    const minY = Math.min(...verts.map((v) => v[1]));
    if (minY >= world.groundY + TOUCH) continue;
    const points = verts.filter((v) => v[1] < minY + FEATURE_BAND).map((v) => ({ p: v, depth: world.groundY - v[1] }));
    out.push({ a: null, b, normal: [0, 1, 0], depth: world.groundY - minY, points, scale: [1, 1] });
  }
  assignBearingScales(out, world.gravity);
  return out;
}

function applyImpulse(x: PhysicsBody | null, r: Vec3, impulse: Vec3, sign: 1 | -1, scale = 1): void {
  if (!x || !x.dynamic || x.sleeping) return;
  x.velocity = add(x.velocity, scl(impulse, sign * scale * x.invMass));
  x.angularVelocity = add(x.angularVelocity, scl(applyInvInertia(x, cross(r, impulse)), sign * scale));
}

/**
 * ISLAND SLEEP (Box2D's rule). A sleeping body is solved as immovable (effInvMass 0), which is only true while
 * nothing awake touches it: a block landing on — or merely PLACED on, or pushed slowly into — a plank that went
 * to sleep earlier must meet the plank's REAL mass, or a 1kg plank would hold a 10kg block past its support edge
 * forever. An earlier rule woke a sleeper only when an awake body struck it faster than a threshold; a contact
 * slower than that (a load set down at rest, a slow push, a load that grows on an awake body resting on the
 * sleeper) never woke it. So there is no speed threshold: at the start of every step a sleeper touching ANY awake
 * dynamic body wakes, and the wake spreads to every sleeper touching a woken one (the whole island is re-solved,
 * not only its top). What stops a settled pile from re-waking itself (ping-pong) is that bodies only ever fall
 * asleep TOGETHER, as a whole contact island (see stepPhysics) — so no awake body is ever left touching a sleeper
 * except by a genuinely new touch. Fixed body order ⇒ deterministic.
 */
function wakeTouchedSleepers(world: PhysicsWorld): PhysicsBody[] {
  const sleepers = world.bodies.filter((b) => b.dynamic && b.sleeping);
  if (!sleepers.length) return [];
  const awake = world.bodies.filter((b) => b.dynamic && !b.sleeping);
  const woken: PhysicsBody[] = [];
  const wake = (b: PhysicsBody) => { b.sleeping = false; b.restSteps = 0; woken.push(b); };
  for (const s of sleepers) if (awake.some((x) => obbOverlap(s, x))) wake(s);
  for (let i = 0; i < woken.length; i += 1) {
    for (const s of sleepers) if (s.sleeping && obbOverlap(woken[i], s)) wake(s);
  }
  return woken;
}

const cross2 = (o: [number, number], a: [number, number], b: [number, number]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

/** Convex hull (Andrew's monotone chain, CCW, collinear points dropped). */
function hull2(points: Array<[number, number]>): Array<[number, number]> {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const uniq = pts.filter((p, i) => i === 0 || Math.abs(p[0] - pts[i - 1][0]) > 1e-9 || Math.abs(p[1] - pts[i - 1][1]) > 1e-9);
  if (uniq.length < 3) return uniq;
  const lower: Array<[number, number]> = []; const upper: Array<[number, number]> = [];
  for (const p of uniq) { while (lower.length >= 2 && cross2(lower[lower.length - 2], lower[lower.length - 1], p) <= 1e-12) lower.pop(); lower.push(p); }
  for (let i = uniq.length - 1; i >= 0; i -= 1) { const p = uniq[i]; while (upper.length >= 2 && cross2(upper[upper.length - 2], upper[upper.length - 1], p) <= 1e-12) upper.pop(); upper.push(p); }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

function closestOnSegment2(p: [number, number], a: [number, number], b: [number, number]): [number, number] {
  const dx = b[0] - a[0]; const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  return [a[0] + dx * t, a[1] + dy * t];
}

/** The point of the support polygon (hull of the touching points) nearest to p — p itself when inside. */
function clampToSupport2(p: [number, number], support: Array<[number, number]>): [number, number] {
  const h = hull2(support);
  if (h.length === 1) return h[0];
  if (h.length === 2) return closestOnSegment2(p, h[0], h[1]);
  if (h.every((a, i) => cross2(a, h[(i + 1) % h.length], p) >= -1e-12)) return p;
  let best = h[0]; let bestD = Infinity;
  h.forEach((a, i) => { const q = closestOnSegment2(p, a, h[(i + 1) % h.length]); const d = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2; if (d < bestD) { bestD = d; best = q; } });
  return best;
}

/** One fixed step: gravity → contacts → sequential impulses (normal + friction, angular) → integrate → correct. */
export function stepPhysics(world: PhysicsWorld, dt = 1 / 60): PhysicsWorld {
  wakeTouchedSleepers(world);
  const awake = world.bodies.filter((b) => b.dynamic && !b.sleeping);
  for (const b of awake) {
    b.velocity = add(b.velocity, scl(world.gravity, dt));
    b.angularVelocity = scl(b.angularVelocity, ANGULAR_DAMPING);
    const w = len(b.angularVelocity);
    if (w > MAX_ANGULAR_SPEED) b.angularVelocity = scl(b.angularVelocity, MAX_ANGULAR_SPEED / w);
  }

  const contacts = detectContacts(world);
  const restingSupport = new Set<PhysicsBody>();
  for (const c of contacts) {
    if (!c.a || !c.a.dynamic || c.a.sleeping) restingSupport.add(c.b);
    if (c.a && (!c.b.dynamic || c.b.sleeping)) restingSupport.add(c.a);
  }
  type Row = { rA: Vec3; rB: Vec3; kn: number; kt: [number, number]; target: number; jn: number; jt: [number, number] };

  // WHO BEARS ON WHOM. Across a mostly-vertical contact the body on the upper side rests on the other; the load
  // a contact carries is that body plus everything resting on it. Its combined centre of mass, projected into
  // the contact patch, is where the aggregated row belongs (the centre of pressure): under the centroid instead,
  // an off-centre but STABLE body gets a spurious torque every step that the point rows never quite cancel
  // (it creeps and never sleeps), and a stack whose combined mass hangs past the edge must tip about that edge.
  const gLen = len(world.gravity);
  const down: Vec3 | null = gLen > 1e-9 ? scl(world.gravity, 1 / gLen) : null;
  const loadedSide = (c: Contact): PhysicsBody | null => {
    if (!down) return null;
    const along = dot(c.normal, down); // normal points A → B
    const upper = along < -0.5 ? c.b : along > 0.5 ? c.a : null;
    return upper && upper.dynamic && !upper.sleeping ? upper : null;
  };
  const restsOn = new Map<PhysicsBody, PhysicsBody[]>(); // lower → bodies resting directly on it
  for (const c of contacts) {
    const upper = loadedSide(c);
    const lower = upper === c.b ? c.a : c.b;
    if (upper && lower && lower.dynamic) restsOn.set(lower, [...(restsOn.get(lower) ?? []), upper]);
  }
  const stackCom = (base: PhysicsBody): Vec3 => {
    const seen = new Set<PhysicsBody>([base]);
    const queue = [base];
    let m = 0; let acc: Vec3 = [0, 0, 0];
    for (let i = 0; i < queue.length; i += 1) {
      const b = queue[i]; const mass = b.invMass > 0 ? 1 / b.invMass : 0;
      m += mass; acc = add(acc, scl(b.center, mass));
      for (const up of restsOn.get(b) ?? []) if (!seen.has(up)) { seen.add(up); queue.push(up); }
    }
    return m > 0 ? scl(acc, 1 / m) : base.center;
  };

  const manifolds = contacts.map((c) => {
    const e = c.a ? Math.min(c.a.restitution, c.b.restitution) : c.b.restitution;
    const mu = c.a ? Math.sqrt(c.a.friction * c.b.friction) : c.b.friction;
    const helper: Vec3 = Math.abs(c.normal[0]) < 0.57 ? [1, 0, 0] : [0, 1, 0];
    const t1 = (() => { const t = cross(c.normal, helper); return scl(t, 1 / len(t)); })();
    const t2 = cross(c.normal, t1);
    const row = (p: Vec3, depth: number): Row => {
      const rA = c.a ? sub(p, c.a.center) : [0, 0, 0] as Vec3;
      const rB = sub(p, c.b.center);
      const [sa, sb] = c.scale;
      const kFor = (dir: Vec3) => sa * effInvMass(c.a) + sb * effInvMass(c.b) + dot(dir, add(scl(cross(applyInvInertia(c.a, cross(rA, dir)), rA), sa), scl(cross(applyInvInertia(c.b, cross(rB, dir)), rB), sb)));
      const vn0 = dot(sub(velocityAt(c.b, rB), velocityAt(c.a, rA)), c.normal);
      // target normal velocity: a real impact bounces; a speculative point may close its gap this step
      const target = vn0 < -REST_BOUNCE_SPEED && depth >= 0 ? -e * vn0 : depth < 0 ? depth / dt : 0;
      return { rA, rB, kn: kFor(c.normal), kt: [kFor(t1), kFor(t2)], target, jn: 0, jt: [0, 0] };
    };
    // The aggregated row sits under the points that actually TOUCH — speculative points (a face edge still
    // hovering) must not prop the body up at a centre it is not resting on, or a tilted box would never fall flat.
    const touching = c.points.filter((pt) => pt.depth >= -TOUCH);
    const support = touching.length ? touching : c.points;
    const centroid = scl(support.reduce((acc, pt) => add(acc, pt.p), [0, 0, 0] as Vec3), 1 / support.length);
    let centre = centroid;
    const loaded = loadedSide(c);
    if (loaded) {
      // the stack's centre of mass projected into the patch, clamped to the support polygon (never outside it)
      const com = stackCom(loaded);
      const uv = (p: Vec3): [number, number] => [dot(p, t1), dot(p, t2)];
      const [u, v] = clampToSupport2(uv(com), support.map((pt) => uv(pt.p)));
      const [uc, vc] = uv(centroid);
      centre = add(centroid, add(scl(t1, u - uc), scl(t2, v - vc)));
    }
    const key = `${c.a?.path ?? '#ground'}|${c.b.path}`;
    const bFrame = quatToMat3(c.b.orientation);
    const locals = c.points.map((pt) => mulM3T(bFrame, sub(pt.p, c.b.center)));
    return { c, key, centre: row(centre, c.depth), rows: c.points.map((pt) => row(pt.p, pt.depth)), locals, tangents: [t1, t2] as [Vec3, Vec3], mu };
  });

  // WARM START. A resting stack needs the SAME support impulse every step; solving it from zero each step leaves
  // a heavy body on a light one under-supported after a fixed iteration budget — the light body rocks, creeps and
  // eventually tips a load whose combined centre of mass is well inside its support. So each row starts from the
  // impulse its contact carried last step (points matched by position in B's frame, friction re-projected onto
  // this step's tangents) and the iterations only correct the change. A new contact starts at zero.
  const cache = world.contactCache ?? new Map<string, CachedContact>();
  const pushW = (c: Contact, r: Row, impulse: Vec3) => { applyImpulse(c.a, r.rA, impulse, -1, c.scale[0]); applyImpulse(c.b, r.rB, impulse, 1, c.scale[1]); };
  const MATCH = 2 * FEATURE_BAND;
  for (const m of manifolds) {
    const prev = cache.get(m.key);
    if (!prev) continue;
    const seed = (r: Row, jn: number, jt: Vec3) => {
      r.jn = Math.max(0, jn);
      const cap = m.mu * r.jn;
      r.jt = [Math.max(-cap, Math.min(cap, dot(jt, m.tangents[0]))), Math.max(-cap, Math.min(cap, dot(jt, m.tangents[1])))];
      pushW(m.c, r, add(scl(m.c.normal, r.jn), add(scl(m.tangents[0], r.jt[0]), scl(m.tangents[1], r.jt[1]))));
    };
    seed(m.centre, prev.centre.jn, prev.centre.jt);
    const used = new Set<number>();
    m.rows.forEach((r, i) => {
      let best = -1; let bestD = MATCH;
      prev.points.forEach((q, j) => { if (used.has(j)) return; const d = len(sub(q.local, m.locals[i])); if (d < bestD) { bestD = d; best = j; } });
      if (best >= 0) { used.add(best); seed(r, prev.points[best].jn, prev.points[best].jt); }
    });
  }

  // Each manifold is solved as (1) ONE aggregated row at its centre of pressure (the loaded stack's centre of
  // mass clamped into the support polygon, else the centroid of its touching points) — it carries the load and
  // converges a stack quickly — then (2) its per-point rows as a JACOBI block (all from the same velocities,
  // relaxed by 1/points), which only push where one side of the face is still approaching: that is the
  // restoring torque that lets a tilted box settle flat, and being order-independent it keeps a flat landing
  // symmetric. Gauss-Seidel across manifolds, fixed order ⇒ deterministic.
  const relVel = (c: Contact, r: Row) => sub(velocityAt(c.b, r.rB), velocityAt(c.a, r.rA));
  const push = (c: Contact, r: Row, impulse: Vec3) => { applyImpulse(c.a, r.rA, impulse, -1, c.scale[0]); applyImpulse(c.b, r.rB, impulse, 1, c.scale[1]); };
  const solveBlock = (c: Contact, rows: Row[], tangents: [Vec3, Vec3], mu: number, w: number) => {
    const dn = rows.map((r) => {
      if (r.kn <= 0) return 0;
      const jn = Math.max(0, r.jn + (w * (r.target - dot(relVel(c, r), c.normal))) / r.kn);
      const d = jn - r.jn; r.jn = jn; return d;
    });
    rows.forEach((r, i) => { if (dn[i] !== 0) push(c, r, scl(c.normal, dn[i])); });
    for (const axis of [0, 1] as const) {
      const t = tangents[axis];
      const dj = rows.map((r) => {
        if (r.kt[axis] <= 0) return 0;
        const max = mu * r.jn;
        const jt = Math.max(-max, Math.min(max, r.jt[axis] - (w * dot(relVel(c, r), t)) / r.kt[axis]));
        const d = jt - r.jt[axis]; r.jt[axis] = jt; return d;
      });
      rows.forEach((r, i) => { if (dj[i] !== 0) push(c, r, scl(t, dj[i])); });
    }
  };
  for (let iter = 0; iter < SOLVER_ITERATIONS; iter += 1) {
    for (const m of manifolds) {
      solveBlock(m.c, [m.centre], m.tangents, m.mu, 1);
      solveBlock(m.c, m.rows, m.tangents, m.mu, 1 / m.rows.length);
    }
  }
  const jtVec = (m: (typeof manifolds)[number], r: Row): Vec3 => add(scl(m.tangents[0], r.jt[0]), scl(m.tangents[1], r.jt[1]));
  world.contactCache = new Map(manifolds.map((m) => [m.key, {
    centre: { jn: m.centre.jn, jt: jtVec(m, m.centre) },
    points: m.rows.map((r, i) => ({ local: m.locals[i], jn: r.jn, jt: jtVec(m, r) })),
  }]));

  for (const b of awake) {
    b.center = add(b.center, scl(b.velocity, dt));
    const [wx, wy, wz] = b.angularVelocity;
    const dq = quatMul([wx, wy, wz, 0], b.orientation);
    b.orientation = normalizeQuat([b.orientation[0] + 0.5 * dt * dq[0], b.orientation[1] + 0.5 * dt * dq[1], b.orientation[2] + 0.5 * dt * dq[2], b.orientation[3] + 0.5 * dt * dq[3]]);
  }

  // Linear positional correction on the post-integration contacts (rotation is left to the impulses). A body
  // still being pushed out of a penetration is not at rest, even when its velocity is tiny.
  const correcting = new Set<PhysicsBody>();
  for (const c of detectContacts(world)) {
    const ia = effInvMass(c.a) * c.scale[0]; const ib = effInvMass(c.b) * c.scale[1];
    if (c.depth <= SLOP || ia + ib === 0) continue;
    if (c.depth > 3 * SLOP) { if (c.a) correcting.add(c.a); correcting.add(c.b); }
    const corr = (0.8 * (c.depth - SLOP)) / (ia + ib);
    if (c.a && ia) c.a.center = sub(c.a.center, scl(c.normal, corr * ia));
    if (ib) c.b.center = add(c.b.center, scl(c.normal, corr * ib));
  }

  // A body counts a rest step only while it is still, touches something, and is not being pushed out of a
  // penetration. Bodies then sleep as CONTACT ISLANDS (dynamic bodies joined by this step's contacts): an island
  // sleeps only when every member has rested SLEEP_STEPS and it rests on the ground / a static collider. Sleeping
  // whole islands is what lets wakeTouchedSleepers wake on ANY touch without a settled pile ping-ponging.
  const inContact = new Set<PhysicsBody>();
  const parent = new Map<PhysicsBody, PhysicsBody>(awake.map((b) => [b, b]));
  const root = (b: PhysicsBody): PhysicsBody => { let r = b; while (parent.get(r) !== r) r = parent.get(r)!; parent.set(b, r); return r; };
  for (const c of contacts) {
    inContact.add(c.b); if (c.a) inContact.add(c.a);
    if (c.a && parent.has(c.a) && parent.has(c.b)) { const ra = root(c.a); const rb = root(c.b); if (ra !== rb) parent.set(rb, ra); }
  }
  for (const b of awake) {
    const still = len(b.velocity) < SLEEP_LINEAR && len(b.angularVelocity) < SLEEP_ANGULAR;
    b.restSteps = still && inContact.has(b) && !correcting.has(b) ? b.restSteps + 1 : 0;
  }
  const islands = new Map<PhysicsBody, PhysicsBody[]>();
  for (const b of awake) { const r = root(b); islands.set(r, [...(islands.get(r) ?? []), b]); }
  for (const members of islands.values()) {
    if (!members.some((b) => restingSupport.has(b)) || members.some((b) => b.restSteps < SLEEP_STEPS)) continue;
    for (const b of members) { b.velocity = [0, 0, 0]; b.angularVelocity = [0, 0, 0]; b.sleeping = true; }
  }
  world.time += dt; world.steps += 1;
  return world;
}

export interface PhysicsPreviewResult {
  world: PhysicsWorld;
  /** Sampled body centres + orientations every `sampleEvery` steps — the preview "keyframes". */
  frames: Array<{ step: number; positions: Record<string, Vec3>; rotations: Record<string, Quat> }>;
  settled: boolean;
  /** A new STRONGEST layer carrying the settled translations (and rotations that changed) — compose it on top. */
  layer: SceneLayer;
  note: string;
}

const round6 = (v: number) => Math.round(v * 1e6) / 1e6;

export function simulatePhysics(doc: SceneDoc, library: MeshLibrary, opts: { steps?: number; dt?: number; sampleEvery?: number; gravity?: Vec3; groundY?: number; scenes?: SceneRegistry; time?: number } = {}): PhysicsPreviewResult {
  const world = buildPhysicsWorld(doc, library, opts);
  const steps = Math.max(1, Math.min(10_000, opts.steps ?? 240));
  const every = Math.max(1, opts.sampleEvery ?? 10);
  const dynamicBodies = world.bodies.filter((b) => b.dynamic);
  const snap = (step: number) => ({
    step,
    positions: Object.fromEntries(dynamicBodies.map((b) => [b.path, b.center.map(round6) as Vec3])),
    rotations: Object.fromEntries(dynamicBodies.map((b) => [b.path, b.orientation.map(round6) as Quat])),
  });
  const frames = [snap(0)];
  for (let s = 1; s <= steps; s += 1) {
    stepPhysics(world, opts.dt ?? 1 / 60);
    if (s % every === 0 || s === steps) frames.push(snap(s));
  }
  const layer: SceneLayer = {
    id: 'physics-preview',
    opinions: dynamicBodies.map((b) => {
      const rotated = Math.abs(dot4(b.orientation, b.initialOrientation)) < 1 - 1e-9;
      const origin = sub(b.center, mulM3(quatToMat3(b.orientation), b.offset));
      return {
        path: b.path,
        xform: {
          translation: sub(origin, b.parentTranslation).map(round6) as Vec3,
          ...(rotated ? { rotation: b.orientation.map(round6) as Quat } : {}),
        },
      };
    }),
  };
  return {
    world, frames, settled: world.bodies.every((b) => !b.dynamic || b.sleeping), layer,
    note: 'Deterministic preview integrator (fixed-step semi-implicit Euler, oriented boxes with separating-axis contacts and clipped face manifolds, warm-started sequential impulses with angular response and Coulomb friction, linear positional correction, island sleeping with wake-on-touch; in a bearing contact whose lower body is more than 10× lighter than its load, that body is solved as 10× lighter so heavy-on-light stacks rest instead of sinking — momentum in such a contact is approximate). Not an engineering simulation.',
  };
}

function dot4(a: Quat, b: Quat): number { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]; }

/** Put a layer on top of the stack (strongest) — e.g. the physics preview layer. */
export function withStrongestLayer(doc: SceneDoc, layer: SceneLayer): SceneDoc {
  return { ...doc, layers: [layer, ...doc.layers.filter((l) => l.id !== layer.id)] };
}
