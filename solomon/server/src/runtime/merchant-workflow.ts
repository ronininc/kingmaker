import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { getGovernanceStorage, withGovernedMutation } from '../storage/db.js';
import { buildMerchantTwin } from './merchant-twin.js';

export interface MerchantWorkflowStep { stepId: string; label: string; engine: string; approvalRequired: boolean }
type WorkflowState = 'IN_PROGRESS' | 'AWAITING_APPROVAL' | 'COMPLETED' | 'BLOCKED' | 'ROLLED_BACK';
interface WorkflowRow { id: string; tenantId: string; idempotencyKey: string; objective: string; state: WorkflowState; stepsJson: string; currentStepIndex: number; createdAt: string; updatedAt: string }
interface CheckpointRow { id: string; stepId: string; status: string; evidenceRef: string | null; summary: string; approvedBy: string | null; previousHash: string; hash: string; createdAt: string }
interface LoadedWorkflow { row: WorkflowRow; checkpoints: CheckpointRow[] }

const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const clean = (value: unknown, name: string, max = 500) => { const text = String(value ?? '').trim(); if (!text || text.length > max) throw new Error(`MERCHANT_WORKFLOW_${name}_INVALID`); return text; };

function snapshot(row: WorkflowRow, checkpoints: CheckpointRow[]) {
  const steps = JSON.parse(row.stepsJson) as MerchantWorkflowStep[];
  let chainValid = true;
  for (let index = 0; index < checkpoints.length; index += 1) {
    const checkpoint = checkpoints[index]!;
    const previousHash = index ? checkpoints[index - 1]!.hash : '0'.repeat(64);
    const expectedHash = sha(`${row.tenantId}|${row.id}|${checkpoint.stepId}|${checkpoint.status}|${checkpoint.evidenceRef ?? ''}|${checkpoint.summary}|${checkpoint.approvedBy ?? ''}|${previousHash}`);
    if (checkpoint.previousHash !== previousHash || checkpoint.hash !== expectedHash) chainValid = false;
  }
  return { workflowId: row.id, tenantId: row.tenantId, objective: row.objective, state: row.state, steps, currentStep: steps[row.currentStepIndex] ?? null, currentStepIndex: row.currentStepIndex, checkpoints, chainValid, executionAuthority: 'COORDINATION_ONLY', connectorWritesEnabled: false, financialWritesEnabled: false, updatedAt: row.updatedAt };
}

function loadInDb(db: DatabaseSync, tenantId: string, workflowId: string): LoadedWorkflow {
  const row = db.prepare('SELECT * FROM merchant_workflows WHERE tenantId = ? AND id = ?').get(tenantId, workflowId) as WorkflowRow | undefined;
  if (!row) throw new Error('MERCHANT_WORKFLOW_NOT_FOUND');
  const checkpoints = db.prepare('SELECT id, stepId, status, evidenceRef, summary, approvedBy, previousHash, hash, createdAt FROM merchant_workflow_checkpoints WHERE tenantId = ? AND workflowId = ? ORDER BY rowid').all(tenantId, workflowId) as unknown as CheckpointRow[];
  return { row, checkpoints };
}

function load(tenantId: string, workflowId: string): LoadedWorkflow {
  return getGovernanceStorage().read('getMerchantWorkflow', (db) => loadInDb(db, tenantId, workflowId));
}

export function getMerchantWorkflow(tenantId: string, workflowId: string) {
  const loaded = load(tenantId, workflowId);
  return snapshot(loaded.row, loaded.checkpoints);
}

/** Lightweight list for the Operator Console — one summary row per workflow (no checkpoint chain),
 *  newest first. Reads only. */
export function listMerchantWorkflows(tenantIdValue: string, options: { limit?: number } = {}) {
  const tenantId = clean(tenantIdValue, 'TENANT', 160);
  const limit = Math.max(1, Math.min(Number(options.limit) || 50, 200));
  return getGovernanceStorage().read('listMerchantWorkflows', (db) => {
    const rows = db.prepare(
      'SELECT id, objective, state, stepsJson, currentStepIndex, updatedAt FROM merchant_workflows WHERE tenantId = ? ORDER BY updatedAt DESC LIMIT ?',
    ).all(tenantId, limit) as unknown as Array<Pick<WorkflowRow, 'id' | 'objective' | 'state' | 'stepsJson' | 'currentStepIndex' | 'updatedAt'>>;
    const items = rows.map((r) => {
      let steps: MerchantWorkflowStep[] = [];
      try { steps = JSON.parse(r.stepsJson) as MerchantWorkflowStep[]; } catch { /* malformed → empty */ }
      return {
        workflowId: r.id, objective: r.objective, state: r.state,
        currentStepIndex: r.currentStepIndex, stepCount: steps.length,
        currentStep: steps[r.currentStepIndex]?.label ?? null,
        updatedAt: r.updatedAt,
      };
    });
    return { items };
  });
}

export function createMerchantWorkflow(params: { tenantId: string; idempotencyKey: string; objective: string; steps: MerchantWorkflowStep[] }) {
  const tenantId = clean(params.tenantId, 'TENANT', 160);
  const twin = buildMerchantTwin(tenantId);
  if (!twin.identity) throw new Error('MERCHANT_TWIN_REQUIRED');
  const key = clean(params.idempotencyKey, 'IDEMPOTENCY_KEY', 120);
  const objective = clean(params.objective, 'OBJECTIVE');
  if (!Array.isArray(params.steps) || !params.steps.length || params.steps.length > 32) throw new Error('MERCHANT_WORKFLOW_STEPS_INVALID');
  const ids = new Set<string>();
  const steps = params.steps.map((step) => {
    const stepId = clean(step.stepId, 'STEP_ID', 80);
    if (ids.has(stepId)) throw new Error('MERCHANT_WORKFLOW_DUPLICATE_STEP');
    ids.add(stepId);
    return { stepId, label: clean(step.label, 'STEP_LABEL', 160), engine: clean(step.engine, 'ENGINE', 80), approvalRequired: step.approvalRequired === true };
  });
  const now = new Date().toISOString();
  const id = `mwf_${sha(`${tenantId}:${key}`).slice(0, 24)}`;
  const loaded = withGovernedMutation({
    tenantId,
    userId: 'merchant-workflow-runtime',
    mutationType: 'MERCHANT_WORKFLOW_CREATED',
    entityType: 'merchant_workflow',
    entityId: id,
    operation: 'merchantWorkflow.create',
    payload: { idempotencyKeyDigest: sha(key), objectiveDigest: sha(objective), stepsDigest: sha(JSON.stringify(steps)), stepCount: steps.length },
  }, (db) => {
    const identity = db.prepare('SELECT tenantId FROM merchant_workflows WHERE id = ?').get(id) as { tenantId: string } | undefined;
    if (identity && identity.tenantId !== tenantId) throw new Error('TENANT_ENTITY_ID_COLLISION: merchant workflow id belongs to another tenant');
    const existing = db.prepare('SELECT * FROM merchant_workflows WHERE tenantId = ? AND idempotencyKey = ?').get(tenantId, key) as WorkflowRow | undefined;
    if (existing) {
      if (existing.objective !== objective || existing.stepsJson !== JSON.stringify(steps)) throw new Error('MERCHANT_WORKFLOW_IDEMPOTENCY_CONFLICT');
      return loadInDb(db, tenantId, existing.id);
    }
    db.prepare('INSERT INTO merchant_workflows (id, tenantId, idempotencyKey, objective, state, stepsJson, currentStepIndex, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)')
      .run(id, tenantId, key, objective, 'IN_PROGRESS', JSON.stringify(steps), now, now);
    return loadInDb(db, tenantId, id);
  }).result;
  return snapshot(loaded.row, loaded.checkpoints);
}

function appendCheckpointInDb(
  db: DatabaseSync,
  loaded: LoadedWorkflow,
  params: { tenantId: string; workflowId: string; stepId: string; status: 'COMPLETED' | 'BLOCKED'; evidenceRef: string | null; summary: string },
  approvedBy: string | null,
): LoadedWorkflow {
  const steps = JSON.parse(loaded.row.stepsJson) as MerchantWorkflowStep[];
  const previousHash = loaded.checkpoints.at(-1)?.hash ?? '0'.repeat(64);
  const now = new Date().toISOString();
  const hash = sha(`${params.tenantId}|${params.workflowId}|${params.stepId}|${params.status}|${params.evidenceRef ?? ''}|${params.summary}|${approvedBy ?? ''}|${previousHash}`);
  const id = `mwc_${hash.slice(0, 24)}`;
  const identity = db.prepare('SELECT tenantId, workflowId FROM merchant_workflow_checkpoints WHERE id = ?').get(id) as { tenantId: string; workflowId: string } | undefined;
  if (identity && (identity.tenantId !== params.tenantId || identity.workflowId !== params.workflowId)) throw new Error('TENANT_ENTITY_ID_COLLISION: merchant checkpoint id belongs to another workflow');
  const nextIndex = params.status === 'COMPLETED' ? loaded.row.currentStepIndex + 1 : loaded.row.currentStepIndex;
  const state: WorkflowState = params.status === 'BLOCKED' ? 'BLOCKED' : nextIndex >= steps.length ? 'COMPLETED' : 'IN_PROGRESS';
  db.prepare('INSERT INTO merchant_workflow_checkpoints (id, tenantId, workflowId, stepId, status, evidenceRef, summary, approvedBy, previousHash, hash, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, params.tenantId, params.workflowId, params.stepId, params.status, params.evidenceRef, params.summary, approvedBy, previousHash, hash, now);
  const updated = db.prepare('UPDATE merchant_workflows SET state = ?, currentStepIndex = ?, updatedAt = ? WHERE id = ? AND tenantId = ? AND currentStepIndex = ?')
    .run(state, nextIndex, now, params.workflowId, params.tenantId, loaded.row.currentStepIndex);
  if (updated.changes !== 1) throw new Error('MERCHANT_WORKFLOW_CONCURRENT_MUTATION');
  return loadInDb(db, params.tenantId, params.workflowId);
}

export function checkpointMerchantWorkflow(params: { tenantId: string; workflowId: string; stepId: string; status: 'COMPLETED' | 'BLOCKED'; evidenceRef?: string; summary: string }) {
  const tenantId = clean(params.tenantId, 'TENANT', 160);
  const workflowId = clean(params.workflowId, 'WORKFLOW_ID', 160);
  const stepId = clean(params.stepId, 'STEP_ID', 80);
  const summary = clean(params.summary, 'SUMMARY');
  const evidenceRef = params.evidenceRef ? clean(params.evidenceRef, 'EVIDENCE_REF', 500) : null;
  if (params.status === 'COMPLETED' && !evidenceRef) throw new Error('MERCHANT_WORKFLOW_EVIDENCE_REQUIRED');
  const outcome = withGovernedMutation({
    tenantId,
    userId: 'merchant-workflow-runtime',
    mutationType: 'MERCHANT_WORKFLOW_CHECKPOINTED',
    entityType: 'merchant_workflow',
    entityId: workflowId,
    operation: 'merchantWorkflow.checkpoint',
    payload: { stepId, status: params.status, evidenceRefDigest: evidenceRef ? sha(evidenceRef) : null, summaryDigest: sha(summary) },
  }, (db) => {
    const loaded = loadInDb(db, tenantId, workflowId);
    const steps = JSON.parse(loaded.row.stepsJson) as MerchantWorkflowStep[];
    const step = steps[loaded.row.currentStepIndex];
    if (!step || step.stepId !== stepId) throw new Error('MERCHANT_WORKFLOW_OUT_OF_ORDER');
    if (['COMPLETED', 'ROLLED_BACK'].includes(loaded.row.state)) throw new Error('MERCHANT_WORKFLOW_TERMINAL');
    if (params.status === 'COMPLETED' && step.approvalRequired && loaded.row.state !== 'AWAITING_APPROVAL') {
      const updated = db.prepare('UPDATE merchant_workflows SET state = ?, updatedAt = ? WHERE id = ? AND tenantId = ? AND currentStepIndex = ?')
        .run('AWAITING_APPROVAL', new Date().toISOString(), workflowId, tenantId, loaded.row.currentStepIndex);
      if (updated.changes !== 1) throw new Error('MERCHANT_WORKFLOW_CONCURRENT_MUTATION');
      return { approvalRequired: true, loaded: loadInDb(db, tenantId, workflowId) };
    }
    return { approvalRequired: false, loaded: appendCheckpointInDb(db, loaded, { tenantId, workflowId, stepId, status: params.status, evidenceRef, summary }, null) };
  }).result;
  if (outcome.approvalRequired) throw new Error('MERCHANT_WORKFLOW_APPROVAL_REQUIRED');
  return snapshot(outcome.loaded.row, outcome.loaded.checkpoints);
}

export function approveMerchantWorkflowStep(params: { tenantId: string; workflowId: string; stepId: string; approvedBy: string; evidenceRef: string; summary: string }) {
  const tenantId = clean(params.tenantId, 'TENANT', 160);
  const workflowId = clean(params.workflowId, 'WORKFLOW_ID', 160);
  const stepId = clean(params.stepId, 'STEP_ID', 80);
  const approvedBy = clean(params.approvedBy, 'APPROVER', 120);
  const evidenceRef = clean(params.evidenceRef, 'EVIDENCE_REF', 500);
  const summary = clean(params.summary, 'SUMMARY');
  const loaded = withGovernedMutation({
    tenantId,
    userId: approvedBy,
    mutationType: 'MERCHANT_WORKFLOW_STEP_APPROVED',
    entityType: 'merchant_workflow',
    entityId: workflowId,
    operation: 'merchantWorkflow.approveStep',
    payload: { stepId, approverDigest: sha(approvedBy), evidenceRefDigest: sha(evidenceRef), summaryDigest: sha(summary) },
  }, (db) => {
    const current = loadInDb(db, tenantId, workflowId);
    const steps = JSON.parse(current.row.stepsJson) as MerchantWorkflowStep[];
    const step = steps[current.row.currentStepIndex];
    if (!step || step.stepId !== stepId || !step.approvalRequired || current.row.state !== 'AWAITING_APPROVAL') throw new Error('MERCHANT_WORKFLOW_NOT_AWAITING_THIS_APPROVAL');
    return appendCheckpointInDb(db, current, { tenantId, workflowId, stepId, status: 'COMPLETED', evidenceRef, summary }, approvedBy);
  }).result;
  return snapshot(loaded.row, loaded.checkpoints);
}

export function rollbackMerchantWorkflow(params: { tenantId: string; workflowId: string; reason: string; approvedBy: string }) {
  const tenantId = clean(params.tenantId, 'TENANT', 160);
  const workflowId = clean(params.workflowId, 'WORKFLOW_ID', 160);
  const reason = clean(params.reason, 'ROLLBACK_REASON');
  const approvedBy = clean(params.approvedBy, 'APPROVER', 120);
  const outcome = withGovernedMutation({
    tenantId,
    userId: approvedBy,
    mutationType: 'MERCHANT_WORKFLOW_ROLLED_BACK',
    entityType: 'merchant_workflow',
    entityId: workflowId,
    operation: 'merchantWorkflow.rollback',
    payload: { reasonDigest: sha(reason), approverDigest: sha(approvedBy), externalRollbackPerformed: false },
  }, (db) => {
    const loaded = loadInDb(db, tenantId, workflowId);
    if (loaded.row.state === 'ROLLED_BACK') return { loaded, alreadyRolledBack: true };
    const previousHash = loaded.checkpoints.at(-1)?.hash ?? '0'.repeat(64);
    const stepId = (JSON.parse(loaded.row.stepsJson) as MerchantWorkflowStep[])[loaded.row.currentStepIndex]?.stepId ?? 'workflow';
    const hash = sha(`${tenantId}|${workflowId}|${stepId}|ROLLED_BACK||${reason}|${approvedBy}|${previousHash}`);
    const checkpointId = `mwc_${hash.slice(0, 24)}`;
    const identity = db.prepare('SELECT tenantId, workflowId FROM merchant_workflow_checkpoints WHERE id = ?').get(checkpointId) as { tenantId: string; workflowId: string } | undefined;
    if (identity && (identity.tenantId !== tenantId || identity.workflowId !== workflowId)) throw new Error('TENANT_ENTITY_ID_COLLISION: merchant checkpoint id belongs to another workflow');
    const now = new Date().toISOString();
    db.prepare('INSERT INTO merchant_workflow_checkpoints (id, tenantId, workflowId, stepId, status, evidenceRef, summary, approvedBy, previousHash, hash, createdAt) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)')
      .run(checkpointId, tenantId, workflowId, stepId, 'ROLLED_BACK', reason, approvedBy, previousHash, hash, now);
    const updated = db.prepare('UPDATE merchant_workflows SET state = ?, updatedAt = ? WHERE id = ? AND tenantId = ? AND state <> ?')
      .run('ROLLED_BACK', now, workflowId, tenantId, 'ROLLED_BACK');
    if (updated.changes !== 1) throw new Error('MERCHANT_WORKFLOW_CONCURRENT_MUTATION');
    return { loaded: loadInDb(db, tenantId, workflowId), alreadyRolledBack: false };
  }).result;
  const result = snapshot(outcome.loaded.row, outcome.loaded.checkpoints);
  return outcome.alreadyRolledBack ? result : { ...result, rollback: { reason, approvedBy, externalRollbackPerformed: false } };
}
