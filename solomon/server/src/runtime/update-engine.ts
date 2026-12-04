import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type {
  RuntimeUpdateManifest,
  RuntimeUpdateSubmission,
  StagedUpdateSummary,
  UpdateClass,
  UpdateEventRecord,
  UpdatePolicyConfig,
  UpdateState,
  UpdateStatusSummary,
  VersionVector,
} from '../../../contracts/types.js';
import { RUNTIME_VERSION } from '../config/constants.js';
import { appendUpdateEvent, getLatestAppliedUpdate, getLatestEventForUpdate, listUpdateHistory } from '../storage/updates.js';
import { logger } from '../utils/logging.js';
import {
  UPDATE_MANIFEST_FILENAME,
  applyRuntimePayload,
  backupCurrentRuntimePayload,
  currentRuntimePayloadStatus,
  stageRuntimeUpdatePayload,
  verifyRuntimeUpdateSubmission,
} from './runtime-update-payload.js';
import { resolveUpdateTrust, verifyManifestSignature } from './update-trust.js';
import { loadUpdatePolicy, saveUpdatePolicy, DEFAULT_POLICY } from './update-policy-engine.js';
import { evaluateMetaPolicy } from './control-plane/meta-policy.js';
import { startDeterministicWorkflow, advanceDeterministicWorkflow, completeDeterministicWorkflow } from './control-plane/workflow-engine.js';
import { publishSystemEvent } from './control-plane/event-bus.js';
import { transitionDeterministicState } from './control-plane/state-machine.js';
import { createRuntimeSnapshot, restoreRuntimeSnapshot } from './control-plane/runtime-snapshots.js';
import { recordBoundaryAction } from './control-plane/boundary-layer.js';
import { buildMetaGovernanceStatus } from './control-plane/overview.js';
import { getUpdatesDir } from '../utils/runtime-paths.js';

const STAGED_RUNTIME_DIR = join(getUpdatesDir(), 'staged-runtime');

let _initialized = false;
let _policy: UpdatePolicyConfig = { ...DEFAULT_POLICY };
let _versionVector: VersionVector = {
  runtimeVersion: RUNTIME_VERSION,
  policyEngineVersion: '2.0.0',
  escalationEngineVersion: '1.0.0',
  divergenceEngineVersion: '1.0.0',
  updateEngineVersion: '2.0.0',
  effectiveAt: new Date().toISOString(),
};

interface StageResult {
  updateId: string;
  checkResult: {
    valid: boolean;
    state: UpdateState;
    reason: string;
  };
}

function stageDir(updateId: string): string {
  return join(STAGED_RUNTIME_DIR, updateId);
}

function manifestForStage(updateId: string): string {
  return join(stageDir(updateId), UPDATE_MANIFEST_FILENAME);
}

function payloadForStage(updateId: string): string {
  return join(stageDir(updateId), 'payload');
}

function readStagedManifest(updateId: string): RuntimeUpdateManifest {
  const manifestPath = manifestForStage(updateId);
  if (!existsSync(manifestPath)) {
    throw new Error(`FAIL_CLOSED: No staged runtime update exists for ${updateId}.`);
  }
  return JSON.parse(readFileSync(manifestPath, 'utf8')) as RuntimeUpdateManifest;
}

function updateClassForBuild(buildId: string): UpdateClass {
  return buildId === currentRuntimePayloadStatus().currentBuildId ? 'CLASS_A_SAFE' : 'CLASS_C_CORE';
}

function parseRuntimeUpdateSubmission(input: string): RuntimeUpdateSubmission {
  const payload = JSON.parse(input) as RuntimeUpdateSubmission;
  if (payload && (payload.manifestPath || payload.payloadPath || payload.downloadUrl)) {
    return payload;
  }
  throw new Error('FAIL_CLOSED: Runtime update payload must include manifestPath and payloadPath or a governed downloadUrl.');
}

export function initUpdateEngine(): void {
  if (_initialized) return;
  mkdirSync(STAGED_RUNTIME_DIR, { recursive: true });
  _policy = loadUpdatePolicy();
  _versionVector = {
    ..._versionVector,
    effectiveAt: new Date().toISOString(),
  };
  _initialized = true;
  logger.debug('update-engine', 'Runtime payload update engine initialized', {
    runtimeVersion: _versionVector.runtimeVersion,
    policy: _policy,
  });
}

export function getVersionVector(): VersionVector {
  return { ..._versionVector };
}

export function getUpdatePolicy(): UpdatePolicyConfig {
  return { ..._policy };
}

export function setUpdatePolicy(config: UpdatePolicyConfig): void {
  saveUpdatePolicy(config);
  _policy = { ...config, CLASS_C_CORE: 'MANUAL_APPROVAL' };
}

export function checkBundle(bundleJson: string): StageResult['checkResult'] {
  try {
    const submission = parseRuntimeUpdateSubmission(bundleJson);
    const verification = verifyRuntimeUpdateSubmission(submission);
    const trust = verifyManifestSignature(verification.manifest);
    if (!trust.verified) {
      return {
        valid: false,
        state: 'REJECTED',
        reason: trust.reasonPlain,
      };
    }
    return {
      valid: true,
      state: 'VERIFIED',
      reason: `Runtime payload ${verification.manifest.buildId} verified successfully. ${trust.reasonPlain}`,
    };
  } catch (error) {
    return {
      valid: false,
      state: 'REJECTED',
      reason: (error as Error).message,
    };
  }
}

export function stageBundle(bundleJson: string): StageResult {
  const submission = parseRuntimeUpdateSubmission(bundleJson);
  const verification = verifyRuntimeUpdateSubmission(submission);
  const updateId = verification.manifest.buildId;
  // Signature first: nothing is staged on disk until origin is proven.
  const trust = verifyManifestSignature(verification.manifest);
  if (!trust.verified) {
    return {
      updateId,
      checkResult: {
        valid: false,
        state: 'REJECTED',
        reason: trust.reasonPlain,
      },
    };
  }
  const policyDecision = evaluateMetaPolicy({
    tenantId: 'primary',
    userId: 'update-engine',
    subjectType: 'runtime_update',
    subjectId: updateId,
    policyDomain: 'runtime_update',
    input: {
      runtimeHashVerified: true,
      signatureTrustMode: trust.trust.mode,
      bundleVersion: verification.manifest.version,
    },
  });
  if (policyDecision.outcome === 'BLOCKED') {
    return {
      updateId,
      checkResult: {
        valid: false,
        state: 'REJECTED',
        reason: policyDecision.detailPlain,
      },
    };
  }
  const workflow = startDeterministicWorkflow({
    tenantId: 'primary',
    workflowType: 'runtime_update',
    subjectType: 'runtime_update',
    subjectId: updateId,
  });
  stageRuntimeUpdatePayload(updateId, verification);
  void publishSystemEvent({
    tenantId: 'primary',
    userId: 'update-engine',
    eventType: 'runtime_update.staged',
    workflowId: workflow.id,
    payload: {
      updateId,
      runtimeHash: verification.runtimeHash,
    },
    idempotencyKey: `runtime-update-stage:${updateId}`,
  });
  transitionDeterministicState({
    tenantId: 'primary',
    actorId: 'update-engine',
    authorityMode: 'SYSTEM',
    stateMachine: 'runtime_update',
    entityType: 'runtime_update',
    entityId: updateId,
    nextState: 'REQUESTED',
    reason: 'Runtime update request entered the control plane.',
    workflowId: workflow.id,
    policyDecisionId: policyDecision.id,
  });
  transitionDeterministicState({
    tenantId: 'primary',
    actorId: 'update-engine',
    authorityMode: 'SYSTEM',
    stateMachine: 'runtime_update',
    entityType: 'runtime_update',
    entityId: updateId,
    previousState: 'REQUESTED',
    nextState: 'VALIDATED',
    reason: 'Runtime payload trust verification passed.',
    workflowId: workflow.id,
    policyDecisionId: policyDecision.id,
  });
  advanceDeterministicWorkflow({
    workflowId: workflow.id,
    stepKey: 'request_intake',
    status: 'COMPLETED',
    result: { updateId },
  });
  advanceDeterministicWorkflow({
    workflowId: workflow.id,
    stepKey: 'verification',
    status: 'COMPLETED',
    result: {
      runtimeHash: verification.runtimeHash,
    },
  });
  transitionDeterministicState({
    tenantId: 'primary',
    actorId: 'update-engine',
    authorityMode: 'SYSTEM',
    stateMachine: 'runtime_update',
    entityType: 'runtime_update',
    entityId: updateId,
    previousState: 'VALIDATED',
    nextState: 'STAGED',
    reason: 'Verified runtime payload was staged.',
    workflowId: workflow.id,
    policyDecisionId: policyDecision.id,
  });
  appendUpdateEvent({
    updateId,
    bundleVersion: verification.manifest.version,
    updateClass: updateClassForBuild(verification.manifest.buildId),
    updatePolicy: _policy.CLASS_C_CORE,
    eventType: 'STAGED',
    bundleHash: verification.runtimeHash,
    previousStateHash: currentRuntimePayloadStatus().currentRuntimeHash,
    meta: {
      manifestPath: verification.manifestPath,
      payloadPath: verification.payloadPath,
      trustModel: 'signed_runtime_payload',
      signatureTrustMode: trust.trust.mode,
      signatureKeyId: trust.trust.trustKeyId,
    },
  });
  return {
    updateId,
    checkResult: {
      valid: true,
      state: 'STAGED',
      reason: `Runtime payload ${verification.manifest.buildId} staged successfully.`,
    },
  };
}

export function applyBundle(updateId: string, operatorId: string): { success: boolean; reason: string } {
  if (!operatorId?.trim()) {
    return { success: false, reason: 'FAIL_CLOSED: operatorId is required for runtime update apply.' };
  }
  const manifest = readStagedManifest(updateId);
  // Re-verified at apply, not trusted from stage time: the staging directory is ordinary disk state
  // and may have been rewritten between the two calls.
  const trust = verifyManifestSignature(manifest);
  if (!trust.verified) {
    return { success: false, reason: trust.reasonPlain };
  }
  const workflow = startDeterministicWorkflow({
    tenantId: 'primary',
    workflowType: 'runtime_update',
    subjectType: 'runtime_update_apply',
    subjectId: updateId,
  });
  advanceDeterministicWorkflow({
    workflowId: workflow.id,
    stepKey: 'request_intake',
    status: 'COMPLETED',
    result: { updateId, operatorId },
  });
  advanceDeterministicWorkflow({
    workflowId: workflow.id,
    stepKey: 'verification',
    status: 'COMPLETED',
    result: {
      buildId: manifest.buildId,
      signatureKeyId: trust.trust.trustKeyId,
      signatureTrustMode: trust.trust.mode,
    },
  });
  const current = currentRuntimePayloadStatus();
  const backupDir = backupCurrentRuntimePayload(updateId);
  const snapshot = createRuntimeSnapshot({
    tenantScope: 'runtime',
    snapshotType: 'pre_update',
    sourcePath: backupDir,
  });
  recordBoundaryAction({
    tenantId: 'primary',
    userId: operatorId,
    boundaryType: 'runtime_payload_apply',
    boundaryClass: 'INTERNAL_MUTATION',
    direction: 'EGRESS',
    targetLabel: updateId,
    request: {
      updateId,
      operatorId,
    },
    result: {
      backupDir,
      snapshotId: snapshot.id,
    },
    outcome: 'APPLYING',
  });
  transitionDeterministicState({
    tenantId: 'primary',
    actorId: operatorId,
    authorityMode: 'LOCAL_OWNER',
    stateMachine: 'runtime_update',
    entityType: 'runtime_update',
    entityId: updateId,
    previousState: 'STAGED',
    nextState: 'SNAPSHOT_CREATED',
    reason: 'A verified runtime snapshot was created before apply.',
    workflowId: workflow.id,
  });
  advanceDeterministicWorkflow({
    workflowId: workflow.id,
    stepKey: 'snapshot',
    status: 'COMPLETED',
    result: { snapshotId: snapshot.id },
  });
  const runtimeHash = applyRuntimePayload(payloadForStage(updateId));
  transitionDeterministicState({
    tenantId: 'primary',
    actorId: operatorId,
    authorityMode: 'LOCAL_OWNER',
    stateMachine: 'runtime_update',
    entityType: 'runtime_update',
    entityId: updateId,
    previousState: 'SNAPSHOT_CREATED',
    nextState: 'APPLIED',
    reason: 'Verified runtime payload was applied.',
    workflowId: workflow.id,
  });
  advanceDeterministicWorkflow({
    workflowId: workflow.id,
    stepKey: 'apply',
    status: 'COMPLETED',
    result: { runtimeHash },
  });
  _versionVector = {
    ..._versionVector,
    runtimeVersion: manifest.version,
    effectiveAt: new Date().toISOString(),
  };
  appendUpdateEvent({
    updateId,
    bundleVersion: manifest.version,
    updateClass: updateClassForBuild(manifest.buildId),
    updatePolicy: _policy.CLASS_C_CORE,
    eventType: 'APPLIED',
    operatorId,
    bundleHash: runtimeHash,
    previousStateHash: current.currentRuntimeHash,
    meta: {
      backupDir,
      trustModel: 'signed_runtime_payload',
      signatureTrustMode: trust.trust.mode,
      signatureKeyId: trust.trust.trustKeyId,
      restartRequired: true,
    },
  });
  logger.audit('update-engine', 'Runtime payload applied', { updateId, operatorId, runtimeHash, backupDir });
  completeDeterministicWorkflow(workflow.id, {
    runtimeHash,
    snapshotId: snapshot.id,
  });
  transitionDeterministicState({
    tenantId: 'primary',
    actorId: operatorId,
    authorityMode: 'LOCAL_OWNER',
    stateMachine: 'runtime_update',
    entityType: 'runtime_update',
    entityId: updateId,
    previousState: 'APPLIED',
    nextState: 'COMPLETED',
    reason: 'Runtime update workflow completed.',
    workflowId: workflow.id,
  });
  return { success: true, reason: `Runtime payload ${updateId} applied. ${trust.reasonPlain}` };
}

export function rejectBundle(updateId: string, operatorId: string, rationale: string): void {
  const manifest = readStagedManifest(updateId);
  appendUpdateEvent({
    updateId,
    bundleVersion: manifest.version,
    updateClass: updateClassForBuild(manifest.buildId),
    updatePolicy: _policy.CLASS_C_CORE,
    eventType: 'REJECTED',
    operatorId,
    rationale,
    bundleHash: manifest.runtimeHash,
    previousStateHash: currentRuntimePayloadStatus().currentRuntimeHash,
    meta: {
      trustModel: 'runtime_payload_only',
    },
  });
}

export function rollbackUpdate(updateId: string, operatorId: string, rationale: string): { success: boolean; reason: string } {
  const history = listUpdateHistory(200);
  const applied = history.find((event) => event.updateId === updateId && event.eventType === 'APPLIED');
  const backupDir = join(process.env.SOLOMON_DATA_DIR ?? join(process.cwd(), 'data'), 'updates', 'runtime-backups', updateId);
  const backupManifestPath = join(backupDir, UPDATE_MANIFEST_FILENAME);
  if (!applied || !existsSync(backupDir) || !existsSync(backupManifestPath)) {
    return { success: false, reason: `FAIL_CLOSED: Verified rollback payload for ${updateId} is unavailable.` };
  }
  const snapshot = createRuntimeSnapshot({
    tenantScope: 'runtime',
    snapshotType: 'pre_restore',
    sourcePath: backupDir,
  });
  const runtimeHash = applyRuntimePayload(backupDir);
  restoreRuntimeSnapshot({
    snapshotId: snapshot.id,
    targetPath: backupDir,
  });
  const backupManifest = JSON.parse(readFileSync(backupManifestPath, 'utf8')) as { version: string; buildId: string };
  _versionVector = {
    ..._versionVector,
    runtimeVersion: backupManifest.version,
    effectiveAt: new Date().toISOString(),
  };
  appendUpdateEvent({
    updateId,
    bundleVersion: backupManifest.version,
    updateClass: updateClassForBuild(backupManifest.buildId),
    updatePolicy: _policy.CLASS_C_CORE,
    eventType: 'ROLLED_BACK',
    operatorId,
    rationale,
    bundleHash: runtimeHash,
    previousStateHash: currentRuntimePayloadStatus().currentRuntimeHash,
    meta: {
      restoredFrom: backupDir,
      // Rollback restores a payload this install captured itself before applying an update. It is
      // checked by hash against its own backup manifest and carries no publisher signature — the
      // label must not imply otherwise.
      trustModel: 'local_backup_hash_only',
    },
  });
  transitionDeterministicState({
    tenantId: 'primary',
    actorId: operatorId,
    authorityMode: 'LOCAL_OWNER',
    stateMachine: 'runtime_update',
    entityType: 'runtime_update',
    entityId: updateId,
    previousState: 'COMPLETED',
    nextState: 'ROLLED_BACK',
    reason: rationale,
  });
  return { success: true, reason: `Runtime payload ${updateId} rolled back from verified backup.` };
}

export function getUpdateStatus(): UpdateStatusSummary {
  const stagedUpdates: StagedUpdateSummary[] = existsSync(STAGED_RUNTIME_DIR)
    ? readdirSync(STAGED_RUNTIME_DIR)
        .filter((entry) => existsSync(manifestForStage(entry)))
        .map((entry) => {
          const manifest = readStagedManifest(entry);
          const latest = getLatestEventForUpdate(entry);
          return {
            updateId: entry,
            updateClass: updateClassForBuild(manifest.buildId),
            summary: `Runtime payload ${manifest.buildId} (${manifest.version})`,
            stagedAt: latest?.timestamp ?? manifest.timestamp,
            state: (latest?.eventType as UpdateState | undefined) ?? 'STAGED',
          };
        })
    : [];

  const lastApplied = getLatestAppliedUpdate();
  const rollbackAvailable = !!lastApplied && existsSync(join(process.env.SOLOMON_DATA_DIR ?? join(process.cwd(), 'data'), 'updates', 'runtime-backups', lastApplied.updateId, UPDATE_MANIFEST_FILENAME));

  return {
    versionVector: getVersionVector(),
    policy: getUpdatePolicy(),
    stagedUpdates,
    lastApplied,
    rollbackAvailable,
    rollbackUpdateId: rollbackAvailable && lastApplied ? lastApplied.updateId : null,
    runtimePayload: currentRuntimePayloadStatus(),
    updateTrust: resolveUpdateTrust(),
    metaGovernance: buildMetaGovernanceStatus(),
  };
}
