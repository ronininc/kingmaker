import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import type { WebsiteTargetRecord } from '../mobile-backend/schema.js';
import type { CommerceMarketResearchRun } from '../runtime/commerce-market-research.js';
import { getGovernanceStorage, isGovernanceStorageReady, withGovernedMutation } from './db.js';

let storageInitialized = false;

export function initWebsiteTargetStorage(database?: DatabaseSync): void {
  if (storageInitialized) return;
  const storage = getGovernanceStorage();
  if (database && database !== storage.db()) {
    storage.reject('websiteTargets.initialize', 'Website-target schema initialization must use the active governed database.');
  }
  withGovernedMutation({
    tenantId: 'system',
    userId: 'commerce-runtime',
    mutationType: 'websiteTargets.initialize',
    entityType: 'website_target_schema',
    entityId: 'website-targets-v1',
    operation: 'websiteTargets.initialize',
    payload: { schema: 'website-targets-v1', targetCapacity: 10 },
  }, (activeDb) => {
    activeDb.exec(`
      CREATE TABLE IF NOT EXISTS website_targets (
        tenantId TEXT NOT NULL,
        id TEXT NOT NULL,
        label TEXT NOT NULL,
        url TEXT NOT NULL,
        updateMethod TEXT NOT NULL,
        authMode TEXT NOT NULL,
        credentialEnvKey TEXT,
        authHeaderName TEXT,
        status TEXT NOT NULL,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        PRIMARY KEY (tenantId, id),
        UNIQUE (tenantId, url)
      );
      CREATE INDEX IF NOT EXISTS idx_website_targets_tenant_updated
        ON website_targets(tenantId, updatedAt DESC);
      CREATE TABLE IF NOT EXISTS commerce_research_runs (
        id TEXT PRIMARY KEY,
        tenantId TEXT NOT NULL,
        storeId TEXT NOT NULL,
        status TEXT NOT NULL,
        runJson TEXT NOT NULL,
        createdAt TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_commerce_research_tenant_store
        ON commerce_research_runs(tenantId, storeId, createdAt DESC);
      CREATE TABLE IF NOT EXISTS commerce_operation_records (
        id TEXT PRIMARY KEY,
        tenantId TEXT NOT NULL,
        operationType TEXT NOT NULL,
        status TEXT NOT NULL,
        recordJson TEXT NOT NULL,
        createdAt TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_commerce_operation_tenant_created
        ON commerce_operation_records(tenantId, createdAt DESC);
    `);
  });
  storageInitialized = true;
}

function ensureWebsiteTargetStorage(): void {
  if (!storageInitialized && isGovernanceStorageReady()) initWebsiteTargetStorage();
}

function fromRow(row: Record<string, unknown>): WebsiteTargetRecord {
  return {
    id: String(row.id),
    tenantId: String(row.tenantId),
    label: String(row.label),
    url: String(row.url),
    updateMethod: String(row.updateMethod) as WebsiteTargetRecord['updateMethod'],
    authMode: String(row.authMode) as WebsiteTargetRecord['authMode'],
    credentialEnvKey: row.credentialEnvKey ? String(row.credentialEnvKey) : undefined,
    authHeaderName: row.authHeaderName ? String(row.authHeaderName) : undefined,
    status: String(row.status) as WebsiteTargetRecord['status'],
    createdAt: String(row.createdAt),
    updatedAt: String(row.updatedAt),
  };
}

export function listWebsiteTargets(tenantId: string): WebsiteTargetRecord[] {
  ensureWebsiteTargetStorage();
  const rows = getGovernanceStorage().read('websiteTargets.list', (database) => database.prepare(`
    SELECT * FROM website_targets WHERE tenantId = ? ORDER BY updatedAt DESC, id ASC
  `).all(tenantId)) as Array<Record<string, unknown>>;
  return rows.map(fromRow);
}

export function upsertWebsiteTarget(
  input: Omit<WebsiteTargetRecord, 'createdAt' | 'updatedAt'>,
  actorId = 'local-operator',
): { target: WebsiteTargetRecord; auditEventId: string } {
  ensureWebsiteTargetStorage();
  const existing = getGovernanceStorage().read('websiteTargets.find', (database) => database.prepare(`
    SELECT createdAt FROM website_targets WHERE tenantId = ? AND id = ?
  `).get(input.tenantId, input.id)) as { createdAt: string } | undefined;
  const timestamp = new Date().toISOString();
  const target: WebsiteTargetRecord = {
    ...input,
    createdAt: existing?.createdAt ?? timestamp,
    updatedAt: timestamp,
  };
  const mutation = withGovernedMutation({
    tenantId: input.tenantId,
    userId: actorId,
    mutationType: existing ? 'websiteTargets.update' : 'websiteTargets.create',
    entityType: 'website_target',
    entityId: input.id,
    operation: 'websiteTargets.upsert',
    payload: {
      id: input.id,
      label: input.label,
      url: input.url,
      updateMethod: input.updateMethod,
      authMode: input.authMode,
      credentialReferenceStored: Boolean(input.credentialEnvKey),
      status: input.status,
    },
  }, (database) => {
    database.prepare(`
      INSERT INTO website_targets
        (tenantId, id, label, url, updateMethod, authMode, credentialEnvKey, authHeaderName, status, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(tenantId, id) DO UPDATE SET
        label = excluded.label,
        url = excluded.url,
        updateMethod = excluded.updateMethod,
        authMode = excluded.authMode,
        credentialEnvKey = excluded.credentialEnvKey,
        authHeaderName = excluded.authHeaderName,
        status = excluded.status,
        updatedAt = excluded.updatedAt
    `).run(
      target.tenantId,
      target.id,
      target.label,
      target.url,
      target.updateMethod,
      target.authMode,
      target.credentialEnvKey ?? null,
      target.authHeaderName ?? null,
      target.status,
      target.createdAt,
      target.updatedAt,
    );
    return target;
  });
  return { target: mutation.result, auditEventId: mutation.auditProof.eventId };
}

export function deleteWebsiteTarget(
  tenantId: string,
  id: string,
  actorId = 'local-operator',
): { deleted: boolean; auditEventId: string } {
  ensureWebsiteTargetStorage();
  const mutation = withGovernedMutation({
    tenantId,
    userId: actorId,
    mutationType: 'websiteTargets.delete',
    entityType: 'website_target',
    entityId: id,
    operation: 'websiteTargets.delete',
    payload: { id },
  }, (database) => database.prepare(`DELETE FROM website_targets WHERE tenantId = ? AND id = ?`).run(tenantId, id).changes > 0);
  return { deleted: mutation.result, auditEventId: mutation.auditProof.eventId };
}

export function saveCommerceResearchRun(run: CommerceMarketResearchRun, actorId = 'local-operator'): { run: CommerceMarketResearchRun; auditEventId: string } {
  ensureWebsiteTargetStorage();
  const mutation = withGovernedMutation({
    tenantId: run.tenantId,
    userId: actorId,
    mutationType: 'commerceResearch.record',
    entityType: 'commerce_research_run',
    entityId: run.id,
    operation: 'commerceResearch.record',
    payload: {
      runId: run.id,
      storeId: run.storeId,
      status: run.status,
      sourceCount: run.sources.length,
      candidateCount: run.candidates.length,
      selectedProduct: null,
      externalActionTaken: false,
    },
  }, (database) => {
    database.prepare(`
      INSERT INTO commerce_research_runs (id, tenantId, storeId, status, runJson, createdAt)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(run.id, run.tenantId, run.storeId, run.status, JSON.stringify(run), run.generatedAt);
    return run;
  });
  return { run: mutation.result, auditEventId: mutation.auditProof.eventId };
}

export function getLatestCommerceResearchRun(tenantId: string, storeId?: string): CommerceMarketResearchRun | null {
  ensureWebsiteTargetStorage();
  const row = getGovernanceStorage().read('commerceResearch.latest', (database) => storeId
    ? database.prepare(`SELECT runJson FROM commerce_research_runs WHERE tenantId = ? AND storeId = ? ORDER BY createdAt DESC LIMIT 1`).get(tenantId, storeId)
    : database.prepare(`SELECT runJson FROM commerce_research_runs WHERE tenantId = ? ORDER BY createdAt DESC LIMIT 1`).get(tenantId)) as { runJson: string } | undefined;
  if (!row) return null;
  try { return JSON.parse(row.runJson) as CommerceMarketResearchRun; } catch { return null; }
}

export function recordCommerceOperation(input: {
  tenantId: string;
  operationType: 'translation.draft' | 'supplier.qualification' | 'purchase.proposal' | 'alibaba.sourcing-handoff' | 'alibaba.purchase-handoff' | 'shopify.credential-configured' | 'shopify.credential-refreshed' | 'shopify.credential-revoked' | 'shopify.draft-product' | 'shopify.product-publish' | 'shopify.orders-read' | 'shopify.publications-read';
  status: string;
  record: Record<string, unknown>;
  actorId?: string;
  id?: string;
}): { id: string; auditEventId: string; createdAt: string } {
  ensureWebsiteTargetStorage();
  const id = input.id ?? `commerce-${randomUUID()}`;
  const createdAt = new Date().toISOString();
  const mutation = withGovernedMutation({
    tenantId: input.tenantId,
    userId: input.actorId ?? 'local-operator',
    mutationType: input.operationType,
    entityType: 'commerce_operation',
    entityId: id,
    operation: `commerce.${input.operationType}`,
    payload: { id, status: input.status, ...input.record },
  }, (database) => {
    database.prepare(`
      INSERT INTO commerce_operation_records (id, tenantId, operationType, status, recordJson, createdAt)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(id, input.tenantId, input.operationType, input.status, JSON.stringify(input.record), createdAt);
    return { id, createdAt };
  });
  return { ...mutation.result, auditEventId: mutation.auditProof.eventId };
}
