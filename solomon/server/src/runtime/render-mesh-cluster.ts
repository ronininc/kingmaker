// RENDER-MESH SEAM — the single shared surface between the governed turn spine and the
// Blender<->Godot render cluster. It exists so the spine (route-dispatch's render route) and the
// render implementation (Blender bake / Godot import / re-bake / mesh recombine) can be built and
// evolved INDEPENDENTLY without either editing the other's files.
//
// Spine side (Track A): calls `getRenderMeshCluster()` from a `render` route planner, folds the
//   upstream artifact (e.g. CodeGen geometry / a SceneSpec) into the request, and renders the
//   result INSIDE the governed turn's evidence — never as a side lane, never bypassing the router.
// Cluster side (Track B): provides the concrete implementation in `render-mesh-local.ts`
//   (`createLocalRenderMeshCluster()`), which performs the real Blender->.glb->Godot->re-bake->
//   recombine round-trip.
//
// FAIL-CLOSED is the governance contract: a null cluster, or `available() === false`, means the
// capability is NOT installed/runnable on this host. The spine must then surface "capability not
// available — enable it" (per the nothing-silently-disabled rule) and NEVER fabricate a render.
// `stages` + honest `reason` let the governed turn render REAL evidence of what actually ran, so a
// partial or unproven render is reported truthfully, never as a fake PASS.

// STATIC import (not dynamic) so esbuild's single-file `outfile` server bundle actually INCLUDES the
// local cluster. A dynamic import() was neither inlined nor emitted as a chunk under `outfile`, so
// render-mesh-local vanished from the packaged server and the render route was unreachable (always
// fail-closed) in the packaged app. render-mesh-local imports only TYPES back from this module
// (`import type`), so this one-way value edge creates no runtime cycle.
import { createLocalRenderMeshCluster } from './render-mesh-local.js';

export interface RenderMeshRequest {
  tenantId: string;
  /** The upstream artifact id this render consumes (for content-fold lineage in the substrate). */
  consumedArtifactId?: string;
  /**
   * The scene/geometry to render: a SceneSpec-shaped object, a scene-graph, or a path to a
   * .glb/scene the cluster can ingest. The cluster decides how to interpret it and reports honestly
   * when it cannot.
   */
  scene: unknown;
  subject?: string;
  /** Desired output resolution; the cluster reports what it could ACTUALLY produce on this host. */
  targetResolution?: { width: number; height: number };
}

export type RenderMeshStageName =
  | 'blender_bake'
  | 'glb_export'
  | 'godot_import'
  | 'godot_export'
  | 'blender_rebake'
  | 'mesh_recombine';

export interface RenderMeshStage {
  stage: RenderMeshStageName;
  ok: boolean;
  /** A real artifact path this stage produced (verifiable), when it produced one. */
  artifactPath?: string;
  /** Honest detail — including why a stage was skipped or could not be proven on this host. */
  detail?: string;
}

export interface RenderMeshResult {
  ok: boolean;
  /** Path to the recombined asset when one was genuinely produced; absent otherwise. */
  recombinedGlbPath?: string;
  /** The actual resolution/quality produced (may be below target on modest hardware). */
  producedResolution?: { width: number; height: number };
  /** Per-stage proof trail so the governed turn renders real evidence, not a claim. */
  stages: RenderMeshStage[];
  /** Honest failure reason (missing Blender/Godot binary, no GPU/windowing session, etc.). */
  reason?: string;
}

export interface RenderMeshCluster {
  /** TRUE only when the host can actually run the round-trip (Blender + Godot + a render surface). */
  available(): Promise<boolean>;
  /** Run the real Blender<->Godot round-trip; return truthful stage evidence, never a fake pass. */
  run(request: RenderMeshRequest): Promise<RenderMeshResult>;
}

let registered: RenderMeshCluster | null = null;
// Auto-loading the local cluster is ON in production. Tests that exercise the "no cluster installed
// -> fail closed" path disable it so the outcome is deterministic regardless of which render
// toolchains happen to be installed on the test host (otherwise getRenderMeshCluster() lazily loads
// the real cluster and blocks on its available() probe).
let lazyLoadEnabled = true;

/** Override the cluster (tests, or an explicit host wiring). Pass null to clear. */
export function setRenderMeshCluster(cluster: RenderMeshCluster | null): void {
  registered = cluster;
}

/** Test seam: toggle the auto-load of ./render-mesh-local. Production leaves it enabled. */
export function __setRenderMeshLazyLoad(enabled: boolean): void {
  lazyLoadEnabled = enabled;
}

/**
 * Resolve the render-mesh cluster, lazily loading the local implementation. Returns null when the
 * cluster cannot be constructed — the caller MUST fail closed (surface "capability not available"),
 * never fabricate a render.
 *
 * The import specifier is a STATIC string literal on purpose: esbuild only bundles a dynamically
 * imported module when it can statically see the specifier. A variable specifier left render-mesh-local
 * OUT of the packaged server bundle entirely, so the cluster was unreachable in the packaged app (always
 * fail-closed) even though it works in dev. render-mesh-local.js now exists, so the literal also
 * type-checks. The lazyLoad guard above still lets the fail-closed path be tested deterministically.
 */
export async function getRenderMeshCluster(): Promise<RenderMeshCluster | null> {
  if (registered) return registered;
  if (!lazyLoadEnabled) return null;
  try {
    registered = createLocalRenderMeshCluster();
    return registered;
  } catch {
    /* cluster could not be constructed — fail closed */
  }
  return null;
}
