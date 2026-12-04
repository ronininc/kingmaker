import { getGovernanceStorage } from '../storage/db.js';
import { generateId } from '../utils/ids.js';

export type ExecutionStatus = 'REQUESTED' | 'APPROVAL_REQUIRED' | 'APPROVED' | 'RUNNING' | 'COMPLETED' | 'VERIFIED' | 'FAILED' | 'BLOCKED';
export type ExecutionRiskClass = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
export type ExecutionProofType = 'BUILD_LOG' | 'TEST_RESULT' | 'AUDIT_EVENT' | 'USER_CONFIRMATION' | 'CONNECTOR_RESULT' | 'FILE_ARTIFACT' | 'OUTCOME_MEASUREMENT';

export interface ExecutionPackageInput {
  tenantId?: string;
  taskId: string;
  objectiveId?: string | null;
  projectId: string;
  title: string;
  requiredInputs?: string[];
  requiredNodes?: string[];
  successCriteria?: string[];
  failureCriteria?: string[];
  proofRequirements?: ExecutionProofType[];
  rollbackPath?: string;
  requiresApproval?: boolean;
  riskClass?: ExecutionRiskClass;
}

export interface ExecutionRecord {
  executionId: string;
  tenantId: string;
  taskId: string;
  objectiveId: string | null;
  projectId: string;
  title: string;
  status: ExecutionStatus;
  riskClass: ExecutionRiskClass;
  requiredInputsJson: string;
  requiredNodesJson: string;
  successCriteriaJson: string;
  failureCriteriaJson: string;
  proofRequirementsJson: string;
  rollbackPath: string;
  requiresApproval: number;
  approvedAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  verifiedAt: string | null;
  failureReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ExecutionProofRecord {
  proofId: string;
  executionId: string;
  tenantId: string;
  proofType: ExecutionProofType;
  summary: string;
  reference: string;
  verified: number;
  createdAt: string;
}

export interface ExecutionState {
  execution: ExecutionRecord;
  proofs: ExecutionProofRecord[];
  missingProofTypes: ExecutionProofType[];
  canVerify: boolean;
  nextActionPlain: string;
}

type SqlRow = Record<string, unknown>;

function nowIso(): string {
  return new Date().toISOString();
}

function text(row: SqlRow, key: string, fallback = ''): string {
  const value = row[key];
  return typeof value === 'string' ? value : fallback;
}

function nullableText(row: SqlRow, key: string): string | null {
  const value = row[key];
  return typeof value === 'string' && value.trim() ? value : null;
}

function numberValue(row: SqlRow, key: string, fallback = 0): number {
  const value = row[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function normalizeTenantId(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) throw new Error('FAIL_CLOSED: tenantId is required for execution runtime operations.');
  return raw;
}

function normalizeRisk(value: unknown): ExecutionRiskClass {
  if (value === 'CRITICAL' || value === 'HIGH' || value === 'MEDIUM' || value === 'LOW') return value;
  return 'MEDIUM';
}

function normalizeProofType(value: unknown): ExecutionProofType {
  if (
    value === 'BUILD_LOG' ||
    value === 'TEST_RESULT' ||
    value === 'AUDIT_EVENT' ||
    value === 'USER_CONFIRMATION' ||
    value === 'CONNECTOR_RESULT' ||
    value === 'FILE_ARTIFACT' ||
    value === 'OUTCOME_MEASUREMENT'
  ) return value;
  return 'AUDIT_EVENT';
}

function parseProofRequirements(json: string): ExecutionProofType[] {
  try {
    const parsed = JSON.parse(json) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.map(normalizeProofType);
  } catch {
    return [];
  }
}

function mapExecution(row: SqlRow): ExecutionRecord {
  return {
    executionId: text(row, 'executionId'),
    tenantId: text(row, 'tenantId'),
    taskId: text(row, 'taskId'),
    objectiveId: nullableText(row, 'objectiveId'),
    projectId: text(row, 'projectId'),
    title: text(row, 'title'),
    status: text(row, 'status', 'REQUESTED') as ExecutionStatus,
    riskClass: normalizeRisk(row.riskClass),
    requiredInputsJson: text(row, 'requiredInputsJson', '[]'),
    requiredNodesJson: text(row, 'requiredNodesJson', '[]'),
    successCriteriaJson: text(row, 'successCriteriaJson', '[]'),
    failureCriteriaJson: text(row, 'failureCriteriaJson', '[]'),
    proofRequirementsJson: text(row, 'proofRequirementsJson', '[]'),
    rollbackPath: text(row, 'rollbackPath'),
    requiresApproval: numberValue(row, 'requiresApproval'),
    approvedAt: nullableText(row, 'approvedAt'),
    startedAt: nullableText(row, 'startedAt'),
    completedAt: nullableText(row, 'completedAt'),
    verifiedAt: nullableText(row, 'verifiedAt'),
    failureReason: nullableText(row, 'failureReason'),
    createdAt: text(row, 'createdAt'),
    updatedAt: text(row, 'updatedAt'),
  };
}

function mapProof(row: SqlRow): ExecutionProofRecord {
  return {
    proofId: text(row, 'proofId'),
    executionId: text(row, 'executionId'),
    tenantId: text(row, 'tenantId'),
    proofType: normalizeProofType(row.proofType),
    summary: text(row, 'summary'),
    reference: text(row, 'reference'),
    verified: numberValue(row, 'verified'),
    createdAt: text(row, 'createdAt'),
  };
}

export function ensureExecutionRuntimeSchema(): void {
  getGovernanceStorage().write('ensureExecutionRuntimeSchema', (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS solomon_execution_records (
        executionId TEXT PRIMARY KEY,
        tenantId TEXT NOT NULL,
        taskId TEXT NOT NULL,
        objectiveId TEXT,
        projectId TEXT NOT NULL,
        title TEXT NOT NULL,
        status TEXT NOT NULL,
        riskClass TEXT NOT NULL,
        requiredInputsJson TEXT NOT NULL DEFAULT '[]',
        requiredNodesJson TEXT NOT NULL DEFAULT '[]',
        successCriteriaJson TEXT NOT NULL DEFAULT '[]',
        failureCriteriaJson TEXT NOT NULL DEFAULT '[]',
        proofRequirementsJson TEXT NOT NULL DEFAULT '[]',
        rollbackPath TEXT NOT NULL DEFAULT '',
        requiresApproval INTEGER NOT NULL DEFAULT 1,
        approvedAt TEXT,
        startedAt TEXT,
        completedAt TEXT,
        verifiedAt TEXT,
        failureReason TEXT,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      )
    `);
    db.exec('CREATE INDEX IF NOT EXISTS idx_execution_records_tenant ON solomon_execution_records(tenantId, status, updatedAt DESC)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_execution_records_task ON solomon_execution_records(taskId, updatedAt DESC)');

    db.exec(`
      CREATE TABLE IF NOT EXISTS solomon_execution_proofs (
        proofId TEXT PRIMARY KEY,
        executionId TEXT NOT NULL,
        tenantId TEXT NOT NULL,
        proofType TEXT NOT NULL,
        summary TEXT NOT NULL,
        reference TEXT NOT NULL,
        verified INTEGER NOT NULL DEFAULT 0,
        createdAt TEXT NOT NULL
      )
    `);
    db.exec('CREATE INDEX IF NOT EXISTS idx_execution_proofs_execution ON solomon_execution_proofs(executionId, proofType, createdAt DESC)');
  });
}

export function createExecutionPackage(input: ExecutionPackageInput): ExecutionRecord {
  ensureExecutionRuntimeSchema();
  const timestamp = nowIso();
  const title = input.title.trim();
  if (!title) throw new Error('FAIL_CLOSED: Execution title is required.');
  if (!input.taskId.trim()) throw new Error('FAIL_CLOSED: Task ID is required.');
  if (!input.projectId.trim()) throw new Error('FAIL_CLOSED: Project ID is required.');

  const requiresApproval = input.requiresApproval ?? true;
  const record: ExecutionRecord = {
    executionId: generateId('exe'),
    tenantId: normalizeTenantId(input.tenantId),
    taskId: input.taskId,
    objectiveId: input.objectiveId ?? null,
    projectId: input.projectId,
    title,
    status: requiresApproval ? 'APPROVAL_REQUIRED' : 'REQUESTED',
    riskClass: normalizeRisk(input.riskClass),
    requiredInputsJson: JSON.stringify(input.requiredInputs ?? []),
    requiredNodesJson: JSON.stringify(input.requiredNodes ?? []),
    successCriteriaJson: JSON.stringify(input.successCriteria ?? ['Execution completes without fail-closed error.']),
    failureCriteriaJson: JSON.stringify(input.failureCriteria ?? ['Required proof missing.', 'Execution node returns failure.']),
    proofRequirementsJson: JSON.stringify(input.proofRequirements ?? ['AUDIT_EVENT', 'USER_CONFIRMATION']),
    rollbackPath: input.rollbackPath ?? 'Pause execution and restore last verified state.',
    requiresApproval: requiresApproval ? 1 : 0,
    approvedAt: null,
    startedAt: null,
    completedAt: null,
    verifiedAt: null,
    failureReason: null,
    createdAt: timestamp,
    updatedAt: timestamp,
  };

  getGovernanceStorage().transaction('createExecutionPackage', (db) => {
    db.prepare(`
      INSERT INTO solomon_execution_records
        (executionId, tenantId, taskId, objectiveId, projectId, title, status, riskClass, requiredInputsJson, requiredNodesJson, successCriteriaJson, failureCriteriaJson, proofRequirementsJson, rollbackPath, requiresApproval, approvedAt, startedAt, completedAt, verifiedAt, failureReason, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      record.executionId,
      record.tenantId,
      record.taskId,
      record.objectiveId,
      record.projectId,
      record.title,
      record.status,
      record.riskClass,
      record.requiredInputsJson,
      record.requiredNodesJson,
      record.successCriteriaJson,
      record.failureCriteriaJson,
      record.proofRequirementsJson,
      record.rollbackPath,
      record.requiresApproval,
      record.approvedAt,
      record.startedAt,
      record.completedAt,
      record.verifiedAt,
      record.failureReason,
      record.createdAt,
      record.updatedAt,
    );
  });

  return record;
}

export function approveExecution(executionId: string): ExecutionRecord {
  ensureExecutionRuntimeSchema();
  const timestamp = nowIso();
  getGovernanceStorage().transaction('approveExecution', (db) => {
    const current = db.prepare('SELECT * FROM solomon_execution_records WHERE executionId = ?').get(executionId) as SqlRow | undefined;
    if (!current) throw new Error('FAIL_CLOSED: Execution record not found.');
    const record = mapExecution(current);
    if (record.status === 'VERIFIED' || record.status === 'COMPLETED') throw new Error('FAIL_CLOSED: Completed execution cannot be re-approved.');
    db.prepare('UPDATE solomon_execution_records SET status = ?, approvedAt = ?, updatedAt = ? WHERE executionId = ?')
      .run('APPROVED', timestamp, timestamp, executionId);
  });
  return getExecutionState(executionId).execution;
}

export function startExecution(executionId: string): ExecutionRecord {
  ensureExecutionRuntimeSchema();
  const timestamp = nowIso();
  getGovernanceStorage().transaction('startExecution', (db) => {
    const current = db.prepare('SELECT * FROM solomon_execution_records WHERE executionId = ?').get(executionId) as SqlRow | undefined;
    if (!current) throw new Error('FAIL_CLOSED: Execution record not found.');
    const record = mapExecution(current);
    if (record.requiresApproval && record.status !== 'APPROVED') throw new Error('FAIL_CLOSED: Execution requires approval before start.');
    if (record.status === 'VERIFIED' || record.status === 'COMPLETED') throw new Error('FAIL_CLOSED: Completed execution cannot be restarted.');
    db.prepare('UPDATE solomon_execution_records SET status = ?, startedAt = COALESCE(startedAt, ?), updatedAt = ? WHERE executionId = ?')
      .run('RUNNING', timestamp, timestamp, executionId);
  });
  return getExecutionState(executionId).execution;
}

export function attachExecutionProof(input: {
  executionId: string;
  tenantId?: string;
  proofType: ExecutionProofType;
  summary: string;
  reference?: string;
  verified?: boolean;
}): ExecutionProofRecord {
  ensureExecutionRuntimeSchema();
  const timestamp = nowIso();
  const proof: ExecutionProofRecord = {
    proofId: generateId('prf'),
    executionId: input.executionId,
    tenantId: normalizeTenantId(input.tenantId),
    proofType: normalizeProofType(input.proofType),
    summary: input.summary.trim(),
    reference: (input.reference ?? '').trim(),
    verified: input.verified ? 1 : 0,
    createdAt: timestamp,
  };
  if (!proof.summary) throw new Error('FAIL_CLOSED: Proof summary is required.');

  getGovernanceStorage().transaction('attachExecutionProof', (db) => {
    const execution = db.prepare('SELECT * FROM solomon_execution_records WHERE executionId = ?').get(input.executionId) as SqlRow | undefined;
    if (!execution) throw new Error('FAIL_CLOSED: Execution record not found.');
    db.prepare(`
      INSERT INTO solomon_execution_proofs
        (proofId, executionId, tenantId, proofType, summary, reference, verified, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(proof.proofId, proof.executionId, proof.tenantId, proof.proofType, proof.summary, proof.reference, proof.verified, proof.createdAt);
    db.prepare('UPDATE solomon_execution_records SET updatedAt = ? WHERE executionId = ?').run(timestamp, input.executionId);
  });

  return proof;
}

export function completeExecution(executionId: string): ExecutionRecord {
  ensureExecutionRuntimeSchema();
  const timestamp = nowIso();
  getGovernanceStorage().transaction('completeExecution', (db) => {
    const current = db.prepare('SELECT * FROM solomon_execution_records WHERE executionId = ?').get(executionId) as SqlRow | undefined;
    if (!current) throw new Error('FAIL_CLOSED: Execution record not found.');
    const record = mapExecution(current);
    if (record.status !== 'RUNNING' && record.status !== 'APPROVED' && record.status !== 'REQUESTED') {
      throw new Error(`FAIL_CLOSED: Execution cannot complete from status ${record.status}.`);
    }
    db.prepare('UPDATE solomon_execution_records SET status = ?, completedAt = ?, updatedAt = ? WHERE executionId = ?')
      .run('COMPLETED', timestamp, timestamp, executionId);
  });
  return getExecutionState(executionId).execution;
}

export function verifyExecution(executionId: string): ExecutionState {
  ensureExecutionRuntimeSchema();
  const state = getExecutionState(executionId);
  if (!state.canVerify) {
    throw new Error(`FAIL_CLOSED: Execution proof incomplete. Missing: ${state.missingProofTypes.join(', ') || 'unknown'}.`);
  }
  const timestamp = nowIso();
  getGovernanceStorage().write('verifyExecution', (db) => {
    db.prepare('UPDATE solomon_execution_records SET status = ?, verifiedAt = ?, updatedAt = ? WHERE executionId = ?')
      .run('VERIFIED', timestamp, timestamp, executionId);
  });
  return getExecutionState(executionId);
}

export function failExecution(executionId: string, reason: string): ExecutionRecord {
  ensureExecutionRuntimeSchema();
  const timestamp = nowIso();
  getGovernanceStorage().write('failExecution', (db) => {
    db.prepare('UPDATE solomon_execution_records SET status = ?, failureReason = ?, updatedAt = ? WHERE executionId = ?')
      .run('FAILED', reason.trim() || 'Execution failed.', timestamp, executionId);
  });
  return getExecutionState(executionId).execution;
}

export function getExecutionState(executionId: string): ExecutionState {
  ensureExecutionRuntimeSchema();
  return getGovernanceStorage().read('getExecutionState', (db) => {
    const row = db.prepare('SELECT * FROM solomon_execution_records WHERE executionId = ?').get(executionId) as SqlRow | undefined;
    if (!row) throw new Error('FAIL_CLOSED: Execution record not found.');
    const execution = mapExecution(row);
    const proofs = (db.prepare('SELECT * FROM solomon_execution_proofs WHERE executionId = ? ORDER BY createdAt DESC').all(executionId) as SqlRow[]).map(mapProof);
    const verifiedTypes = new Set(proofs.filter((proof) => proof.verified === 1).map((proof) => proof.proofType));
    const requiredTypes = parseProofRequirements(execution.proofRequirementsJson);
    const missingProofTypes = requiredTypes.filter((type) => !verifiedTypes.has(type));
    const canVerify = execution.status === 'COMPLETED' && missingProofTypes.length === 0;
    const nextActionPlain = canVerify
      ? 'Verify execution.'
      : execution.status === 'APPROVAL_REQUIRED'
        ? 'Approve execution before start.'
        : execution.status === 'RUNNING'
          ? 'Complete execution and attach required proof.'
          : missingProofTypes.length > 0
            ? `Attach verified proof: ${missingProofTypes.join(', ')}.`
            : 'Start or continue execution.';

    return { execution, proofs, missingProofTypes, canVerify, nextActionPlain };
  });
}

export function listExecutions(tenantIdInput?: string): ExecutionRecord[] {
  ensureExecutionRuntimeSchema();
  const tenantId = normalizeTenantId(tenantIdInput);
  return getGovernanceStorage().read('listExecutions', (db) => (db.prepare(`
    SELECT * FROM solomon_execution_records
    WHERE tenantId = ?
    ORDER BY updatedAt DESC
    LIMIT 200
  `).all(tenantId) as SqlRow[]).map(mapExecution));
}
