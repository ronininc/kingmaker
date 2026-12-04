import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { canonicalJson } from '../utils/canonical-json.js';
import { sha256 } from '../utils/hashing.js';
import { getGovernanceStorage, withGovernedMutation } from '../storage/db.js';
import { signGovernedPayload, verifyGovernedPayload } from './key-hierarchy.js';
import {
  listBackupSummaries,
  listClientConfigurations,
  inspectClientSafeBackup,
  removeClientSafeRestoreTarget,
  restoreClientSafeBackup,
} from './distribution-layer.js';

export type RecoveryEnvironment = 'TEST' | 'STAGING' | 'PRODUCTION';
export type RecoveryPolicyStatus = 'ACTIVE' | 'SUPERSEDED' | 'REVOKED';
export type RecoveryDrillStatus = 'QUALIFIED' | 'BLOCKED';

interface RecoveryPolicyRow {
  id: string;
  tenantId: string;
  clientId: string;
  environment: RecoveryEnvironment;
  rpoMs: number;
  rtoMs: number;
  approvedBy: string;
  approvalReasonDigest: string;
  approvalKeyId: string;
  approvalSignature: string;
  approvedAt: string;
  expiresAt: string;
  status: RecoveryPolicyStatus;
  revokedAt: string | null;
  auditEventId: string;
}

interface RecoveryDrillRow {
  id: string;
  policyId: string;
  tenantId: string;
  clientId: string;
  environment: RecoveryEnvironment;
  backupId: string;
  backupCreatedAt: string;
  startedAt: string;
  completedAt: string;
  backupAgeMs: number;
  restoreDurationMs: number;
  integrityVerified: number;
  restoreTargetDigest: string | null;
  status: RecoveryDrillStatus;
  blockerCodesJson: string;
  requestedBy: string;
  auditEventId: string;
}

export interface RecoveryObjectivePolicy {
  id: string;
  tenantId: string;
  clientId: string;
  environment: RecoveryEnvironment;
  rpoSeconds: number;
  rtoSeconds: number;
  approvedBy: string;
  approvalReasonDigest: string;
  approvalKeyId: string;
  approvedAt: string;
  expiresAt: string;
  status: RecoveryPolicyStatus;
  revokedAt: string | null;
  signatureVerified: boolean;
  auditEventId: string;
}

export interface RecoveryQualificationDrill {
  id: string;
  policyId: string;
  tenantId: string;
  clientId: string;
  environment: RecoveryEnvironment;
  backupId: string;
  backupCreatedAt: string;
  startedAt: string;
  completedAt: string;
  backupAgeMs: number;
  restoreDurationMs: number;
  integrityVerified: boolean;
  restoreTargetDigest: string | null;
  restoreTargetPath: string | null;
  status: RecoveryDrillStatus;
  blockerCodes: string[];
  requestedBy: string;
  auditEventId: string;
}

export interface RecoveryQualificationStatus {
  tenantId: string;
  clientId: string;
  environment: RecoveryEnvironment;
  policy: RecoveryObjectivePolicy | null;
  latestDrill: RecoveryQualificationDrill | null;
  objectiveApprovalValid: boolean;
  latestDrillQualified: boolean;
  productionRecoveryObjectivesApproved: boolean;
  productionRecoveryQualified: boolean;
  blockers: string[];
  disclosure: string;
}

const MAX_OBJECTIVE_SECONDS = 7 * 24 * 60 * 60;
const SAFE_SCOPE_ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;

function requireScopeId(value: unknown, label: string): string {
  const normalized = String(value ?? '').trim();
  if (!SAFE_SCOPE_ID.test(normalized)) throw new Error(`FAIL_CLOSED: ${label} is invalid.`);
  return normalized;
}

function requireOperator(value: unknown): string {
  const normalized = String(value ?? '').trim();
  if (!normalized || normalized.length > 200) throw new Error('FAIL_CLOSED: ROOT operator identity is required.');
  return normalized;
}

function requireRootAuthority(value: unknown): void {
  if (value !== 'ROOT') throw new Error('FAIL_CLOSED: recovery objective and drill mutations require ROOT authority.');
}

function requireEnvironment(value: unknown): RecoveryEnvironment {
  if (value === 'TEST' || value === 'STAGING' || value === 'PRODUCTION') return value;
  throw new Error('FAIL_CLOSED: recovery environment must be TEST, STAGING, or PRODUCTION.');
}

function objectiveMs(seconds: unknown, label: string): number {
  const value = Number(seconds);
  if (!Number.isInteger(value) || value < 1 || value > MAX_OBJECTIVE_SECONDS) {
    throw new Error(`FAIL_CLOSED: ${label} must be an integer from 1 to ${MAX_OBJECTIVE_SECONDS} seconds.`);
  }
  return value * 1_000;
}

function policyApprovalPayload(row: Omit<RecoveryPolicyRow, 'approvalKeyId' | 'approvalSignature' | 'status' | 'revokedAt' | 'auditEventId'>): string {
  return canonicalJson({
    domain: 'solomon.recovery-objectives.v1',
    id: row.id,
    tenantId: row.tenantId,
    clientId: row.clientId,
    environment: row.environment,
    rpoMs: row.rpoMs,
    rtoMs: row.rtoMs,
    approvedBy: row.approvedBy,
    approvalReasonDigest: row.approvalReasonDigest,
    approvedAt: row.approvedAt,
    expiresAt: row.expiresAt,
  });
}

function approvalPayloadFromRow(row: RecoveryPolicyRow): string {
  return policyApprovalPayload(row);
}

function signatureVerified(row: RecoveryPolicyRow): boolean {
  return verifyGovernedPayload(
    'root_authority/system',
    approvalPayloadFromRow(row),
    row.approvalSignature,
    row.approvalKeyId,
  );
}

function mapPolicy(row: RecoveryPolicyRow): RecoveryObjectivePolicy {
  return {
    id: row.id,
    tenantId: row.tenantId,
    clientId: row.clientId,
    environment: row.environment,
    rpoSeconds: row.rpoMs / 1_000,
    rtoSeconds: row.rtoMs / 1_000,
    approvedBy: row.approvedBy,
    approvalReasonDigest: row.approvalReasonDigest,
    approvalKeyId: row.approvalKeyId,
    approvedAt: row.approvedAt,
    expiresAt: row.expiresAt,
    status: row.status,
    revokedAt: row.revokedAt,
    signatureVerified: signatureVerified(row),
    auditEventId: row.auditEventId,
  };
}

function mapDrill(row: RecoveryDrillRow, restoreTargetPath: string | null = null): RecoveryQualificationDrill {
  return {
    id: row.id,
    policyId: row.policyId,
    tenantId: row.tenantId,
    clientId: row.clientId,
    environment: row.environment,
    backupId: row.backupId,
    backupCreatedAt: row.backupCreatedAt,
    startedAt: row.startedAt,
    completedAt: row.completedAt,
    backupAgeMs: row.backupAgeMs,
    restoreDurationMs: row.restoreDurationMs,
    integrityVerified: row.integrityVerified === 1,
    restoreTargetDigest: row.restoreTargetDigest,
    restoreTargetPath,
    status: row.status,
    blockerCodes: JSON.parse(row.blockerCodesJson) as string[],
    requestedBy: row.requestedBy,
    auditEventId: row.auditEventId,
  };
}

function configuredClientTenant(clientId: string): string | null {
  return listClientConfigurations().find((entry) => entry.clientId === clientId)?.tenantId ?? null;
}

function activePolicyRow(tenantId: string, clientId: string, environment: RecoveryEnvironment): RecoveryPolicyRow | null {
  return getGovernanceStorage().read('operationalRecovery.activePolicy', (db) => (
    db.prepare(`SELECT * FROM recovery_objective_policies
      WHERE tenantId=? AND clientId=? AND environment=? AND status='ACTIVE'
      ORDER BY approvedAt DESC,id DESC LIMIT 1`).get(tenantId, clientId, environment) as RecoveryPolicyRow | undefined
  )) ?? null;
}

function validatedActivePolicy(tenantId: string, clientId: string, environment: RecoveryEnvironment, at = new Date()): RecoveryPolicyRow {
  const row = activePolicyRow(tenantId, clientId, environment);
  if (!row) throw new Error('FAIL_CLOSED: no active recovery objective policy exists for this tenant, client, and environment.');
  if (!signatureVerified(row)) throw new Error('FAIL_CLOSED: recovery objective approval signature is invalid.');
  const expiresAt = Date.parse(row.expiresAt);
  if (!Number.isFinite(expiresAt) || expiresAt <= at.getTime()) throw new Error('FAIL_CLOSED: recovery objective approval is expired.');
  if (configuredClientTenant(clientId) !== tenantId) throw new Error('FAIL_CLOSED: recovery objective client is not bound to this tenant.');
  return row;
}

export function approveRecoveryObjectives(input: {
  tenantId: string;
  clientId: string;
  environment: RecoveryEnvironment;
  rpoSeconds: number;
  rtoSeconds: number;
  approvedBy: string;
  authorityRole: string;
  rationale: string;
  expiresAt: string;
}): RecoveryObjectivePolicy {
  const tenantId = requireScopeId(input.tenantId, 'tenantId');
  const clientId = requireScopeId(input.clientId, 'clientId');
  const environment = requireEnvironment(input.environment);
  const approvedBy = requireOperator(input.approvedBy);
  requireRootAuthority(input.authorityRole);
  const rationale = String(input.rationale ?? '').trim();
  if (rationale.length < 12 || rationale.length > 2_000) {
    throw new Error('FAIL_CLOSED: recovery objective approval requires a 12-2000 character rationale.');
  }
  if (configuredClientTenant(clientId) !== tenantId) {
    throw new Error('FAIL_CLOSED: recovery objective client is not bound to this tenant.');
  }
  const approvedAt = new Date().toISOString();
  const expiresAtMs = Date.parse(input.expiresAt);
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.parse(approvedAt)) {
    throw new Error('FAIL_CLOSED: recovery objective approval expiry must be in the future.');
  }
  const unsigned = {
    id: randomUUID(),
    tenantId,
    clientId,
    environment,
    rpoMs: objectiveMs(input.rpoSeconds, 'rpoSeconds'),
    rtoMs: objectiveMs(input.rtoSeconds, 'rtoSeconds'),
    approvedBy,
    approvalReasonDigest: sha256(rationale),
    approvedAt,
    expiresAt: new Date(expiresAtMs).toISOString(),
  };
  const signed = signGovernedPayload('root_authority/system', policyApprovalPayload(unsigned));
  const mutation = withGovernedMutation({
    tenantId,
    userId: approvedBy,
    mutationType: 'RECOVERY_OBJECTIVES_APPROVED',
    entityType: 'recovery_objective_policy',
    entityId: unsigned.id,
    operation: 'operationalRecovery.approveObjectives',
    payload: {
      policyId: unsigned.id,
      clientId,
      environment,
      rpoMs: unsigned.rpoMs,
      rtoMs: unsigned.rtoMs,
      approvalReasonDigest: unsigned.approvalReasonDigest,
      approvalKeyId: signed.keyId,
      rawRationaleIncluded: false,
    },
  }, (db, proof) => {
    db.prepare(`UPDATE recovery_objective_policies SET status='SUPERSEDED',revokedAt=?
      WHERE tenantId=? AND clientId=? AND environment=? AND status='ACTIVE'`).run(approvedAt, tenantId, clientId, environment);
    db.prepare(`INSERT INTO recovery_objective_policies
      (id,tenantId,clientId,environment,rpoMs,rtoMs,approvedBy,approvalReasonDigest,approvalKeyId,
       approvalSignature,approvedAt,expiresAt,status,revokedAt,auditEventId)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      unsigned.id, tenantId, clientId, environment, unsigned.rpoMs, unsigned.rtoMs, approvedBy,
      unsigned.approvalReasonDigest, signed.keyId, signed.signature, approvedAt, unsigned.expiresAt,
      'ACTIVE', null, proof.eventId,
    );
    return db.prepare('SELECT * FROM recovery_objective_policies WHERE id=?').get(unsigned.id) as unknown as RecoveryPolicyRow;
  });
  return mapPolicy(mutation.result);
}

export function revokeRecoveryObjectives(input: {
  policyId: string;
  tenantId: string;
  revokedBy: string;
  authorityRole: string;
  rationale: string;
}): RecoveryObjectivePolicy {
  const policyId = requireScopeId(input.policyId, 'policyId');
  const tenantId = requireScopeId(input.tenantId, 'tenantId');
  const revokedBy = requireOperator(input.revokedBy);
  requireRootAuthority(input.authorityRole);
  const rationale = String(input.rationale ?? '').trim();
  if (rationale.length < 12 || rationale.length > 2_000) throw new Error('FAIL_CLOSED: recovery objective revocation requires a 12-2000 character rationale.');
  const revokedAt = new Date().toISOString();
  const mutation = withGovernedMutation({
    tenantId,
    userId: revokedBy,
    mutationType: 'RECOVERY_OBJECTIVES_REVOKED',
    entityType: 'recovery_objective_policy',
    entityId: policyId,
    operation: 'operationalRecovery.revokeObjectives',
    payload: { policyId, rationaleDigest: sha256(rationale), rawRationaleIncluded: false },
  }, (db) => {
    const result = db.prepare(`UPDATE recovery_objective_policies SET status='REVOKED',revokedAt=?
      WHERE id=? AND tenantId=? AND status='ACTIVE'`).run(revokedAt, policyId, tenantId);
    if (Number(result.changes) !== 1) throw new Error('active recovery objective policy not found');
    return db.prepare('SELECT * FROM recovery_objective_policies WHERE id=?').get(policyId) as unknown as RecoveryPolicyRow;
  });
  return mapPolicy(mutation.result);
}

function persistDrill(input: Omit<RecoveryDrillRow, 'auditEventId'> & { failureDigest: string | null }): RecoveryDrillRow {
  return withGovernedMutation({
    tenantId: input.tenantId,
    userId: input.requestedBy,
    mutationType: 'RECOVERY_QUALIFICATION_DRILL_RECORDED',
    entityType: 'recovery_qualification_drill',
    entityId: input.id,
    operation: 'operationalRecovery.recordDrill',
    payload: {
      drillId: input.id,
      policyId: input.policyId,
      clientId: input.clientId,
      environment: input.environment,
      backupId: input.backupId,
      backupAgeMs: input.backupAgeMs,
      restoreDurationMs: input.restoreDurationMs,
      integrityVerified: input.integrityVerified === 1,
      restoreTargetDigest: input.restoreTargetDigest,
      status: input.status,
      blockerCodes: JSON.parse(input.blockerCodesJson),
      failureDigest: input.failureDigest,
      rawFailureIncluded: false,
      rawRestorePathIncluded: false,
    },
  }, (db, proof) => {
    db.prepare(`INSERT INTO recovery_qualification_drills
      (id,policyId,tenantId,clientId,environment,backupId,backupCreatedAt,startedAt,completedAt,
       backupAgeMs,restoreDurationMs,integrityVerified,restoreTargetDigest,status,blockerCodesJson,
       requestedBy,auditEventId) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      input.id, input.policyId, input.tenantId, input.clientId, input.environment, input.backupId,
      input.backupCreatedAt, input.startedAt, input.completedAt, input.backupAgeMs,
      input.restoreDurationMs, input.integrityVerified, input.restoreTargetDigest, input.status,
      input.blockerCodesJson, input.requestedBy, proof.eventId,
    );
    return db.prepare('SELECT * FROM recovery_qualification_drills WHERE id=?').get(input.id) as unknown as RecoveryDrillRow;
  }).result;
}

export function runRecoveryQualificationDrill(input: {
  tenantId: string;
  clientId: string;
  environment: RecoveryEnvironment;
  backupId: string;
  requestedBy: string;
  authorityRole: string;
}): RecoveryQualificationDrill {
  const tenantId = requireScopeId(input.tenantId, 'tenantId');
  const clientId = requireScopeId(input.clientId, 'clientId');
  const environment = requireEnvironment(input.environment);
  const backupId = requireScopeId(input.backupId, 'backupId');
  const requestedBy = requireOperator(input.requestedBy);
  requireRootAuthority(input.authorityRole);
  const policy = validatedActivePolicy(tenantId, clientId, environment);
  const backup = listBackupSummaries().find((entry) => entry.backupId === backupId);
  if (!backup || backup.clientId !== clientId) throw new Error('FAIL_CLOSED: backup is not bound to the approved recovery client.');

  const drillId = randomUUID();
  const started = new Date();
  const startedAt = started.toISOString();
  const recoveryStarted = performance.now();
  let authoritativeBackupCreatedAt = backup.createdAt;
  let backupCreatedAtMs = Number.NaN;
  let failureDigest: string | null = null;
  const blockerCodes: string[] = [];
  try {
    const inspection = inspectClientSafeBackup(backupId);
    if (inspection.clientId !== clientId) throw new Error('verified backup client binding mismatch');
    authoritativeBackupCreatedAt = inspection.createdAt;
    backupCreatedAtMs = Date.parse(inspection.createdAt);
  } catch (error) {
    blockerCodes.push('BACKUP_INTEGRITY_INVALID');
    failureDigest = sha256(error instanceof Error ? error.message : String(error));
  }
  if (blockerCodes.length === 0 && !Number.isFinite(backupCreatedAtMs)) blockerCodes.push('BACKUP_TIMESTAMP_INVALID');
  else if (blockerCodes.length === 0 && backupCreatedAtMs > started.getTime() + 1_000) blockerCodes.push('BACKUP_TIMESTAMP_IN_FUTURE');
  const backupAgeMs = Number.isFinite(backupCreatedAtMs) ? Math.max(0, started.getTime() - backupCreatedAtMs) : Number.MAX_SAFE_INTEGER;
  if (blockerCodes.length === 0 && backupAgeMs > policy.rpoMs) blockerCodes.push('RPO_OBJECTIVE_MISSED');

  let restoreDurationMs = 0;
  let integrityVerified = false;
  let restoreTargetPath: string | null = null;
  if (blockerCodes.length === 0) {
    try {
      const restored = restoreClientSafeBackup({
        backupId,
        restoreTargetName: `recovery-drill-${drillId}`,
      });
      restoreDurationMs = Math.max(0, Math.ceil(performance.now() - recoveryStarted));
      integrityVerified = restored.restoredAt !== null && Boolean(restored.restoreTargetPath);
      restoreTargetPath = restored.restoreTargetPath ?? null;
      if (!integrityVerified) blockerCodes.push('RESTORE_INTEGRITY_UNPROVEN');
      if (restoreDurationMs > policy.rtoMs) blockerCodes.push('RTO_OBJECTIVE_MISSED');
    } catch (error) {
      restoreDurationMs = Math.max(0, Math.ceil(performance.now() - recoveryStarted));
      blockerCodes.push('RESTORE_FAILED');
      failureDigest = sha256(error instanceof Error ? error.message : String(error));
    }
  }

  const completedAt = new Date().toISOString();
  const status: RecoveryDrillStatus = blockerCodes.length === 0 ? 'QUALIFIED' : 'BLOCKED';
  const rowInput = {
    id: drillId,
    policyId: policy.id,
    tenantId,
    clientId,
    environment,
    backupId,
    backupCreatedAt: authoritativeBackupCreatedAt,
    startedAt,
    completedAt,
    backupAgeMs,
    restoreDurationMs,
    integrityVerified: integrityVerified ? 1 : 0,
    restoreTargetDigest: restoreTargetPath ? sha256(restoreTargetPath) : null,
    status,
    blockerCodesJson: canonicalJson(blockerCodes),
    requestedBy,
    failureDigest,
  } satisfies Omit<RecoveryDrillRow, 'auditEventId'> & { failureDigest: string | null };
  try {
    return mapDrill(persistDrill(rowInput), restoreTargetPath);
  } catch (error) {
    if (restoreTargetPath) {
      try { removeClientSafeRestoreTarget(restoreTargetPath); } catch { /* the qualification still fails closed */ }
    }
    throw error;
  }
}

export function getRecoveryQualificationStatus(input: {
  tenantId: string;
  clientId: string;
  environment: RecoveryEnvironment;
  at?: Date;
}): RecoveryQualificationStatus {
  const tenantId = requireScopeId(input.tenantId, 'tenantId');
  const clientId = requireScopeId(input.clientId, 'clientId');
  const environment = requireEnvironment(input.environment);
  const at = input.at ?? new Date();
  const policyRow = activePolicyRow(tenantId, clientId, environment);
  const policy = policyRow ? mapPolicy(policyRow) : null;
  const latestDrillRow = getGovernanceStorage().read('operationalRecovery.latestDrill', (db) => (
    db.prepare(`SELECT * FROM recovery_qualification_drills
      WHERE tenantId=? AND clientId=? AND environment=? ORDER BY completedAt DESC,id DESC LIMIT 1`)
      .get(tenantId, clientId, environment) as RecoveryDrillRow | undefined
  )) ?? null;
  const latestDrill = latestDrillRow ? mapDrill(latestDrillRow) : null;
  const blockers: string[] = [];
  if (!policy) blockers.push('RECOVERY_OBJECTIVES_NOT_APPROVED');
  else {
    if (!policy.signatureVerified) blockers.push('RECOVERY_OBJECTIVE_SIGNATURE_INVALID');
    if (policy.status !== 'ACTIVE') blockers.push('RECOVERY_OBJECTIVES_NOT_ACTIVE');
    if (!Number.isFinite(Date.parse(policy.expiresAt)) || Date.parse(policy.expiresAt) <= at.getTime()) blockers.push('RECOVERY_OBJECTIVES_EXPIRED');
    if (configuredClientTenant(clientId) !== tenantId) blockers.push('RECOVERY_CLIENT_TENANT_BINDING_INVALID');
  }
  if (!latestDrill || latestDrill.policyId !== policy?.id || latestDrill.status !== 'QUALIFIED') {
    blockers.push('CURRENT_RECOVERY_DRILL_NOT_QUALIFIED');
  }
  const objectiveApprovalValid = Boolean(policy) && !blockers.some((code) => code.startsWith('RECOVERY_OBJECTIVE') || code === 'RECOVERY_CLIENT_TENANT_BINDING_INVALID');
  const latestDrillQualified = Boolean(latestDrill && latestDrill.policyId === policy?.id && latestDrill.status === 'QUALIFIED');
  const productionRecoveryObjectivesApproved = environment === 'PRODUCTION' && objectiveApprovalValid;
  return {
    tenantId,
    clientId,
    environment,
    policy,
    latestDrill,
    objectiveApprovalValid,
    latestDrillQualified,
    productionRecoveryObjectivesApproved,
    productionRecoveryQualified: productionRecoveryObjectivesApproved && latestDrillQualified,
    blockers: [...new Set(blockers)],
    disclosure: environment === 'PRODUCTION'
      ? 'Production recovery readiness requires a current ROOT-signed objective and a qualifying drill against a fresh, integrity-verified backup. It does not prove off-site redundancy or organizational incident response by itself.'
      : 'This is a non-production recovery qualification. It proves the mechanism only and cannot approve production recovery objectives.',
  };
}
