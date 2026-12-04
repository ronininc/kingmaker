import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { getGovernanceStorage } from './db.js';
import { appendLedger } from './ledger.js';
import {
  boundaryActionId,
  economicAssessmentId,
  hardwareSafetyEventId,
  learningBoundaryId,
  permissionDecisionId,
  policyDecisionId,
  runtimeSnapshotId,
  scheduledJobId,
  secretAccessEventId,
  stateTransitionId,
  systemEventId,
  workflowId,
  workflowStepId,
} from '../utils/ids.js';

export type MetaPolicyOutcome = 'ALLOWED' | 'BLOCKED' | 'RETRY' | 'RESUME' | 'ESCALATE';
export type MetaPermissionOutcome = 'ALLOWED' | 'BLOCKED';
export type WorkflowStatus = 'PENDING' | 'ACTIVE' | 'PAUSED' | 'BLOCKED' | 'COMPLETED' | 'FAILED' | 'ROLLED_BACK';
export type WorkflowStepStatus = 'PENDING' | 'ACTIVE' | 'COMPLETED' | 'BLOCKED' | 'FAILED' | 'SKIPPED';
export type BoundaryActionClass = 'READ_ONLY' | 'INTERNAL_MUTATION' | 'OUTBOUND_SIDE_EFFECT' | 'DEVICE_ACTUATION';
export type ScheduledJobStatus = 'SCHEDULED' | 'LEASED' | 'COMPLETED' | 'MISSED' | 'BLOCKED' | 'CANCELLED';
export type HardwareSafetyOutcome = 'ALLOWED' | 'BLOCKED' | 'CONFIRM_REQUIRED';
export type EconomicClassification = 'FEASIBLE' | 'RISKY' | 'UNPROFITABLE' | 'UNKNOWN';
export type LearningBoundaryStatus = 'BLOCKED' | 'PENDING_REVIEW' | 'ACCEPTED' | 'REVERTED';

export interface MetaPolicyDecisionRecord {
  id: string;
  tenantId: string;
  subjectType: string;
  subjectId: string;
  policyDomain: string;
  outcome: MetaPolicyOutcome;
  reasonCode: string;
  detailPlain: string;
  inputJson: string;
  createdAt: string;
  ledgerHash: string;
}

export interface MetaPermissionDecisionRecord {
  id: string;
  tenantId: string;
  userId: string;
  capabilityKey: string;
  runtimeEdition: string;
  role: string;
  authorityMode: string;
  internetMode: string;
  sandboxMode: string;
  hardwareState: string;
  installedEntitlementsJson: string;
  outcome: MetaPermissionOutcome;
  reasonCode: string;
  createdAt: string;
  ledgerHash: string;
}

export interface MetaStateTransitionRecord {
  id: string;
  tenantId: string;
  workflowId: string | null;
  stateMachine: string;
  entityType: string;
  entityId: string;
  previousState: string;
  nextState: string;
  actorId: string;
  authorityMode: string;
  reason: string;
  eventId: string | null;
  policyDecisionId: string | null;
  permissionDecisionId: string | null;
  createdAt: string;
  ledgerHash: string;
}

export interface MetaSystemEventRecord {
  id: string;
  schemaVersion: string;
  eventType: string;
  tenantId: string;
  userId: string;
  sessionId: string | null;
  workflowId: string | null;
  idempotencyKey: string;
  causalEventId: string | null;
  payloadJson: string;
  createdAt: string;
  ledgerHash: string;
}

export interface MetaWorkflowInstanceRecord {
  id: string;
  tenantId: string;
  workflowType: string;
  subjectType: string;
  subjectId: string;
  currentStep: string;
  status: WorkflowStatus;
  checkpointJson: string;
  recoveryPolicyJson: string;
  createdAt: string;
  updatedAt: string;
}

export interface MetaWorkflowStepRecord {
  id: string;
  workflowId: string;
  stepKey: string;
  stepOrder: number;
  status: WorkflowStepStatus;
  prerequisiteJson: string;
  resultJson: string;
  compensationJson: string;
  startedAt: string | null;
  completedAt: string | null;
}

export interface MetaBoundaryActionRecord {
  id: string;
  tenantId: string;
  boundaryType: string;
  boundaryClass: BoundaryActionClass;
  direction: 'INGRESS' | 'EGRESS';
  targetLabel: string;
  requestJson: string;
  resultJson: string;
  outcome: string;
  actorId: string;
  createdAt: string;
  ledgerHash: string;
}

export interface MetaScheduledJobRecord {
  id: string;
  tenantId: string;
  jobType: string;
  workflowId: string | null;
  scheduleKey: string;
  timezone: string;
  status: ScheduledJobStatus;
  runAt: string;
  nextRunAt: string | null;
  retryAfter: string | null;
  dedupeKey: string;
  payloadJson: string;
  leaseToken: string | null;
  leasedAt: string | null;
  completedAt: string | null;
}

export interface MetaSecretAccessRecord {
  id: string;
  secretPath: string;
  accessType: string;
  actorId: string;
  outcome: string;
  summaryPlain: string;
  rotationFrom: string | null;
  rotationTo: string | null;
  createdAt: string;
}

export interface MetaRuntimeSnapshotRecord {
  id: string;
  tenantScope: string;
  snapshotType: string;
  runtimeEdition: string;
  buildId: string;
  runtimeHash: string;
  schemaVersion: string;
  snapshotPath: string;
  integrityHash: string;
  status: string;
  createdAt: string;
  restoredAt: string | null;
  restoreValidatedAt: string | null;
}

export interface MetaHardwareSafetyRecord {
  id: string;
  tenantId: string;
  deviceClass: string;
  actionType: string;
  readinessState: string;
  outcome: HardwareSafetyOutcome;
  reasonPlain: string;
  actorId: string;
  createdAt: string;
  ledgerHash: string;
}

export interface MetaEconomicAssessmentRecord {
  id: string;
  tenantId: string;
  subjectType: string;
  subjectId: string;
  classification: EconomicClassification;
  bomCost: number | null;
  toolingCost: number | null;
  unitRevenue: number | null;
  grossMargin: number | null;
  detailPlain: string;
  createdAt: string;
  ledgerHash: string;
}

export interface MetaLearningBoundaryRecord {
  id: string;
  tenantId: string;
  sourceType: string;
  sourceLabel: string;
  recordType: string;
  status: LearningBoundaryStatus;
  confidence: number;
  payloadJson: string;
  reversibleToken: string | null;
  createdAt: string;
  updatedAt: string;
}

function nowIso(): string {
  return new Date().toISOString();
}

function sha256OfPath(path: string): string {
  const hash = createHash('sha256');
  if (!existsSync(path)) {
    hash.update(path);
    return hash.digest('hex');
  }
  const stats = statSync(path);
  if (stats.isFile()) {
    hash.update(readFileSync(path));
    return hash.digest('hex');
  }
  const stack = [path];
  while (stack.length > 0) {
    const current = stack.pop()!;
    const entries = readdirSync(current, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const full = join(current, entry.name);
      const relative = full.slice(path.length).replace(/\\/g, '/');
      hash.update(relative, 'utf8');
      if (entry.isDirectory()) {
        stack.push(full);
      } else {
        hash.update(readFileSync(full));
      }
      hash.update('\n', 'utf8');
    }
  }
  return hash.digest('hex');
}

function appendMetaLedger(tenantId: string, userId: string, action: string, payload: Record<string, unknown>): string {
  return appendLedger({
    tenantId,
    userId,
    requestPayload: {
      metaGovernanceAction: action,
      ...payload,
    },
    responsePayload: {
      recorded: true,
    },
    recordType: 'ACTION',
  }).hash;
}

export function appendMetaPolicyDecision(params: {
  tenantId: string;
  userId: string;
  subjectType: string;
  subjectId: string;
  policyDomain: string;
  outcome: MetaPolicyOutcome;
  reasonCode: string;
  detailPlain: string;
  input: Record<string, unknown>;
}): MetaPolicyDecisionRecord {
  const storage = getGovernanceStorage();
  const id = policyDecisionId();
  const createdAt = nowIso();
  const inputJson = JSON.stringify(params.input ?? {});
  const ledgerHash = appendMetaLedger(params.tenantId, params.userId, 'meta.policy', {
    policyDecisionId: id,
    policyDomain: params.policyDomain,
    outcome: params.outcome,
    reasonCode: params.reasonCode,
  });
  storage.write('appendMetaPolicyDecision', (db) => {
    db.prepare(`
      INSERT INTO meta_policy_decisions
        (id, tenantId, subjectType, subjectId, policyDomain, outcome, reasonCode, summaryPlain, deterministic, inputJson, blockedReasonCodes, createdAt, ledgerHash)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, '[]', ?, ?)
    `).run(
      id,
      params.tenantId,
      params.subjectType,
      params.subjectId,
      params.policyDomain,
      params.outcome,
      params.reasonCode,
      params.detailPlain,
      inputJson,
      createdAt,
      ledgerHash,
    );
  });
  return { id, tenantId: params.tenantId, subjectType: params.subjectType, subjectId: params.subjectId, policyDomain: params.policyDomain, outcome: params.outcome, reasonCode: params.reasonCode, detailPlain: params.detailPlain, inputJson, createdAt, ledgerHash };
}

export function appendMetaPermissionDecision(params: {
  tenantId: string;
  userId: string;
  capabilityKey: string;
  runtimeEdition: string;
  role: string;
  authorityMode: string;
  internetMode: string;
  sandboxMode: string;
  hardwareState: string;
  installedEntitlements: string[];
  outcome: MetaPermissionOutcome;
  reasonCode: string;
}): MetaPermissionDecisionRecord {
  const storage = getGovernanceStorage();
  const id = permissionDecisionId();
  const createdAt = nowIso();
  const installedEntitlementsJson = JSON.stringify(params.installedEntitlements ?? []);
  const ledgerHash = appendMetaLedger(params.tenantId, params.userId, 'meta.permission', {
    permissionDecisionId: id,
    capabilityKey: params.capabilityKey,
    outcome: params.outcome,
    reasonCode: params.reasonCode,
  });
  storage.write('appendMetaPermissionDecision', (db) => {
    db.prepare(`
      INSERT INTO meta_permission_decisions
        (id, tenantId, userId, capabilityKey, runtimeEdition, role, authorityMode, internetMode, hardwareState, sandboxContext, nodeEntitlementsJson, allowed, reasonCode, summaryPlain, createdAt, ledgerHash)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      params.tenantId,
      params.userId,
      params.capabilityKey,
      params.runtimeEdition,
      params.role,
      params.authorityMode,
      params.internetMode,
      params.hardwareState,
      params.sandboxMode,
      installedEntitlementsJson,
      params.outcome === 'ALLOWED' ? 1 : 0,
      params.reasonCode,
      `Capability ${params.capabilityKey} resolved as ${params.outcome}.`,
      createdAt,
      ledgerHash,
    );
  });
  return { id, tenantId: params.tenantId, userId: params.userId, capabilityKey: params.capabilityKey, runtimeEdition: params.runtimeEdition, role: params.role, authorityMode: params.authorityMode, internetMode: params.internetMode, sandboxMode: params.sandboxMode, hardwareState: params.hardwareState, installedEntitlementsJson, outcome: params.outcome, reasonCode: params.reasonCode, createdAt, ledgerHash };
}

export function appendMetaStateTransition(params: {
  tenantId: string;
  actorId: string;
  authorityMode: string;
  stateMachine: string;
  entityType: string;
  entityId: string;
  previousState: string;
  nextState: string;
  reason: string;
  workflowId?: string | null;
  eventId?: string | null;
  policyDecisionId?: string | null;
  permissionDecisionId?: string | null;
}): MetaStateTransitionRecord {
  const storage = getGovernanceStorage();
  const id = stateTransitionId();
  const createdAt = nowIso();
  const ledgerHash = appendMetaLedger(params.tenantId, params.actorId, 'meta.state-transition', {
    stateTransitionId: id,
    stateMachine: params.stateMachine,
    entityType: params.entityType,
    entityId: params.entityId,
    previousState: params.previousState,
    nextState: params.nextState,
  });
  storage.write('appendMetaStateTransition', (db) => {
    db.prepare(`
      INSERT INTO meta_state_transitions
        (id, tenantId, workflowId, stateMachine, entityType, entityId, previousState, nextState, actorId, authorityMode, reason, eventId, policyDecisionId, permissionDecisionId, createdAt, ledgerHash)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      params.tenantId,
      params.workflowId ?? null,
      params.stateMachine,
      params.entityType,
      params.entityId,
      params.previousState,
      params.nextState,
      params.actorId,
      params.authorityMode,
      params.reason,
      params.eventId ?? null,
      params.policyDecisionId ?? null,
      params.permissionDecisionId ?? null,
      createdAt,
      ledgerHash,
    );
  });
  return { id, tenantId: params.tenantId, workflowId: params.workflowId ?? null, stateMachine: params.stateMachine, entityType: params.entityType, entityId: params.entityId, previousState: params.previousState, nextState: params.nextState, actorId: params.actorId, authorityMode: params.authorityMode, reason: params.reason, eventId: params.eventId ?? null, policyDecisionId: params.policyDecisionId ?? null, permissionDecisionId: params.permissionDecisionId ?? null, createdAt, ledgerHash };
}

export function appendMetaSystemEvent(params: {
  tenantId: string;
  userId: string;
  eventType: string;
  payload: Record<string, unknown>;
  sessionId?: string | null;
  workflowId?: string | null;
  idempotencyKey: string;
  causalEventId?: string | null;
  schemaVersion?: string;
}): MetaSystemEventRecord {
  const storage = getGovernanceStorage();
  const existing = storage.read('findMetaSystemEventByDedupe', (db) => (
    db.prepare('SELECT * FROM meta_system_events WHERE tenantId = ? AND idempotencyKey = ?')
      .get(params.tenantId, params.idempotencyKey) as MetaSystemEventRecord | undefined
  ));
  if (existing) {
    return existing;
  }
  const id = systemEventId();
  const createdAt = nowIso();
  const payloadJson = JSON.stringify(params.payload ?? {});
  const ledgerHash = appendMetaLedger(params.tenantId, params.userId, 'meta.event', {
    eventId: id,
    eventType: params.eventType,
    idempotencyKey: params.idempotencyKey,
  });
  storage.write('appendMetaSystemEvent', (db) => {
    db.prepare(`
      INSERT INTO meta_system_events
        (id, schemaVersion, eventType, tenantId, userId, sessionId, workflowId, idempotencyKey, causalEventId, payloadJson, createdAt, ledgerHash)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      params.schemaVersion ?? '1',
      params.eventType,
      params.tenantId,
      params.userId,
      params.sessionId ?? null,
      params.workflowId ?? null,
      params.idempotencyKey,
      params.causalEventId ?? null,
      payloadJson,
      createdAt,
      ledgerHash,
    );
  });
  return { id, schemaVersion: params.schemaVersion ?? '1', eventType: params.eventType, tenantId: params.tenantId, userId: params.userId, sessionId: params.sessionId ?? null, workflowId: params.workflowId ?? null, idempotencyKey: params.idempotencyKey, causalEventId: params.causalEventId ?? null, payloadJson, createdAt, ledgerHash };
}

export function createMetaWorkflowInstance(params: {
  tenantId: string;
  workflowType: string;
  subjectType: string;
  subjectId: string;
  currentStep: string;
  status?: WorkflowStatus;
  checkpoint?: Record<string, unknown>;
  recoveryPolicy?: Record<string, unknown>;
}): MetaWorkflowInstanceRecord {
  const storage = getGovernanceStorage();
  const id = workflowId();
  const createdAt = nowIso();
  const updatedAt = createdAt;
  const record: MetaWorkflowInstanceRecord = {
    id,
    tenantId: params.tenantId,
    workflowType: params.workflowType,
    subjectType: params.subjectType,
    subjectId: params.subjectId,
    currentStep: params.currentStep,
    status: params.status ?? 'ACTIVE',
    checkpointJson: JSON.stringify(params.checkpoint ?? {}),
    recoveryPolicyJson: JSON.stringify(params.recoveryPolicy ?? {}),
    createdAt,
    updatedAt,
  };
  storage.write('createMetaWorkflowInstance', (db) => {
    db.prepare(`
      INSERT INTO meta_workflow_instances
        (id, tenantId, workflowType, subjectType, subjectId, currentStep, status, checkpointJson, recoveryPolicyJson, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      record.id,
      record.tenantId,
      record.workflowType,
      record.subjectType,
      record.subjectId,
      record.currentStep,
      record.status,
      record.checkpointJson,
      record.recoveryPolicyJson,
      record.createdAt,
      record.updatedAt,
    );
  });
  return record;
}

export function updateMetaWorkflowInstance(id: string, updates: {
  currentStep?: string;
  status?: WorkflowStatus;
  checkpoint?: Record<string, unknown>;
  recoveryPolicy?: Record<string, unknown>;
}): MetaWorkflowInstanceRecord {
  const storage = getGovernanceStorage();
  return storage.transaction('updateMetaWorkflowInstance', (db) => {
    const current = db.prepare('SELECT * FROM meta_workflow_instances WHERE id = ?').get(id) as MetaWorkflowInstanceRecord | undefined;
    if (!current) {
      throw new Error(`FAIL_CLOSED: Meta workflow not found: ${id}`);
    }
    const next: MetaWorkflowInstanceRecord = {
      ...current,
      currentStep: updates.currentStep ?? current.currentStep,
      status: updates.status ?? current.status,
      checkpointJson: updates.checkpoint ? JSON.stringify(updates.checkpoint) : current.checkpointJson,
      recoveryPolicyJson: updates.recoveryPolicy ? JSON.stringify(updates.recoveryPolicy) : current.recoveryPolicyJson,
      updatedAt: nowIso(),
    };
    db.prepare(`
      UPDATE meta_workflow_instances
      SET currentStep = ?, status = ?, checkpointJson = ?, recoveryPolicyJson = ?, updatedAt = ?
      WHERE id = ?
    `).run(next.currentStep, next.status, next.checkpointJson, next.recoveryPolicyJson, next.updatedAt, id);
    return next;
  });
}

export function appendMetaWorkflowStep(params: {
  workflowId: string;
  stepKey: string;
  stepOrder: number;
  status: WorkflowStepStatus;
  prerequisite?: unknown[];
  result?: Record<string, unknown>;
  compensation?: Record<string, unknown>;
  startedAt?: string | null;
  completedAt?: string | null;
}): MetaWorkflowStepRecord {
  const storage = getGovernanceStorage();
  const record: MetaWorkflowStepRecord = {
    id: workflowStepId(),
    workflowId: params.workflowId,
    stepKey: params.stepKey,
    stepOrder: params.stepOrder,
    status: params.status,
    prerequisiteJson: JSON.stringify(params.prerequisite ?? []),
    resultJson: JSON.stringify(params.result ?? {}),
    compensationJson: JSON.stringify(params.compensation ?? {}),
    startedAt: params.startedAt ?? (params.status === 'ACTIVE' ? nowIso() : null),
    completedAt: params.completedAt ?? ((params.status === 'COMPLETED' || params.status === 'FAILED' || params.status === 'BLOCKED') ? nowIso() : null),
  };
  storage.write('appendMetaWorkflowStep', (db) => {
    const createdAt = record.startedAt ?? nowIso();
    const updatedAt = record.completedAt ?? createdAt;
    db.prepare(`
      INSERT INTO meta_workflow_steps
        (id, workflowId, stepKey, stepOrder, status, prerequisiteJson, resultJson, compensationJson, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      record.id,
      record.workflowId,
      record.stepKey,
      record.stepOrder,
      record.status,
      record.prerequisiteJson,
      record.resultJson,
      record.compensationJson,
      createdAt,
      updatedAt,
    );
  });
  return record;
}

export function appendMetaBoundaryAction(params: {
  tenantId: string;
  userId: string;
  boundaryType: string;
  boundaryClass: BoundaryActionClass;
  direction: 'INGRESS' | 'EGRESS';
  targetLabel: string;
  request: Record<string, unknown>;
  result: Record<string, unknown>;
  outcome: string;
}): MetaBoundaryActionRecord {
  const storage = getGovernanceStorage();
  const id = boundaryActionId();
  const createdAt = nowIso();
  const requestJson = JSON.stringify(params.request ?? {});
  const resultJson = JSON.stringify(params.result ?? {});
  const ledgerHash = appendMetaLedger(params.tenantId, params.userId, 'meta.boundary', {
    boundaryActionId: id,
    boundaryType: params.boundaryType,
    direction: params.direction,
    outcome: params.outcome,
  });
  storage.write('appendMetaBoundaryAction', (db) => {
    db.prepare(`
      INSERT INTO meta_boundary_actions
        (id, tenantId, boundaryType, boundaryClass, direction, targetLabel, validationState, effectClass, requestJson, responseJson, createdAt, ledgerHash)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      params.tenantId,
      params.boundaryType,
      params.boundaryClass,
      params.direction,
      params.targetLabel,
      params.outcome,
      params.boundaryClass,
      requestJson,
      resultJson,
      createdAt,
      ledgerHash,
    );
  });
  return { id, tenantId: params.tenantId, boundaryType: params.boundaryType, boundaryClass: params.boundaryClass, direction: params.direction, targetLabel: params.targetLabel, requestJson, resultJson, outcome: params.outcome, actorId: params.userId, createdAt, ledgerHash };
}

export function createMetaScheduledJob(params: {
  tenantId: string;
  jobType: string;
  scheduleKey: string;
  timezone: string;
  runAt: string;
  dedupeKey: string;
  payload?: Record<string, unknown>;
  workflowId?: string | null;
  nextRunAt?: string | null;
  retryAfter?: string | null;
}): MetaScheduledJobRecord {
  const storage = getGovernanceStorage();
  const record: MetaScheduledJobRecord = {
    id: scheduledJobId(),
    tenantId: params.tenantId,
    jobType: params.jobType,
    workflowId: params.workflowId ?? null,
    scheduleKey: params.scheduleKey,
    timezone: params.timezone,
    status: 'SCHEDULED',
    runAt: params.runAt,
    nextRunAt: params.nextRunAt ?? null,
    retryAfter: params.retryAfter ?? null,
    dedupeKey: params.dedupeKey,
    payloadJson: JSON.stringify(params.payload ?? {}),
    leaseToken: null,
    leasedAt: null,
    completedAt: null,
  };
  storage.write('createMetaScheduledJob', (db) => {
    const createdAt = nowIso();
    db.prepare(`
      INSERT INTO meta_scheduled_jobs
        (id, tenantId, jobType, workflowId, scheduleKey, timezone, status, runAt, nextRunAt, retryAfter, missedRunPolicy, payloadJson, lastResultJson, leaseOwner, leaseExpiresAt, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'retry_once', ?, NULL, NULL, NULL, ?, ?)
    `).run(
      record.id,
      record.tenantId,
      record.jobType,
      record.workflowId,
      record.scheduleKey,
      record.timezone,
      record.status,
      record.runAt,
      record.nextRunAt,
      record.retryAfter,
      record.payloadJson,
      createdAt,
      createdAt,
    );
  });
  return record;
}

export function leaseDueMetaScheduledJobs(now = nowIso()): MetaScheduledJobRecord[] {
  const storage = getGovernanceStorage();
  return storage.transaction('leaseDueMetaScheduledJobs', (db) => {
    const due = db.prepare(`
      SELECT
        id,
        tenantId,
        jobType,
        workflowId,
        scheduleKey,
        timezone,
        status,
        runAt,
        nextRunAt,
        retryAfter,
        scheduleKey as dedupeKey,
        payloadJson,
        leaseOwner as leaseToken,
        updatedAt as leasedAt,
        NULL as completedAt
      FROM meta_scheduled_jobs
      WHERE status = 'SCHEDULED' AND runAt <= ?
      ORDER BY runAt ASC, id ASC
    `).all(now) as unknown as MetaScheduledJobRecord[];
    const leasedAt = nowIso();
    return due.map((row) => {
      const leaseToken = `${row.id}:${leasedAt}`;
      db.prepare(`
        UPDATE meta_scheduled_jobs
        SET status = 'LEASED', leaseOwner = ?, leaseExpiresAt = ?, updatedAt = ?
        WHERE id = ?
      `).run(leaseToken, leasedAt, leasedAt, row.id);
      return { ...row, status: 'LEASED', leaseToken, leasedAt };
    });
  });
}

export function completeMetaScheduledJob(jobId: string, nextRunAt?: string | null): void {
  getGovernanceStorage().write('completeMetaScheduledJob', (db) => {
    db.prepare(`
      UPDATE meta_scheduled_jobs
      SET status = ?, runAt = CASE WHEN ? IS NOT NULL THEN ? ELSE runAt END,
          nextRunAt = ?, leaseOwner = NULL, leaseExpiresAt = NULL, updatedAt = ?
      WHERE id = ?
    `).run(
      nextRunAt ? 'SCHEDULED' : 'COMPLETED',
      nextRunAt ?? null,
      nextRunAt ?? null,
      nextRunAt ?? null,
      nowIso(),
      jobId,
    );
  });
}

export function appendMetaSecretAccess(params: {
  secretPath: string;
  accessType: string;
  actorId: string;
  outcome: string;
  summaryPlain: string;
  rotationFrom?: string | null;
  rotationTo?: string | null;
}): MetaSecretAccessRecord {
  const storage = getGovernanceStorage();
  const record: MetaSecretAccessRecord = {
    id: secretAccessEventId(),
    secretPath: params.secretPath,
    accessType: params.accessType,
    actorId: params.actorId,
    outcome: params.outcome,
    summaryPlain: params.summaryPlain,
    rotationFrom: params.rotationFrom ?? null,
    rotationTo: params.rotationTo ?? null,
    createdAt: nowIso(),
  };
  storage.write('appendMetaSecretAccess', (db) => {
    db.prepare(`
      INSERT INTO meta_secret_access_events
        (id, secretPath, accessType, actorId, outcome, summaryPlain, rotationFrom, rotationTo, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      record.id,
      record.secretPath,
      record.accessType,
      record.actorId,
      record.outcome,
      record.summaryPlain,
      record.rotationFrom,
      record.rotationTo,
      record.createdAt,
    );
  });
  return record;
}

export function createMetaRuntimeSnapshot(params: {
  tenantScope: string;
  snapshotType: string;
  runtimeEdition: string;
  buildId: string;
  runtimeHash: string;
  schemaVersion: string;
  sourcePath: string;
  snapshotPath: string;
}): MetaRuntimeSnapshotRecord {
  const storage = getGovernanceStorage();
  mkdirSync(dirname(params.snapshotPath), { recursive: true });
  if (existsSync(params.sourcePath)) {
    const sourceIsFile = !existsSync(join(params.sourcePath, '.'));
    if (sourceIsFile) {
      copyFileSync(params.sourcePath, params.snapshotPath);
    } else {
      cpSync(params.sourcePath, params.snapshotPath, { recursive: true, force: true });
    }
  } else {
    storage.reject('createMetaRuntimeSnapshot', `Snapshot source path is missing: ${params.sourcePath}`);
  }
  const record: MetaRuntimeSnapshotRecord = {
    id: runtimeSnapshotId(),
    tenantScope: params.tenantScope,
    snapshotType: params.snapshotType,
    runtimeEdition: params.runtimeEdition,
    buildId: params.buildId,
    runtimeHash: params.runtimeHash,
    schemaVersion: params.schemaVersion,
    snapshotPath: params.snapshotPath,
    integrityHash: sha256OfPath(params.snapshotPath),
    status: 'CREATED',
    createdAt: nowIso(),
    restoredAt: null,
    restoreValidatedAt: null,
  };
  storage.write('createMetaRuntimeSnapshot', (db) => {
    db.prepare(`
      INSERT INTO meta_runtime_snapshots
        (id, tenantScope, snapshotType, runtimeEdition, buildId, runtimeHash, schemaVersion, snapshotPath, integrityHash, status, createdAt, restoredAt, restoreValidatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      record.id,
      record.tenantScope,
      record.snapshotType,
      record.runtimeEdition,
      record.buildId,
      record.runtimeHash,
      record.schemaVersion,
      record.snapshotPath,
      record.integrityHash,
      record.status,
      record.createdAt,
      record.restoredAt,
      record.restoreValidatedAt,
    );
  });
  return record;
}

export function markMetaRuntimeSnapshotRestored(snapshotId: string): MetaRuntimeSnapshotRecord {
  const storage = getGovernanceStorage();
  return storage.transaction('markMetaRuntimeSnapshotRestored', (db) => {
    const row = db.prepare('SELECT * FROM meta_runtime_snapshots WHERE id = ?').get(snapshotId) as MetaRuntimeSnapshotRecord | undefined;
    if (!row) {
      throw new Error(`FAIL_CLOSED: Runtime snapshot not found: ${snapshotId}`);
    }
    const integrityHash = sha256OfPath(row.snapshotPath);
    if (integrityHash !== row.integrityHash) {
      throw new Error(`FAIL_CLOSED: Runtime snapshot integrity mismatch for ${snapshotId}`);
    }
    const restoredAt = nowIso();
    db.prepare(`
      UPDATE meta_runtime_snapshots
      SET status = 'RESTORED', restoredAt = ?, restoreValidatedAt = ?
      WHERE id = ?
    `).run(restoredAt, restoredAt, snapshotId);
    return { ...row, status: 'RESTORED', restoredAt, restoreValidatedAt: restoredAt };
  });
}

export function verifyMetaRuntimeSnapshotIntegrity(snapshotId: string): MetaRuntimeSnapshotRecord {
  return getGovernanceStorage().read('verifyMetaRuntimeSnapshotIntegrity', (db) => {
    const row = db.prepare('SELECT * FROM meta_runtime_snapshots WHERE id = ?').get(snapshotId) as MetaRuntimeSnapshotRecord | undefined;
    if (!row) {
      throw new Error(`FAIL_CLOSED: Runtime snapshot not found: ${snapshotId}`);
    }
    if (sha256OfPath(row.snapshotPath) !== row.integrityHash) {
      throw new Error(`FAIL_CLOSED: Runtime snapshot integrity mismatch for ${snapshotId}`);
    }
    return row;
  });
}

export function appendMetaHardwareSafety(params: {
  tenantId: string;
  userId: string;
  deviceClass: string;
  actionType: string;
  readinessState: string;
  outcome: HardwareSafetyOutcome;
  reasonPlain: string;
}): MetaHardwareSafetyRecord {
  const storage = getGovernanceStorage();
  const id = hardwareSafetyEventId();
  const createdAt = nowIso();
  const ledgerHash = appendMetaLedger(params.tenantId, params.userId, 'meta.hardware-safety', {
    hardwareSafetyEventId: id,
    deviceClass: params.deviceClass,
    actionType: params.actionType,
    outcome: params.outcome,
  });
  storage.write('appendMetaHardwareSafety', (db) => {
    db.prepare(`
      INSERT INTO meta_hardware_safety_events
        (id, tenantId, deviceClass, actionType, readinessState, outcome, confirmationRequired, summaryPlain, requestJson, createdAt, ledgerHash)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      params.tenantId,
      params.deviceClass,
      params.actionType,
      params.readinessState,
      params.outcome,
      params.outcome === 'CONFIRM_REQUIRED' ? 1 : 0,
      params.reasonPlain,
      JSON.stringify({ actorId: params.userId }),
      createdAt,
      ledgerHash,
    );
  });
  return { id, tenantId: params.tenantId, deviceClass: params.deviceClass, actionType: params.actionType, readinessState: params.readinessState, outcome: params.outcome, reasonPlain: params.reasonPlain, actorId: params.userId, createdAt, ledgerHash };
}

export function appendMetaEconomicAssessment(params: {
  tenantId: string;
  userId: string;
  subjectType: string;
  subjectId: string;
  classification: EconomicClassification;
  detailPlain: string;
  bomCost?: number | null;
  toolingCost?: number | null;
  unitRevenue?: number | null;
  grossMargin?: number | null;
}): MetaEconomicAssessmentRecord {
  const storage = getGovernanceStorage();
  const id = economicAssessmentId();
  const createdAt = nowIso();
  const ledgerHash = appendMetaLedger(params.tenantId, params.userId, 'meta.economic', {
    economicAssessmentId: id,
    subjectType: params.subjectType,
    subjectId: params.subjectId,
    classification: params.classification,
  });
  storage.write('appendMetaEconomicAssessment', (db) => {
    db.prepare(`
      INSERT INTO meta_economic_assessments
        (id, tenantId, subjectType, subjectId, classification, bomCost, toolingCost, unitRevenue, unitMargin, summaryPlain, assumptionsJson, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?)
    `).run(
      id,
      params.tenantId,
      params.subjectType,
      params.subjectId,
      params.classification,
      params.bomCost ?? null,
      params.toolingCost ?? null,
      params.unitRevenue ?? null,
      params.grossMargin ?? null,
      params.detailPlain,
      createdAt,
    );
  });
  return { id, tenantId: params.tenantId, subjectType: params.subjectType, subjectId: params.subjectId, classification: params.classification, bomCost: params.bomCost ?? null, toolingCost: params.toolingCost ?? null, unitRevenue: params.unitRevenue ?? null, grossMargin: params.grossMargin ?? null, detailPlain: params.detailPlain, createdAt, ledgerHash };
}

export function appendMetaLearningBoundary(params: {
  tenantId: string;
  sourceType: string;
  sourceLabel: string;
  recordType: string;
  status: LearningBoundaryStatus;
  confidence: number;
  payload: Record<string, unknown>;
  reversibleToken?: string | null;
}): MetaLearningBoundaryRecord {
  const storage = getGovernanceStorage();
  const createdAt = nowIso();
  const updatedAt = createdAt;
  const record: MetaLearningBoundaryRecord = {
    id: learningBoundaryId(),
    tenantId: params.tenantId,
    sourceType: params.sourceType,
    sourceLabel: params.sourceLabel,
    recordType: params.recordType,
    status: params.status,
    confidence: params.confidence,
    payloadJson: JSON.stringify(params.payload ?? {}),
    reversibleToken: params.reversibleToken ?? null,
    createdAt,
    updatedAt,
  };
  storage.write('appendMetaLearningBoundary', (db) => {
    db.prepare(`
      INSERT INTO meta_learning_boundary_records
        (id, tenantId, sourceType, sourceLabel, recordType, status, confidenceScore, affectsJson, reversible, payloadJson, reversalRef, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?)
    `).run(
      record.id,
      record.tenantId,
      record.sourceType,
      record.sourceLabel,
      record.recordType,
      record.status,
      record.confidence,
      record.reversibleToken ? 1 : 0,
      record.payloadJson,
      record.reversibleToken,
      record.createdAt,
      record.updatedAt,
    );
  });
  return record;
}

export function listAcceptedRoutingLearning(tenantId: string, limit = 500): MetaLearningBoundaryRecord[] {
  return getGovernanceStorage().read('listAcceptedRoutingLearning', (db) => (
    db.prepare(`SELECT * FROM meta_learning_boundary_records
      WHERE tenantId = ? AND status = 'ACCEPTED' AND recordType = 'routing_outcome'
      ORDER BY createdAt DESC LIMIT ?`).all(tenantId, Math.max(1, Math.min(limit, 2000))) as unknown as MetaLearningBoundaryRecord[]
  ));
}

export function listActiveMetaWorkflows(): MetaWorkflowInstanceRecord[] {
  return getGovernanceStorage().read('listActiveMetaWorkflows', (db) => (
    db.prepare(`
      SELECT * FROM meta_workflow_instances
      WHERE status IN ('ACTIVE', 'PAUSED', 'BLOCKED')
      ORDER BY updatedAt DESC
    `).all() as unknown as MetaWorkflowInstanceRecord[]
  ));
}

export function listMetaScheduledJobs(): MetaScheduledJobRecord[] {
  return getGovernanceStorage().read('listMetaScheduledJobs', (db) => (
    db.prepare(`
      SELECT
        id,
        tenantId,
        jobType,
        workflowId,
        scheduleKey,
        timezone,
        status,
        runAt,
        nextRunAt,
        retryAfter,
        scheduleKey as dedupeKey,
        payloadJson,
        leaseOwner as leaseToken,
        updatedAt as leasedAt,
        CASE WHEN status = 'COMPLETED' THEN updatedAt ELSE NULL END as completedAt
      FROM meta_scheduled_jobs
      ORDER BY runAt ASC, id ASC
    `).all() as unknown as MetaScheduledJobRecord[]
  ));
}

export function listRecentMetaSystemEvents(limit = 50): MetaSystemEventRecord[] {
  const requestedLimit = Number(limit);
  const boundedLimit = Number.isFinite(requestedLimit) ? Math.max(1, Math.min(Math.trunc(requestedLimit), 200)) : 50;
  return getGovernanceStorage().read('listRecentMetaSystemEvents', (db) => (
    db.prepare('SELECT * FROM meta_system_events ORDER BY createdAt DESC, id DESC LIMIT ?').all(boundedLimit) as unknown as MetaSystemEventRecord[]
  ));
}

export function listRecoveryAttentionItems(): Array<{ workflowId: string; status: string; currentStep: string; updatedAt: string }> {
  return getGovernanceStorage().read('listRecoveryAttentionItems', (db) => (
    db.prepare(`
      SELECT id as workflowId, status, currentStep, updatedAt
      FROM meta_workflow_instances
      WHERE status IN ('PAUSED', 'BLOCKED', 'FAILED')
      ORDER BY updatedAt DESC
    `).all() as Array<{ workflowId: string; status: string; currentStep: string; updatedAt: string }>
  ));
}
