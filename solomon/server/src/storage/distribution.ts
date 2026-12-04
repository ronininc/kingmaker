import { getGovernanceStorage } from './db.js';
import { generateId } from '../utils/ids.js';

export interface DistributionClientConfigRecord {
  clientId: string;
  displayName: string;
  tenantId: string;
  runtimeEdition: string;
  capabilitySetJson: string;
  integrationConfigJson: string;
  settingsHash: string;
  createdAt: string;
  updatedAt: string;
}

export interface DistributionInstanceRecord {
  instanceId: string;
  clientId: string;
  deploymentId: string;
  runtimeEdition: string;
  runtimeVersion: string;
  buildId: string;
  runtimeHash: string;
  healthState: string;
  systemMode: string;
  metadataJson: string;
  createdAt: string;
  lastSeenAt: string;
}

export interface DistributionDiagnosticExportRecord {
  id: string;
  clientId: string;
  requestedBy: string;
  exportPath: string;
  summaryJson: string;
  integrityHash: string;
  createdAt: string;
}

export interface DistributionBackupRecord {
  id: string;
  clientId: string;
  backupType: string;
  backupPath: string;
  manifestPath: string;
  integrityHash: string;
  status: string;
  createdAt: string;
  restoredAt: string | null;
}

export interface DistributionUsageEventRecord {
  id: string;
  tenantId: string;
  clientId: string;
  featureKey: string;
  eventType: string;
  outcome: string;
  payloadJson: string;
  createdAt: string;
}

export interface DistributionDeploymentValidationRecord {
  id: string;
  scope: string;
  scopeKey: string;
  status: string;
  summaryJson: string;
  createdAt: string;
}

function nowIso(): string {
  return new Date().toISOString();
}

export function upsertDistributionClientConfig(params: {
  clientId: string;
  displayName: string;
  tenantId: string;
  runtimeEdition: string;
  capabilitySetJson: string;
  integrationConfigJson: string;
  settingsHash: string;
}): DistributionClientConfigRecord {
  return getGovernanceStorage().transaction('upsertDistributionClientConfig', (db) => {
    const existing = db.prepare('SELECT * FROM distribution_client_configs WHERE clientId = ?').get(params.clientId) as DistributionClientConfigRecord | undefined;
    const createdAt = existing?.createdAt ?? nowIso();
    const updatedAt = nowIso();
    db.prepare(`
      INSERT OR REPLACE INTO distribution_client_configs
      (clientId, displayName, tenantId, runtimeEdition, capabilitySetJson, integrationConfigJson, settingsHash, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      params.clientId,
      params.displayName,
      params.tenantId,
      params.runtimeEdition,
      params.capabilitySetJson,
      params.integrationConfigJson,
      params.settingsHash,
      createdAt,
      updatedAt,
    );
    return {
      clientId: params.clientId,
      displayName: params.displayName,
      tenantId: params.tenantId,
      runtimeEdition: params.runtimeEdition,
      capabilitySetJson: params.capabilitySetJson,
      integrationConfigJson: params.integrationConfigJson,
      settingsHash: params.settingsHash,
      createdAt,
      updatedAt,
    };
  });
}

export function listDistributionClientConfigs(): DistributionClientConfigRecord[] {
  return getGovernanceStorage().read('listDistributionClientConfigs', (db) => (
    db.prepare('SELECT * FROM distribution_client_configs ORDER BY updatedAt DESC, clientId ASC').all() as unknown as DistributionClientConfigRecord[]
  ));
}

export function createOrUpdateDistributionInstance(params: Omit<DistributionInstanceRecord, 'createdAt' | 'lastSeenAt'> & { createdAt?: string }): DistributionInstanceRecord {
  return getGovernanceStorage().transaction('createOrUpdateDistributionInstance', (db) => {
    const existing = db.prepare('SELECT * FROM distribution_instances WHERE instanceId = ?').get(params.instanceId) as DistributionInstanceRecord | undefined;
    const createdAt = existing?.createdAt ?? params.createdAt ?? nowIso();
    const lastSeenAt = nowIso();
    db.prepare(`
      INSERT OR REPLACE INTO distribution_instances
      (instanceId, clientId, deploymentId, runtimeEdition, runtimeVersion, buildId, runtimeHash, healthState, systemMode, metadataJson, createdAt, lastSeenAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      params.instanceId,
      params.clientId,
      params.deploymentId,
      params.runtimeEdition,
      params.runtimeVersion,
      params.buildId,
      params.runtimeHash,
      params.healthState,
      params.systemMode,
      params.metadataJson,
      createdAt,
      lastSeenAt,
    );
    return { ...params, createdAt, lastSeenAt };
  });
}

export function listDistributionInstances(): DistributionInstanceRecord[] {
  return getGovernanceStorage().read('listDistributionInstances', (db) => (
    db.prepare('SELECT * FROM distribution_instances ORDER BY lastSeenAt DESC, instanceId ASC').all() as unknown as DistributionInstanceRecord[]
  ));
}

export function createDistributionDiagnosticExport(params: Omit<DistributionDiagnosticExportRecord, 'id' | 'createdAt'>): DistributionDiagnosticExportRecord {
  const record: DistributionDiagnosticExportRecord = {
    id: generateId('dexp'),
    clientId: params.clientId,
    requestedBy: params.requestedBy,
    exportPath: params.exportPath,
    summaryJson: params.summaryJson,
    integrityHash: params.integrityHash,
    createdAt: nowIso(),
  };
  getGovernanceStorage().write('createDistributionDiagnosticExport', (db) => {
    db.prepare(`
      INSERT INTO distribution_diagnostic_exports
      (id, clientId, requestedBy, exportPath, summaryJson, integrityHash, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      record.id,
      record.clientId,
      record.requestedBy,
      record.exportPath,
      record.summaryJson,
      record.integrityHash,
      record.createdAt,
    );
  });
  return record;
}

export function createDistributionBackupRecord(params: Omit<DistributionBackupRecord, 'id' | 'createdAt' | 'restoredAt'> & { createdAt?: string }): DistributionBackupRecord {
  const record: DistributionBackupRecord = {
    id: generateId('bkp'),
    clientId: params.clientId,
    backupType: params.backupType,
    backupPath: params.backupPath,
    manifestPath: params.manifestPath,
    integrityHash: params.integrityHash,
    status: params.status,
    createdAt: params.createdAt ?? nowIso(),
    restoredAt: null,
  };
  getGovernanceStorage().write('createDistributionBackupRecord', (db) => {
    db.prepare(`
      INSERT INTO distribution_backups
      (id, clientId, backupType, backupPath, manifestPath, integrityHash, status, createdAt, restoredAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      record.id,
      record.clientId,
      record.backupType,
      record.backupPath,
      record.manifestPath,
      record.integrityHash,
      record.status,
      record.createdAt,
      record.restoredAt,
    );
  });
  return record;
}

export function markDistributionBackupRestored(backupId: string): DistributionBackupRecord {
  return getGovernanceStorage().transaction('markDistributionBackupRestored', (db) => {
    const current = db.prepare('SELECT * FROM distribution_backups WHERE id = ?').get(backupId) as DistributionBackupRecord | undefined;
    if (!current) {
      throw new Error(`FAIL_CLOSED: Distribution backup not found: ${backupId}`);
    }
    const restoredAt = nowIso();
    db.prepare('UPDATE distribution_backups SET status = ?, restoredAt = ? WHERE id = ?').run('RESTORED', restoredAt, backupId);
    return { ...current, status: 'RESTORED', restoredAt };
  });
}

export function listDistributionBackups(): DistributionBackupRecord[] {
  return getGovernanceStorage().read('listDistributionBackups', (db) => (
    db.prepare('SELECT * FROM distribution_backups ORDER BY createdAt DESC, id ASC').all() as unknown as DistributionBackupRecord[]
  ));
}

export function createDistributionUsageEvent(params: Omit<DistributionUsageEventRecord, 'id' | 'createdAt'>): DistributionUsageEventRecord {
  const record: DistributionUsageEventRecord = {
    id: generateId('dus'),
    tenantId: params.tenantId,
    clientId: params.clientId,
    featureKey: params.featureKey,
    eventType: params.eventType,
    outcome: params.outcome,
    payloadJson: params.payloadJson,
    createdAt: nowIso(),
  };
  getGovernanceStorage().write('createDistributionUsageEvent', (db) => {
    db.prepare(`
      INSERT INTO distribution_usage_events
      (id, tenantId, clientId, featureKey, eventType, outcome, payloadJson, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      record.id,
      record.tenantId,
      record.clientId,
      record.featureKey,
      record.eventType,
      record.outcome,
      record.payloadJson,
      record.createdAt,
    );
  });
  return record;
}

export function listDistributionUsageEvents(limit = 100): DistributionUsageEventRecord[] {
  const requestedLimit = Number(limit);
  const boundedLimit = Number.isFinite(requestedLimit) ? Math.max(1, Math.min(Math.trunc(requestedLimit), 500)) : 100;
  return getGovernanceStorage().read('listDistributionUsageEvents', (db) => (
    db.prepare('SELECT * FROM distribution_usage_events ORDER BY createdAt DESC, id ASC LIMIT ?').all(boundedLimit) as unknown as DistributionUsageEventRecord[]
  ));
}

export function createDistributionDeploymentValidation(params: Omit<DistributionDeploymentValidationRecord, 'id' | 'createdAt'>): DistributionDeploymentValidationRecord {
  const record: DistributionDeploymentValidationRecord = {
    id: generateId('dvl'),
    scope: params.scope,
    scopeKey: params.scopeKey,
    status: params.status,
    summaryJson: params.summaryJson,
    createdAt: nowIso(),
  };
  getGovernanceStorage().write('createDistributionDeploymentValidation', (db) => {
    db.prepare(`
      INSERT INTO distribution_deployment_validations
      (id, scope, scopeKey, status, summaryJson, createdAt)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      record.id,
      record.scope,
      record.scopeKey,
      record.status,
      record.summaryJson,
      record.createdAt,
    );
  });
  return record;
}

export function listDistributionDeploymentValidations(limit = 50): DistributionDeploymentValidationRecord[] {
  const requestedLimit = Number(limit);
  const boundedLimit = Number.isFinite(requestedLimit) ? Math.max(1, Math.min(Math.trunc(requestedLimit), 200)) : 50;
  return getGovernanceStorage().read('listDistributionDeploymentValidations', (db) => (
    db.prepare('SELECT * FROM distribution_deployment_validations ORDER BY createdAt DESC, id ASC LIMIT ?').all(boundedLimit) as unknown as DistributionDeploymentValidationRecord[]
  ));
}
