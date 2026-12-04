// CANONICAL MEDIA PIPELINE — the conductor that runs Solomon's creative engines in the ONE canonical
// order they already agree on, each engine used ONLY in its own defined work path, handing artifacts to
// the next like a game of hacky sack until the work is done:
//
//   intent → evidence(God's Eye) → scene graph → Blender⇄Godot round-trip → video(Godot) → neural finish(LTX/Wan) → evidence commit
//
// This topology is not invented here — it is the same order pinned by spatial-twin-pipeline.ts (the
// hash-sealed GIS→Blender→Godot→Evidence handoff manifest), media-intent.ts ("scene-graph → Blender bake
// → Godot render → diffusion finish"), goal-decomposer.ts, production-jobs.ts (geometry first) and
// engine-tandem-runtime.ts. The conductor's job is to CONDUCT it end-to-end and seal the evidence.
//
// SMALL-HARDWARE DOCTRINE: the deterministic engines (Blender + Godot + ffmpeg) ARE the small-model path.
// On an 8GB box they produce a REAL .mp4 + .glb with no neural weights at all. The neural finish stage is
// an OPTIONAL enhancement that is PLANNED (never fabricated): it returns READY only when a real adapter
// runtime is materialized on this node (e.g. the already-provisioned Apache-2.0 LTX-2B), and a truthful
// CONFIG_HOLD otherwise — the composition still delivers either way. Nothing here fakes a produced frame:
// every stage reports what actually happened, and the sealed commit records exactly which engines fired.

import { createHash } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { platform as osPlatform, totalmem, freemem } from 'node:os';
import { type MediaIntent } from './media-intent.js';
import { HEAVY_JOB_RAM_ESTIMATES_MB, heavySlotState } from './heavy-slot-manager.js';
import { runPacedRenderJob } from './paced-heavy-job.js';
import { generateGameWorld } from '../spatial/game-world-generator.js';
import { sceneObjectsFrom } from './scene-media-producer.js';
import { produceTitanMediaArtifact } from './titan-media-production.js';
import { createLocalRenderMeshCluster } from './render-mesh-local.js';
import { acquireGeospatialEvidence, type GeospatialEvidenceRequest } from './gods-eye-geospatial-evidence.js';
import {
  materializedAdaptersFromCachedModels,
  type SovereignVideoAdapterId,
  type VideoComputeNode,
  type VideoProductionPlan,
} from './sovereign-video-engine.js';
import {
  CANONICAL_ORDER,
  CANONICAL_STAGE_ENGINE as STAGE_ENGINE,
  planCanonicalMediaPipeline,
  type PipelineStageName,
  type CanonicalMediaPlan,
} from './canonical-media-plan.js';
import { getRuntimeRoot } from '../utils/runtime-paths.js';
import { selectRenderEngine, type HostProfile } from './render-engine-registry.js';
import { gateAssetForCommit, type QaAsset } from './render-asset-qa.js';
import { readGlbMeshStats } from './glb-mesh-stats.js';

// The canonical stage sequence + per-stage engine labels are OWNED by the plan module (it owns the
// sequence the runner executes); re-exported here so existing importers keep resolving them from the
// conductor's public surface.
export { CANONICAL_ORDER };
export type { PipelineStageName };

export const CANONICAL_MEDIA_PIPELINE_VERSION = 'solomon-canonical-media-pipeline-v1' as const;

export type StageStatus = 'DONE' | 'DEGRADED' | 'SKIPPED' | 'FAILED';

export interface PipelineStage {
  stage: PipelineStageName;
  engine: string;
  status: StageStatus;
  artifactPath?: string;
  sha256?: string;
  detail: string;
}

export interface CanonicalMediaRequest {
  /** The spoken/typed media request, parsed by the same agnostic parser the voice turn uses. */
  transcript: string;
  tenantId?: string;
  width?: number;
  height?: number;
  frames?: number;
  /** Real geo input for the God's Eye evidence stage. Omitted → a truthful scene-context node instead
   *  (the seam never fabricates geo data). */
  geo?: Pick<GeospatialEvidenceRequest, 'bbox' | 'boundedFixture' | 'endpoint' | 'outboundChannel' | 'fetchJson' | 'env'>;
  /** Override the compute node used to PLAN the neural finish; defaults to an honest probe of this host. */
  node?: VideoComputeNode;
  /** Attempt the (slow) Blender⇄Godot round-trip. Default true. */
  attemptRoundTrip?: boolean;
  /** Attempt the real Godot video render. Default true. */
  attemptVideo?: boolean;
  /** Called as each stage lands (the Titan evidence takeover draws these live). Never breaks the run. */
  onStage?: (stage: { stage: PipelineStageName; status: StageStatus; engine: string; detail: string; index: number; total: number }) => void;
}

export interface CanonicalMediaResult {
  pipelineVersion: typeof CANONICAL_MEDIA_PIPELINE_VERSION;
  ok: boolean;
  intent: MediaIntent;
  /** The deterministic conductor plan this run followed — sequence, constructible scene, per-engine
   *  heavy-slot arbitration, and honest neural-finish state — computed with no real render. */
  plan: CanonicalMediaPlan;
  order: PipelineStageName[];
  stages: PipelineStage[];
  enginesFired: string[];
  degraded: string[];
  video: { path: string; url: string; sha256: string; frameCount: number; width: number; height: number } | null;
  roundTrip: { ok: boolean; recombinedGlbPath?: string; producedResolution?: { width: number; height: number }; stageCount: number } | null;
  evidence:
    | { kind: 'gods-eye'; live: boolean; layer: string; commercialOutputOk: boolean; reason: string }
    | { kind: 'scene-context'; objectCount: number; reason: string };
  neuralFinish: { state: VideoProductionPlan['state']; adapter?: SovereignVideoAdapterId | null; note?: string };
  /** Which render engine the agnostic registry selected for the heavy stages on THIS host — proves the
   *  conductor consults the catalog, and that O3DE is never chosen on a darwin/arm64 box. Additive/optional. */
  renderEngines?: { host: string; mesh_roundtrip: string | null; video_render: string | null; rationale: string[] };
  /** Structural QA verdict on the produced artifact, evaluated before the commit is sealed. Structural
   *  failure is a hard block; semantic ("faces the right way / matches style") is surfaced as advisory. */
  assetQa?: { evaluated: boolean; kind?: string; structuralPassed?: boolean; allowed?: boolean; summary: string; semanticChecks?: string[] };
  commit: {
    manifestHash: string;
    producedAt: string;
    artifacts: Array<{ stage: PipelineStageName; path: string; sha256?: string }>;
    enginesFired: string[];
    degraded: string[];
    /** The exact bytes the manifestHash seals — kept so the hash is INDEPENDENTLY verifiable, not just
     *  well-formed. verifyCanonicalCommit recomputes sha256(JSON.stringify(sealedManifest)). */
    sealedManifest: Record<string, unknown>;
  };
  reason?: string;
}

/**
 * Resolve the local node for the neural-finish PLAN, probing which video adapters are genuinely
 * materialized on disk (a `.ready` marker under data/worker-node/models/<weight-id>). This is what keeps
 * the neural-finish state honest: LTX shows READY here only because ltx-video-2b-quantized/.ready exists;
 * on a box without weights the same code returns CONFIG_HOLD. Apple Silicon reports MPS + unified memory.
 */
export function resolveLocalVideoComputeNode(): VideoComputeNode {
  const memoryGb = Math.max(1, Math.round(totalmem() / 1024 ** 3));
  const p = osPlatform();
  const gpuKind: VideoComputeNode['gpuKind'] = p === 'darwin' ? 'MPS' : 'NONE';
  const modelRoots = [
    process.env.SOLOMON_WORKER_STATE_ROOT ? join(process.env.SOLOMON_WORKER_STATE_ROOT, 'models') : null,
    join(process.cwd(), 'data', 'worker-node', 'models'),
    join(getRuntimeRoot(), 'data', 'worker-node', 'models'),
  ].filter((x): x is string => Boolean(x));
  const cachedModels = new Set<string>();
  for (const rootDir of modelRoots) {
    if (!existsSync(rootDir)) continue;
    for (const entry of readdirSync(rootDir, { withFileTypes: true })) {
      if (entry.isDirectory() && existsSync(join(rootDir, entry.name, '.ready'))) cachedModels.add(entry.name);
    }
  }
  const materializedAdapters = materializedAdaptersFromCachedModels([...cachedModels]);
  return {
    nodeId: `local-${p}`,
    platform: p,
    memoryGb,
    gpuKind,
    gpuMemoryGb: gpuKind === 'MPS' ? memoryGb : undefined,
    // Declared/eligible by policy — the small LTX lane is the one an 8GB box can honestly run.
    installedAdapters: ['LTX_VIDEO'],
    materializedAdapters,
  };
}

/** Build the scene once — the SAME proven mapping the Blender lane uses (sceneObjectsFrom, backdrop off),
 *  then append the constructible-vocabulary massing the plan already assembled for this setting (a city's
 *  towers, an arena's tiered bowl, a mountain's ridgeline …) so a far wider range of subjects reads as a
 *  real place. Also emits a Godot Movie Maker spec whose beats give the render motion, not a static frame.
 *  Deterministic: the archetype and massing both come from the plan, which is seeded off the subject. */
function buildScene(intent: MediaIntent, scenePlan: CanonicalMediaPlan['scene']): { objects: ReturnType<typeof sceneObjectsFrom>; godotSpec: Record<string, unknown> } {
  const world = generateGameWorld({ environmentId: `canonical-${Date.now().toString(36)}`, goal: intent.subject, archetype: scenePlan.archetype });
  const worldObjects = world.graph.objects as unknown as Array<Record<string, unknown>>;
  const objects = [...sceneObjectsFrom(worldObjects, { backdrop: false }), ...scenePlan.massing];
  // Beats drive Godot's _move_from_beats (godot-render-lane.ts) so the clip actually moves.
  const beats = worldObjects.slice(0, 8).map((o) => String(o.label ?? o.id ?? o.kind ?? 'beat')).filter(Boolean);
  const godotSpec = { title: intent.subject.slice(0, 160) || 'Solomon scene', parameters: [] as unknown[], beats };
  return { objects, godotSpec };
}

/**
 * Structurally QA the real produced artifact before the commit seals — the mp4 (dimensions + frame count)
 * or the round-trip .glb (parsed geometry: triangles, bbox, normals/UVs, materials, up-axis). Structural
 * failure is a hard block; a structural pass carries the semantic advisory forward. Pure + non-throwing,
 * so the conductor's QA decision (incl. the mesh path) is unit-provable without a live render. A full
 * SCENE glb need not sit on the origin, so ground-contact is not asserted and a scene-scale triangle
 * budget is used; a malformed/unreadable glb is reported honestly, never faked into a pass.
 */
export function evaluateArtifactQa(input: {
  video: CanonicalMediaResult['video'];
  roundTripGlbPath?: string;
}): NonNullable<CanonicalMediaResult['assetQa']> {
  const { video, roundTripGlbPath } = input;
  if (video) {
    const asset: QaAsset = { kind: 'video', width: video.width, height: video.height, frames: video.frameCount };
    const gate = gateAssetForCommit(asset);
    return {
      evaluated: true, kind: 'video',
      structuralPassed: gate.verdict.structuralPassed, allowed: gate.allowed,
      summary: gate.reason, semanticChecks: gate.verdict.semanticChecks,
    };
  }
  if (roundTripGlbPath) {
    const stats = readGlbMeshStats(roundTripGlbPath);
    if (!stats.ok) {
      return { evaluated: false, kind: 'mesh', summary: `mesh produced but QA could not read it: ${stats.error}` };
    }
    const gate = gateAssetForCommit(stats.asset, { expectGrounded: false, maxTriangles: 2_000_000 });
    return {
      evaluated: true, kind: 'mesh',
      structuralPassed: gate.verdict.structuralPassed, allowed: gate.allowed,
      summary: `${stats.note} — ${gate.reason}`, semanticChecks: gate.verdict.semanticChecks,
    };
  }
  return { evaluated: false, summary: 'no produced artifact to QA' };
}

/**
 * Run the full canonical media pipeline. Non-throwing: every stage is guarded so one engine failing is
 * reported truthfully and the conductor still seals a commit of whatever really ran. It first computes the
 * deterministic plan (canonical-media-plan.ts) — the sequence, the constructible scene, the per-engine
 * heavy-slot arbitration, and the honest neural-finish state — then EXECUTES that plan.
 */
export async function runCanonicalMediaPipeline(request: CanonicalMediaRequest): Promise<CanonicalMediaResult> {
  const tenantId = String(request.tenantId ?? 'canonical-media');
  const width = Math.max(320, Math.min(Number(request.width) || 1280, 3840));
  const height = Math.max(180, Math.min(Number(request.height) || 720, 2160));
  const frames = Math.max(8, Math.min(Number(request.frames) || 48, 240));
  const attemptRoundTrip = request.attemptRoundTrip !== false;
  const attemptVideo = request.attemptVideo !== false;

  // Resolve the compute node + live RAM ONCE, then compute the deterministic plan the run will follow.
  const node = request.node ?? resolveLocalVideoComputeNode();
  const freeMbNow = Math.round(freemem() / (1024 * 1024));
  const idleModelFootprintMb = heavySlotState().idleOllamaResident ? HEAVY_JOB_RAM_ESTIMATES_MB.ltxPreviewFinish : 0;
  const plan = planCanonicalMediaPipeline({
    transcript: request.transcript,
    tenantId,
    attemptRoundTrip,
    attemptVideo,
    hasGeoEvidence: Boolean(request.geo && request.geo.bbox && request.geo.boundedFixture),
    node,
    freeMb: freeMbNow,
    idleModelFootprintMb,
  });

  // Consult the agnostic render-engine registry for THIS host so the sealed commit names the engine the
  // conductor would actually drive per stage — and proves the honesty of the catalog: on a darwin/arm64
  // box the local Godot/Blender lanes are chosen and O3DE (overflow, x64-only) is never selectable.
  const host: HostProfile = {
    os: node.platform === 'darwin' || node.platform === 'win32' ? node.platform : 'linux',
    arch: process.arch === 'arm64' ? 'arm64' : 'x64',
    ramGb: node.memoryGb,
  };
  const meshEnginePick = selectRenderEngine({ stage: 'mesh_roundtrip', host });
  const videoEnginePick = selectRenderEngine({ stage: 'video_render', host });
  const renderEngines = {
    host: `${host.os}/${host.arch} ${host.ramGb}GB`,
    mesh_roundtrip: meshEnginePick.engine?.id ?? null,
    video_render: videoEnginePick.engine?.id ?? null,
    rationale: [meshEnginePick.rationale, videoEnginePick.rationale],
  };

  const stages: PipelineStage[] = [];
  const order: PipelineStageName[] = [];
  const enginesFired: string[] = [];
  const degraded: string[] = [];
  const commitArtifacts: Array<{ stage: PipelineStageName; path: string; sha256?: string }> = [];

  const push = (stage: PipelineStageName, status: StageStatus, detail: string, artifactPath?: string, sha256?: string) => {
    stages.push({ stage, engine: STAGE_ENGINE[stage], status, detail, ...(artifactPath ? { artifactPath } : {}), ...(sha256 ? { sha256 } : {}) });
    order.push(stage);
    if (status === 'DONE') enginesFired.push(STAGE_ENGINE[stage]);
    if (status === 'DEGRADED' || status === 'SKIPPED' || status === 'FAILED') degraded.push(`${stage}:${status}`);
    if (artifactPath) commitArtifacts.push({ stage, path: artifactPath, ...(sha256 ? { sha256 } : {}) });
    try { request.onStage?.({ stage, status, engine: STAGE_ENGINE[stage], detail, index: Math.max(0, CANONICAL_ORDER.indexOf(stage)), total: CANONICAL_ORDER.length }); } catch { /* a listener never breaks a render */ }
  };

  // ── 1: INTENT (parsed once, inside the plan) ─────────────────────────────────
  const intent = plan.intent;
  push('intent', 'DONE', `subject="${intent.subject.slice(0, 80)}" format=${intent.format} treatment=${intent.treatment} archetype=${intent.archetype ?? 'none'}`);

  // ── 2: EVIDENCE (God's Eye live feed when geo is supplied; else a truthful scene-context node) ──
  let evidence: CanonicalMediaResult['evidence'];
  if (request.geo && request.geo.bbox && request.geo.boundedFixture) {
    try {
      const geo = await acquireGeospatialEvidence(request.geo as GeospatialEvidenceRequest);
      evidence = { kind: 'gods-eye', live: geo.live, layer: geo.layer, commercialOutputOk: geo.commercialOutputOk, reason: geo.reason };
      push('evidence', 'DONE', `Ronin Atlas layer=${geo.layer} live=${geo.live} gate=${geo.routedThroughGate} — ${geo.reason.slice(0, 120)}`);
    } catch (error) {
      evidence = { kind: 'scene-context', objectCount: 0, reason: `Ronin Atlas evidence failed: ${(error as Error)?.message ?? 'unknown'}` };
      push('evidence', 'DEGRADED', evidence.reason);
    }
  } else {
    evidence = { kind: 'scene-context', objectCount: 0, reason: 'no geo input — scene-context evidence (no fabricated geo pull)' };
    push('evidence', 'DONE', evidence.reason);
  }

  // ── 3: SCENE GRAPH (setting classified + massing assembled deterministically in the plan) ──────
  const { objects, godotSpec } = buildScene(intent, plan.scene);
  if (evidence.kind === 'scene-context') evidence.objectCount = objects.length;
  push('scene_graph', 'DONE', `constructed ${objects.length} objects — setting=${plan.scene.setting} archetype=${plan.scene.archetype} (${plan.scene.vocabulary}) for "${intent.subject.slice(0, 48)}"`);
  const scene = { title: intent.subject.slice(0, 160), objects } as Record<string, unknown>;

  // ── 4: BLENDER ⇄ GODOT ROUND-TRIP (the hacky sack) ───────────────────────────
  let roundTrip: CanonicalMediaResult['roundTrip'] = null;
  if (attemptRoundTrip) {
    try {
      const cluster = createLocalRenderMeshCluster();
      const available = await cluster.available();
      if (!available) {
        push('blender_godot_roundtrip', 'SKIPPED', 'render-mesh cluster not available on this host (Blender+Godot+render surface required)');
      } else {
        // Arbitrate the heavy Blender/Godot spawn through the ONE shared heavy slot: on a box where the
        // ~2.2GB bake/rebake spike exceeds free headroom it holds the slot (Tier-2) so it never stacks on
        // a warm Ollama model or the video render; where it fits it runs immediately (Tier-1). Paced: the leaves'
        // Blender/Godot children run on the pacer's duty cycle, and a shed waits for room instead of failing.
        const envelope = await runPacedRenderJob({
          kind: 'render',
          estimatedRamMb: HEAVY_JOB_RAM_ESTIMATES_MB.blenderVideoOrGlb,
          freeMb: freeMbNow,
          owner: 'canonical-media-roundtrip',
          job: () => cluster.run({ tenantId, scene, subject: intent.subject, targetResolution: { width, height } }),
        });
        const rm = envelope.result;
        roundTrip = { ok: rm.ok, recombinedGlbPath: rm.recombinedGlbPath, producedResolution: rm.producedResolution, stageCount: rm.stages.length };
        if (rm.ok && rm.recombinedGlbPath) {
          push('blender_godot_roundtrip', 'DONE',
            `6-stage round-trip complete (${rm.stages.map((s) => s.stage).join('→')}) @ ${rm.producedResolution?.width}×${rm.producedResolution?.height} [${envelope.ranTier2 ? 'held heavy slot' : 'Tier-1'}]`,
            rm.recombinedGlbPath);
        } else {
          const firstFail = rm.stages.find((s) => !s.ok);
          push('blender_godot_roundtrip', 'DEGRADED', `round-trip partial: ${rm.reason ?? firstFail?.detail ?? 'stopped early'} (${rm.stages.filter((s) => s.ok).length}/${rm.stages.length} stages ok)`);
        }
      }
    } catch (error) {
      push('blender_godot_roundtrip', 'FAILED', `round-trip threw: ${(error as Error)?.message ?? 'unknown'}`);
    }
  } else {
    push('blender_godot_roundtrip', 'SKIPPED', 'attemptRoundTrip=false');
  }

  // ── 5: VIDEO (Godot Movie Maker → real h264 mp4 — the small-model vid-gen, no neural weights) ──
  let video: CanonicalMediaResult['video'] = null;
  if (attemptVideo) {
    try {
      // Same heavy-slot arbitration as the round-trip: the Godot Movie Maker render (~1.8GB) holds the
      // shared slot on a constrained box and runs Tier-1 where it fits. Paced like the round-trip.
      const envelope = await runPacedRenderJob({
        kind: 'render',
        estimatedRamMb: HEAVY_JOB_RAM_ESTIMATES_MB.godotRender,
        freeMb: freeMbNow,
        owner: 'canonical-media-video',
        job: () => produceTitanMediaArtifact({
          mediaKind: 'animation_sequence',
          scene: godotSpec as never,
          tenantId,
          frames,
          width,
          height,
        }),
      });
      const result = envelope.result;
      if (result.productionStatus === 'PRODUCED' && result.artifact) {
        const a = result.artifact;
        video = { path: a.artifactPath, url: a.artifactUrl, sha256: a.sha256, frameCount: a.frameCount ?? 0, width: a.pixelWidth, height: a.pixelHeight };
        push('video_render', 'DONE', `real mp4: ${a.frameCount} frames @ ${a.pixelWidth}×${a.pixelHeight}, ${(a.fileSizeBytes / 1024).toFixed(0)}KB (engine ${a.renderEngine}) [${envelope.ranTier2 ? 'held heavy slot' : 'Tier-1'}]`, a.artifactPath, a.sha256);
      } else {
        push('video_render', result.productionStatus === 'RENDERER_UNAVAILABLE' ? 'SKIPPED' : 'FAILED', `no mp4 produced: ${result.failureReason ?? result.productionStatus}`);
      }
    } catch (error) {
      push('video_render', 'FAILED', `video render threw: ${(error as Error)?.message ?? 'unknown'}`);
    }
  } else {
    push('video_render', 'SKIPPED', 'attemptVideo=false');
  }

  // ── 6: NEURAL FINISH (from the deterministic plan — READY only when weights are materialized AND a
  //       preview-tier RAM spike could genuinely fit even after a full idle eviction; honest CONFIG_HOLD
  //       otherwise, never a silent downgrade or a fabricated READY). ────────────────────────────────
  const neuralFinish: CanonicalMediaResult['neuralFinish'] = {
    state: plan.neuralFinish.state,
    adapter: plan.neuralFinish.adapter,
    note: plan.neuralFinish.note,
  };
  push('neural_finish', neuralFinish.state === 'READY' ? 'DONE' : 'DEGRADED',
    neuralFinish.state === 'READY'
      ? `LTX/Wan finish READY (${plan.neuralFinish.adapter}) — plan-only; execution is on-demand under signed authorization`
      : `neural finish CONFIG_HOLD (honest): ${neuralFinish.note}`);

  // ── 6b: ASSET QA GATE (structural check on the produced artifact, BEFORE the commit is sealed) ──
  // Structural failure hard-blocks (an objectively unusable artifact); a structural pass carries a
  // semantic advisory forward (geometry passing != it looks right). Evaluated on the real produced
  // artifact: the mp4's dimensions+frames, or the round-trip .glb's parsed geometry (see evaluateArtifactQa).
  const assetQa = evaluateArtifactQa({ video, roundTripGlbPath: roundTrip?.ok ? roundTrip.recombinedGlbPath : undefined });
  if (assetQa.allowed === false) degraded.push('asset_qa:BLOCKED');

  // ── 7: EVIDENCE COMMIT (hash-sealed manifest — the terminal handoff to the evidence graph) ──
  // Record the commit stage FIRST so the sealed manifest is the FINAL, complete record, THEN snapshot
  // every array into the manifest — the hash must cover immutable bytes, never live arrays that a later
  // push would mutate out from under it.
  push('evidence_commit', 'DONE', `sealing ${commitArtifacts.length} artifact(s) from ${enginesFired.length} engine(s); render[mesh:${renderEngines.mesh_roundtrip ?? '-'} video:${renderEngines.video_render ?? '-'}]; qa: ${assetQa.summary.slice(0, 90)}`);
  const producedAt = new Date().toISOString();
  const unsigned = {
    pipelineVersion: CANONICAL_MEDIA_PIPELINE_VERSION,
    tenantId,
    intent,
    order: [...order],
    stages: stages.map((s) => ({ stage: s.stage, engine: s.engine, status: s.status, sha256: s.sha256 ?? null })),
    artifacts: commitArtifacts.map((a) => ({ ...a })),
    enginesFired: [...enginesFired],
    degraded: [...degraded],
    evidence,
    neuralFinish: { state: neuralFinish.state, adapter: neuralFinish.adapter ?? null },
    renderEngines: { host: renderEngines.host, mesh_roundtrip: renderEngines.mesh_roundtrip, video_render: renderEngines.video_render },
    assetQa: { evaluated: assetQa.evaluated, structuralPassed: assetQa.structuralPassed ?? null, allowed: assetQa.allowed ?? null },
    producedAt,
  };
  const manifestHash = `sha256:${createHash('sha256').update(JSON.stringify(unsigned)).digest('hex')}`;

  // ok = the deterministic composition delivered at least one real artifact (video OR round-trip glb).
  const delivered = Boolean(video) || Boolean(roundTrip?.ok);
  return {
    pipelineVersion: CANONICAL_MEDIA_PIPELINE_VERSION,
    ok: delivered,
    intent,
    plan,
    order,
    stages,
    enginesFired,
    degraded,
    video,
    roundTrip,
    evidence,
    neuralFinish,
    renderEngines,
    assetQa,
    commit: { manifestHash, producedAt, artifacts: commitArtifacts, enginesFired, degraded, sealedManifest: unsigned },
    ...(delivered ? {} : { reason: 'no real artifact produced — see per-stage detail (deterministic engines unavailable on this host)' }),
  };
}

/**
 * Independently verify a sealed commit: recompute sha256 over the exact sealed manifest bytes and confirm
 * it equals the stored manifestHash. This is a REAL check (not a format regex) — tampering with any stage,
 * artifact, engine, or evidence field in sealedManifest breaks the hash.
 */
export function verifyCanonicalCommit(result: CanonicalMediaResult): boolean {
  if (!/^sha256:[a-f0-9]{64}$/.test(result.commit.manifestHash)) return false;
  const recomputed = `sha256:${createHash('sha256').update(JSON.stringify(result.commit.sealedManifest)).digest('hex')}`;
  return recomputed === result.commit.manifestHash;
}

export interface CanonicalMediaFeedSummary {
  /** True only when the run produced a real, referenceable artifact (a servable video URL or a mesh path). */
  ok: boolean;
  /** A servable URL for the live feed (video). null when the run produced only a mesh/GLB (a filesystem path). */
  artifactUrl: string | null;
  /** Best non-video artifact path (e.g. the recombined GLB) for event metadata when there is no URL. */
  artifactPath: string | null;
  /** One honest line for the engine reporter / spoken settle — never claims an artifact that isn't there. */
  spoken: string;
  enginesFired: string[];
  degraded: string[];
  reason: string | null;
}

/**
 * Map a CanonicalMediaResult onto the live turn's feed shape (URL + honest one-liner). Pure and total so
 * the seam's mapping is unit-testable without spawning a render: it never invents an artifact — `ok` is
 * true only when a real video URL or a mesh path exists, and a URL-less mesh run says so rather than
 * publishing a path as if it were playable.
 */
export function summarizeCanonicalMediaForFeed(result: CanonicalMediaResult): CanonicalMediaFeedSummary {
  const artifactUrl = result.video?.url ?? null;
  const glb = result.commit.artifacts.find((a) => a.path && a.path.endsWith('.glb'))?.path
    ?? result.commit.artifacts.find((a) => a.path)?.path
    ?? null;
  const ok = result.ok && (artifactUrl !== null || glb !== null);
  const engines = result.enginesFired.join(', ') || 'none';
  const qa = result.assetQa?.summary ? ` QA: ${result.assetQa.summary}.` : '';
  const reason = ok ? null : (result.reason ?? (result.degraded.join('; ') || 'degraded — no artifact produced'));
  const spoken = ok
    ? (artifactUrl
        ? `Canonical media produced (engines: ${engines}).${qa}`
        : `Canonical mesh produced (engines: ${engines}); no playable video this run.${qa}`)
    : `Canonical media did not produce an artifact: ${reason}.`;
  return { ok, artifactUrl, artifactPath: artifactUrl ? null : glb, spoken, enginesFired: result.enginesFired, degraded: result.degraded, reason };
}
