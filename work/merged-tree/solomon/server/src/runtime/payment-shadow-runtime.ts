import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { getGovernanceStorage } from '../storage/db.js';
import { sha256 } from '../utils/hashing.js';
import { assertTokenOnlyPaymentPayload, inspectPaymentAccountData } from './payment-account-data-boundary.js';

export type PaymentShadowState = 'PENDING' | 'AUTHORIZED' | 'CAPTURED' | 'SETTLED' | 'PARTIALLY_REFUNDED' | 'REFUNDED' | 'DISPUTED' | 'FAILED';
export interface PaymentShadowEventInput { provider: string; eventId: string; type: string; paymentToken: string; amountMinor: number; currency: string; occurredAt: string; metadata?: Record<string, string | number | boolean | null> }
export interface PaymentShadowReceipt { eventId: string; paymentToken: string; duplicate: boolean; accepted: true; state: PaymentShadowState; reconciled: boolean; anomalies: string[]; eventHash: string; authority: 'READ_ONLY_SHADOW'; externalActionPerformed: false }

const TYPE_STATE: Record<string, PaymentShadowState> = {
  'payment.pending': 'PENDING', 'payment.authorized': 'AUTHORIZED', 'payment.captured': 'CAPTURED',
  'payment.settled': 'SETTLED', 'payment.partially_refunded': 'PARTIALLY_REFUNDED', 'payment.refunded': 'REFUNDED',
  'payment.disputed': 'DISPUTED', 'payment.failed': 'FAILED',
};
const ALLOWED: Record<PaymentShadowState, PaymentShadowState[]> = {
  PENDING: ['PENDING'], AUTHORIZED: ['PENDING', 'AUTHORIZED'], CAPTURED: ['AUTHORIZED', 'CAPTURED'],
  SETTLED: ['CAPTURED', 'SETTLED'], PARTIALLY_REFUNDED: ['CAPTURED', 'SETTLED', 'PARTIALLY_REFUNDED'],
  REFUNDED: ['CAPTURED', 'SETTLED', 'PARTIALLY_REFUNDED', 'REFUNDED'], DISPUTED: ['CAPTURED', 'SETTLED', 'DISPUTED'],
  FAILED: ['PENDING', 'AUTHORIZED', 'FAILED'],
};

function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`;
}
function sha(value: string): string { return createHash('sha256').update(value).digest('hex'); }
export function digestPaymentShadowSignature(signature: string): string { return sha(signature); }
function secret(override?: string): string {
  if (override !== undefined) {
    if (!override.trim() || override.length < 32) throw new Error('PAYMENT_SHADOW_SECRET_NOT_CONFIGURED');
    return override;
  }
  const value = process.env.PAYMENT_SHADOW_WEBHOOK_SECRET?.trim();
  if (!value || value.length < 32) throw new Error('PAYMENT_SHADOW_SECRET_NOT_CONFIGURED');
  return value;
}
export function signPaymentShadowEvent(input: PaymentShadowEventInput, timestamp: string, secretMaterial?: string): string {
  return createHmac('sha256', secret(secretMaterial)).update(`${timestamp}.${canonical(input)}`).digest('hex');
}
export function verifyPaymentShadowSignature(input: PaymentShadowEventInput, timestamp: string, signature: string, now = Date.now(), secretMaterial?: string): void {
  const parsed = Date.parse(timestamp);
  if (!Number.isFinite(parsed) || Math.abs(now - parsed) > 5 * 60_000) throw new Error('PAYMENT_SHADOW_SIGNATURE_TIMESTAMP_INVALID');
  const expected = Buffer.from(signPaymentShadowEvent(input, timestamp, secretMaterial), 'hex');
  let supplied: Buffer;
  try { supplied = Buffer.from(signature, 'hex'); } catch { throw new Error('PAYMENT_SHADOW_SIGNATURE_INVALID'); }
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw new Error('PAYMENT_SHADOW_SIGNATURE_INVALID');
}
export function validatePaymentShadowEvent(input: PaymentShadowEventInput): PaymentShadowEventInput {
  const provider = String(input.provider ?? '').trim().toLowerCase();
  const eventId = String(input.eventId ?? '').trim(); const paymentToken = String(input.paymentToken ?? '').trim();
  const type = String(input.type ?? '').trim().toLowerCase(); const currency = String(input.currency ?? '').trim().toUpperCase();
  if (!provider || !eventId || !/^tok_[A-Za-z0-9_-]{6,120}$/.test(paymentToken)) throw new Error('PAYMENT_SHADOW_TOKENIZED_IDENTIFIERS_REQUIRED');
  if (!TYPE_STATE[type]) throw new Error('PAYMENT_SHADOW_EVENT_TYPE_UNSUPPORTED');
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor < 0 || input.amountMinor > 100_000_000_000) throw new Error('PAYMENT_SHADOW_AMOUNT_INVALID');
  if (!/^[A-Z]{3}$/.test(currency) || !Number.isFinite(Date.parse(input.occurredAt))) throw new Error('PAYMENT_SHADOW_CURRENCY_OR_TIMESTAMP_INVALID');
  const inspection = inspectPaymentAccountData(input);
  if (!inspection.allowed) throw new Error(`PAYMENT_SHADOW_RAW_FINANCIAL_DATA_BLOCKED:${inspection.violationClasses.join(',')}`);
  return { ...input, provider, eventId, paymentToken, type, currency, occurredAt: new Date(input.occurredAt).toISOString() };
}

function persistVerifiedPaymentShadowEvent(params: { tenantId: string; input: PaymentShadowEventInput; signatureDigest: string; now?: number }): PaymentShadowReceipt {
  const input = validatePaymentShadowEvent(params.input);
  if (!/^[a-f0-9]{64}$/i.test(params.signatureDigest)) throw new Error('PAYMENT_SHADOW_SIGNATURE_DIGEST_INVALID');
  return getGovernanceStorage().transaction('ingestPaymentShadowEvent', (db) => {
    const eventJson = canonical(input);
    const payloadDigest = sha(eventJson);
    const duplicate = db.prepare('SELECT eventType, paymentToken, payloadDigest, hash, reconciled, anomaliesJson FROM payment_shadow_events WHERE tenantId = ? AND provider = ? AND providerEventId = ?').get(params.tenantId, input.provider, input.eventId) as { eventType: string; paymentToken: string; payloadDigest: string; hash: string; reconciled: number; anomaliesJson: string } | undefined;
    if (duplicate) {
      if (duplicate.payloadDigest !== payloadDigest) throw new Error('PAYMENT_SHADOW_EVENT_ID_CONFLICT');
      return { eventId: input.eventId, paymentToken: duplicate.paymentToken, duplicate: true, accepted: true, state: TYPE_STATE[duplicate.eventType]!, reconciled: duplicate.reconciled === 1, anomalies: JSON.parse(duplicate.anomaliesJson) as string[], eventHash: duplicate.hash, authority: 'READ_ONLY_SHADOW', externalActionPerformed: false };
    }
    const rows = db.prepare('SELECT eventType, amountMinor, currency, occurredAt, receivedAt, hash FROM payment_shadow_events WHERE tenantId = ? AND paymentToken = ? ORDER BY occurredAt ASC, receivedAt ASC, rowid ASC').all(params.tenantId, input.paymentToken) as Array<{ eventType: string; amountMinor: number; currency: string; occurredAt: string; receivedAt: string; hash: string }>;
    const chronologicalPredecessors = rows.filter((row) => row.occurredAt <= input.occurredAt);
    const chronologicalSuccessor = rows.find((row) => row.occurredAt > input.occurredAt);
    const currentState = chronologicalPredecessors.length ? TYPE_STATE[chronologicalPredecessors[chronologicalPredecessors.length - 1]!.eventType] : 'PENDING';
    const state = TYPE_STATE[input.type]!; const anomalies: string[] = [];
    if (!ALLOWED[state].includes(currentState)) anomalies.push(`INVALID_TRANSITION:${currentState}->${state}`);
    if (chronologicalSuccessor) {
      const successorState = TYPE_STATE[chronologicalSuccessor.eventType]!;
      if (!ALLOWED[successorState].includes(state)) anomalies.push(`INVALID_SUCCESSOR_TRANSITION:${state}->${successorState}`);
    }
    if (rows.some((row) => row.currency !== input.currency)) anomalies.push('CURRENCY_MISMATCH');
    const captured = rows.filter((row) => TYPE_STATE[row.eventType] === 'CAPTURED').reduce((sum, row) => sum + row.amountMinor, 0);
    const refunded = rows.filter((row) => ['PARTIALLY_REFUNDED', 'REFUNDED'].includes(TYPE_STATE[row.eventType])).reduce((sum, row) => sum + row.amountMinor, 0) + (['PARTIALLY_REFUNDED', 'REFUNDED'].includes(state) ? input.amountMinor : 0);
    if (refunded > captured) anomalies.push('REFUND_EXCEEDS_CAPTURE');
    const lastReceived = db.prepare('SELECT hash FROM payment_shadow_events WHERE tenantId = ? AND paymentToken = ? ORDER BY rowid DESC LIMIT 1').get(params.tenantId, input.paymentToken) as { hash: string } | undefined;
    const previousHash = lastReceived?.hash ?? '0'.repeat(64); const receivedAt = new Date(params.now ?? Date.now()).toISOString();
    const signatureDigest = params.signatureDigest.toLowerCase(); const hash = sha(`${params.tenantId}|${previousHash}|${payloadDigest}|${receivedAt}`);
    db.prepare('INSERT INTO payment_shadow_events (id, tenantId, provider, providerEventId, eventType, paymentToken, amountMinor, currency, occurredAt, receivedAt, signatureDigest, payloadDigest, eventJson, reconciled, anomaliesJson, previousHash, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(`pse_${hash.slice(0, 24)}`, params.tenantId, input.provider, input.eventId, input.type, input.paymentToken, input.amountMinor, input.currency, input.occurredAt, receivedAt, signatureDigest, payloadDigest, eventJson, anomalies.length === 0 ? 1 : 0, JSON.stringify(anomalies), previousHash, hash);
    return { eventId: input.eventId, paymentToken: input.paymentToken, duplicate: false, accepted: true, state, reconciled: anomalies.length === 0, anomalies, eventHash: hash, authority: 'READ_ONLY_SHADOW', externalActionPerformed: false };
  });
}

export function ingestVerifiedPaymentShadowInboxEvent(params: { tenantId: string; inboxId: string; leaseOwner: string; now?: number }): PaymentShadowReceipt {
  const row = getGovernanceStorage().read('getVerifiedPaymentShadowInboxEvent', (db) => db.prepare(`
    SELECT inbox.tenantId, inbox.provider, inbox.providerEventId, inbox.contractId,
      inbox.contractSnapshotDigest, inbox.payloadDigest, inbox.verificationDigest, inbox.eventJson,
      inbox.signatureDigest, inbox.signatureTimestamp
    FROM payment_event_inbox AS inbox
    JOIN processor_sandbox_contracts AS contract
      ON contract.id = inbox.contractId AND contract.tenantId = inbox.tenantId AND contract.provider = inbox.provider
    WHERE inbox.id = ? AND inbox.tenantId = ? AND inbox.verificationStatus = 'VERIFIED'
      AND inbox.status = 'LEASED' AND inbox.leaseOwner = ? AND contract.status = 'ACTIVE_SANDBOX'`)
    .get(params.inboxId, params.tenantId, params.leaseOwner) as {
      tenantId: string; provider: string; providerEventId: string; contractId: string;
      contractSnapshotDigest: string; payloadDigest: string; verificationDigest: string;
      eventJson: string; signatureDigest: string; signatureTimestamp: string;
    } | undefined);
  if (!row) throw new Error('PAYMENT_SHADOW_VERIFIED_INBOX_LEASE_REQUIRED');
  const input = validatePaymentShadowEvent(JSON.parse(row.eventJson) as PaymentShadowEventInput);
  if (input.provider !== row.provider || input.eventId !== row.providerEventId || sha256(input) !== row.payloadDigest) {
    throw new Error('PAYMENT_SHADOW_VERIFIED_INBOX_PAYLOAD_INVALID');
  }
  const expectedVerificationDigest = sha256({
    tenantId: row.tenantId,
    provider: row.provider,
    providerEventId: row.providerEventId,
    contractId: row.contractId,
    contractSnapshotDigest: row.contractSnapshotDigest,
    payloadDigest: row.payloadDigest,
    signatureDigest: row.signatureDigest,
    signatureTimestamp: row.signatureTimestamp,
  });
  if (expectedVerificationDigest !== row.verificationDigest) throw new Error('PAYMENT_SHADOW_VERIFIED_INBOX_PROOF_INVALID');
  return persistVerifiedPaymentShadowEvent({ tenantId: row.tenantId, input, signatureDigest: row.signatureDigest, now: params.now });
}

export function ingestPaymentShadowEvent(params: { tenantId: string; input: PaymentShadowEventInput; signature: string; signatureTimestamp: string; now?: number; secretMaterial?: string }): PaymentShadowReceipt {
  assertTokenOnlyPaymentPayload({ tenantId: params.tenantId, surface: 'payment-shadow-ingress', payload: params.input });
  const input = validatePaymentShadowEvent(params.input);
  verifyPaymentShadowSignature(input, params.signatureTimestamp, params.signature, params.now, params.secretMaterial);
  return persistVerifiedPaymentShadowEvent({ tenantId: params.tenantId, input, signatureDigest: digestPaymentShadowSignature(params.signature), now: params.now });
}

export function paymentShadowStatus(tenantId: string): Record<string, unknown> {
  return getGovernanceStorage().read('paymentShadowStatus', (db) => {
    const rows = db.prepare('SELECT eventType, paymentToken, amountMinor, currency, occurredAt, receivedAt, reconciled, anomaliesJson, previousHash, hash FROM payment_shadow_events WHERE tenantId = ? ORDER BY rowid ASC').all(tenantId) as Array<any>;
    const tokens = new Map<string, any[]>(); for (const row of rows) tokens.set(row.paymentToken, [...(tokens.get(row.paymentToken) ?? []), row]);
    let brokenChains = 0; for (const events of tokens.values()) for (let index = 0; index < events.length; index += 1) if (events[index].previousHash !== (index ? events[index - 1].hash : '0'.repeat(64))) brokenChains += 1;
    const states: Record<string, number> = {}; for (const events of tokens.values()) { const chronological = [...events].sort((a, b) => a.occurredAt.localeCompare(b.occurredAt) || a.receivedAt.localeCompare(b.receivedAt)); const state = TYPE_STATE[chronological[chronological.length - 1].eventType]!; states[state] = (states[state] ?? 0) + 1; }
    const reconciliationRequired = rows.filter((row) => row.reconciled !== 1).length;
    const anomalyCounts: Record<string, number> = {};
    for (const row of rows) for (const anomaly of JSON.parse(row.anomaliesJson) as string[]) anomalyCounts[anomaly] = (anomalyCounts[anomaly] ?? 0) + 1;
    const secretConfigured = (process.env.PAYMENT_SHADOW_WEBHOOK_SECRET?.trim()?.length ?? 0) >= 32;
    return { authority: 'READ_ONLY_SHADOW', eventCount: rows.length, paymentCount: tokens.size, states, reconciliationRequired, anomalyCounts, brokenChains, chainValid: brokenChains === 0, externalWritesEnabled: false, rawCardDataAccepted: false, shadowIngestionReady: secretConfigured && brokenChains === 0, operationalLoadReady: false, productionFinancialWritesReady: false, evidenceSticker: { label: reconciliationRequired ? 'Financial evidence needs review' : 'Financial evidence reconciled', description: `${rows.length} signed events across ${tokens.size} tokenized payments; ${reconciliationRequired} event(s) require operator reconciliation.`, inspectPath: '/api/payment-shadow/status' }, blockers: ['processor contract and event schema', 'production credentials and webhook rotation', 'deployment load and recovery qualification', 'PCI/compliance acceptance'] };
  });
}
