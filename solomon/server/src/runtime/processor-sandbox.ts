import { createHash, randomBytes } from 'node:crypto';
import { getGovernanceStorage, withGovernedMutation } from '../storage/db.js';
import { listManagedSecretMetadata, readManagedSecret, revokeManagedSecret, rotateManagedSecret, storeManagedSecret } from './control-plane/secrets-layer.js';
import { ingestVerifiedPaymentShadowInboxEvent, validatePaymentShadowEvent, type PaymentShadowEventInput, type PaymentShadowReceipt } from './payment-shadow-runtime.js';
import { assertTokenOnlyPaymentPayload } from './payment-account-data-boundary.js';
import {
  completePaymentInboxEvent,
  enqueueVerifiedPaymentEvent,
  failPaymentInboxEvent,
  getPaymentInboxRecord,
  leasePaymentInboxEvent,
  paymentInboxMetrics,
  paymentInboxContractSnapshotDigest,
  processPaymentInboxBatch,
  redrivePaymentInboxEvent,
  type PaymentInboxRecord,
} from './payment-inbox.js';

const SUPPORTED_EVENTS = ['payment.pending','payment.authorized','payment.captured','payment.settled','payment.partially_refunded','payment.refunded','payment.disputed','payment.failed'] as const;
interface ContractRow { id: string; tenantId: string; provider: string; webhookEndpointId: string; allowedEventsJson: string; allowedCurrenciesJson: string; maxAmountMinor: number; secretReference: string; status: string; createdAt: string; updatedAt: string }
export interface ProcessorSandboxContractInput { provider: string; allowedEvents: string[]; allowedCurrencies: string[]; maxAmountMinor: number; webhookSecret: string }
export interface ProcessorSandboxPaymentReceipt extends PaymentShadowReceipt { inboxId: string; inboxState: 'PROCESSED'; durableBeforeProcessing: true }

const providerName = (value: unknown) => { const result = String(value ?? '').trim().toLowerCase(); if (!/^[a-z0-9][a-z0-9_-]{1,63}$/.test(result)) throw new Error('PROCESSOR_SANDBOX_PROVIDER_INVALID'); return result; };
const tenantName = (value: unknown) => { const result = String(value ?? '').trim(); if (!result || result.length > 160) throw new Error('PROCESSOR_SANDBOX_TENANT_INVALID'); return result; };
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const scope = (tenantId: string, provider: string) => `processor-sandbox/${tenantId}/${provider}`;
const webhookEndpointId = () => `pwh_${randomBytes(24).toString('base64url')}`;

export function registerProcessorSandboxContract(tenantValue: string, input: ProcessorSandboxContractInput) {
  const tenantId = tenantName(tenantValue);
  const provider = providerName(input.provider);
  const allowedEvents = [...new Set(input.allowedEvents.map((item) => String(item).toLowerCase()))];
  if (!allowedEvents.length || allowedEvents.some((item) => !SUPPORTED_EVENTS.includes(item as any))) throw new Error('PROCESSOR_SANDBOX_EVENTS_INVALID');
  const allowedCurrencies = [...new Set(input.allowedCurrencies.map((item) => String(item).toUpperCase()))];
  if (!allowedCurrencies.length || allowedCurrencies.some((item) => !/^[A-Z]{3}$/.test(item))) throw new Error('PROCESSOR_SANDBOX_CURRENCIES_INVALID');
  if (!Number.isSafeInteger(input.maxAmountMinor) || input.maxAmountMinor <= 0) throw new Error('PROCESSOR_SANDBOX_LIMIT_INVALID');
  if (!input.webhookSecret?.trim() || input.webhookSecret.length < 32) throw new Error('PROCESSOR_SANDBOX_WEBHOOK_SECRET_TOO_SHORT');
  const secretScope = scope(tenantId, provider); const metadata = { tenantId, provider, environment: 'sandbox' };
  const now = new Date().toISOString(); const secretReference = `sealed:${scope(tenantId, provider)}:webhook`;
  const persisted = withGovernedMutation({
    tenantId,
    userId: 'processor-sandbox-operator',
    mutationType: 'PROCESSOR_SANDBOX_CONTRACT_REGISTERED',
    entityType: 'processor_sandbox_contract',
    entityId: `${tenantId}:${provider}`,
    operation: 'processorSandbox.registerContract',
    payload: {
      provider,
      configurationDigest: digest({ allowedEvents, allowedCurrencies, maxAmountMinor: input.maxAmountMinor }),
      secretMaterialIncluded: false,
      productionWritesEnabled: false,
    },
  }, (db) => {
    const active = listManagedSecretMetadata(secretScope).find((item) => item.secretType === 'webhook' && !item.revokedAt);
    const secretId = active
      ? rotateManagedSecret({ scope: secretScope, secretType: 'webhook', nextClearText: input.webhookSecret, actorId: 'processor-sandbox-operator', metadata }).nextSecretId
      : storeManagedSecret({ scope: secretScope, secretType: 'webhook', clearText: input.webhookSecret, actorId: 'processor-sandbox-operator', metadata }).record.id;
    const existing = db.prepare('SELECT id, webhookEndpointId FROM processor_sandbox_contracts WHERE tenantId = ? AND provider = ?')
      .get(tenantId, provider) as { id: string; webhookEndpointId: string | null } | undefined;
    const id = existing?.id ?? `psc_${randomBytes(16).toString('hex')}`;
    const endpoint = existing?.webhookEndpointId?.trim() || webhookEndpointId();
    db.prepare(`INSERT INTO processor_sandbox_contracts
      (id, tenantId, provider, webhookEndpointId, allowedEventsJson, allowedCurrenciesJson, maxAmountMinor, secretReference, status, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(tenantId, provider) DO UPDATE SET
        allowedEventsJson=excluded.allowedEventsJson, allowedCurrenciesJson=excluded.allowedCurrenciesJson,
        maxAmountMinor=excluded.maxAmountMinor, secretReference=excluded.secretReference,
        status=excluded.status, updatedAt=excluded.updatedAt`)
      .run(id, tenantId, provider, endpoint, JSON.stringify(allowedEvents), JSON.stringify(allowedCurrencies), input.maxAmountMinor, secretReference, 'ACTIVE_SANDBOX', now, now);
    return { id, endpoint, secretId, secretRotated: Boolean(active) };
  }).result;
  return {
    contractId: persisted.id, tenantId, provider, allowedEvents, allowedCurrencies,
    maxAmountMinor: input.maxAmountMinor, status: 'ACTIVE_SANDBOX', secretId: persisted.secretId,
    secretRotated: persisted.secretRotated, secretReturned: false, productionWritesEnabled: false,
    webhookEndpointId: persisted.endpoint,
    webhookEndpointPath: `/api/processor-webhooks/${persisted.endpoint}`,
    webhookEndpointPublicReachabilityProven: false,
    webhookEndpointExposure: 'LOOPBACK_RUNTIME_ONLY',
  };
}

function contract(tenantId: string, providerValue: string): ContractRow {
  const provider = providerName(providerValue);
  const row = getGovernanceStorage().read('getProcessorSandboxContract', (db) => db.prepare('SELECT * FROM processor_sandbox_contracts WHERE tenantId = ? AND provider = ? AND status = ?').get(tenantId, provider, 'ACTIVE_SANDBOX') as ContractRow | undefined);
  if (!row) throw new Error('PROCESSOR_SANDBOX_CONTRACT_REQUIRED'); return row;
}

function contractByWebhookEndpoint(endpointValue: string): ContractRow {
  const endpointId = String(endpointValue ?? '').trim();
  if (!/^pwh_[A-Za-z0-9_-]{32}$/.test(endpointId)) throw new Error('PROCESSOR_SANDBOX_WEBHOOK_ENDPOINT_UNKNOWN');
  const row = getGovernanceStorage().read('getProcessorSandboxContractByWebhookEndpoint', (db) => db.prepare(`SELECT *
    FROM processor_sandbox_contracts WHERE webhookEndpointId = ? AND status = 'ACTIVE_SANDBOX'`)
    .get(endpointId) as ContractRow | undefined);
  if (!row) throw new Error('PROCESSOR_SANDBOX_WEBHOOK_ENDPOINT_UNKNOWN');
  return row;
}

function normalizedEvent(row: ContractRow, event: Omit<PaymentShadowEventInput, 'provider'>): PaymentShadowEventInput {
  const occurredAtMs = Date.parse(String(event.occurredAt ?? ''));
  const input: PaymentShadowEventInput = {
    ...event,
    provider: row.provider,
    eventId: String(event.eventId ?? '').trim(),
    paymentToken: String(event.paymentToken ?? '').trim(),
    type: String(event.type ?? '').trim().toLowerCase(),
    currency: String(event.currency ?? '').trim().toUpperCase(),
    occurredAt: Number.isFinite(occurredAtMs) ? new Date(occurredAtMs).toISOString() : String(event.occurredAt ?? ''),
  };
  if (!input.eventId || !/^tok_[A-Za-z0-9_-]{6,120}$/.test(input.paymentToken)) throw new Error('PAYMENT_SHADOW_TOKENIZED_IDENTIFIERS_REQUIRED');
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor < 0) throw new Error('PAYMENT_SHADOW_AMOUNT_INVALID');
  if (!/^[A-Z]{3}$/.test(input.currency) || !Number.isFinite(occurredAtMs)) throw new Error('PAYMENT_SHADOW_CURRENCY_OR_TIMESTAMP_INVALID');
  return input;
}

function contractDigest(row: ContractRow): string {
  return paymentInboxContractSnapshotDigest(row);
}

function boundActiveContract(record: PaymentInboxRecord): ContractRow {
  const row = getGovernanceStorage().read('getPaymentInboxBoundContract', (db) => db.prepare(`SELECT * FROM processor_sandbox_contracts
    WHERE id = ? AND tenantId = ? AND provider = ? AND status = 'ACTIVE_SANDBOX'`)
    .get(record.contractId, record.tenantId, record.provider) as ContractRow | undefined);
  if (!row) throw new Error('PAYMENT_INBOX_BOUND_CONTRACT_UNAVAILABLE');
  return row;
}

function processInboxRecord(record: PaymentInboxRecord, workerId: string, now?: number): ProcessorSandboxPaymentReceipt {
  boundActiveContract(record);
  const receipt = ingestVerifiedPaymentShadowInboxEvent({
    tenantId: record.tenantId,
    inboxId: record.id,
    leaseOwner: workerId,
    now,
  });
  return { ...receipt, inboxId: record.id, inboxState: 'PROCESSED', durableBeforeProcessing: true };
}

export function processProcessorSandboxInbox(params: { tenantId: string; workerId?: string; limit?: number; now?: number }) {
  const workerId = params.workerId?.trim() || `processor-sandbox:${params.tenantId}`;
  const outcome = processPaymentInboxBatch({
    tenantId: params.tenantId,
    workerId,
    limit: params.limit ?? 100,
    now: params.now,
    handler: (record) => processInboxRecord(record, workerId, params.now),
  });
  return {
    tenantId: params.tenantId,
    processed: outcome.processed.map((item) => item.result),
    failed: outcome.failed.map((item) => ({ inboxId: item.id, status: item.status, attempts: item.attempts, lastError: item.lastError })),
    metrics: paymentInboxMetrics(params.tenantId, params.now ?? Date.now()),
  };
}

export function redriveProcessorSandboxInboxEvent(params: { tenantId: string; inboxId: string; now?: number }) {
  const record = redrivePaymentInboxEvent(params);
  return { inboxId: record.id, status: record.status, redriveCount: record.redriveCount, tenantId: record.tenantId };
}

function ingestProcessorSandboxEventForContract(params: { row: ContractRow; event: Omit<PaymentShadowEventInput, 'provider'>; signature: string; signatureTimestamp: string; now?: number }): ProcessorSandboxPaymentReceipt {
  const row = params.row;
  assertTokenOnlyPaymentPayload({ tenantId: row.tenantId, surface: 'processor-webhook-ingress', payload: params.event });
  const input = validatePaymentShadowEvent(normalizedEvent(row, params.event));
  if (!(JSON.parse(row.allowedEventsJson) as string[]).includes(input.type.toLowerCase())) throw new Error('PROCESSOR_SANDBOX_EVENT_NOT_ALLOWED');
  if (!(JSON.parse(row.allowedCurrenciesJson) as string[]).includes(input.currency.toUpperCase())) throw new Error('PROCESSOR_SANDBOX_CURRENCY_NOT_ALLOWED');
  if (input.amountMinor > row.maxAmountMinor) throw new Error('PROCESSOR_SANDBOX_AMOUNT_LIMIT_EXCEEDED');
  const managed = readManagedSecret({ scope: scope(row.tenantId, row.provider), secretType: 'webhook', actorId: `processor-sandbox:${row.tenantId}:${row.provider}` });
  const queued = enqueueVerifiedPaymentEvent({
    tenantId: row.tenantId,
    provider: row.provider,
    providerEventId: input.eventId,
    contractId: row.id,
    contractSnapshotDigest: contractDigest(row),
    event: input,
    signature: params.signature,
    signatureTimestamp: params.signatureTimestamp,
    secretMaterial: managed.clearText,
    verifiedAt: new Date(params.now ?? Date.now()).toISOString(),
  }, {}, params.now ?? Date.now());
  if (queued.record.status === 'PROCESSED' && queued.record.receipt) {
    return { ...(queued.record.receipt as ProcessorSandboxPaymentReceipt), duplicate: true };
  }

  const workerId = `processor-sandbox-ingress:${row.tenantId}:${row.provider}`;
  const leased = leasePaymentInboxEvent({ inboxId: queued.record.id, tenantId: row.tenantId, workerId, now: params.now });
  if (!leased) {
    const current = getPaymentInboxRecord(row.tenantId, queued.record.id);
    if (current?.status === 'PROCESSED' && current.receipt) return { ...(current.receipt as ProcessorSandboxPaymentReceipt), duplicate: true };
    throw new Error(`PAYMENT_INBOX_EVENT_PENDING:${current?.status ?? 'UNKNOWN'}`);
  }
  try {
    const receipt = processInboxRecord(leased, workerId, params.now);
    completePaymentInboxEvent({ inboxId: leased.id, workerId, receipt, now: params.now });
    return { ...receipt, duplicate: queued.duplicate };
  } catch (error) {
    failPaymentInboxEvent({ inboxId: leased.id, workerId, error, now: params.now });
    throw error;
  }
}

export function ingestProcessorSandboxEvent(params: { tenantId: string; provider: string; event: Omit<PaymentShadowEventInput, 'provider'>; signature: string; signatureTimestamp: string; now?: number }): ProcessorSandboxPaymentReceipt {
  return ingestProcessorSandboxEventForContract({ ...params, row: contract(params.tenantId, params.provider) });
}

export function ingestProcessorSandboxWebhook(params: { endpointId: string; event: Omit<PaymentShadowEventInput, 'provider'>; signature: string; signatureTimestamp: string; now?: number }): ProcessorSandboxPaymentReceipt {
  return ingestProcessorSandboxEventForContract({ ...params, row: contractByWebhookEndpoint(params.endpointId) });
}

export function processorSandboxStatus(tenantId: string) {
  const rows = getGovernanceStorage().read('processorSandboxStatus', (db) => db.prepare('SELECT provider, webhookEndpointId, allowedEventsJson, allowedCurrenciesJson, maxAmountMinor, status, updatedAt FROM processor_sandbox_contracts WHERE tenantId = ? ORDER BY provider').all(tenantId) as Array<Omit<ContractRow, 'id'|'tenantId'|'secretReference'|'createdAt'>>);
  const contracts = rows.map((row) => ({ provider: row.provider, webhookEndpointPath: `/api/processor-webhooks/${row.webhookEndpointId}`, webhookEndpointPublicReachabilityProven: false, allowedEvents: JSON.parse(row.allowedEventsJson), allowedCurrencies: JSON.parse(row.allowedCurrenciesJson), maxAmountMinor: row.maxAmountMinor, status: row.status, updatedAt: row.updatedAt }));
  return { tenantId, contracts, inbox: paymentInboxMetrics(tenantId), sandboxReady: contracts.some((item) => item.status === 'ACTIVE_SANDBOX'), productionWritesEnabled: false, authority: 'READ_ONLY_SHADOW' };
}

export function suspendProcessorSandboxContract(tenantValue: string, providerValue: string, reason: string) {
  const tenantId = tenantName(tenantValue); const provider = providerName(providerValue); const cleanReason = String(reason ?? '').trim(); if (!cleanReason) throw new Error('PROCESSOR_SANDBOX_SUSPENSION_REASON_REQUIRED');
  const access = withGovernedMutation({
    tenantId,
    userId: 'processor-sandbox-operator',
    mutationType: 'PROCESSOR_SANDBOX_CONTRACT_SUSPENDED',
    entityType: 'processor_sandbox_contract',
    entityId: `${tenantId}:${provider}`,
    operation: 'processorSandbox.suspendContract',
    payload: { provider, reasonDigest: digest(cleanReason), productionWritesEnabled: false },
  }, (db) => {
    const row = db.prepare(`SELECT id FROM processor_sandbox_contracts
      WHERE tenantId = ? AND provider = ? AND status = 'ACTIVE_SANDBOX'`).get(tenantId, provider);
    if (!row) throw new Error('PROCESSOR_SANDBOX_CONTRACT_REQUIRED');
    const result = db.prepare('UPDATE processor_sandbox_contracts SET status = ?, updatedAt = ? WHERE tenantId = ? AND provider = ? AND status = ?')
      .run('SUSPENDED', new Date().toISOString(), tenantId, provider, 'ACTIVE_SANDBOX');
    if (result.changes !== 1) throw new Error('PROCESSOR_SANDBOX_CONTRACT_SUSPEND_CONFLICT');
    return revokeManagedSecret({ scope: scope(tenantId, provider), secretType: 'webhook', actorId: 'processor-sandbox-operator', reason: cleanReason });
  }).result;
  return { tenantId, provider, status: 'SUSPENDED', webhookAuthorityRevoked: true, productionWritesEnabled: false, access };
}
