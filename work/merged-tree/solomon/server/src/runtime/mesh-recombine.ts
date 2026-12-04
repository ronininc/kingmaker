// MESH RECOMBINE — the final join of the Blender<->Godot render round-trip.
//
// After Godot assembles the imported/baked geometry into the live world and
// exports it, and Blender re-bakes that assembled scene into high-resolution
// (e.g. 4K) shading, the two halves must be married back together: Godot owns
// the *scene* (node transforms + interactivity metadata — what the user can
// click, what a node means), and Blender's re-bake owns the *look* (the baked
// PBR materials/textures). Recombine matches each Godot node to the Blender
// material re-baked for it, by stable node id and then by name, and emits ONE
// combined asset descriptor that carries both.
//
// The MATCHING is a pure function (`matchMeshNodes`) with no filesystem, no
// Blender, no Godot and no GPU — so it is fully unit-testable on any machine and
// proves the recombine logic independently of whether the hardware round-trip
// ran. `buildCombinedAssetDescriptor` layers the descriptor on top of the pure
// match; `writeRecombinedAssetDescriptor` is the only impure helper and merely
// serializes the descriptor to disk.
//
// HONESTY: recombine never invents a material for a node that Blender did not
// re-bake, and never drops a Godot node just because it lacks a material. Every
// node is reported with its match strategy (or `unmatched`), so a partial
// re-bake surfaces as partial coverage rather than a fabricated "fully textured"
// claim.

import { writeFileSync } from 'node:fs';

/** A minimal transform carried through from the Godot-assembled scene. */
export interface MeshNodeTransform {
  position?: { x: number; y: number; z: number };
  rotationEuler?: { x: number; y: number; z: number };
  scale?: { x: number; y: number; z: number };
}

/**
 * A node in the Godot-assembled + exported scene. `nodeId` is the stable id
 * Solomon assigned (the render-request objectId); `name` is the human/gltf node
 * name. Interactivity metadata (clickable, label, semantic type, …) is the part
 * only Godot knows and must survive into the final asset.
 */
export interface GodotSceneNode {
  nodeId: string;
  name: string;
  transform?: MeshNodeTransform;
  interactivity?: Record<string, unknown>;
}

/**
 * A material Blender re-baked for the assembled scene. `key` is whatever Blender
 * keyed the re-bake by — normally the glTF node/mesh name it was attached to,
 * or the stable node id when the exporter preserved it.
 */
export interface RebakedMaterial {
  key: string;
  materialName: string;
  texturePath?: string;
  resolution?: { width: number; height: number };
}

export type MeshMatchStrategy = 'node_id' | 'exact_name' | 'normalized_name' | 'unmatched';

export interface CombinedMeshNode {
  nodeId: string;
  name: string;
  transform?: MeshNodeTransform;
  interactivity?: Record<string, unknown>;
  /** The re-baked material matched to this node, or null when none matched. */
  material: RebakedMaterial | null;
  matchStrategy: MeshMatchStrategy;
}

export interface MeshMatchResult {
  nodes: CombinedMeshNode[];
  /** Re-baked materials that matched no Godot node (orphaned bakes). */
  unmatchedMaterials: RebakedMaterial[];
  /** Count of Godot nodes that received a material. */
  matchedCount: number;
  /** Total Godot nodes considered. */
  totalNodes: number;
  /** matchedCount / totalNodes, 0 when there are no nodes. */
  coverage: number;
}

/**
 * Normalize a node/material name so cosmetic divergences between Godot's export
 * and Blender's re-bake still match: lowercase, collapse whitespace/underscores,
 * drop a trailing Blender/Godot numeric duplication suffix (" 2", ".001",
 * "_2"), and trim. Deterministic and side-effect free.
 */
export function normalizeMeshName(name: string): string {
  return String(name ?? '')
    .trim()
    .toLowerCase()
    // Blender ".001" / Godot " 2" / "_2" de-duplication suffixes.
    .replace(/[.\s_-]?\d{1,3}$/,'')
    .replace(/[\s_-]+/g, ' ')
    .trim();
}

/**
 * PURE matcher — the unit-testable core of recombine. Matches each Godot scene
 * node to at most one re-baked material, in priority order:
 *   1. exact stable node id  (material.key === node.nodeId)
 *   2. exact name            (material.key === node.name)
 *   3. normalized name       (normalizeMeshName equal)
 * A material is consumed by the first node that claims it, so two nodes never
 * share one bake. Nodes are processed in input order for determinism.
 */
export function matchMeshNodes(godotNodes: GodotSceneNode[], rebakedMaterials: RebakedMaterial[]): MeshMatchResult {
  const nodes = Array.isArray(godotNodes) ? godotNodes : [];
  const materials = Array.isArray(rebakedMaterials) ? rebakedMaterials : [];

  const consumed = new Set<number>();
  // Index materials for O(1) exact lookups; normalized is scanned linearly so a
  // material is only ever taken by the FIRST node (by input order) that wants it.
  const byKey = new Map<string, number[]>();
  const byNormalized = new Map<string, number[]>();
  materials.forEach((mat, i) => {
    const key = String(mat.key ?? '');
    (byKey.get(key) ?? byKey.set(key, []).get(key)!).push(i);
    const norm = normalizeMeshName(key);
    (byNormalized.get(norm) ?? byNormalized.set(norm, []).get(norm)!).push(i);
  });

  const takeFirstFree = (candidates: number[] | undefined): number => {
    if (!candidates) return -1;
    for (const i of candidates) if (!consumed.has(i)) return i;
    return -1;
  };

  const combined: CombinedMeshNode[] = [];
  let matchedCount = 0;

  for (const node of nodes) {
    const nodeId = String(node?.nodeId ?? '');
    const name = String(node?.name ?? '');

    let matchIndex = -1;
    let strategy: MeshMatchStrategy = 'unmatched';

    matchIndex = takeFirstFree(byKey.get(nodeId));
    if (matchIndex >= 0) {
      strategy = 'node_id';
    } else {
      matchIndex = takeFirstFree(byKey.get(name));
      if (matchIndex >= 0) {
        strategy = 'exact_name';
      } else {
        matchIndex = takeFirstFree(byNormalized.get(normalizeMeshName(name)));
        if (matchIndex >= 0) strategy = 'normalized_name';
      }
    }

    let material: RebakedMaterial | null = null;
    if (matchIndex >= 0) {
      consumed.add(matchIndex);
      material = materials[matchIndex];
      matchedCount += 1;
    }

    combined.push({
      nodeId,
      name,
      ...(node?.transform ? { transform: node.transform } : {}),
      ...(node?.interactivity ? { interactivity: node.interactivity } : {}),
      material,
      matchStrategy: strategy,
    });
  }

  const unmatchedMaterials = materials.filter((_, i) => !consumed.has(i));
  const totalNodes = nodes.length;
  return {
    nodes: combined,
    unmatchedMaterials,
    matchedCount,
    totalNodes,
    coverage: totalNodes > 0 ? matchedCount / totalNodes : 0,
  };
}

export interface CombinedAssetDescriptor {
  schema: 'solomon.mesh-recombine.v1';
  subject?: string;
  tenantId?: string;
  /** Path to the Godot-assembled + exported scene glb (scene/transforms/interactivity source). */
  assembledGlbPath: string;
  /** Path to Blender's re-baked glb (material/texture source). */
  rebakedGlbPath: string;
  /**
   * The recombined asset the caller treats as final. When Blender's re-bake glb
   * already carries the baked materials, that IS the final render; the descriptor
   * records which file to ship and the full node->material provenance beside it.
   */
  finalAssetPath: string;
  producedAt: string;
  match: MeshMatchResult;
  /** True only when every Godot node received a re-baked material. */
  fullyTextured: boolean;
}

/** Build the combined descriptor from the pure match + the two input glbs. Pure. */
export function buildCombinedAssetDescriptor(input: {
  godotNodes: GodotSceneNode[];
  rebakedMaterials: RebakedMaterial[];
  assembledGlbPath: string;
  rebakedGlbPath: string;
  finalAssetPath: string;
  subject?: string;
  tenantId?: string;
  now?: () => Date;
}): CombinedAssetDescriptor {
  const match = matchMeshNodes(input.godotNodes, input.rebakedMaterials);
  const now = (input.now ?? (() => new Date()))();
  return {
    schema: 'solomon.mesh-recombine.v1',
    ...(input.subject ? { subject: input.subject } : {}),
    ...(input.tenantId ? { tenantId: input.tenantId } : {}),
    assembledGlbPath: input.assembledGlbPath,
    rebakedGlbPath: input.rebakedGlbPath,
    finalAssetPath: input.finalAssetPath,
    producedAt: now.toISOString(),
    match,
    fullyTextured: match.totalNodes > 0 && match.matchedCount === match.totalNodes,
  };
}

/** Impure: serialize a descriptor to disk and return the path. */
export function writeRecombinedAssetDescriptor(descriptor: CombinedAssetDescriptor, path: string): string {
  writeFileSync(path, JSON.stringify(descriptor, null, 2), 'utf8');
  return path;
}
