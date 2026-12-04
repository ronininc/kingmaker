#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import {
  buildDistributedVideoExecutionProposal,
  gateVideoAdapterLicence,
  planVideoProduction,
  materializedAdaptersFromCachedModels,
  planDistributedVideoProduction,
  selectDistributedVideoTarget,
  verifyVideoAuthorization,
  type SovereignVideoTask,
  type VideoComputeNode,
} from '../../server/src/runtime/sovereign-video-engine.js';

const task: SovereignVideoTask = {
  taskId: 'video-proof', tenantId: 'primary', operatorId: 'operator', operation: 'LOCALIZED_EDIT',
  sourcePath: '/evidence/source.mp4', sourceSha256: 'a'.repeat(64), prompt: 'Replace only the serial number from frames 12 through 24.',
  frameRange: { start: 12, end: 24 }, controls: ['MASK','CAMERA_MOTION'], classified: true, allowNetwork: false,
};
// Nodes that DECLARE adapters (installedAdapters) but have no materialized weights/runtime present.
const declaredNodes: VideoComputeNode[] = [
  { nodeId: 'solomon-coordinator', platform: 'darwin', memoryGb: 8, gpuKind: 'MPS', installedAdapters: ['LTX_VIDEO'] },
  { nodeId: 'sanctum-gpu-01', platform: 'isolated-cluster', memoryGb: 64, gpuKind: 'CUDA', gpuMemoryGb: 24, installedAdapters: ['LTX_VIDEO','COGVIDEOX_FUN','ANIMATEDIFF_CONTROLNET'] },
];

// Planning/selection over DECLARATIONS is fine — that is scheduling, not production.
const decision = selectDistributedVideoTarget(task, declaredNodes);
assert.equal(decision.selected, 'ANIMATEDIFF_CONTROLNET');
assert.equal(decision.computeNodeId, 'sanctum-gpu-01');
assert.equal(decision.candidates.find((entry) => entry.nodeId === 'solomon-coordinator' && entry.adapterId === 'LTX_VIDEO')?.eligible, false);

// FAIL CLOSED / HONESTY (gate-sensitive): with no adapter weights materialized, the plan is an explicit
// CONFIG_HOLD — produced:false, no modelProfile, no productionStatus. Deleting the weights gate makes
// planVideoProduction emit a READY proposal (with a fabricated modelProfile) and these assertions FAIL.
const hold = planDistributedVideoProduction(task, declaredNodes);
assert.ok(hold.state === 'CONFIG_HOLD');
assert.equal(hold.produced, false);
assert.equal(hold.reason, 'NO_ADAPTER_WEIGHTS_MATERIALIZED');
assert.equal(hold.adapter, 'ANIMATEDIFF_CONTROLNET');
assert.equal(hold.computeNodeId, 'sanctum-gpu-01');
assert.deepEqual(hold.missingWeights, ['ANIMATEDIFF_CONTROLNET']);
assert.equal('modelProfile' in hold, false);
assert.equal('productionStatus' in hold, false);
assert.match(hold.note, /No media was produced/);
// The throwing execution-seam builder also fails closed instead of fabricating a profile.
assert.throws(() => buildDistributedVideoExecutionProposal(task, declaredNodes), /NO_ADAPTER_WEIGHTS_MATERIALIZED/);

// Truthful weight resolution: only cached weights count as materialized (this is what the distributed
// executor uses to derive presence from a worker's reported cache — declarations never suffice).
assert.deepEqual(materializedAdaptersFromCachedModels([]), []);
assert.deepEqual(materializedAdaptersFromCachedModels(['animatediff-controlnet']), ['ANIMATEDIFF_CONTROLNET']);
assert.deepEqual(materializedAdaptersFromCachedModels(['wan-vace-14b','ltx-video-2b-quantized']).sort(), ['LTX_VIDEO','WAN_VACE']);

// SEAM INTACT: once the selected adapter's weights are materialized the plan becomes READY and emits its
// real model profile, signed authorization, immutable evidence, and network denial — unchanged.
const materializedNodes: VideoComputeNode[] = [declaredNodes[0], { ...declaredNodes[1], materializedAdapters: ['ANIMATEDIFF_CONTROLNET'] }];
const ready = planDistributedVideoProduction(task, materializedNodes);
assert.ok(ready.state === 'READY');
assert.equal(ready.adapter, 'ANIMATEDIFF_CONTROLNET');
assert.equal(ready.modelProfile, 'animatediff-controlnet');
assert.equal(ready.executionParameters.network, 'DENY');
assert.equal(ready.sourceSha256, task.sourceSha256);
const proposal = buildDistributedVideoExecutionProposal(task, materializedNodes);
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
const signature = sign(null, Buffer.from(proposal.authorizationPayload), privateKey).toString('base64');
assert.equal(verifyVideoAuthorization(proposal, signature, publicKeyPem), true);
assert.equal(verifyVideoAuthorization({ ...proposal, authorizationPayload: `${proposal.authorizationPayload}tampered` }, signature, publicKeyPem), false);

// Preview tier: declared-only holds; materializing LTX on the coordinator lifts the hold to its profile.
const previewTask: SovereignVideoTask = { ...task, taskId: 'preview-proof', operation: 'TEXT_TO_VIDEO', sourcePath: undefined, sourceSha256: undefined, controls: [], qualityTier: 'PREVIEW' };
assert.equal(selectDistributedVideoTarget(previewTask, declaredNodes).selected, 'LTX_VIDEO');
const previewHold = planDistributedVideoProduction(previewTask, declaredNodes);
assert.ok(previewHold.state === 'CONFIG_HOLD');
assert.equal(previewHold.reason, 'NO_ADAPTER_WEIGHTS_MATERIALIZED');
const previewNodes: VideoComputeNode[] = [{ ...declaredNodes[0], materializedAdapters: ['LTX_VIDEO'] }, declaredNodes[1]];
const previewReady = planDistributedVideoProduction(previewTask, previewNodes);
assert.ok(previewReady.state === 'READY');
assert.equal(previewReady.computeNodeId, 'solomon-coordinator');
assert.equal(previewReady.modelProfile, 'ltx-video-2b-quantized');
assert.equal((previewReady.executionParameters.outputDelivery as { mode: string }).mode, '4K_WITH_1080P_FALLBACK');

const midrangeNode: VideoComputeNode = { nodeId: 'midrange-gpu', platform: 'linux', memoryGb: 24, gpuKind: 'CUDA', gpuMemoryGb: 12, installedAdapters: ['LTX_VIDEO'], materializedAdapters: ['LTX_VIDEO'] };
assert.equal(buildDistributedVideoExecutionProposal(previewTask, [midrangeNode]).modelProfile, 'ltx-video-2b-quantized');
const balancedTask: SovereignVideoTask = { ...previewTask, taskId: 'balanced-proof', qualityTier: 'BALANCED' };
assert.equal(selectDistributedVideoTarget(balancedTask, [midrangeNode]).selected, null);
assert.equal(planDistributedVideoProduction(balancedTask, [midrangeNode]).reason, 'NO_INSTALLED_POLICY_COMPATIBLE_VIDEO_ADAPTER');

// Future 14B upgrade path: unmaterialized holds, materialized emits wan-vace-14b with bounded correction.
const vaceNodesDeclared: VideoComputeNode[] = [{ nodeId: 'future-gpu', platform: 'linux', memoryGb: 64, gpuKind: 'CUDA', gpuMemoryGb: 24, installedAdapters: ['WAN_VACE'] }];
const finalVaceTask: SovereignVideoTask = { ...task, taskId: 'future-final-proof', qualityTier: 'FINAL', maskPath: '/evidence/mask.mp4', maskSha256: 'b'.repeat(64) };
assert.ok(planDistributedVideoProduction(finalVaceTask, vaceNodesDeclared).state === 'CONFIG_HOLD');
const vaceNodes: VideoComputeNode[] = [{ ...vaceNodesDeclared[0], materializedAdapters: ['WAN_VACE'] }];
const finalProposal = buildDistributedVideoExecutionProposal(finalVaceTask, vaceNodes);
assert.equal(finalProposal.adapter, 'WAN_VACE');
assert.equal(finalProposal.modelProfile, 'wan-vace-14b');
assert.match(finalProposal.authorizationPayload, /wan-vace-14b/);
assert.match(finalProposal.authorizationPayload, /reduce-edit-noise/);
assert.equal((finalProposal.executionParameters.outputDelivery as { mode: string }).mode, 'PRESERVE_SOURCE_RESOLUTION');

// LICENCE GATE (build/titan-spine): with licence options, selection runs every adapter through the
// media-weights licence gate. LTX-Video is COMMERCIAL_RESTRICTED (OpenRAIL-M) → held without explicit
// acknowledgement; AnimateDiff runs on an SD1.5 base → POLICY-EXCLUDED even when acknowledged; CogVideoX-Fun's
// licence is unverified → fail closed; Wan-VACE (Apache-2.0) clears. Without licence options the pre-existing
// behaviour (and signed payloads) above are unchanged.
{

  assert.equal(gateVideoAdapterLicence('LTX_VIDEO', { commercialUse: true }).allowed, false);
  assert.equal(gateVideoAdapterLicence('LTX_VIDEO', { commercialUse: true }).class, 'COMMERCIAL_RESTRICTED');
  assert.equal(gateVideoAdapterLicence('LTX_VIDEO', { commercialUse: true, acknowledgedConditions: true }).allowed, true);
  assert.equal(gateVideoAdapterLicence('WAN_VACE', { commercialUse: true }).allowed, true);
  assert.equal(gateVideoAdapterLicence('COGVIDEOX_FUN', { commercialUse: true }).class, 'UNKNOWN_BLOCKS');
  const animd = gateVideoAdapterLicence('ANIMATEDIFF_CONTROLNET', { commercialUse: true, acknowledgedConditions: true });
  assert.equal(animd.allowed, false);
  assert.match(animd.policyExclusion ?? '', /Stable Diffusion 1\.5/);
  assert.equal(gateVideoAdapterLicence('ANIMATEDIFF_CONTROLNET', { commercialUse: false }).allowed, false, 'policy exclusion holds even for a non-commercial preview');
  assert.equal(gateVideoAdapterLicence('LTX_VIDEO', { commercialUse: false }).allowed, true, 'a non-commercial preview is not licence-blocked');

  // previewNodes has LTX materialized on the 8GB coordinator: READY before, LICENCE hold now unless acknowledged.
  const licHold = planDistributedVideoProduction(previewTask, previewNodes, { commercialUse: true });
  assert.ok(licHold.state === 'CONFIG_HOLD');
  assert.equal(licHold.reason, 'LICENCE_GATE_REFUSED');
  assert.ok(licHold.blockedReasons.includes('LICENCE_GATE_REFUSED:LTX_VIDEO'));
  assert.match(licHold.note, /acknowledgement/);
  assert.equal('modelProfile' in licHold, false);
  const licReady = planDistributedVideoProduction(previewTask, previewNodes, { commercialUse: true, acknowledgedConditions: true });
  assert.ok(licReady.state === 'READY');
  assert.equal(licReady.modelProfile, 'ltx-video-2b-quantized');
  assert.equal(licReady.licence?.class, 'COMMERCIAL_RESTRICTED');
  assert.match(licReady.authorizationPayload, /"licence":\{"acknowledgedConditions":true,"class":"COMMERCIAL_RESTRICTED"\}|"licence":\{"class":"COMMERCIAL_RESTRICTED","acknowledgedConditions":true\}/);
  assert.notEqual(licReady.authorizationPayload, previewReady.state === 'READY' ? previewReady.authorizationPayload : '', 'a signature over the unacknowledged payload cannot authorise the acknowledged one');
  // The AnimateDiff edit task: AnimateDiff's weights ARE materialized, but it is policy-excluded, so selection
  // falls through to the next licence-eligible adapter (LTX, acknowledged) — whose weights are not on that
  // node → an honest weights hold. The excluded adapter is never planned just because its weights exist.
  const editHold = planDistributedVideoProduction(task, materializedNodes, { commercialUse: true, acknowledgedConditions: true });
  assert.ok(editHold.state === 'CONFIG_HOLD');
  assert.equal(editHold.reason, 'NO_ADAPTER_WEIGHTS_MATERIALIZED');
  assert.equal(editHold.adapter, 'LTX_VIDEO');
  // single-node planner + caller-supplied decision is re-gated (defence in depth)
  const coordinator = previewNodes[0];
  const forced = planVideoProduction(previewTask, coordinator, { selected: 'LTX_VIDEO', computeNodeId: coordinator.nodeId, scores: [], blockedReasons: [] }, { commercialUse: true });
  assert.ok(forced.state === 'CONFIG_HOLD' && forced.reason === 'LICENCE_GATE_REFUSED');
  // Wan-VACE (Apache) is unaffected by the gate
  assert.equal(buildDistributedVideoExecutionProposal(finalVaceTask, vaceNodes).modelProfile, 'wan-vace-14b');
  assert.ok(planDistributedVideoProduction(finalVaceTask, vaceNodes, { commercialUse: true }).state === 'READY');
}

console.log('SOVEREIGN_VIDEO_ENGINE PASS · licence gate (LTX needs acknowledgement bound into the signed payload; SD1.5-based AnimateDiff policy-excluded; unverified CogVideoX-Fun fails closed; Wan-VACE clear) · fail-closed CONFIG_HOLD with no fabricated profile when weights absent, seam intact once weights materialized, adapter autoswap, immutable evidence, bounded correction, network denial, and signed authorization proven');
