import { createHash, verify as verifySignature } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { executeDistributedJob, listDistributedWorkers } from './distributed-worker-runtime.js';
import { drainWorkerResponse } from './worker-signal-connector.js';
import { readCappedWorkerJson } from './worker-transport.js';
import type { VideoDeliveryPolicy } from './video-delivery-upscaler.js';
import { gateMediaWeightForCommercialUse, type MediaWeight, type MediaWeightVerdict } from './media-weights-licence-gate.js';

export type SovereignVideoAdapterId = 'LTX_VIDEO' | 'WAN_VACE' | 'COGVIDEOX_FUN' | 'ANIMATEDIFF_CONTROLNET';
export type VideoOperation = 'TEXT_TO_VIDEO' | 'IMAGE_TO_VIDEO' | 'VIDEO_TO_VIDEO' | 'VIDEO_EXTENSION' | 'LOCALIZED_EDIT';
export type VideoQualityTier = 'PREVIEW' | 'BALANCED' | 'FINAL';

export interface SovereignVideoTask {
  taskId: string;
  tenantId: string;
  operatorId: string;
  operation: VideoOperation;
  sourcePath?: string;
  sourceSha256?: string;
  maskPath?: string;
  maskSha256?: string;
  referenceImages?: Array<{ path: string; sha256: string }>;
  prompt: string;
  frameRange?: { start: number; end: number };
  controls: Array<'POSE' | 'DEPTH' | 'CANNY' | 'MASK' | 'CAMERA_MOTION' | 'KEYFRAME'>;
  classified: boolean;
  allowNetwork: false;
  qualityTier?: VideoQualityTier;
}

export interface VideoComputeNode {
  nodeId: string;
  platform: NodeJS.Platform | 'isolated-cluster';
  memoryGb: number;
  gpuKind: 'MPS' | 'CUDA' | 'NONE';
  gpuMemoryGb?: number;
  /** Adapters this node is *configured* to run (declared/eligible). This is policy, not proof of weights. */
  installedAdapters: SovereignVideoAdapterId[];
  /**
   * Adapters whose open weights + runtime are actually *materialized and verified present* on this node.
   * This is distinct from `installedAdapters` (a declaration). When absent/empty, the engine has no real
   * runtime to execute and fails closed to CONFIG_HOLD rather than emitting a model profile that reads as
   * if media could be produced. Provisioning weights populates this and lifts the hold — the execution seam
   * downstream is unchanged.
   */
  materializedAdapters?: SovereignVideoAdapterId[];
}

export interface AdapterDecision {
  selected: SovereignVideoAdapterId | null;
  computeNodeId?: string;
  scores: Array<{ adapterId: SovereignVideoAdapterId; score: number; eligible: boolean; reasons: string[] }>;
  blockedReasons: string[];
}

export interface DistributedAdapterDecision extends AdapterDecision {
  candidates: Array<{ nodeId: string; adapterId: SovereignVideoAdapterId; score: number; eligible: boolean; reasons: string[] }>;
}

const ADAPTERS: SovereignVideoAdapterId[] = ['ANIMATEDIFF_CONTROLNET', 'WAN_VACE', 'COGVIDEOX_FUN', 'LTX_VIDEO'];

/**
 * The concrete open-weights identifiers that, when actually cached on a compute node, constitute a
 * runnable runtime for each adapter. Presence of one of these on a node is what turns a *declared*
 * adapter into a *materialized* one. These strings mirror the emitted `modelProfile` names so a node's
 * reported cached weights can be resolved to adapters truthfully.
 */
export const ADAPTER_WEIGHT_IDS: Record<SovereignVideoAdapterId, string[]> = {
  LTX_VIDEO: ['ltx-video', 'ltx-video-2b-distilled', 'ltx-video-2b-quantized'],
  WAN_VACE: ['wan-vace-1.3b', 'wan-vace-14b'],
  COGVIDEOX_FUN: ['cogvideox-fun'],
  ANIMATEDIFF_CONTROLNET: ['animatediff-controlnet'],
};

/** Resolve the adapters whose weights are genuinely materialized from a node's reported cached model ids. */
export function materializedAdaptersFromCachedModels(cachedModels: readonly string[]): SovereignVideoAdapterId[] {
  return (Object.keys(ADAPTER_WEIGHT_IDS) as SovereignVideoAdapterId[])
    .filter((adapterId) => ADAPTER_WEIGHT_IDS[adapterId].some((weightId) => cachedModels.includes(weightId)));
}

/**
 * LICENCE OF EACH ADAPTER'S WEIGHTS — fed to the media-weights licence gate. Adapter selection used to
 * score hardware and task fit only, so LTX-Video (OpenRAIL-M, COMMERCIAL_RESTRICTED) could be planned
 * and dispatched with nobody acknowledging its use-case restrictions. With a licence option supplied,
 * selection now runs every adapter through gateMediaWeightForCommercialUse:
 *   LTX_VIDEO              OpenRAIL-M → RESTRICTED: eligible only with acknowledgedConditions.
 *   WAN_VACE               Wan 2.1 VACE, Apache-2.0 → clear.
 *   COGVIDEOX_FUN          licence not verified in this runtime → UNKNOWN_BLOCKS (fail closed).
 *   ANIMATEDIFF_CONTROLNET runs on an SD1.5 base → POLICY-EXCLUDED (never, even acknowledged).
 */
export const ADAPTER_WEIGHT_LICENCE: Record<SovereignVideoAdapterId, MediaWeight> = {
  LTX_VIDEO: { id: 'ltx-video', name: 'LTX-Video', source: 'Lightricks/LTX-Video', licence: 'OpenRAIL-M' },
  WAN_VACE: { id: 'wan-vace', name: 'Wan2.1-VACE', source: 'Wan-AI/Wan2.1-VACE-1.3B', licence: 'Apache-2.0' },
  COGVIDEOX_FUN: { id: 'cogvideox-fun', name: 'CogVideoX-Fun', source: 'alibaba-pai/CogVideoX-Fun', licence: '' },
  ANIMATEDIFF_CONTROLNET: { id: 'animatediff-controlnet', name: 'AnimateDiff + ControlNet (SD1.5 base)', source: 'guoyww/animatediff + runwayml/stable-diffusion-v1-5', licence: 'Apache-2.0' },
};

export interface VideoLicenceOptions {
  /** The output may be sold/used commercially — the licence gate applies. */
  commercialUse: boolean;
  /** Operator explicitly acknowledged RESTRICTED / REVENUE_CAP conditions (never lifts a policy exclusion). */
  acknowledgedConditions?: boolean;
}

export interface VideoLicenceDecision {
  adapterId: SovereignVideoAdapterId;
  allowed: boolean;
  class: MediaWeightVerdict['class'];
  acknowledgedConditions: boolean;
  policyExclusion?: string;
  reason: string;
}

export function gateVideoAdapterLicence(adapterId: SovereignVideoAdapterId, opts: VideoLicenceOptions): VideoLicenceDecision {
  const gate = gateMediaWeightForCommercialUse(ADAPTER_WEIGHT_LICENCE[adapterId], { acknowledgedConditions: opts.acknowledgedConditions === true });
  if (!opts.commercialUse) {
    // Non-commercial preview: the licence gate does not block, but a POLICY exclusion still does.
    return { adapterId, allowed: !gate.policyExclusion, class: gate.verdict.class, acknowledgedConditions: opts.acknowledgedConditions === true, ...(gate.policyExclusion ? { policyExclusion: gate.policyExclusion } : {}),
      reason: gate.policyExclusion ?? `non-commercial preview — ${gate.verdict.reason}` };
  }
  return { adapterId, allowed: gate.allowed, class: gate.verdict.class, acknowledgedConditions: opts.acknowledgedConditions === true, ...(gate.policyExclusion ? { policyExclusion: gate.policyExclusion } : {}),
    reason: gate.policyExclusion ?? gate.verdict.reason };
}

/**
 * RESIDENCY TIER — where an adapter is allowed to live BY DEFAULT. This governs which adapters a node
 * default-declares in its own `installedAdapters` (a worker's registration, a router's local-serve
 * gate). It does NOT alter `selectSovereignVideoAdapter` / `selectDistributedVideoTarget`'s scoring,
 * which still honors whatever a caller explicitly declares on a `VideoComputeNode` — so a deployment
 * (or a test fixture) that explicitly configures a node with a MESH_ONLY or RETIRED adapter is still
 * scored truthfully. The union members are kept, not deleted, so existing proofs and the mesh
 * capability are preserved; this tier map changes what is DEFAULT, not what CAN exist.
 *
 *   PRIMARY    — safe to default-declare on the local/primary node. LTX-2B only: the one finisher.
 *   MESH_ONLY  — never default-declared on the primary node; only a distributed mesh (isolated-cluster)
 *                node default-declares it. Wan-VACE: too heavy for the 8GB box, real on a CUDA mesh node.
 *   RETIRED    — never default-declared anywhere unless SOLOMON_ENABLE_RETIRED_VIDEO_ADAPTERS opts in.
 *                CogVideoX-Fun and AnimateDiff+ControlNet: retired off the primary node entirely.
 */
export type VideoAdapterResidencyTier = 'PRIMARY' | 'MESH_ONLY' | 'RETIRED';

export const ADAPTER_RESIDENCY_TIERS: Record<SovereignVideoAdapterId, VideoAdapterResidencyTier> = {
  LTX_VIDEO: 'PRIMARY',
  WAN_VACE: 'MESH_ONLY',
  COGVIDEOX_FUN: 'RETIRED',
  ANIMATEDIFF_CONTROLNET: 'RETIRED',
};

/** Off by default. Set to '1' or 'true' to make a RETIRED-tier adapter reachable again (a controlled rollback). */
export const RETIRED_VIDEO_ADAPTERS_OPT_IN_ENV = 'SOLOMON_ENABLE_RETIRED_VIDEO_ADAPTERS';

function retiredAdaptersOptedIn(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = String(env[RETIRED_VIDEO_ADAPTERS_OPT_IN_ENV] ?? '').trim().toLowerCase();
  return value === '1' || value === 'true';
}

/** True for the local/primary compute node (the process's own host); false for a distributed mesh worker. */
export function isPrimaryVideoNode(node: Pick<VideoComputeNode, 'platform'>): boolean {
  return node.platform !== 'isolated-cluster';
}

/**
 * The adapters a node of this kind DEFAULT-DECLARES, honoring residency tier. Used by callers that
 * build a node's own `installedAdapters` from scratch (a worker's registration, a router's
 * local-serve gate) — not by `selectSovereignVideoAdapter`, which still scores whatever a caller
 * explicitly hands it.
 */
export function defaultResidencyAdapters(node: Pick<VideoComputeNode, 'platform'>, env: NodeJS.ProcessEnv = process.env): SovereignVideoAdapterId[] {
  const primary = isPrimaryVideoNode(node);
  const retired = retiredAdaptersOptedIn(env);
  return ADAPTERS.filter((adapterId) => {
    const tier = ADAPTER_RESIDENCY_TIERS[adapterId];
    if (tier === 'RETIRED') return retired;
    if (tier === 'MESH_ONLY') return !primary;
    return true;
  });
}

/**
 * True only when a real adapter runtime/weights are present on the node. `installedAdapters` alone (a
 * declaration) is deliberately NOT sufficient — that was the facade. An optional probe lets a deployment
 * supply a filesystem/manifest check; with no signal at all this returns false and the engine fails closed.
 */
export function videoAdapterWeightsPresent(
  adapterId: SovereignVideoAdapterId,
  node: VideoComputeNode,
  probe?: (adapterId: SovereignVideoAdapterId, node: VideoComputeNode) => boolean,
): boolean {
  if (node.materializedAdapters?.includes(adapterId)) return true;
  return probe ? probe(adapterId, node) === true : false;
}

export function selectSovereignVideoAdapter(task: SovereignVideoTask, node: VideoComputeNode, licence?: VideoLicenceOptions): AdapterDecision {
  const scores = ADAPTERS.map((adapterId) => {
    const reasons: string[] = [];
    let score = 0;
    const installed = node.installedAdapters.includes(adapterId);
    if (installed) { score += 30; reasons.push('installed on selected compute node'); }
    else reasons.push('runtime not installed on selected compute node');
    if (adapterId === 'ANIMATEDIFF_CONTROLNET') {
      if (task.controls.some((control) => ['POSE','DEPTH','CANNY','MASK','CAMERA_MOTION'].includes(control))) { score += 50; reasons.push('strong structural control match'); }
      if (task.operation === 'LOCALIZED_EDIT' || task.operation === 'VIDEO_TO_VIDEO') score += 20;
    }
    if (adapterId === 'COGVIDEOX_FUN') {
      if (task.operation === 'VIDEO_TO_VIDEO' || task.operation === 'IMAGE_TO_VIDEO') { score += 35; reasons.push('temporal generation match'); }
      if (node.gpuKind === 'CUDA' && (node.gpuMemoryGb ?? 0) >= 16) score += 25;
      else reasons.push('capable CUDA node required');
    }
    if (adapterId === 'WAN_VACE') {
      if (task.operation === 'LOCALIZED_EDIT' || task.operation === 'VIDEO_TO_VIDEO') { score += 55; reasons.push('masked and controlled editing match'); }
      if (task.controls.some((control) => ['POSE','DEPTH','MASK','KEYFRAME'].includes(control))) { score += 25; reasons.push('VACE control input match'); }
      if (node.gpuKind === 'CUDA' && (node.gpuMemoryGb ?? 0) >= 8) score += task.qualityTier === 'FINAL' ? 5 : 25;
      else reasons.push('CUDA worker with at least 8 GB VRAM required');
    }
    if (adapterId === 'LTX_VIDEO') {
      if (['TEXT_TO_VIDEO','IMAGE_TO_VIDEO','VIDEO_EXTENSION'].includes(task.operation)) { score += 35; reasons.push('efficient generation/extension match'); }
      if (node.gpuKind === 'MPS' && node.memoryGb >= 8 && task.qualityTier === 'PREVIEW') { score += 35; reasons.push('quantized 2B distilled Apple MPS preview tier'); }
      else if (node.gpuKind === 'MPS' && node.memoryGb >= (task.qualityTier === 'FINAL' ? 64 : 32)) { score += 30; reasons.push('supported Apple Silicon MPS node'); }
      if (node.gpuKind === 'CUDA' && (node.gpuMemoryGb ?? 0) >= 8 && (task.qualityTier === 'PREVIEW' || node.memoryGb >= 32)) score += 20;
    }
    const hardwareEligible = adapterId === 'COGVIDEOX_FUN'
      ? node.gpuKind === 'CUDA' && (node.gpuMemoryGb ?? 0) >= 16
      : adapterId === 'WAN_VACE'
        ? node.gpuKind === 'CUDA' && (node.gpuMemoryGb ?? 0) >= 8
      : adapterId === 'LTX_VIDEO'
        ? (node.gpuKind === 'MPS' && ((task.qualityTier === 'PREVIEW' && node.memoryGb >= 8) || (task.qualityTier === 'FINAL' ? node.memoryGb >= 64 : node.memoryGb >= 32))) || (node.gpuKind === 'CUDA' && (node.gpuMemoryGb ?? 0) >= 8 && (task.qualityTier === 'PREVIEW' || node.memoryGb >= 32))
        : node.gpuKind !== 'NONE' && (node.gpuKind !== 'CUDA' || (node.gpuMemoryGb ?? 0) >= 12);
    let licenceAllowed = true;
    if (licence) {
      const gate = gateVideoAdapterLicence(adapterId, licence);
      licenceAllowed = gate.allowed;
      reasons.push(gate.allowed ? `licence gate: ${gate.class} allowed` : `licence gate refused: ${gate.reason}`);
    }
    return { adapterId, score, eligible: installed && hardwareEligible && licenceAllowed, reasons, licenceRefused: installed && hardwareEligible && !licenceAllowed };
  }).sort((a, b) => b.score - a.score || a.adapterId.localeCompare(b.adapterId));
  const selected = scores.find((entry) => entry.eligible)?.adapterId ?? null;
  const licenceBlocked = scores.filter((entry) => entry.licenceRefused).map((entry) => `LICENCE_GATE_REFUSED:${entry.adapterId}`);
  return { selected, computeNodeId: selected ? node.nodeId : undefined, scores: scores.map(({ licenceRefused: _l, ...rest }) => rest), blockedReasons: selected ? [] : ['NO_INSTALLED_POLICY_COMPATIBLE_VIDEO_ADAPTER_FOR_COMPUTE_NODE', ...licenceBlocked] };
}

export function selectDistributedVideoTarget(task: SovereignVideoTask, nodes: VideoComputeNode[], licence?: VideoLicenceOptions): DistributedAdapterDecision {
  const perNode = nodes.map((node) => ({ node, decision: selectSovereignVideoAdapter(task, node, licence) }));
  const candidates = perNode.flatMap(({ node, decision }) => decision.scores.map((score) => ({ nodeId: node.nodeId, ...score })))
    .sort((a, b) => b.score - a.score || a.nodeId.localeCompare(b.nodeId) || a.adapterId.localeCompare(b.adapterId));
  const winner = candidates.find((candidate) => candidate.eligible);
  return {
    selected: winner?.adapterId ?? null,
    computeNodeId: winner?.nodeId,
    scores: winner ? selectSovereignVideoAdapter(task, nodes.find((node) => node.nodeId === winner.nodeId)!, licence).scores : [],
    candidates,
    blockedReasons: winner ? [] : ['NO_INSTALLED_POLICY_COMPATIBLE_VIDEO_ADAPTER_ACROSS_DISTRIBUTED_NODES', ...new Set(perNode.flatMap(({ decision }) => decision.blockedReasons.filter((r) => r.startsWith('LICENCE_GATE_REFUSED:'))))],
  };
}

export async function hashImmutableVideoSource(sourcePath: string): Promise<{ absolutePath: string; sha256: string }> {
  const absolutePath = resolve(sourcePath);
  if (!existsSync(absolutePath)) throw new Error('VIDEO_SOURCE_NOT_FOUND');
  const hash = createHash('sha256');
  await new Promise<void>((resolveDone, reject) => {
    const stream = createReadStream(absolutePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', resolveDone);
  });
  return { absolutePath, sha256: hash.digest('hex') };
}

export interface VideoExecutionProposal {
  proposalId: string;
  task: SovereignVideoTask;
  adapter: SovereignVideoAdapterId;
  computeNodeId: string;
  sourceSha256?: string;
  governanceRules: string[];
  executionParameters: Record<string, unknown>;
  promptHash: string;
  authorizationPayload: string;
  modelProfile: 'ltx-video-2b-quantized' | 'ltx-video-2b-distilled' | 'ltx-video' | 'wan-vace-1.3b' | 'wan-vace-14b' | 'cogvideox-fun' | 'animatediff-controlnet';
  /** Present only when the caller supplied licence options: the gate decision, bound into the signed payload. */
  licence?: VideoLicenceDecision;
}

const AUTHORIZED_CORRECTION_POLICY = {
  maxPasses: 2,
  immutableFields: ['sourceSha256', 'promptHash', 'adapter', 'computeNodeId', 'modelProfile'],
  allowedAdjustments: ['deterministic-seed-step', 'increase-source-conditioning', 'reduce-edit-noise'],
} as const;

export function buildVideoExecutionProposal(task: SovereignVideoTask, node: VideoComputeNode, decision = selectSovereignVideoAdapter(task, node), licence?: VideoLicenceOptions): VideoExecutionProposal {
  if (!decision.selected) throw new Error(decision.blockedReasons.join(';'));
  if (!videoAdapterWeightsPresent(decision.selected, node)) throw new Error(`NO_ADAPTER_WEIGHTS_MATERIALIZED:${decision.selected}`);
  // Defence in depth: even a caller-supplied decision is re-gated when licence options are given.
  const licenceDecision = licence ? gateVideoAdapterLicence(decision.selected, licence) : undefined;
  if (licenceDecision && !licenceDecision.allowed) throw new Error(`LICENCE_GATE_REFUSED:${decision.selected}`);
  if (task.sourcePath && !task.sourceSha256) throw new Error('IMMUTABLE_SOURCE_HASH_REQUIRED');
  if (task.maskPath && !task.maskSha256) throw new Error('IMMUTABLE_MASK_HASH_REQUIRED');
  if (task.referenceImages?.some((item) => !item.path.trim() || !/^[a-f0-9]{64}$/i.test(item.sha256))) throw new Error('IMMUTABLE_REFERENCE_IMAGE_HASH_REQUIRED');
  const promptHash = createHash('sha256').update(task.prompt).digest('hex');
  const proposalId = `video-proposal-${createHash('sha256').update(JSON.stringify([task.taskId, decision.selected, node.nodeId, task.sourceSha256, task.maskSha256, task.referenceImages, promptHash, task.frameRange, task.controls])).digest('hex').slice(0, 20)}`;
  const modelProfile = decision.selected === 'LTX_VIDEO'
    ? (task.qualityTier === 'PREVIEW' && node.memoryGb < 32 ? 'ltx-video-2b-quantized' : task.qualityTier === 'FINAL' ? 'ltx-video' : 'ltx-video-2b-distilled')
    : decision.selected === 'WAN_VACE'
      ? (task.qualityTier === 'FINAL' && (node.gpuMemoryGb ?? 0) >= 16 ? 'wan-vace-14b' : 'wan-vace-1.3b')
      : decision.selected === 'COGVIDEOX_FUN' ? 'cogvideox-fun' : 'animatediff-controlnet';
  const eightGbMacCreation = node.platform === 'darwin' && node.gpuKind === 'MPS' && node.memoryGb < 9 && !task.sourcePath;
  const outputDelivery: VideoDeliveryPolicy = {
    mode: task.sourcePath ? 'PRESERVE_SOURCE_RESOLUTION' : eightGbMacCreation ? '4K_WITH_1080P_FALLBACK' : 'NATIVE',
    preferred: { width: 3840, height: 2160, label: '4K' },
    fallback: { width: 1920, height: 1080, label: '1080P' },
    upscaleMethod: 'LANCZOS_BASELINE',
    forbidSilentDownscale: true,
  };
  const executionParameters = {
    operation: task.operation,
    frameRange: task.frameRange,
    controls: task.controls,
    qualityTier: task.qualityTier ?? 'BALANCED',
    modelProfile,
    preservationThreshold: task.operation === 'TEXT_TO_VIDEO' ? null : 0.55,
    correctionPolicy: AUTHORIZED_CORRECTION_POLICY,
    outputDelivery,
    network: 'DENY',
  };
  const payload = { proposalId, taskId: task.taskId, tenantId: task.tenantId, operatorId: task.operatorId, adapter: decision.selected, computeNodeId: node.nodeId, sourceSha256: task.sourceSha256 ?? null, maskSha256: task.maskSha256 ?? null, referenceImages: task.referenceImages ?? [], promptHash, frameRange: task.frameRange ?? null, controls: task.controls, modelProfile, executionParameters,
    // Only present when licence options were supplied, so pre-existing signed payloads are unchanged.
    ...(licenceDecision ? { licence: { class: licenceDecision.class, acknowledgedConditions: licenceDecision.acknowledgedConditions } } : {}) };
  return {
    proposalId, task, adapter: decision.selected, computeNodeId: node.nodeId, sourceSha256: task.sourceSha256,
    governanceRules: ['immutable-source-receipt', 'local-only-execution', 'explicit-human-authorization', 'prompt-and-output-ledger'],
    executionParameters,
    promptHash, authorizationPayload: JSON.stringify(payload), modelProfile,
    ...(licenceDecision ? { licence: licenceDecision } : {}),
  };
}

export function buildDistributedVideoExecutionProposal(task: SovereignVideoTask, nodes: VideoComputeNode[]): VideoExecutionProposal {
  const decision = selectDistributedVideoTarget(task, nodes);
  if (!decision.selected || !decision.computeNodeId) throw new Error(decision.blockedReasons.join(';'));
  const node = nodes.find((candidate) => candidate.nodeId === decision.computeNodeId);
  if (!node) throw new Error('SELECTED_VIDEO_COMPUTE_NODE_NOT_FOUND');
  return buildVideoExecutionProposal(task, node, { selected: decision.selected, computeNodeId: node.nodeId, scores: decision.scores, blockedReasons: [] });
}

export type VideoConfigHoldReason = 'NO_INSTALLED_POLICY_COMPATIBLE_VIDEO_ADAPTER' | 'NO_ADAPTER_WEIGHTS_MATERIALIZED' | 'LICENCE_GATE_REFUSED';

/**
 * Truthful "nothing was produced, and cannot be until weights are provisioned" state. It deliberately
 * carries NO `modelProfile`, NO `productionStatus`, and `produced: false`, so it can never be mistaken
 * for a produced or production-ready artifact.
 */
export interface VideoConfigHold {
  state: 'CONFIG_HOLD';
  produced: false;
  reason: VideoConfigHoldReason;
  adapter: SovereignVideoAdapterId | null;
  computeNodeId?: string;
  /** Adapters selected by policy but whose open weights/runtime are not materialized on the chosen node. */
  missingWeights: SovereignVideoAdapterId[];
  blockedReasons: string[];
  note: string;
}

export type VideoProductionPlan = (VideoExecutionProposal & { state: 'READY' }) | VideoConfigHold;

function videoConfigHold(reason: VideoConfigHoldReason, adapter: SovereignVideoAdapterId | null, computeNodeId: string | undefined, missingWeights: SovereignVideoAdapterId[], blockedReasons: string[]): VideoConfigHold {
  const note = reason === 'LICENCE_GATE_REFUSED'
    ? `The sovereign video adapter(s) ${blockedReasons.filter((r) => r.startsWith('LICENCE_GATE_REFUSED:')).map((r) => r.split(':')[1]).join(', ')} were refused by the media-weights licence gate. No media was produced. A COMMERCIAL_RESTRICTED weight (e.g. LTX-Video, OpenRAIL-M) needs explicit acknowledgement of its use restrictions; a policy-excluded or non-commercial weight never loads.`
    : reason === 'NO_ADAPTER_WEIGHTS_MATERIALIZED'
    ? `Sovereign video adapter ${adapter} is selected by policy but its open weights/runtime are not materialized${computeNodeId ? ` on ${computeNodeId}` : ''}. No media was produced. Provision the adapter weights to lift this config hold; the execution seam is otherwise ready.`
    : 'No installed, policy-compatible sovereign video adapter is available for the requested task. No media was produced.';
  return { state: 'CONFIG_HOLD', produced: false, reason, adapter, computeNodeId, missingWeights, blockedReasons, note };
}

/**
 * Non-throwing planner. Returns a READY execution proposal ONLY when a real adapter runtime is
 * materialized on the node; otherwise a truthful CONFIG_HOLD with no fabricated model profile. This is
 * what a route/consumer should surface so an operator is never shown a producible-looking result that
 * cannot execute.
 */
export function planVideoProduction(task: SovereignVideoTask, node: VideoComputeNode, decision?: AdapterDecision, licence?: VideoLicenceOptions): VideoProductionPlan {
  const chosen = decision ?? selectSovereignVideoAdapter(task, node, licence);
  if (!chosen.selected) {
    const licenceHold = chosen.blockedReasons.some((r) => r.startsWith('LICENCE_GATE_REFUSED:'));
    return videoConfigHold(licenceHold ? 'LICENCE_GATE_REFUSED' : 'NO_INSTALLED_POLICY_COMPATIBLE_VIDEO_ADAPTER', null, undefined, [], chosen.blockedReasons);
  }
  if (licence) {
    const gate = gateVideoAdapterLicence(chosen.selected, licence);
    if (!gate.allowed) return videoConfigHold('LICENCE_GATE_REFUSED', chosen.selected, node.nodeId, [], [`LICENCE_GATE_REFUSED:${chosen.selected}`]);
  }
  if (!videoAdapterWeightsPresent(chosen.selected, node)) return videoConfigHold('NO_ADAPTER_WEIGHTS_MATERIALIZED', chosen.selected, node.nodeId, [chosen.selected], [`ADAPTER_WEIGHTS_NOT_MATERIALIZED:${chosen.selected}`]);
  return { state: 'READY', ...buildVideoExecutionProposal(task, node, chosen, licence) };
}

/** Distributed non-throwing planner: picks the best node/adapter, then applies the same weights gate. */
export function planDistributedVideoProduction(task: SovereignVideoTask, nodes: VideoComputeNode[], licence?: VideoLicenceOptions): VideoProductionPlan {
  const decision = selectDistributedVideoTarget(task, nodes, licence);
  if (!decision.selected || !decision.computeNodeId) {
    const licenceHold = decision.blockedReasons.some((r) => r.startsWith('LICENCE_GATE_REFUSED:'));
    return videoConfigHold(licenceHold ? 'LICENCE_GATE_REFUSED' : 'NO_INSTALLED_POLICY_COMPATIBLE_VIDEO_ADAPTER', null, undefined, [], decision.blockedReasons);
  }
  const node = nodes.find((candidate) => candidate.nodeId === decision.computeNodeId);
  if (!node) return videoConfigHold('NO_INSTALLED_POLICY_COMPATIBLE_VIDEO_ADAPTER', null, undefined, [], ['SELECTED_VIDEO_COMPUTE_NODE_NOT_FOUND']);
  return planVideoProduction(task, node, { selected: decision.selected, computeNodeId: node.nodeId, scores: decision.scores, blockedReasons: [] }, licence);
}

export function verifyVideoAuthorization(proposal: VideoExecutionProposal, signatureBase64: string, publicKeyPem: string): boolean {
  if (!signatureBase64.trim() || !publicKeyPem.trim()) return false;
  return verifySignature(null, Buffer.from(proposal.authorizationPayload), publicKeyPem, Buffer.from(signatureBase64, 'base64'));
}

/**
 * Execution ALWAYS runs the licence gate (commercial by default): a COMMERCIAL_RESTRICTED adapter such as
 * LTX-Video is dispatched only with explicit acknowledgement, and that acknowledgement is bound into the
 * signed authorization payload — so a signature over an unacknowledged proposal cannot authorise it.
 */
export async function executeDistributedSovereignVideo(task: SovereignVideoTask, authorization: { signatureBase64: string; publicKeyPem: string }, executor?: (endpoint: string, body: Record<string, unknown>) => Promise<Record<string, unknown>>, licence: VideoLicenceOptions = { commercialUse: true }) {
  const workers = listDistributedWorkers();
  const nodes: VideoComputeNode[] = workers.map((worker) => ({ nodeId: worker.nodeId, platform: worker.platform as NodeJS.Platform, memoryGb: worker.memoryGb, gpuKind: worker.gpuKind === 'CUDA' || worker.gpuKind === 'MPS' ? worker.gpuKind : 'NONE', gpuMemoryGb: worker.gpuMemoryGb, installedAdapters: worker.installedAdapters.filter((adapter): adapter is SovereignVideoAdapterId => ADAPTERS.includes(adapter as SovereignVideoAdapterId)), materializedAdapters: materializedAdaptersFromCachedModels(worker.cachedModels) }));
  const plan = planDistributedVideoProduction(task, nodes, licence);
  // Fail closed: with no materialized adapter weights, surface the truthful config-hold state and never
  // dispatch a "production" job to any worker. Nothing is produced and nothing pretends to be.
  if (plan.state === 'CONFIG_HOLD') return plan;
  const proposal: VideoExecutionProposal = plan;
  if (!verifyVideoAuthorization(proposal, authorization.signatureBase64, authorization.publicKeyPem)) throw new Error('SIGNED_VIDEO_AUTHORIZATION_REQUIRED');
  const model = proposal.modelProfile;
  const minimumGpuMemoryGb = proposal.modelProfile === 'ltx-video' ? 32 : proposal.modelProfile === 'cogvideox-fun' || proposal.modelProfile === 'wan-vace-14b' ? 16 : 8;
  const configuredTokens = (() => {
    try { return JSON.parse(String(process.env.SOLOMON_DISTRIBUTED_WORKER_TOKENS_JSON ?? '{}')) as Record<string, string>; }
    catch { throw new Error('DISTRIBUTED_WORKER_TOKENS_JSON_INVALID'); }
  })();
  const callWorker = async (worker: { nodeId: string; endpoint: string }, path: string, body: Record<string, unknown>) => {
    const endpoint = `${worker.endpoint}${path}`;
    if (executor) return executor(endpoint, body);
    const token = String(configuredTokens[worker.nodeId] ?? '');
    const response = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
    const parsed = await readCappedWorkerJson(response);
    // Carry the STRUCTURED body on the thrown error (not a stringified blob) so callers can drain any
    // sanitized worker signals off a failed response via the agnostic connector — no string-parsing.
    if (!response.ok) { const err = new Error(`VIDEO_WORKER_HTTP_${response.status}`) as Error & { body?: unknown }; err.body = parsed; throw err; }
    return parsed as Record<string, unknown>;
  };
  return executeDistributedJob({ tenantId: task.tenantId, capability: 'video-generation', adapterCandidates: [proposal.adapter], requiredModel: model, minimumGpuMemoryGb, maxAttempts: 1, payload: { proposal, authorizationReceipt: createHash('sha256').update(authorization.signatureBase64).digest('hex') } }, {
    acquireModel: async (worker, requestedModel) => {
      // Agnostic connector: drain sanitized worker signals off the acquire response (success OR the
      // fail-closed body carried on the thrown error), then rethrow so the job still fails. This seam
      // no longer knows anything about model-infection specifically — the router owns kind→sink.
      try {
        drainWorkerResponse(await callWorker(worker, '/v1/models/acquire', { model: requestedModel, tenantId: task.tenantId }), { source: 'worker-acquire', nodeId: worker.nodeId });
      } catch (error) {
        drainWorkerResponse((error as { body?: unknown })?.body, { source: 'worker-acquire', nodeId: worker.nodeId });
        throw error;
      }
    },
    execute: async (worker, adapterId, payload) => {
      return callWorker(worker, '/v1/jobs/execute', { adapterId, tenantId: task.tenantId, payload });
    },
  });
}
