import { canonicalJson } from '../utils/canonical-json.js';
import { sha256 } from '../utils/hashing.js';
import { generateId } from '../utils/ids.js';
import { getGovernanceStorage } from '../storage/db.js';
import {
  digestPaymentShadowSignature,
  validatePaymentShadowEvent,
  verifyPaymentShadowSignature,
  type PaymentShadowEventInput,
} from './payment-shadow-runtime.js';
import type { DatabaseSync } from 'node:sqlite';
import {
  assertTokenOnlyPaymentPayload,
  inspectPaymentAccountData,
  sanitizePaymentErrorForStorage,
} from './payment-account-data-boundary.js';

export type PaymentInboxStatus = 'RECEIVED' | 'LEASED' | 'PROCESSED' | 'RETRY' | 'DLQ';
export type PaymentInboxVerificationStatus = 'VERIFIED';

export interface PaymentInboxConfig {
  tenantCapacity: number;
  globalCapacity: number;
  maxAttempts: number;
  leaseMs: number;
  baseBackoffMs: number;
  maxBackoffMs: number;
}

export interface PaymentInboxRecord {
  id: string;
  tenantId: string;
  provider: string;
  providerEventId: string;
  contractId: string;
  contractSnapshotDigest: string;
  verificationStatus: PaymentInboxVerificationStatus;
  status: PaymentInboxStatus;
  payloadDigest: string;
  verificationDigest: string;
  event: PaymentShadowEventInput;
  signatureDigest: string;
  signatureTimestamp: string;
  attempts: number;
  failureCount: number;
  reclaimCount: number;
  redriveCount: number;
  availableAt: string;
  leaseOwner: string | null;
  leaseExpiresAt: string | null;
  lastError: string | null;
  receipt: unknown | null;
  verifiedAt: string;
  createdAt: string;
  updatedAt: string;
  processedAt: string | null;
}

interface PaymentInboxRow extends Omit<PaymentInboxRecord, 'event' | 'receipt'> {
  eventJson: string;
  receiptJson: string | null;
}

export interface EnqueueVerifiedPaymentEventInput {
  tenantId: string;
  provider: string;
  providerEventId: string;
  contractId: string;
  contractSnapshotDigest: string;
  event: PaymentShadowEventInput;
  signature: string;
  signatureTimestamp: string;
  secretMaterial: string;
  verifiedAt?: string;
}

export interface PaymentInboxMetrics {
  tenantId: string;
  states: Record<PaymentInboxStatus, number>;
  activeDepth: number;
  terminalDepth: number;
  attempts: number;
  failures: number;
  reclaimedLeases: number;
  redrives: number;
  oldestReadyAgeMs: number;
}

export interface PaymentInboxContractSnapshot {
  id: string;
  tenantId: string;
  provider: string;
  allowedEventsJson: string;
  allowedCurrenciesJson: string;
  maxAmountMinor: number;
  status: string;
  updatedAt: string;
}

export const DEFAULT_PAYMENT_INBOX_CONFIG: PaymentInboxConfig = Object.freeze({
  tenantCapacity: 10_000,
  globalCapacity: 100_000,
  maxAttempts: 5,
  leaseMs: 30_000,
  baseBackoffMs: 1_000,
  maxBackoffMs: 60_000,
});

export class PaymentInboxOverloadError extends Error {
  readonly code = 'PAYMENT_INBOX_OVERLOADED';
  readonly statusCode = 429;

  constructor(
    readonly scope: 'TENANT' | 'GLOBAL',
    readonly capacity: number,
    readonly currentDepth: number,
  ) {
    super(`PAYMENT_INBOX_OVERLOADED:${scope}:${currentDepth}/${capacity}`);
    this.name = 'PaymentInboxOverloadError';
  }
}

function positiveEnvInteger(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new Error(`PAYMENT_INBOX_CONFIG_INVALID:${name}`);
  return parsed;
}

function config(overrides: Partial<PaymentInboxConfig> = {}): PaymentInboxConfig {
  const runtimeDefaults: PaymentInboxConfig = {
    tenantCapacity: positiveEnvInteger('SOLOMON_PAYMENT_INBOX_TENANT_CAPACITY', DEFAULT_PAYMENT_INBOX_CONFIG.tenantCapacity),
    globalCapacity: positiveEnvInteger('SOLOMON_PAYMENT_INBOX_GLOBAL_CAPACITY', DEFAULT_PAYMENT_INBOX_CONFIG.globalCapacity),
    maxAttempts: positiveEnvInteger('SOLOMON_PAYMENT_INBOX_MAX_ATTEMPTS', DEFAULT_PAYMENT_INBOX_CONFIG.maxAttempts),
    leaseMs: positiveEnvInteger('SOLOMON_PAYMENT_INBOX_LEASE_MS', DEFAULT_PAYMENT_INBOX_CONFIG.leaseMs),
    baseBackoffMs: positiveEnvInteger('SOLOMON_PAYMENT_INBOX_BASE_BACKOFF_MS', DEFAULT_PAYMENT_INBOX_CONFIG.baseBackoffMs),
    maxBackoffMs: positiveEnvInteger('SOLOMON_PAYMENT_INBOX_MAX_BACKOFF_MS', DEFAULT_PAYMENT_INBOX_CONFIG.maxBackoffMs),
  };
  const merged = { ...runtimeDefaults, ...overrides };
  for (const [key, value] of Object.entries(merged)) {
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`PAYMENT_INBOX_CONFIG_INVALID:${key}`);
  }
  if (merged.tenantCapacity > merged.globalCapacity) throw new Error('PAYMENT_INBOX_CONFIG_INVALID:TENANT_EXCEEDS_GLOBAL');
  return merged;
}

function required(value: string, label: string): string {
  const normalized = String(value ?? '').trim();
  if (!normalized) throw new Error(`PAYMENT_INBOX_${label}_REQUIRED`);
  return normalized;
}

function iso(now: number): string { return new Date(now).toISOString(); }

function asRecord(row: PaymentInboxRow): PaymentInboxRecord {
  const record = {
    ...row,
    event: JSON.parse(row.eventJson) as PaymentShadowEventInput,
    receipt: row.receiptJson ? JSON.parse(row.receiptJson) : null,
  };
  const expected = sha256({
    tenantId: record.tenantId,
    provider: record.provider,
    providerEventId: record.providerEventId,
    contractId: record.contractId,
    contractSnapshotDigest: record.contractSnapshotDigest,
    payloadDigest: record.payloadDigest,
    signatureDigest: record.signatureDigest,
    signatureTimestamp: record.signatureTimestamp,
  });
  if (record.verificationDigest !== expected) throw new Error('PAYMENT_INBOX_VERIFICATION_BINDING_INVALID');
  return record;
}

function inboxRow(db: DatabaseSync, id: string): PaymentInboxRow {
  const row = db.prepare('SELECT * FROM payment_event_inbox WHERE id = ?').get(id) as PaymentInboxRow | undefined;
  if (!row) throw new Error('PAYMENT_INBOX_EVENT_NOT_FOUND');
  return row;
}

function readyDepthWhere(tenantId?: string): { sql: string; params: string[] } {
  const active = "status IN ('RECEIVED', 'LEASED', 'RETRY')";
  return tenantId
    ? { sql: `${active} AND tenantId = ?`, params: [tenantId] }
    : { sql: active, params: [] };
}

export function paymentInboxContractSnapshotDigest(row: PaymentInboxContractSnapshot): string {
  return sha256({
    id: row.id,
    tenantId: row.tenantId,
    provider: row.provider,
    allowedEvents: JSON.parse(row.allowedEventsJson),
    allowedCurrencies: JSON.parse(row.allowedCurrenciesJson),
    maxAmountMinor: row.maxAmountMinor,
    status: row.status,
    updatedAt: row.updatedAt,
  });
}

export function enqueueVerifiedPaymentEvent(
  input: EnqueueVerifiedPaymentEventInput,
  options: Partial<PaymentInboxConfig> = {},
  now = Date.now(),
): { record: PaymentInboxRecord; duplicate: boolean } {
  const limits = config(options);
  const tenantId = required(input.tenantId, 'TENANT');
  const provider = required(input.provider, 'PROVIDER').toLowerCase();
  const providerEventId = required(input.providerEventId, 'PROVIDER_EVENT_ID');
  const contractId = required(input.contractId, 'CONTRACT_ID');
  const contractSnapshotDigest = required(input.contractSnapshotDigest, 'CONTRACT_SNAPSHOT_DIGEST');
  const signature = required(input.signature, 'SIGNATURE');
  const secretMaterial = required(input.secretMaterial, 'SECRET_MATERIAL');
  const signatureTimestamp = required(input.signatureTimestamp, 'SIGNATURE_TIMESTAMP');
  const verifiedAtMs = input.verifiedAt ? Date.parse(input.verifiedAt) : now;
  if (!Number.isFinite(verifiedAtMs)) throw new Error('PAYMENT_INBOX_VERIFIED_AT_INVALID');
  const verifiedAt = iso(verifiedAtMs);
  assertTokenOnlyPaymentPayload({ tenantId, surface: 'payment-inbox-enqueue', payload: input.event });
  const verifiedEvent = validatePaymentShadowEvent(input.event);
  if (verifiedEvent.provider !== provider || verifiedEvent.eventId !== providerEventId) {
    throw new Error('PAYMENT_INBOX_EVENT_IDENTITY_MISMATCH');
  }
  verifyPaymentShadowSignature(verifiedEvent, signatureTimestamp, signature, now, secretMaterial);
  const signatureDigest = digestPaymentShadowSignature(signature);
  const eventJson = canonicalJson(verifiedEvent);
  const payloadDigest = sha256(verifiedEvent);
  const verificationDigest = sha256({
    tenantId, provider, providerEventId, contractId, contractSnapshotDigest,
    payloadDigest, signatureDigest, signatureTimestamp,
  });

  type EnqueueOutcome = { record: PaymentInboxRecord; duplicate: boolean }
    | { overload: { scope: 'TENANT' | 'GLOBAL'; capacity: number; currentDepth: number } };
  const outcome = getGovernanceStorage().transaction('enqueueVerifiedPaymentEvent', (db): EnqueueOutcome => {
    const existing = db.prepare(`SELECT * FROM payment_event_inbox
      WHERE tenantId = ? AND provider = ? AND providerEventId = ?`)
      .get(tenantId, provider, providerEventId) as PaymentInboxRow | undefined;
    if (existing) {
      if (existing.payloadDigest !== payloadDigest || existing.contractId !== contractId) {
        throw new Error('PAYMENT_INBOX_MUTATED_DUPLICATE_CONFLICT');
      }
      return { record: asRecord(existing), duplicate: true };
    }

    const boundContract = db.prepare(`SELECT id, tenantId, provider, allowedEventsJson, allowedCurrenciesJson,
      maxAmountMinor, status, updatedAt FROM processor_sandbox_contracts
      WHERE id = ? AND tenantId = ? AND provider = ? AND status = 'ACTIVE_SANDBOX'`)
      .get(contractId, tenantId, provider) as PaymentInboxContractSnapshot | undefined;
    if (!boundContract) throw new Error('PAYMENT_INBOX_ACTIVE_CONTRACT_BINDING_REQUIRED');
    if (paymentInboxContractSnapshotDigest(boundContract) !== contractSnapshotDigest) {
      throw new Error('PAYMENT_INBOX_CONTRACT_SNAPSHOT_INVALID');
    }

    const tenantReady = readyDepthWhere(tenantId);
    const tenantDepth = Number((db.prepare(`SELECT COUNT(*) AS count FROM payment_event_inbox WHERE ${tenantReady.sql}`)
      .get(...tenantReady.params) as { count: number }).count);
    if (tenantDepth >= limits.tenantCapacity) return { overload: { scope: 'TENANT', capacity: limits.tenantCapacity, currentDepth: tenantDepth } };
    const globalReady = readyDepthWhere();
    const globalDepth = Number((db.prepare(`SELECT COUNT(*) AS count FROM payment_event_inbox WHERE ${globalReady.sql}`)
      .get() as { count: number }).count);
    if (globalDepth >= limits.globalCapacity) return { overload: { scope: 'GLOBAL', capacity: limits.globalCapacity, currentDepth: globalDepth } };

    const timestamp = iso(now);
    const id = generateId('payment_inbox');
    db.prepare(`INSERT INTO payment_event_inbox (
      id, tenantId, provider, providerEventId, contractId, contractSnapshotDigest,
      verificationStatus, status, payloadDigest, verificationDigest, eventJson, signatureDigest, signatureTimestamp,
      attempts, failureCount, reclaimCount, redriveCount, availableAt, leaseOwner,
      leaseExpiresAt, lastError, receiptJson, verifiedAt, createdAt, updatedAt, processedAt
    ) VALUES (?, ?, ?, ?, ?, ?, 'VERIFIED', 'RECEIVED', ?, ?, ?, ?, ?, 0, 0, 0, 0, ?, NULL, NULL, NULL, NULL, ?, ?, ?, NULL)`)
      .run(id, tenantId, provider, providerEventId, contractId, contractSnapshotDigest,
        payloadDigest, verificationDigest, eventJson, signatureDigest, signatureTimestamp, timestamp, verifiedAt, timestamp, timestamp);
    return { record: asRecord(inboxRow(db, id)), duplicate: false };
  });
  if ('overload' in outcome) {
    throw new PaymentInboxOverloadError(outcome.overload.scope, outcome.overload.capacity, outcome.overload.currentDepth);
  }
  return outcome;
}

function reclaimExpired(db: DatabaseSync, nowIso: string, limits: PaymentInboxConfig, tenantId?: string): void {
  const tenantClause = tenantId ? ' AND tenantId = ?' : '';
  const params = tenantId ? [nowIso, nowIso, nowIso, tenantId] : [nowIso, nowIso, nowIso];
  db.prepare(`UPDATE payment_event_inbox SET
      status = CASE WHEN attempts >= ${limits.maxAttempts} THEN 'DLQ' ELSE 'RETRY' END,
      reclaimCount = reclaimCount + 1,
      failureCount = failureCount + 1,
      lastError = 'PAYMENT_INBOX_LEASE_EXPIRED',
      availableAt = ?, leaseOwner = NULL, leaseExpiresAt = NULL, updatedAt = ?
    WHERE status = 'LEASED' AND leaseExpiresAt <= ?${tenantClause}`).run(...params);
}

function leaseRows(params: {
  workerId: string;
  tenantId?: string;
  inboxId?: string;
  limit: number;
  now: number;
  options?: Partial<PaymentInboxConfig>;
}): PaymentInboxRecord[] {
  const limits = config(params.options);
  const workerId = required(params.workerId, 'WORKER_ID');
  const timestamp = iso(params.now);
  const leaseExpiresAt = iso(params.now + limits.leaseMs);
  if (!Number.isFinite(params.limit) || params.limit < 1) throw new Error('PAYMENT_INBOX_LEASE_LIMIT_INVALID');
  const limit = Math.min(1_000, Math.trunc(params.limit));
  return getGovernanceStorage().transaction('leasePaymentInboxEvents', (db) => {
    reclaimExpired(db, timestamp, limits, params.tenantId);
    const clauses = ["status IN ('RECEIVED', 'RETRY')", 'availableAt <= ?', 'attempts < ?'];
    const bindings: Array<string | number> = [timestamp, limits.maxAttempts];
    if (params.tenantId) { clauses.push('tenantId = ?'); bindings.push(params.tenantId); }
    if (params.inboxId) { clauses.push('id = ?'); bindings.push(params.inboxId); }
    bindings.push(limit);
    const candidates = db.prepare(`SELECT id FROM payment_event_inbox WHERE ${clauses.join(' AND ')}
      ORDER BY availableAt ASC, createdAt ASC, id ASC LIMIT ?`).all(...bindings) as Array<{ id: string }>;
    const leased: PaymentInboxRecord[] = [];
    for (const candidate of candidates) {
      const result = db.prepare(`UPDATE payment_event_inbox SET status = 'LEASED', attempts = attempts + 1,
        leaseOwner = ?, leaseExpiresAt = ?, updatedAt = ?
        WHERE id = ? AND status IN ('RECEIVED', 'RETRY') AND availableAt <= ? AND attempts < ?`)
        .run(workerId, leaseExpiresAt, timestamp, candidate.id, timestamp, limits.maxAttempts);
      if (result.changes === 1) leased.push(asRecord(inboxRow(db, candidate.id)));
    }
    return leased;
  });
}

export function leasePaymentInboxEvents(params: {
  workerId: string;
  tenantId?: string;
  limit?: number;
  now?: number;
  options?: Partial<PaymentInboxConfig>;
}): PaymentInboxRecord[] {
  return leaseRows({ ...params, limit: params.limit ?? 100, now: params.now ?? Date.now() });
}

export function leasePaymentInboxEvent(params: {
  inboxId: string;
  workerId: string;
  tenantId: string;
  now?: number;
  options?: Partial<PaymentInboxConfig>;
}): PaymentInboxRecord | null {
  return leaseRows({ ...params, limit: 1, now: params.now ?? Date.now() })[0] ?? null;
}

function boundaryPayloadForPaymentReceipt(tenantId: string, inboxId: string, receipt: unknown): unknown {
  const inspection = inspectPaymentAccountData(receipt);
  if (inspection.allowed || receipt === null || typeof receipt !== 'object' || Array.isArray(receipt)) return receipt;
  if (Object.getPrototypeOf(receipt) !== Object.prototype) return receipt;

  const descriptors = Object.getOwnPropertyDescriptors(receipt);
  if (Object.values(descriptors).some((descriptor) => !('value' in descriptor))) return receipt;
  const eventId = descriptors.eventId?.value;
  const paymentToken = descriptors.paymentToken?.value;
  const eventHash = descriptors.eventHash?.value;
  const receiptInboxId = descriptors.inboxId?.value;
  if (typeof eventId !== 'string' || typeof paymentToken !== 'string'
    || typeof eventHash !== 'string' || !/^[a-f0-9]{64}$/i.test(eventHash)
    || receiptInboxId !== inboxId) return receipt;

  const isVerifiedInternalHash = getGovernanceStorage().read('verifyPaymentInboxReceiptHash', (db) => Boolean(db.prepare(`
    SELECT 1 FROM payment_shadow_events
    WHERE tenantId = ? AND providerEventId = ? AND paymentToken = ? AND hash = ?
    LIMIT 1`).get(tenantId, eventId, paymentToken, eventHash)));
  if (!isVerifiedInternalHash) return receipt;

  return Object.fromEntries(Object.entries(descriptors).map(([key, descriptor]) => [
    key,
    key === 'eventHash' || key === 'inboxId' ? `VERIFIED_INTERNAL_${key.toUpperCase()}` : descriptor.value,
  ]));
}

export function completePaymentInboxEvent(params: {
  inboxId: string;
  workerId: string;
  receipt: unknown;
  now?: number;
}): PaymentInboxRecord {
  const timestamp = iso(params.now ?? Date.now());
  const workerId = required(params.workerId, 'WORKER_ID');
  const tenantId = getGovernanceStorage().read('getPaymentInboxTenantForReceiptBoundary', (db) => {
    const row = db.prepare('SELECT tenantId FROM payment_event_inbox WHERE id = ?').get(params.inboxId) as { tenantId: string } | undefined;
    if (!row) throw new Error('PAYMENT_INBOX_EVENT_NOT_FOUND');
    return row.tenantId;
  });
  assertTokenOnlyPaymentPayload({
    tenantId,
    surface: 'payment-inbox-receipt',
    payload: boundaryPayloadForPaymentReceipt(tenantId, params.inboxId, params.receipt),
    actorId: workerId,
  });
  return getGovernanceStorage().transaction('completePaymentInboxEvent', (db) => {
    const result = db.prepare(`UPDATE payment_event_inbox SET status = 'PROCESSED', receiptJson = ?,
      leaseOwner = NULL, leaseExpiresAt = NULL, lastError = NULL, processedAt = ?, updatedAt = ?
      WHERE id = ? AND status = 'LEASED' AND leaseOwner = ?`)
      .run(canonicalJson(params.receipt), timestamp, timestamp, params.inboxId, workerId);
    if (result.changes !== 1) throw new Error('PAYMENT_INBOX_LEASE_OWNERSHIP_LOST');
    return asRecord(inboxRow(db, params.inboxId));
  });
}

export function failPaymentInboxEvent(params: {
  inboxId: string;
  workerId: string;
  error: unknown;
  now?: number;
  options?: Partial<PaymentInboxConfig>;
}): PaymentInboxRecord {
  const limits = config(params.options);
  const now = params.now ?? Date.now();
  const timestamp = iso(now);
  const workerId = required(params.workerId, 'WORKER_ID');
  const tenantId = getGovernanceStorage().read('getPaymentInboxTenantForErrorBoundary', (db) => {
    const row = db.prepare('SELECT tenantId FROM payment_event_inbox WHERE id = ?').get(params.inboxId) as { tenantId: string } | undefined;
    if (!row) throw new Error('PAYMENT_INBOX_EVENT_NOT_FOUND');
    return row.tenantId;
  });
  const cleanError = sanitizePaymentErrorForStorage({
    tenantId,
    surface: 'payment-inbox-error',
    error: params.error,
    actorId: workerId,
  });
  return getGovernanceStorage().transaction('failPaymentInboxEvent', (db) => {
    const current = inboxRow(db, params.inboxId);
    if (current.status !== 'LEASED' || current.leaseOwner !== workerId) throw new Error('PAYMENT_INBOX_LEASE_OWNERSHIP_LOST');
    const terminal = current.attempts >= limits.maxAttempts;
    const backoff = Math.min(limits.maxBackoffMs, limits.baseBackoffMs * (2 ** Math.max(0, current.attempts - 1)));
    const availableAt = terminal ? timestamp : iso(now + backoff);
    db.prepare(`UPDATE payment_event_inbox SET status = ?, failureCount = failureCount + 1,
      availableAt = ?, leaseOwner = NULL, leaseExpiresAt = NULL, lastError = ?, updatedAt = ?
      WHERE id = ? AND status = 'LEASED' AND leaseOwner = ?`)
      .run(terminal ? 'DLQ' : 'RETRY', availableAt, cleanError, timestamp, params.inboxId, workerId);
    return asRecord(inboxRow(db, params.inboxId));
  });
}

export function redrivePaymentInboxEvent(params: {
  tenantId: string;
  inboxId: string;
  now?: number;
}): PaymentInboxRecord {
  const timestamp = iso(params.now ?? Date.now());
  return getGovernanceStorage().transaction('redrivePaymentInboxEvent', (db) => {
    const result = db.prepare(`UPDATE payment_event_inbox SET status = 'RETRY', attempts = 0,
      redriveCount = redriveCount + 1, availableAt = ?, leaseOwner = NULL, leaseExpiresAt = NULL,
      lastError = NULL, updatedAt = ? WHERE id = ? AND tenantId = ? AND status = 'DLQ'`)
      .run(timestamp, timestamp, params.inboxId, params.tenantId);
    if (result.changes !== 1) throw new Error('PAYMENT_INBOX_DLQ_EVENT_NOT_FOUND');
    return asRecord(inboxRow(db, params.inboxId));
  });
}

export function processPaymentInboxBatch<T>(params: {
  workerId: string;
  tenantId?: string;
  limit?: number;
  now?: number;
  options?: Partial<PaymentInboxConfig>;
  handler: (record: PaymentInboxRecord) => T;
}): { processed: Array<{ record: PaymentInboxRecord; result: T }>; failed: PaymentInboxRecord[] } {
  const now = params.now ?? Date.now();
  const leased = leasePaymentInboxEvents(params);
  const processed: Array<{ record: PaymentInboxRecord; result: T }> = [];
  const failed: PaymentInboxRecord[] = [];
  for (const record of leased) {
    try {
      const result = params.handler(record);
      processed.push({ record: completePaymentInboxEvent({ inboxId: record.id, workerId: params.workerId, receipt: result, now }), result });
    } catch (error) {
      failed.push(failPaymentInboxEvent({ inboxId: record.id, workerId: params.workerId, error, now, options: params.options }));
    }
  }
  return { processed, failed };
}

export function getPaymentInboxRecord(tenantId: string, inboxId: string): PaymentInboxRecord | null {
  return getGovernanceStorage().read('getPaymentInboxRecord', (db) => {
    const row = db.prepare('SELECT * FROM payment_event_inbox WHERE id = ? AND tenantId = ?')
      .get(inboxId, tenantId) as PaymentInboxRow | undefined;
    return row ? asRecord(row) : null;
  });
}

export function paymentInboxMetrics(tenantId: string, now = Date.now()): PaymentInboxMetrics {
  return getGovernanceStorage().read('paymentInboxMetrics', (db) => {
    const rows = db.prepare(`SELECT status, COUNT(*) AS count, SUM(attempts) AS attempts,
      SUM(failureCount) AS failures, SUM(reclaimCount) AS reclaimed, SUM(redriveCount) AS redrives,
      MIN(CASE WHEN status IN ('RECEIVED', 'RETRY') THEN availableAt ELSE NULL END) AS oldestReady
      FROM payment_event_inbox WHERE tenantId = ? GROUP BY status`).all(tenantId) as Array<{
        status: PaymentInboxStatus; count: number; attempts: number; failures: number;
        reclaimed: number; redrives: number; oldestReady: string | null;
      }>;
    const states: Record<PaymentInboxStatus, number> = { RECEIVED: 0, LEASED: 0, PROCESSED: 0, RETRY: 0, DLQ: 0 };
    let attempts = 0; let failures = 0; let reclaimedLeases = 0; let redrives = 0; let oldestReady: string | null = null;
    for (const row of rows) {
      states[row.status] = Number(row.count);
      attempts += Number(row.attempts ?? 0); failures += Number(row.failures ?? 0);
      reclaimedLeases += Number(row.reclaimed ?? 0); redrives += Number(row.redrives ?? 0);
      if (row.oldestReady && (!oldestReady || row.oldestReady < oldestReady)) oldestReady = row.oldestReady;
    }
    return {
      tenantId, states,
      activeDepth: states.RECEIVED + states.LEASED + states.RETRY,
      terminalDepth: states.PROCESSED + states.DLQ,
      attempts, failures, reclaimedLeases, redrives,
      oldestReadyAgeMs: oldestReady ? Math.max(0, now - Date.parse(oldestReady)) : 0,
    };
  });
}
