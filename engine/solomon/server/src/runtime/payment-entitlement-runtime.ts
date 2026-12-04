import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { getGovernanceStorage } from '../storage/db.js';
import { assertTenantExists } from '../storage/tenants.js';
import { canonicalJson } from '../utils/canonical-json.js';
import { chainedHash, GENESIS_HASH, sha256 } from '../utils/hashing.js';
import {
  listManagedSecretMetadata,
  readManagedSecret,
  revokeManagedSecret,
  rotateManagedSecret,
  storeManagedSecret,
} from './control-plane/secrets-layer.js';

export type PaymentEntitlementState = 'ACTIVE' | 'PAST_DUE' | 'CANCELED' | 'REVOKED';
export type PaymentEntitlementEventType =
  | 'subscription.activated'
  | 'subscription.renewed'
  | 'subscription.updated'
  | 'subscription.past_due'
  | 'subscription.canceled'
  | 'subscription.revoked'
  | 'payment.failed'
  | 'payment.recovered';

export interface PaymentEntitlementEvent {
  eventId: string;
  type: PaymentEntitlementEventType | string;
  externalCustomerReference: string;
  subscriptionReference: string;
  planId: string;
  occurredAt: string;
}

export interface PaymentEntitlementContractInput {
  provider: string;
  externalCustomerReference: string;
  allowedPlanIds: string[];
  webhookSecret: string;
}

export interface PaymentEntitlementReceipt {
  eventId: string;
  duplicate: boolean;
  previousState: PaymentEntitlementState | 'UNENTITLED';
  state: PaymentEntitlementState;
  planId: string;
  entitled: boolean;
  entitlementChanged: boolean;
  evidenceHash: string;
  authority: 'VERIFIED_PROVIDER_EVENT';
  externalFinancialActionPerformed: false;
}

interface ContractRow {
  id: string;
  tenantId: string;
  provider: string;
  webhookEndpointId: string;
  externalCustomerDigest: string;
  allowedPlanIdsJson: string;
  secretReference: string;
  status: 'ACTIVE' | 'SUSPENDED';
  createdAt: string;
  updatedAt: string;
}

interface EntitlementRow {
  tenantId: string;
  provider: string;
  state: PaymentEntitlementState;
  planId: string;
  subscriptionDigest: string;
  lastProviderEventId: string;
  lastEventOccurredAt: string;
  lastEventHash: string;
  updatedAt: string;
}

const EVENT_STATE: Record<PaymentEntitlementEventType, PaymentEntitlementState> = {
  'subscription.activated': 'ACTIVE',
  'subscription.renewed': 'ACTIVE',
  'subscription.updated': 'ACTIVE',
  'subscription.past_due': 'PAST_DUE',
  'subscription.canceled': 'CANCELED',
  'subscription.revoked': 'REVOKED',
  'payment.failed': 'PAST_DUE',
  'payment.recovered': 'ACTIVE',
};

function providerName(value: unknown): string {
  const provider = String(value ?? '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{1,63}$/.test(provider)) throw new Error('PAYMENT_ENTITLEMENT_PROVIDER_INVALID');
  return provider;
}

function tokenizedReference(value: unknown, prefix: 'cus' | 'sub'): string {
  const normalized = String(value ?? '').trim();
  const pattern = prefix === 'cus' ? /^cus_[A-Za-z0-9_-]{6,160}$/ : /^sub_[A-Za-z0-9_-]{6,160}$/;
  if (!pattern.test(normalized)) throw new Error(`PAYMENT_ENTITLEMENT_${prefix.toUpperCase()}_REFERENCE_INVALID`);
  return normalized;
}

function planId(value: unknown): string {
  const normalized = String(value ?? '').trim().toLowerCase();
  if (!/^plan_[a-z0-9][a-z0-9_-]{2,63}$/.test(normalized)) throw new Error('PAYMENT_ENTITLEMENT_PLAN_INVALID');
  return normalized;
}

function digestReference(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function scope(tenantId: string, provider: string): string {
  return `payment-entitlement/${tenantId}/${provider}`;
}

function endpointId(): string {
  return `pew_${randomBytes(24).toString('base64url')}`;
}

function normalizeEvent(input: PaymentEntitlementEvent): PaymentEntitlementEvent & { type: PaymentEntitlementEventType } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('PAYMENT_ENTITLEMENT_EVENT_INVALID');
  const allowedFields = new Set(['eventId', 'type', 'externalCustomerReference', 'subscriptionReference', 'planId', 'occurredAt']);
  if (Object.keys(input).some((field) => !allowedFields.has(field))) throw new Error('PAYMENT_ENTITLEMENT_EVENT_FIELD_UNSUPPORTED');
  const eventId = String(input?.eventId ?? '').trim();
  const type = String(input?.type ?? '').trim().toLowerCase() as PaymentEntitlementEventType;
  const occurredAtMs = Date.parse(String(input?.occurredAt ?? ''));
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{5,160}$/.test(eventId)) throw new Error('PAYMENT_ENTITLEMENT_EVENT_ID_INVALID');
  if (!(type in EVENT_STATE)) throw new Error('PAYMENT_ENTITLEMENT_EVENT_TYPE_UNSUPPORTED');
  if (!Number.isFinite(occurredAtMs)) throw new Error('PAYMENT_ENTITLEMENT_EVENT_TIME_INVALID');
  return {
    eventId,
    type,
    externalCustomerReference: tokenizedReference(input.externalCustomerReference, 'cus'),
    subscriptionReference: tokenizedReference(input.subscriptionReference, 'sub'),
    planId: planId(input.planId),
    occurredAt: new Date(occurredAtMs).toISOString(),
  };
}

export function signPaymentEntitlementEvent(event: PaymentEntitlementEvent, timestamp: string, secret: string): string {
  if (!secret.trim() || secret.length < 32) throw new Error('PAYMENT_ENTITLEMENT_SECRET_INVALID');
  const normalized = normalizeEvent(event);
  return createHmac('sha256', secret).update(`${timestamp}.${canonicalJson(normalized)}`).digest('hex');
}

function verifySignature(event: PaymentEntitlementEvent, timestamp: string, signature: string, secret: string, now: number): void {
  const parsed = Date.parse(timestamp);
  if (!Number.isFinite(parsed) || Math.abs(now - parsed) > 5 * 60_000) throw new Error('PAYMENT_ENTITLEMENT_SIGNATURE_TIMESTAMP_INVALID');
  const expected = Buffer.from(signPaymentEntitlementEvent(event, timestamp, secret), 'hex');
  const supplied = /^[a-f0-9]{64}$/i.test(signature) ? Buffer.from(signature, 'hex') : Buffer.alloc(0);
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw new Error('PAYMENT_ENTITLEMENT_SIGNATURE_INVALID');
}

export function registerPaymentEntitlementContract(tenantId: string, input: PaymentEntitlementContractInput) {
  assertTenantExists(tenantId);
  const provider = providerName(input.provider);
  const externalCustomerReference = tokenizedReference(input.externalCustomerReference, 'cus');
  const allowedPlanIds = [...new Set((input.allowedPlanIds ?? []).map(planId))].sort();
  if (!allowedPlanIds.length) throw new Error('PAYMENT_ENTITLEMENT_PLAN_REQUIRED');
  if (!input.webhookSecret?.trim() || input.webhookSecret.length < 32) throw new Error('PAYMENT_ENTITLEMENT_SECRET_INVALID');
  const secretScope = scope(tenantId, provider);
  const metadata = { tenantId, provider, purpose: 'tenant-entitlement-webhook' };
  const activeSecret = listManagedSecretMetadata(secretScope).find((entry) => entry.secretType === 'webhook' && !entry.revokedAt);
  const secretId = activeSecret
    ? rotateManagedSecret({ scope: secretScope, secretType: 'webhook', nextClearText: input.webhookSecret, actorId: 'payment-entitlement-operator', metadata }).nextSecretId
    : storeManagedSecret({ scope: secretScope, secretType: 'webhook', clearText: input.webhookSecret, actorId: 'payment-entitlement-operator', metadata }).record.id;
  const now = new Date().toISOString();
  const persisted = getGovernanceStorage().transaction('registerPaymentEntitlementContract', (db) => {
    const existing = db.prepare('SELECT id, webhookEndpointId FROM payment_entitlement_contracts WHERE tenantId = ? AND provider = ?')
      .get(tenantId, provider) as { id: string; webhookEndpointId: string } | undefined;
    const id = existing?.id ?? `pec_${randomBytes(16).toString('hex')}`;
    const webhookEndpointId = existing?.webhookEndpointId || endpointId();
    db.prepare(`INSERT INTO payment_entitlement_contracts
      (id, tenantId, provider, webhookEndpointId, externalCustomerDigest, allowedPlanIdsJson, secretReference, status, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)
      ON CONFLICT(tenantId, provider) DO UPDATE SET
        externalCustomerDigest=excluded.externalCustomerDigest,
        allowedPlanIdsJson=excluded.allowedPlanIdsJson,
        secretReference=excluded.secretReference,
        status='ACTIVE', updatedAt=excluded.updatedAt`)
      .run(id, tenantId, provider, webhookEndpointId, digestReference(externalCustomerReference), JSON.stringify(allowedPlanIds), `sealed:${secretScope}:webhook`, now, now);
    return { id, webhookEndpointId };
  });
  return {
    contractId: persisted.id,
    provider,
    tenantId,
    allowedPlanIds,
    webhookEndpointId: persisted.webhookEndpointId,
    webhookEndpointPath: `/api/payment-entitlement-webhooks/${persisted.webhookEndpointId}`,
    secretId,
    secretRotated: Boolean(activeSecret),
    secretReturned: false,
    externalCustomerReferenceStored: false,
    status: 'ACTIVE' as const,
  };
}

function contractByEndpoint(value: string): ContractRow {
  const endpoint = String(value ?? '').trim();
  if (!/^pew_[A-Za-z0-9_-]{32}$/.test(endpoint)) throw new Error('PAYMENT_ENTITLEMENT_ENDPOINT_UNKNOWN');
  const row = getGovernanceStorage().read('getPaymentEntitlementContractByEndpoint', (db) => db.prepare(
    "SELECT * FROM payment_entitlement_contracts WHERE webhookEndpointId = ? AND status = 'ACTIVE'",
  ).get(endpoint) as ContractRow | undefined);
  if (!row) throw new Error('PAYMENT_ENTITLEMENT_ENDPOINT_UNKNOWN');
  return row;
}

function transitionAllowed(previous: PaymentEntitlementState | 'UNENTITLED', next: PaymentEntitlementState, sameSubscription: boolean, type: PaymentEntitlementEventType): boolean {
  if (previous === 'UNENTITLED') return next === 'ACTIVE' && type === 'subscription.activated';
  if (previous === 'ACTIVE') return ['ACTIVE', 'PAST_DUE', 'CANCELED', 'REVOKED'].includes(next);
  if (previous === 'PAST_DUE') return ['ACTIVE', 'PAST_DUE', 'CANCELED', 'REVOKED'].includes(next);
  if (previous === 'CANCELED' || previous === 'REVOKED') {
    return next === 'ACTIVE' && type === 'subscription.activated' && !sameSubscription;
  }
  return false;
}

export function ingestPaymentEntitlementWebhook(params: {
  endpointId: string;
  event: PaymentEntitlementEvent;
  signature: string;
  signatureTimestamp: string;
  now?: number;
}): PaymentEntitlementReceipt {
  const row = contractByEndpoint(params.endpointId);
  const event = normalizeEvent(params.event);
  const payloadDigest = sha256(event);
  const customerDigest = digestReference(event.externalCustomerReference);
  const subscriptionDigest = digestReference(event.subscriptionReference);
  if (customerDigest !== row.externalCustomerDigest) throw new Error('PAYMENT_ENTITLEMENT_CUSTOMER_MISMATCH');
  const allowedPlans = JSON.parse(row.allowedPlanIdsJson) as string[];
  if (!allowedPlans.includes(event.planId)) throw new Error('PAYMENT_ENTITLEMENT_PLAN_NOT_ALLOWED');
  const secret = readManagedSecret({ scope: scope(row.tenantId, row.provider), secretType: 'webhook', actorId: `payment-entitlement:${row.tenantId}:${row.provider}` });
  const nowMs = params.now ?? Date.now();
  verifySignature(event, params.signatureTimestamp, params.signature, secret.clearText, nowMs);
  const signatureDigest = digestReference(params.signature.toLowerCase());

  return getGovernanceStorage().transaction('applyVerifiedPaymentEntitlement', (db) => {
    const duplicate = db.prepare(`SELECT payloadDigest, resultJson FROM payment_entitlement_events
      WHERE tenantId = ? AND provider = ? AND providerEventId = ?`)
      .get(row.tenantId, row.provider, event.eventId) as { payloadDigest: string; resultJson: string } | undefined;
    if (duplicate) {
      if (duplicate.payloadDigest !== payloadDigest) throw new Error('PAYMENT_ENTITLEMENT_EVENT_ID_CONFLICT');
      return { ...(JSON.parse(duplicate.resultJson) as PaymentEntitlementReceipt), duplicate: true };
    }

    const current = db.prepare('SELECT * FROM tenant_payment_entitlements WHERE tenantId = ? AND provider = ?')
      .get(row.tenantId, row.provider) as EntitlementRow | undefined;
    if (current && event.occurredAt < current.lastEventOccurredAt) throw new Error('PAYMENT_ENTITLEMENT_STALE_EVENT');
    const previousState = current?.state ?? 'UNENTITLED';
    const nextState = EVENT_STATE[event.type];
    const sameSubscription = current?.subscriptionDigest === subscriptionDigest;
    if (!transitionAllowed(previousState, nextState, sameSubscription, event.type)) {
      throw new Error(`PAYMENT_ENTITLEMENT_TRANSITION_BLOCKED:${previousState}->${nextState}`);
    }
    const entitlementChanged = previousState !== nextState
      || current?.planId !== event.planId
      || current?.subscriptionDigest !== subscriptionDigest;
    const receivedAt = new Date(nowMs).toISOString();
    const previousHash = current?.lastEventHash ?? GENESIS_HASH;
    const evidenceHash = chainedHash(previousHash, {
      tenantId: row.tenantId,
      provider: row.provider,
      providerEventId: event.eventId,
      eventType: event.type,
      payloadDigest,
      signatureDigest,
      previousState,
      nextState,
      planId: event.planId,
      subscriptionDigest,
      occurredAt: event.occurredAt,
      receivedAt,
    });
    const receipt: PaymentEntitlementReceipt = {
      eventId: event.eventId,
      duplicate: false,
      previousState,
      state: nextState,
      planId: event.planId,
      entitled: nextState === 'ACTIVE',
      entitlementChanged,
      evidenceHash,
      authority: 'VERIFIED_PROVIDER_EVENT',
      externalFinancialActionPerformed: false,
    };
    db.prepare(`INSERT INTO payment_entitlement_events
      (id, tenantId, provider, providerEventId, eventType, payloadDigest, signatureDigest,
       previousState, nextState, planId, subscriptionDigest, occurredAt, receivedAt, previousHash, hash, resultJson)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(`pee_${evidenceHash.slice(0, 24)}`, row.tenantId, row.provider, event.eventId, event.type, payloadDigest, signatureDigest,
        previousState, nextState, event.planId, subscriptionDigest, event.occurredAt, receivedAt, previousHash, evidenceHash, JSON.stringify(receipt));
    db.prepare(`INSERT INTO tenant_payment_entitlements
      (tenantId, provider, state, planId, subscriptionDigest, lastProviderEventId, lastEventOccurredAt, lastEventHash, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(tenantId, provider) DO UPDATE SET state=excluded.state, planId=excluded.planId,
        subscriptionDigest=excluded.subscriptionDigest, lastProviderEventId=excluded.lastProviderEventId,
        lastEventOccurredAt=excluded.lastEventOccurredAt, lastEventHash=excluded.lastEventHash, updatedAt=excluded.updatedAt`)
      .run(row.tenantId, row.provider, nextState, event.planId, subscriptionDigest, event.eventId, event.occurredAt, evidenceHash, receivedAt);
    return receipt;
  });
}

export function resolveTenantPaymentEntitlement(tenantId: string) {
  assertTenantExists(tenantId);
  return getGovernanceStorage().read('resolveTenantPaymentEntitlement', (db) => {
    const rows = db.prepare(`SELECT provider, state, planId, lastProviderEventId, lastEventOccurredAt, lastEventHash, updatedAt
      FROM tenant_payment_entitlements WHERE tenantId = ? ORDER BY provider`).all(tenantId) as Array<Omit<EntitlementRow, 'tenantId' | 'subscriptionDigest'>>;
    const active = rows.filter((entry) => entry.state === 'ACTIVE');
    return {
      tenantId,
      entitled: active.length > 0,
      state: active.length ? 'ACTIVE' as const : rows[0]?.state ?? 'UNENTITLED' as const,
      providerStates: rows,
      authority: rows.length ? 'VERIFIED_PROVIDER_EVENT' as const : 'NO_PROVIDER_EVENT' as const,
      enforcementReady: true,
      rawCustomerReferencesStored: false,
    };
  });
}

export function suspendPaymentEntitlementContract(tenantId: string, providerValue: string, reason: string) {
  assertTenantExists(tenantId);
  const provider = providerName(providerValue);
  const cleanReason = String(reason ?? '').trim();
  if (!cleanReason) throw new Error('PAYMENT_ENTITLEMENT_SUSPENSION_REASON_REQUIRED');
  const existing = getGovernanceStorage().read('getPaymentEntitlementContractForSuspension', (db) => db.prepare(
    "SELECT id FROM payment_entitlement_contracts WHERE tenantId = ? AND provider = ? AND status = 'ACTIVE'",
  ).get(tenantId, provider) as { id: string } | undefined);
  if (!existing) throw new Error('PAYMENT_ENTITLEMENT_CONTRACT_REQUIRED');
  const access = revokeManagedSecret({ scope: scope(tenantId, provider), secretType: 'webhook', actorId: 'payment-entitlement-operator', reason: cleanReason });
  const updatedAt = new Date().toISOString();
  getGovernanceStorage().write('suspendPaymentEntitlementContract', (db) => {
    return db.prepare('UPDATE payment_entitlement_contracts SET status = ?, updatedAt = ? WHERE id = ?')
      .run('SUSPENDED', updatedAt, existing.id);
  });
  return { tenantId, provider, status: 'SUSPENDED' as const, webhookAuthorityRevoked: true, access };
}
