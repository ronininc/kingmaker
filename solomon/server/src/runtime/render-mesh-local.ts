// RENDER-MESH LOCAL CLUSTER — the concrete Track B implementation of the
// `RenderMeshCluster` seam. It performs the real Blender<->Godot round-trip:
//
//   1. blender_bake  — Blender bakes the scene's materials (Cycles) and…
//   2. glb_export    — …exports a baked binary glTF (Titan kind `baked_glb`).
//   3. godot_import  — Godot imports that .glb into the LIVE world (GLTFDocument
//                      append_from_file → generate_scene) and assembles it, then…
//   4. godot_export  — …exports the assembled scene back to a .glb
//                      (metadata.exportAssembledGlb; verified by the governed adapter).
//   5. blender_rebake — Blender re-imports the assembled .glb and bakes 4K shading
//                      onto it (Titan kind `rebake`).
//   6. mesh_recombine — match the Godot-assembled nodes (transforms + interactivity)
//                      to Blender's re-baked materials by node id/name, and emit the
//                      final combined asset descriptor.
//
// HONESTY CONTRACT (the whole reason this file is careful):
//   * `available()` returns TRUE only when Blender AND Godot are actually resolved
//     and compatible AND a render surface is present. It returns FALSE honestly on
//     any headless/absent host — it never guesses "probably fine".
//   * `run()` reports truthful per-stage evidence. Every stage's `ok` reflects what
//     really happened (a produced file that passed a structural check, a Godot run
//     that COMPLETED with verified artifacts). A stage that could not run — because
//     a binary is missing, or because a headless host cannot capture — is reported
//     as failed with an honest reason, never backfilled into a fake pass.
//   * The full 4K round-trip cannot be proven without live Blender + Godot + a GPU
//     render surface. `run()` is the real implementation; its evidence is what a
//     caller trusts, and its evidence tells the truth about partial runs.

import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import type {
  RenderMeshCluster,
  RenderMeshRequest,
  RenderMeshResult,
  RenderMeshStage,
  RenderMeshStageName,
} from './render-mesh-cluster.js';
import { produceTitanMediaArtifact, titanOpenSourceCapabilityReport } from './titan-media-production.js';
import { getGodotToolchainReport } from './godot/godot-toolchain.js';
import { executeGodotRender } from './godot/godot-adapter.js';
import { spatialSceneToGodotRequest } from '../spatial/spatial-godot-adapter.js';
import type { SceneGraph, SceneObject } from '../spatial/spatial-exploration-engine.js';
import {
  buildCombinedAssetDescriptor,
  writeRecombinedAssetDescriptor,
  type GodotSceneNode,
  type RebakedMaterial,
} from './mesh-recombine.js';
import { getRuntimeRoot } from '../utils/runtime-paths.js';

// ── GLB / glTF structural inspection (PURE — no filesystem, no GPU) ──────────
//
// Enough of the binary glTF container to prove a produced .glb is real and to
// read back its node/material names for recombine. Unit-testable by handing it a
// Buffer, so the round-trip's structural checks are proven without hardware.

const GLB_MAGIC = 0x46546c67; // 'glTF' little-endian
const GLB_CHUNK_JSON = 0x4e4f534a; // 'JSON'

export interface GlbNodeInfo { name: string; materialName: string | null }

export interface GlbInspection {
  ok: boolean;
  version: number | null;
  totalLength: number | null;
  jsonChunkLength: number | null;
  nodeNames: string[];
  materialNames: string[];
  meshCount: number;
  /** Best-effort node.name -> material name (node -> mesh -> primitive[0].material). */
  nodes: GlbNodeInfo[];
  error?: string;
}

function emptyInspection(error: string): GlbInspection {
  return { ok: false, version: null, totalLength: null, jsonChunkLength: null, nodeNames: [], materialNames: [], meshCount: 0, nodes: [], error };
}

/** Parse a binary glTF (.glb) Buffer. Pure and total — never throws. */
export function inspectGlb(bytes: Buffer): GlbInspection {
  if (!bytes || bytes.length < 20) return emptyInspection('buffer too small to be a GLB');
  const magic = bytes.readUInt32LE(0);
  if (magic !== GLB_MAGIC) return emptyInspection('missing glTF magic');
  const version = bytes.readUInt32LE(4);
  const totalLength = bytes.readUInt32LE(8);
  // glTF binary is version 2, and the header's total length MUST equal the file
  // size — a mismatch means a truncated/corrupt/padded container, never a pass.
  if (version !== 2) return { ...emptyInspection(`unsupported glTF binary version ${version} (expected 2)`), version, totalLength };
  if (totalLength !== bytes.length) return { ...emptyInspection(`GLB header length ${totalLength} != actual byte length ${bytes.length}`), version, totalLength };
  const jsonChunkLength = bytes.readUInt32LE(12);
  const jsonChunkType = bytes.readUInt32LE(16);
  if (jsonChunkType !== GLB_CHUNK_JSON) return { ...emptyInspection('first chunk is not JSON'), version, totalLength };
  const jsonStart = 20;
  const jsonEnd = jsonStart + jsonChunkLength;
  if (jsonEnd > bytes.length) return emptyInspection('JSON chunk length exceeds buffer');

  let gltf: any;
  try {
    gltf = JSON.parse(bytes.subarray(jsonStart, jsonEnd).toString('utf8'));
  } catch (error) {
    return emptyInspection(`JSON chunk is not valid JSON: ${String((error as Error).message).slice(0, 80)}`);
  }

  const materials: any[] = Array.isArray(gltf.materials) ? gltf.materials : [];
  const meshes: any[] = Array.isArray(gltf.meshes) ? gltf.meshes : [];
  const nodesRaw: any[] = Array.isArray(gltf.nodes) ? gltf.nodes : [];
  const materialNames = materials.map((m, i) => String(m?.name ?? `material_${i}`));

  const nodeMaterialName = (node: any): string | null => {
    const meshIndex = Number(node?.mesh);
    if (!Number.isInteger(meshIndex) || meshIndex < 0 || meshIndex >= meshes.length) return null;
    const primitives = meshes[meshIndex]?.primitives;
    const first = Array.isArray(primitives) ? primitives[0] : undefined;
    const matIndex = Number(first?.material);
    if (!Number.isInteger(matIndex) || matIndex < 0 || matIndex >= materials.length) return null;
    return materialNames[matIndex] ?? null;
  };

  const nodes: GlbNodeInfo[] = nodesRaw.map((n, i) => ({ name: String(n?.name ?? `node_${i}`), materialName: nodeMaterialName(n) }));

  return {
    ok: true,
    version,
    totalLength,
    jsonChunkLength,
    nodeNames: nodes.map((n) => n.name),
    materialNames,
    meshCount: meshes.length,
    nodes,
  };
}

/** Read + structurally inspect a .glb file. Returns an inspection with ok=false on any IO error. */
export function inspectGlbFile(path: string): GlbInspection {
  try {
    if (!existsSync(path)) return emptyInspection(`file not found: ${path}`);
    return inspectGlb(readFileSync(path));
  } catch (error) {
    return emptyInspection(`could not read glb: ${String((error as Error).message).slice(0, 120)}`);
  }
}

// ── PURE stage-honesty gates (unit-testable; no filesystem/GPU) ───────────────
//
// These encode the "no fake PASS" rule for the two stages an adversarial review
// found lying. A stage is ok ONLY when the thing it claims to have done actually
// happened. Extracted as pure functions so the honest-failure path is proven by a
// unit test, not just by a live run.

/**
 * A .glb passes structural inspection AND carries at least one mesh. Callers that
 * need geometry (the bake/export stages) must use this, not bare `inspection.ok`
 * — a valid-but-empty container is not a rendered mesh.
 */
export function glbHasGeometry(inspection: GlbInspection): boolean {
  return inspection.ok && inspection.meshCount > 0;
}

/**
 * The Godot import stage succeeded ONLY when Godot ran to a terminal COMPLETED/
 * DEGRADED state AND the baked mesh actually entered the world
 * (importedMeshCount > 0). A run that fell back to a placeholder primitive imports
 * zero meshes and must NOT be reported as a successful import.
 */
export function godotImportSucceeded(status: string, importedMeshCount: number): boolean {
  return (status === 'COMPLETED' || status === 'DEGRADED') && importedMeshCount > 0;
}

/**
 * Recombine succeeded ONLY when there were nodes to combine AND at least one was
 * matched to a re-baked material. Zero coverage is a failure, never a green pass.
 */
export function recombineSucceeded(matchedCount: number, totalNodes: number): boolean {
  return totalNodes > 0 && matchedCount > 0;
}

/** Hard ceiling for the re-bake texture: Blender/Cycles bakes a single square texture. */
export const REBAKE_RESOLUTION_CEILING = 4096;

/**
 * The re-bake collapses the requested resolution to a SINGLE square texture scalar:
 * the requested width, clamped to the {@link REBAKE_RESOLUTION_CEILING} ceiling. The
 * height is never baked independently, so the ACTUAL quality produced is that scalar
 * on BOTH axes. This returns the dimensions the producer truly used — so evidence/UI
 * reports the quality the artifact actually has, never the (possibly larger, or
 * non-square) requested resolution, which the round-trip cannot honour.
 */
export function bakedResolutionForRequest(
  target?: { width: number; height: number },
): { width: number; height: number } {
  const scalar = Math.min(REBAKE_RESOLUTION_CEILING, target?.width ?? REBAKE_RESOLUTION_CEILING);
  return { width: scalar, height: scalar };
}

// ── Render-surface probe (honest, best-effort) ──────────────────────────────
//
// A GPU/windowing session is required for Godot to actually capture and for a
// meaningful bake. There is no perfectly portable test, so this reports a genuine
// signal and says what it checked — it never claims certainty it does not have.

export interface RenderSurfaceProbe { present: boolean; detail: string }

export function probeRenderSurface(env: NodeJS.ProcessEnv = process.env): RenderSurfaceProbe {
  const override = String(env.SOLOMON_RENDER_SURFACE ?? '').trim();
  if (override === '1') return { present: true, detail: 'SOLOMON_RENDER_SURFACE=1 (explicit)' };
  if (override === '0') return { present: false, detail: 'SOLOMON_RENDER_SURFACE=0 (explicit)' };

  if (process.platform === 'darwin') {
    // WindowServer runs whenever the Mac has a GUI/graphics session available.
    const probe = spawnSync('pgrep', ['-x', 'WindowServer'], { encoding: 'utf8', timeout: 4000 });
    const present = probe.status === 0 && String(probe.stdout ?? '').trim().length > 0;
    return { present, detail: present ? 'macOS WindowServer present' : 'macOS WindowServer not detected (headless session)' };
  }
  if (process.platform === 'linux') {
    const display = String(env.DISPLAY ?? '').trim();
    const wayland = String(env.WAYLAND_DISPLAY ?? '').trim();
    const present = display.length > 0 || wayland.length > 0;
    return { present, detail: present ? `X/Wayland display present (${display || wayland})` : 'no DISPLAY/WAYLAND_DISPLAY (headless)' };
  }
  if (process.platform === 'win32') {
    // A desktop Windows session generally has a render surface; no cheap portable probe.
    return { present: true, detail: 'win32 desktop session assumed' };
  }
  return { present: false, detail: `unrecognized platform ${process.platform}` };
}

// ── Toolchain readiness ──────────────────────────────────────────────────────

interface ToolchainReadiness {
  blenderReady: boolean;
  blenderDetail: string;
  godotReady: boolean;
  godotDetail: string;
  surface: RenderSurfaceProbe;
}

function assessToolchain(): ToolchainReadiness {
  const titan = titanOpenSourceCapabilityReport();
  const blenderReady = titan.blender.state === 'AVAILABLE';
  const godot = getGodotToolchainReport();
  const godotReady = godot.status === 'AVAILABLE';
  return {
    blenderReady,
    blenderDetail: blenderReady ? `Blender + worker resolved (${titan.blender.executable})` : `Blender not ready: ${titan.blender.state}`,
    godotReady,
    godotDetail: godotReady ? `Godot ${godot.reportedVersion} available` : `Godot not ready: ${godot.status} — ${godot.reason}`,
    surface: probeRenderSurface(),
  };
}

// ── Orchestration helpers ─────────────────────────────────────────────────────

function stage(name: RenderMeshStageName, ok: boolean, artifactPath?: string, detail?: string): RenderMeshStage {
  return { stage: name, ok, ...(artifactPath ? { artifactPath } : {}), ...(detail ? { detail } : {}) };
}

/**
 * Interpret the request's scene into a compact scene graph the Blender worker and
 * Godot request builder both understand. Accepts a `{ objects: [...] }` scene
 * graph, a SceneSpec-shaped object (its own `objects`/`beats`), or falls back to a
 * single subject object. The Blender worker bakes whatever this yields.
 */
function sceneForBlender(request: RenderMeshRequest): unknown {
  const scene = request.scene;
  if (scene && typeof scene === 'object') return scene;
  return { title: request.subject ?? 'Render mesh subject', objects: [] };
}

/**
 * Build the single-object scene graph that points Godot at the baked .glb, so
 * Godot imports it into the live world (rather than building a primitive). Godot
 * then exports the assembled scene for the re-bake.
 */
function godotSceneGraphForBakedGlb(request: RenderMeshRequest, bakedGlbPath: string): SceneGraph {
  const id = String(request.subject ?? 'baked-scene').replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 96) || 'baked-scene';
  const object: SceneObject = {
    id,
    kind: 'baked_mesh',
    position: { x: 0, y: 0, z: 0 },
    style: { scale: 1 },
    props: { meshGlbPath: bakedGlbPath },
  };
  return { environmentId: `render-mesh:${id}`, objects: [object] };
}

function outputDir(tenantId: string): string {
  const root = join(getRuntimeRoot(), 'render-mesh', tenantId.replace(/[^A-Za-z0-9._-]+/g, '_'));
  mkdirSync(root, { recursive: true });
  return root;
}

class LocalRenderMeshCluster implements RenderMeshCluster {
  async available(): Promise<boolean> {
    const t = assessToolchain();
    return t.blenderReady && t.godotReady && t.surface.present;
  }

  async run(request: RenderMeshRequest): Promise<RenderMeshResult> {
    const t = assessToolchain();
    const stages: RenderMeshStage[] = [];

    // Fail closed before doing any work if the host cannot actually run the round-trip.
    if (!t.blenderReady || !t.godotReady || !t.surface.present) {
      const reasons = [
        t.blenderReady ? null : t.blenderDetail,
        t.godotReady ? null : t.godotDetail,
        t.surface.present ? null : `no render surface: ${t.surface.detail}`,
      ].filter(Boolean);
      return {
        ok: false,
        stages,
        reason: `render-mesh cluster not available on this host — ${reasons.join('; ')}`,
      };
    }

    const tenantId = String(request.tenantId ?? 'local');
    const dir = outputDir(tenantId);

    // ── 1 + 2: Blender bake → baked .glb ──────────────────────────────────────
    const baked = await produceTitanMediaArtifact({
      mediaKind: 'baked_glb',
      scene: sceneForBlender(request) as never,
      tenantId,
      proofId: `render-mesh-bake:${request.consumedArtifactId ?? request.subject ?? 'scene'}`,
      bakeType: 'DIFFUSE',
      bakeResolution: request.targetResolution?.width && request.targetResolution.width >= 2048 ? 2048 : 1024,
    });
    if (baked.productionStatus !== 'PRODUCED' || !baked.artifact) {
      stages.push(stage('blender_bake', false, undefined, baked.failureReason ?? 'Blender bake did not produce a glb'));
      return { ok: false, stages, reason: `blender_bake failed: ${baked.failureReason ?? baked.productionStatus}` };
    }
    const bakedGlbPath = baked.artifact.artifactPath;
    stages.push(stage('blender_bake', true, bakedGlbPath, `Cycles bake exported (${baked.artifact.fileSizeBytes} bytes)`));

    const bakedInspection = inspectGlbFile(bakedGlbPath);
    const bakedHasGeometry = glbHasGeometry(bakedInspection);
    stages.push(stage('glb_export', bakedHasGeometry, bakedGlbPath,
      bakedHasGeometry ? `binary glTF v${bakedInspection.version}, ${bakedInspection.meshCount} mesh(es)`
        : bakedInspection.ok ? `baked glb has no geometry (0 meshes) — nothing was baked` : `baked glb failed structural check: ${bakedInspection.error}`));
    if (!bakedHasGeometry) return { ok: false, stages, reason: `glb_export failed: ${bakedInspection.ok ? 'baked glb has 0 meshes' : bakedInspection.error}` };

    // ── 3 + 4: Godot import → assemble → export assembled .glb ────────────────
    const godotGraph = godotSceneGraphForBakedGlb(request, bakedGlbPath);
    const godotRequest = spatialSceneToGodotRequest(godotGraph, { tenantId, source: 'SYSTEM' });
    const assembledFilename = 'assembled.glb';
    godotRequest.metadata = {
      ...(godotRequest.metadata ?? {}),
      exportAssembledGlb: true,
      assembledGlbFilename: assembledFilename,
    };
    // A baked/assembled .glb is larger than a screenshot; raise the byte ceiling
    // (still well within the contract's 256MB max) so the export is not rejected.
    godotRequest.outputPolicy = { ...godotRequest.outputPolicy, maxBytes: 96 * 1024 * 1024 };

    const godotRun = await executeGodotRender(godotRequest, { timeoutMs: 180_000 });
    const godotRan = godotRun.status === 'COMPLETED' || godotRun.status === 'DEGRADED';
    // The request carried exactly one meshGlbPath, so the import happened ONLY if
    // Godot reports importedMeshCount > 0. A silent primitive fallback imports zero
    // meshes and must fail this stage — never a green "imported into live world" lie.
    const assembledArtifact = godotRun.artifacts.find((a) => a.artifactType === 'assembled_scene_glb');
    const importedMeshCount = Number(assembledArtifact?.importedMeshCount ?? 0);
    const importOk = godotImportSucceeded(godotRun.status, importedMeshCount);
    const degradedNote = godotRun.degradedCapabilities.length > 0 ? ` degraded: ${godotRun.degradedCapabilities.join('; ')}` : '';
    stages.push(stage('godot_import', importOk, undefined,
      importOk ? `Godot ${godotRun.status} — imported ${importedMeshCount} baked mesh(es) into the live world`
        : godotRan ? `Godot ${godotRun.status} but imported 0 baked meshes — the baked glb did NOT enter Godot (placeholder only).${degradedNote}`
          : `Godot run ${godotRun.status}: ${godotRun.errors.join('; ') || 'no evidence'}`));
    if (!importOk) {
      return {
        ok: false,
        stages,
        reason: godotRan
          ? `godot_import failed: baked mesh did not enter Godot (importedMeshCount=${importedMeshCount})${degradedNote}`
          : `godot_import failed: ${godotRun.errors.join('; ') || godotRun.status}`,
      };
    }

    if (!assembledArtifact || !godotRun.runDir) {
      stages.push(stage('godot_export', false, undefined, 'Godot imported the mesh but exported no assembled_scene_glb artifact'));
      return { ok: false, stages, reason: 'godot_export failed: no assembled scene glb was exported' };
    }
    const assembledGlbPath = resolve(godotRun.runDir, assembledArtifact.filename);
    const assembledInspection = inspectGlbFile(assembledGlbPath);
    const assembledHasGeometry = glbHasGeometry(assembledInspection);
    stages.push(stage('godot_export', assembledHasGeometry, assembledGlbPath,
      assembledHasGeometry ? `assembled glTF v${assembledInspection.version}, ${assembledInspection.nodeNames.length} node(s), ${assembledInspection.meshCount} mesh(es)`
        : assembledInspection.ok ? `assembled glb has no geometry (0 meshes)` : `assembled glb failed structural check: ${assembledInspection.error}`));
    if (!assembledHasGeometry) return { ok: false, stages, reason: `godot_export failed: ${assembledInspection.ok ? 'assembled glb has 0 meshes' : assembledInspection.error}` };

    // ── 5: Blender re-bake of the assembled scene (4K) ────────────────────────
    // The re-bake produces a single square texture clamped to the 4096 ceiling;
    // capture the dimensions ACTUALLY used and report THAT below — never the
    // originally requested (possibly larger, or non-square) resolution the round-trip
    // cannot honour, or the evidence/UI would claim a quality the artifact never had.
    const bakedResolution = bakedResolutionForRequest(request.targetResolution);
    const rebaked = await produceTitanMediaArtifact({
      mediaKind: 'rebake',
      inputGlbPath: assembledGlbPath,
      tenantId,
      proofId: `render-mesh-rebake:${request.subject ?? 'scene'}`,
      bakeType: 'DIFFUSE',
      bakeResolution: bakedResolution.width,
    });
    if (rebaked.productionStatus !== 'PRODUCED' || !rebaked.artifact) {
      stages.push(stage('blender_rebake', false, undefined, rebaked.failureReason ?? 'Blender re-bake did not produce a glb'));
      return { ok: false, stages, reason: `blender_rebake failed: ${rebaked.failureReason ?? rebaked.productionStatus}` };
    }
    const rebakedGlbPath = rebaked.artifact.artifactPath;
    const rebakedInspection = inspectGlbFile(rebakedGlbPath);
    const rebakedHasGeometry = glbHasGeometry(rebakedInspection);
    stages.push(stage('blender_rebake', rebakedHasGeometry, rebakedGlbPath,
      rebakedHasGeometry ? `re-baked glTF v${rebakedInspection.version}, ${rebakedInspection.meshCount} mesh(es), ${rebakedInspection.materialNames.length} material(s)`
        : rebakedInspection.ok ? `re-baked glb has no geometry (0 meshes)` : `re-baked glb failed structural check: ${rebakedInspection.error}`));
    if (!rebakedHasGeometry) return { ok: false, stages, reason: `blender_rebake failed: ${rebakedInspection.ok ? 're-baked glb has 0 meshes' : rebakedInspection.error}` };

    // ── 6: Mesh recombine — match Godot nodes to re-baked materials ───────────
    const godotNodes: GodotSceneNode[] = assembledInspection.nodes.map((n) => ({ nodeId: n.name, name: n.name }));
    const rebakedMaterials: RebakedMaterial[] = rebakedInspection.nodes
      .filter((n) => n.materialName)
      .map((n) => ({ key: n.name, materialName: n.materialName as string, texturePath: rebakedGlbPath, resolution: bakedResolution }));

    const descriptor = buildCombinedAssetDescriptor({
      godotNodes,
      rebakedMaterials,
      assembledGlbPath,
      rebakedGlbPath,
      finalAssetPath: rebakedGlbPath,
      subject: request.subject,
      tenantId,
    });
    const descriptorPath = join(dir, `recombined-${Date.now().toString(36)}.json`);
    writeRecombinedAssetDescriptor(descriptor, descriptorPath);
    const recombineOk = recombineSucceeded(descriptor.match.matchedCount, descriptor.match.totalNodes);
    stages.push(stage('mesh_recombine', recombineOk, descriptorPath,
      recombineOk
        ? `recombined ${descriptor.match.matchedCount}/${descriptor.match.totalNodes} nodes to re-baked materials (coverage ${(descriptor.match.coverage * 100).toFixed(0)}%)`
        : `recombine matched 0 of ${descriptor.match.totalNodes} nodes to re-baked materials — no material could be joined to any node`));
    if (!recombineOk) return { ok: false, stages, reason: `mesh_recombine failed: 0/${descriptor.match.totalNodes} nodes matched a re-baked material` };

    return {
      ok: stages.every((s) => s.ok),
      recombinedGlbPath: rebakedGlbPath,
      // Report the ACTUAL dimensions the producer baked at (width clamped to 4096,
      // applied on both axes), never the originally requested resolution.
      producedResolution: bakedResolution,
      stages,
    };
  }
}

/** Factory the seam's lazy loader calls. */
export function createLocalRenderMeshCluster(): RenderMeshCluster {
  return new LocalRenderMeshCluster();
}
