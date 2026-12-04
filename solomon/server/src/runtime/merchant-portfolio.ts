import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { getGovernanceStorage, withGovernedMutation } from '../storage/db.js';
import { ConnectorOAuthRuntime } from './connector-oauth-runtime.js';
import { deviceTimezone } from './device-location.js';

export type MerchantAccountType = 'PORTFOLIO' | 'CUSTOMER' | 'SUB_BUSINESS' | 'INDEPENDENT';
export type MerchantOperatingModel = 'PAYMENT_MERCHANT' | 'ECOMMERCE' | 'HYBRID' | 'GENERAL';
export type MerchantAccountStatus = 'ONBOARDING' | 'ACTIVE' | 'SUSPENDED' | 'ARCHIVED';
export type MerchantConnectorRole =
  | 'STOREFRONT' | 'CUSTOM_SITE' | 'PAYMENT_PROCESSOR' | 'SUPPLIER' | 'FULFILLMENT'
  | 'SHIPPING' | 'TAX' | 'ACCOUNTING_RECONCILIATION' | 'CUSTOMER_SUPPORT'
  | 'MARKETING' | 'MARKETPLACE' | 'ANALYTICS' | 'COMMUNICATION' | 'OTHER';
export type MerchantBindingStatus = 'SETUP_REQUIRED' | 'TOKEN_READY' | 'PROVEN' | 'DEGRADED' | 'SUSPENDED';

interface MerchantAccountRow {
  id: string;
  tenantId: string;
  idempotencyKeyDigest: string;
  parentMerchantId: string | null;
  accountType: MerchantAccountType;
  operatingModel: MerchantOperatingModel;
  dataScopeId: string;
  displayName: string;
  legalName: string;
  locale: string;
  currency: string;
  timezone: string;
  status: MerchantAccountStatus;
  externalReferenceDigest: string | null;
  createdAt: string;
  updatedAt: string;
}

interface MerchantConnectorBindingRow {
  id: string;
  tenantId: string;
  merchantId: string;
  connectorId: string;
  connectionId: string;
  role: MerchantConnectorRole;
  status: MerchantBindingStatus;
  sharedWithDescendants: number;
  externalAccountReferenceDigest: string | null;
  lastProofDigest: string | null;
  createdAt: string;
  updatedAt: string;
}

const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const idPattern = /^[a-z0-9][a-z0-9._-]{0,119}$/;
const accountTypes: MerchantAccountType[] = ['PORTFOLIO', 'CUSTOMER', 'SUB_BUSINESS', 'INDEPENDENT'];
const operatingModels: MerchantOperatingModel[] = ['PAYMENT_MERCHANT', 'ECOMMERCE', 'HYBRID', 'GENERAL'];
const accountStatuses: MerchantAccountStatus[] = ['ONBOARDING', 'ACTIVE', 'SUSPENDED', 'ARCHIVED'];
const bindingRoles: MerchantConnectorRole[] = ['STOREFRONT', 'CUSTOM_SITE', 'PAYMENT_PROCESSOR', 'SUPPLIER', 'FULFILLMENT', 'SHIPPING', 'TAX', 'ACCOUNTING_RECONCILIATION', 'CUSTOMER_SUPPORT', 'MARKETING', 'MARKETPLACE', 'ANALYTICS', 'COMMUNICATION', 'OTHER'];

function clean(value: unknown, field: string, max = 240): string {
  const result = String(value ?? '').trim();
  if (!result || result.length > max) throw new Error(`MERCHANT_PORTFOLIO_${field}_INVALID`);
  return result;
}

function optional(value: unknown, max = 240): string | null {
  if (value === undefined || value === null || value === '') return null;
  const result = String(value).trim();
  if (!result || result.length > max) throw new Error('MERCHANT_PORTFOLIO_OPTIONAL_VALUE_INVALID');
  return result;
}

function normalizedId(value: unknown, field: string): string {
  const result = clean(value, field, 120).toLowerCase();
  if (!idPattern.test(result)) throw new Error(`MERCHANT_PORTFOLIO_${field}_INVALID`);
  return result;
}

function enumValue<T extends string>(value: unknown, values: readonly T[], field: string, fallback?: T): T {
  const candidate = String(value ?? fallback ?? '').trim().toUpperCase() as T;
  if (!values.includes(candidate)) throw new Error(`MERCHANT_PORTFOLIO_${field}_INVALID`);
  return candidate;
}

function mapAccount(row: MerchantAccountRow) {
  return {
    merchantId: row.id,
    tenantId: row.tenantId,
    parentMerchantId: row.parentMerchantId,
    accountType: row.accountType,
    operatingModel: row.operatingModel,
    dataScopeId: row.dataScopeId,
    displayName: row.displayName,
    legalName: row.legalName,
    locale: row.locale,
    currency: row.currency,
    timezone: row.timezone,
    status: row.status,
    externalReferenceStoredAsDigest: row.externalReferenceDigest !== null,
    dataOwnership: 'MERCHANT_ISOLATED_WITHIN_TENANT' as const,
    orchestrationOwnership: row.accountType === 'PORTFOLIO' || row.accountType === 'INDEPENDENT' ? 'DIRECT' as const : 'PARENT_PORTFOLIO' as const,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapBinding(row: MerchantConnectorBindingRow, requestedMerchantId = row.merchantId) {
  return {
    bindingId: row.id,
    tenantId: row.tenantId,
    merchantId: requestedMerchantId,
    sourceMerchantId: row.merchantId,
    inherited: row.merchantId !== requestedMerchantId,
    connectorId: row.connectorId,
    connectionId: row.connectionId,
    role: row.role,
    status: row.status,
    sharedWithDescendants: row.sharedWithDescendants === 1,
    externalAccountReferenceStoredAsDigest: row.externalAccountReferenceDigest !== null,
    liveProofStored: row.lastProofDigest !== null,
    rawCredentialStoredHere: false as const,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function loadAccount(db: DatabaseSync, tenantId: string, merchantId: string): MerchantAccountRow {
  const row = db.prepare('SELECT * FROM merchant_accounts WHERE tenantId = ? AND id = ?').get(tenantId, merchantId) as unknown as MerchantAccountRow | undefined;
  if (!row) throw new Error('MERCHANT_ACCOUNT_NOT_FOUND');
  return row;
}

function validateParent(db: DatabaseSync, tenantId: string, accountType: MerchantAccountType, parentMerchantId: string | null): void {
  if (accountType === 'PORTFOLIO' || accountType === 'INDEPENDENT') {
    if (parentMerchantId) throw new Error('MERCHANT_PORTFOLIO_ROOT_CANNOT_HAVE_PARENT');
    return;
  }
  if (!parentMerchantId) throw new Error('MERCHANT_PORTFOLIO_PARENT_REQUIRED');
  const parent = loadAccount(db, tenantId, parentMerchantId);
  if (accountType === 'CUSTOMER' && parent.accountType !== 'PORTFOLIO') throw new Error('MERCHANT_CUSTOMER_PARENT_MUST_BE_PORTFOLIO');
  if (accountType === 'SUB_BUSINESS' && !['CUSTOMER', 'SUB_BUSINESS'].includes(parent.accountType)) throw new Error('MERCHANT_SUB_BUSINESS_PARENT_INVALID');
}

export function createMerchantAccount(input: {
  tenantId: string;
  actorId: string;
  idempotencyKey: string;
  parentMerchantId?: string;
  accountType?: MerchantAccountType;
  operatingModel?: MerchantOperatingModel;
  displayName: string;
  legalName?: string;
  locale?: string;
  currency?: string;
  timezone?: string;
  status?: MerchantAccountStatus;
  externalReference?: string;
}) {
  const tenantId = clean(input.tenantId, 'TENANT', 160);
  const actorId = clean(input.actorId, 'ACTOR', 160);
  const key = clean(input.idempotencyKey, 'IDEMPOTENCY_KEY', 180);
  const keyDigest = sha(key);
  const accountType = enumValue(input.accountType, accountTypes, 'ACCOUNT_TYPE', input.parentMerchantId ? 'CUSTOMER' : 'INDEPENDENT');
  const operatingModel = enumValue(input.operatingModel, operatingModels, 'OPERATING_MODEL', accountType === 'CUSTOMER' || accountType === 'SUB_BUSINESS' ? 'PAYMENT_MERCHANT' : 'GENERAL');
  const status = enumValue(input.status, accountStatuses, 'STATUS', 'ONBOARDING');
  const parentMerchantId = input.parentMerchantId ? clean(input.parentMerchantId, 'PARENT_ID', 160) : null;
  const displayName = clean(input.displayName, 'DISPLAY_NAME', 200);
  const legalName = optional(input.legalName, 240) ?? displayName;
  const locale = optional(input.locale, 40) ?? 'en-US';
  const currency = (optional(input.currency, 3) ?? 'USD').toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error('MERCHANT_PORTFOLIO_CURRENCY_INVALID');
  // No record-supplied zone → THIS DEVICE's zone (location agnostic; never a hardcoded region).
  const timezone = optional(input.timezone, 80) ?? deviceTimezone();
  const externalReferenceDigest = input.externalReference ? sha(clean(input.externalReference, 'EXTERNAL_REFERENCE', 2000)) : null;
  const merchantId = `merchant_${sha(`${tenantId}:${key}`).slice(0, 28)}`;
  const dataScopeId = `merchant_data_${sha(`${tenantId}:${merchantId}`).slice(0, 28)}`;
  const timestamp = new Date().toISOString();
  const result = withGovernedMutation({
    tenantId, userId: actorId, mutationType: 'MERCHANT_ACCOUNT_CREATED', entityType: 'merchant_account', entityId: merchantId,
    operation: 'merchantPortfolio.createAccount', payload: { keyDigest, parentMerchantId, accountType, operatingModel, externalReferenceDigest, dataScopeId },
  }, (db) => {
    const collision = db.prepare('SELECT tenantId FROM merchant_accounts WHERE id = ?').get(merchantId) as { tenantId: string } | undefined;
    if (collision && collision.tenantId !== tenantId) throw new Error('TENANT_ENTITY_ID_COLLISION');
    validateParent(db, tenantId, accountType, parentMerchantId);
    const existing = db.prepare('SELECT * FROM merchant_accounts WHERE tenantId = ? AND idempotencyKeyDigest = ?').get(tenantId, keyDigest) as unknown as MerchantAccountRow | undefined;
    if (existing) {
      const sameIntent = existing.parentMerchantId === parentMerchantId
        && existing.accountType === accountType
        && existing.operatingModel === operatingModel
        && existing.displayName === displayName
        && existing.legalName === legalName
        && existing.locale === locale
        && existing.currency === currency
        && existing.timezone === timezone
        && existing.status === status
        && existing.externalReferenceDigest === externalReferenceDigest;
      if (!sameIntent) throw new Error('MERCHANT_ACCOUNT_IDEMPOTENCY_CONFLICT');
      return existing;
    }
    db.prepare(`INSERT INTO merchant_accounts
      (id, tenantId, idempotencyKeyDigest, parentMerchantId, accountType, operatingModel, dataScopeId, displayName, legalName, locale, currency, timezone, status, externalReferenceDigest, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(merchantId, tenantId, keyDigest, parentMerchantId, accountType, operatingModel, dataScopeId, displayName, legalName, locale, currency, timezone, status, externalReferenceDigest, timestamp, timestamp);
    return loadAccount(db, tenantId, merchantId);
  }).result;
  return mapAccount(result);
}

export function getMerchantAccount(tenantId: string, merchantId: string) {
  return getGovernanceStorage().read('merchantPortfolio.getAccount', (db) => mapAccount(loadAccount(db, clean(tenantId, 'TENANT', 160), clean(merchantId, 'MERCHANT_ID', 160))));
}

interface CursorShape { updatedAt: string; id: string }
function encodeCursor(value: CursorShape): string { return Buffer.from(JSON.stringify(value)).toString('base64url'); }
function decodeCursor(value: unknown): CursorShape | null {
  if (!value) return null;
  try {
    const decoded = JSON.parse(Buffer.from(String(value), 'base64url').toString('utf8')) as CursorShape;
    if (!decoded.updatedAt || !decoded.id || Number.isNaN(Date.parse(decoded.updatedAt))) throw new Error('invalid');
    return decoded;
  } catch { throw new Error('MERCHANT_PORTFOLIO_CURSOR_INVALID'); }
}

export function listMerchantAccounts(tenantIdValue: string, options: { cursor?: string; limit?: number; query?: string; status?: MerchantAccountStatus; parentMerchantId?: string } = {}) {
  const tenantId = clean(tenantIdValue, 'TENANT', 160);
  const limit = Math.max(1, Math.min(Number(options.limit) || 25, 100));
  const cursor = decodeCursor(options.cursor);
  const query = optional(options.query, 160)?.toLowerCase() ?? null;
  const status = options.status ? enumValue(options.status, accountStatuses, 'STATUS') : null;
  const parentMerchantId = options.parentMerchantId ? clean(options.parentMerchantId, 'PARENT_ID', 160) : null;
  return getGovernanceStorage().read('merchantPortfolio.listAccounts', (db) => {
    const conditions = ['tenantId = ?'];
    const values: Array<string | number | null> = [tenantId];
    if (query) { conditions.push('(lower(displayName) LIKE ? OR lower(legalName) LIKE ?)'); values.push(`%${query}%`, `%${query}%`); }
    if (status) { conditions.push('status = ?'); values.push(status); }
    if (parentMerchantId) { conditions.push('parentMerchantId = ?'); values.push(parentMerchantId); }
    if (cursor) { conditions.push('(updatedAt < ? OR (updatedAt = ? AND id > ?))'); values.push(cursor.updatedAt, cursor.updatedAt, cursor.id); }
    const where = conditions.join(' AND ');
    const rows = db.prepare(`SELECT * FROM merchant_accounts WHERE ${where} ORDER BY updatedAt DESC, id ASC LIMIT ?`).all(...values, limit + 1) as unknown as MerchantAccountRow[];
    const page = rows.slice(0, limit);
    const countConditions = cursor ? conditions.slice(0, -1) : conditions;
    const countValues = cursor ? values.slice(0, -3) : values;
    const total = Number((db.prepare(`SELECT COUNT(*) AS count FROM merchant_accounts WHERE ${countConditions.join(' AND ')}`).get(...countValues) as { count: number }).count);
    return {
      items: page.map(mapAccount),
      limit,
      total,
      nextCursor: rows.length > limit && page.length ? encodeCursor({ updatedAt: page.at(-1)!.updatedAt, id: page.at(-1)!.id }) : null,
      merchantCountUnlimitedByPersonalTargetTopology: true,
      personalWebsiteTargetLimitApplies: false,
    };
  });
}

/** The wall needs every pin, not the first page of the account-management list.
 * Read only the four fields it uses; legal names, references and other account data stay out. */
export function listMerchantWallAccounts(tenantIdValue: string) {
  const tenantId = clean(tenantIdValue, 'TENANT', 160);
  return getGovernanceStorage().read('merchantPortfolio.wallAccounts', (db) =>
    db.prepare(`SELECT id AS merchantId, displayName, status, updatedAt
      FROM merchant_accounts WHERE tenantId=? ORDER BY updatedAt DESC, id ASC`).all(tenantId) as unknown as
      Array<{ merchantId: string; displayName: string; status: MerchantAccountStatus; updatedAt: string }>);
}

export function updateMerchantAccount(input: { tenantId: string; merchantId: string; actorId: string; displayName?: string; legalName?: string; locale?: string; currency?: string; timezone?: string; status?: MerchantAccountStatus; operatingModel?: MerchantOperatingModel; externalReference?: string }) {
  const tenantId = clean(input.tenantId, 'TENANT', 160);
  const merchantId = clean(input.merchantId, 'MERCHANT_ID', 160);
  const actorId = clean(input.actorId, 'ACTOR', 160);
  const result = withGovernedMutation({ tenantId, userId: actorId, mutationType: 'MERCHANT_ACCOUNT_UPDATED', entityType: 'merchant_account', entityId: merchantId, operation: 'merchantPortfolio.updateAccount', payload: { fields: Object.keys(input).filter((key) => !['tenantId', 'merchantId', 'actorId', 'externalReference'].includes(key)), externalReferenceDigest: input.externalReference ? sha(input.externalReference) : null } }, (db) => {
    const current = loadAccount(db, tenantId, merchantId);
    const displayName = input.displayName === undefined ? current.displayName : clean(input.displayName, 'DISPLAY_NAME', 200);
    const legalName = input.legalName === undefined ? current.legalName : clean(input.legalName, 'LEGAL_NAME', 240);
    const locale = input.locale === undefined ? current.locale : clean(input.locale, 'LOCALE', 40);
    const currency = input.currency === undefined ? current.currency : clean(input.currency, 'CURRENCY', 3).toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) throw new Error('MERCHANT_PORTFOLIO_CURRENCY_INVALID');
    const timezone = input.timezone === undefined ? current.timezone : clean(input.timezone, 'TIMEZONE', 80);
    const status = input.status === undefined ? current.status : enumValue(input.status, accountStatuses, 'STATUS');
    const operatingModel = input.operatingModel === undefined ? current.operatingModel : enumValue(input.operatingModel, operatingModels, 'OPERATING_MODEL');
    const externalReferenceDigest = input.externalReference === undefined ? current.externalReferenceDigest : input.externalReference ? sha(clean(input.externalReference, 'EXTERNAL_REFERENCE', 2000)) : null;
    const updatedAt = new Date().toISOString();
    const update = db.prepare(`UPDATE merchant_accounts SET displayName=?, legalName=?, locale=?, currency=?, timezone=?, status=?, operatingModel=?, externalReferenceDigest=?, updatedAt=? WHERE tenantId=? AND id=?`)
      .run(displayName, legalName, locale, currency, timezone, status, operatingModel, externalReferenceDigest, updatedAt, tenantId, merchantId);
    if (update.changes !== 1) throw new Error('MERCHANT_ACCOUNT_CONCURRENT_MUTATION');
    return loadAccount(db, tenantId, merchantId);
  }).result;
  return mapAccount(result);
}

export function bindMerchantConnector(input: { tenantId: string; merchantId: string; actorId: string; connectorId: string; connectionId?: string; role: MerchantConnectorRole; sharedWithDescendants?: boolean; externalAccountReference?: string }) {
  const tenantId = clean(input.tenantId, 'TENANT', 160);
  const merchantId = clean(input.merchantId, 'MERCHANT_ID', 160);
  const actorId = clean(input.actorId, 'ACTOR', 160);
  const connectorId = normalizedId(input.connectorId, 'CONNECTOR_ID');
  const connectionId = input.connectionId ? normalizedId(input.connectionId, 'CONNECTION_ID') : 'default';
  const role = enumValue(input.role, bindingRoles, 'CONNECTOR_ROLE');
  const externalAccountReferenceDigest = input.externalAccountReference ? sha(clean(input.externalAccountReference, 'EXTERNAL_ACCOUNT_REFERENCE', 2000)) : null;
  const bindingId = `merchant_binding_${sha(`${tenantId}:${merchantId}:${connectorId}:${connectionId}:${role}`).slice(0, 28)}`;
  const result = withGovernedMutation({ tenantId, userId: actorId, mutationType: 'MERCHANT_CONNECTOR_BOUND', entityType: 'merchant_connector_binding', entityId: bindingId, operation: 'merchantPortfolio.bindConnector', payload: { merchantId, connectorId, connectionId, role, sharedWithDescendants: input.sharedWithDescendants === true, externalAccountReferenceDigest } }, (db) => {
    const account = loadAccount(db, tenantId, merchantId);
    if (input.sharedWithDescendants === true && !['PORTFOLIO', 'CUSTOMER'].includes(account.accountType)) throw new Error('MERCHANT_CONNECTOR_DESCENDANT_SHARING_NOT_ALLOWED');
    const timestamp = new Date().toISOString();
    db.prepare(`INSERT INTO merchant_connector_bindings
      (id, tenantId, merchantId, connectorId, connectionId, role, status, sharedWithDescendants, externalAccountReferenceDigest, lastProofDigest, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, 'SETUP_REQUIRED', ?, ?, NULL, ?, ?)
      ON CONFLICT(tenantId, merchantId, connectorId, connectionId, role) DO UPDATE SET
        sharedWithDescendants=excluded.sharedWithDescendants,
        externalAccountReferenceDigest=excluded.externalAccountReferenceDigest,
        status=CASE WHEN merchant_connector_bindings.status='SUSPENDED' THEN 'SETUP_REQUIRED' ELSE merchant_connector_bindings.status END,
        updatedAt=excluded.updatedAt`)
      .run(bindingId, tenantId, merchantId, connectorId, connectionId, role, input.sharedWithDescendants === true ? 1 : 0, externalAccountReferenceDigest, timestamp, timestamp);
    return db.prepare('SELECT * FROM merchant_connector_bindings WHERE tenantId=? AND id=?').get(tenantId, bindingId) as unknown as MerchantConnectorBindingRow;
  }).result;
  return mapBinding(result);
}

export function recordMerchantConnectorProof(input: { tenantId: string; bindingId: string; actorId: string; proofReference: string; liveResourceConnectionVerified: boolean }) {
  if (!input.liveResourceConnectionVerified) throw new Error('MERCHANT_CONNECTOR_LIVE_RESOURCE_PROOF_REQUIRED');
  const tenantId = clean(input.tenantId, 'TENANT', 160);
  const bindingId = clean(input.bindingId, 'BINDING_ID', 180);
  const actorId = clean(input.actorId, 'ACTOR', 160);
  const proofDigest = sha(clean(input.proofReference, 'PROOF_REFERENCE', 2000));
  const result = withGovernedMutation({ tenantId, userId: actorId, mutationType: 'MERCHANT_CONNECTOR_PROVEN', entityType: 'merchant_connector_binding', entityId: bindingId, operation: 'merchantPortfolio.recordConnectorProof', payload: { proofDigest, liveResourceConnectionVerified: true } }, (db) => {
    const update = db.prepare(`UPDATE merchant_connector_bindings SET status='PROVEN', lastProofDigest=?, updatedAt=? WHERE tenantId=? AND id=? AND status <> 'SUSPENDED'`).run(proofDigest, new Date().toISOString(), tenantId, bindingId);
    if (update.changes !== 1) throw new Error('MERCHANT_CONNECTOR_BINDING_NOT_PROVABLE');
    return db.prepare('SELECT * FROM merchant_connector_bindings WHERE tenantId=? AND id=?').get(tenantId, bindingId) as unknown as MerchantConnectorBindingRow;
  }).result;
  return mapBinding(result);
}

/** Observed-health writer — the governed twin of recordMerchantConnectorProof for NON-proof
 *  transitions (a live portal session expiring is a real observation, not a proof). It never
 *  touches SUSPENDED (operator authority) and never writes PROVEN (that requires the proof
 *  recorder's live-resource attestation). Callers must compare first and skip no-ops so the
 *  audit ledger records CHANGES, not polling. */
export function setMerchantConnectorBindingObservedStatus(input: {
  tenantId: string; bindingId: string; actorId: string;
  status: 'SETUP_REQUIRED' | 'TOKEN_READY' | 'DEGRADED'; reason: string;
}) {
  const tenantId = clean(input.tenantId, 'TENANT', 160);
  const bindingId = clean(input.bindingId, 'BINDING_ID', 180);
  const actorId = clean(input.actorId, 'ACTOR', 160);
  const status = enumValue(input.status, ['SETUP_REQUIRED', 'TOKEN_READY', 'DEGRADED'] as const, 'OBSERVED_STATUS');
  const reason = clean(input.reason, 'OBSERVATION_REASON', 300);
  const result = withGovernedMutation({
    tenantId, userId: actorId, mutationType: 'MERCHANT_CONNECTOR_HEALTH_OBSERVED', entityType: 'merchant_connector_binding',
    entityId: bindingId, operation: 'merchantPortfolio.observeConnectorHealth', payload: { status, reason },
  }, (db) => {
    const update = db.prepare(`UPDATE merchant_connector_bindings SET status=?, updatedAt=? WHERE tenantId=? AND id=? AND status <> 'SUSPENDED'`)
      .run(status, new Date().toISOString(), tenantId, bindingId);
    if (update.changes !== 1) throw new Error('MERCHANT_CONNECTOR_BINDING_NOT_OBSERVABLE');
    return db.prepare('SELECT * FROM merchant_connector_bindings WHERE tenantId=? AND id=?').get(tenantId, bindingId) as unknown as MerchantConnectorBindingRow;
  }).result;
  return mapBinding(result);
}

function accountChain(db: DatabaseSync, tenantId: string, merchantId: string): MerchantAccountRow[] {
  const chain: MerchantAccountRow[] = [];
  const visited = new Set<string>();
  let current: MerchantAccountRow | null = loadAccount(db, tenantId, merchantId);
  while (current) {
    if (visited.has(current.id) || chain.length >= 32) throw new Error('MERCHANT_PORTFOLIO_HIERARCHY_INVALID');
    visited.add(current.id);
    chain.push(current);
    current = current.parentMerchantId ? loadAccount(db, tenantId, current.parentMerchantId) : null;
  }
  return chain;
}

export function listApplicableMerchantBindings(tenantIdValue: string, merchantIdValue: string) {
  const tenantId = clean(tenantIdValue, 'TENANT', 160);
  const merchantId = clean(merchantIdValue, 'MERCHANT_ID', 160);
  return getGovernanceStorage().read('merchantPortfolio.listApplicableBindings', (db) => {
    const chain = accountChain(db, tenantId, merchantId);
    const rows = db.prepare(`SELECT * FROM merchant_connector_bindings WHERE tenantId=? AND merchantId=? ORDER BY role, connectorId, connectionId`);
    const bindings: MerchantConnectorBindingRow[] = [];
    for (const [index, account] of chain.entries()) {
      const accountRows = rows.all(tenantId, account.id) as unknown as MerchantConnectorBindingRow[];
      bindings.push(...accountRows.filter((binding) => index === 0 || binding.sharedWithDescendants === 1));
    }
    return bindings.map((binding) => mapBinding(binding, merchantId));
  });
}

const ecommerceRoles: MerchantConnectorRole[] = ['STOREFRONT', 'PAYMENT_PROCESSOR', 'SUPPLIER', 'FULFILLMENT', 'SHIPPING', 'TAX', 'ACCOUNTING_RECONCILIATION', 'CUSTOMER_SUPPORT'];
const paymentMerchantRoles: MerchantConnectorRole[] = ['PAYMENT_PROCESSOR', 'ACCOUNTING_RECONCILIATION', 'CUSTOMER_SUPPORT'];

export const MERCHANT_PROCESS_TEMPLATE = [
  { stage: 'IDENTITY', engine: 'merchant-portfolio', approvalRequired: false },
  { stage: 'CONNECTOR_VERIFICATION', engine: 'connector-orchestration', approvalRequired: false },
  { stage: 'CATALOG_OR_SERVICE_SYNC', engine: 'commerce-runtime', approvalRequired: true },
  { stage: 'CHECKOUT_AND_PAYMENT', engine: 'processor-sandbox', approvalRequired: true },
  { stage: 'PAID_ORDER_GATE', engine: 'commerce-supplier-operations', approvalRequired: false },
  { stage: 'SUPPLIER_OR_SERVICE_FULFILLMENT', engine: 'merchant-workflow', approvalRequired: true },
  { stage: 'TRACKING_AND_CUSTOMER_SERVICE', engine: 'connector-orchestration', approvalRequired: true },
  { stage: 'REFUND_OR_RETURN', engine: 'processor-sandbox', approvalRequired: true },
  { stage: 'RECONCILIATION_AND_EVIDENCE', engine: 'truth-envelope', approvalRequired: false },
] as const;

export function merchantOperationalReadiness(tenantIdValue: string, merchantIdValue: string) {
  const account = getMerchantAccount(tenantIdValue, merchantIdValue);
  const bindings = listApplicableMerchantBindings(tenantIdValue, merchantIdValue);
  const oauthSessions = new ConnectorOAuthRuntime().status(account.tenantId).sessions;
  const evaluated = bindings.map((binding) => {
    const oauth = oauthSessions
      .filter((session) => session.adapterId === binding.connectorId && session.connectionId === binding.connectionId)
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0];
    const liveProven = binding.status === 'PROVEN' && binding.liveProofStored;
    const tokenReady = oauth?.status === 'TOKEN_VAULTED' && oauth.providerTokenEndpointValidated === true;
    const effectiveStatus: MerchantBindingStatus = binding.status === 'SUSPENDED' ? 'SUSPENDED'
      : liveProven ? 'PROVEN'
      : tokenReady ? 'TOKEN_READY'
      : binding.status === 'DEGRADED' ? 'DEGRADED'
      : 'SETUP_REQUIRED';
    return { ...binding, effectiveStatus, tokenReady, refreshReady: oauth?.refreshReadiness === 'READY', liveResourceConnectionVerified: liveProven };
  });
  const requiredRoles = account.operatingModel === 'PAYMENT_MERCHANT' ? paymentMerchantRoles
    : account.operatingModel === 'ECOMMERCE' || account.operatingModel === 'HYBRID' ? ecommerceRoles
    : ['PAYMENT_PROCESSOR'] as MerchantConnectorRole[];
  const roleReadiness = requiredRoles.map((role) => {
    const candidates = evaluated.filter((binding) => binding.role === role);
    return { role, ready: candidates.some((binding) => binding.effectiveStatus === 'PROVEN'), candidates };
  });
  const missingRoles = roleReadiness.filter((role) => !role.ready).map((role) => role.role);
  const identityReady = account.status === 'ACTIVE' && Boolean(account.displayName && account.legalName && account.dataScopeId);
  return {
    account,
    connectorBindings: evaluated,
    requiredRoles: roleReadiness,
    missingRoles,
    processTemplate: MERCHANT_PROCESS_TEMPLATE,
    startToFinishReady: identityReady && missingRoles.length === 0,
    identityReady,
    onePortfolioConnectorMayServeDescendants: true,
    inheritedCredentialsDoNotMergeMerchantData: true,
    dataScopeId: account.dataScopeId,
    financialWritesEnabled: false,
    connectorWritesRequireGovernedProposalAndOperatorConfirmation: true,
    personalWebsiteTargetLimitApplies: false,
    merchantRegistryLimit: null,
    readinessDoctrine: 'OAuth token issuance is TOKEN_READY only. A connector becomes PROVEN only after a governed live-resource probe; inherited connector authority never changes the merchant data scope.',
  };
}

export function requireMerchantDataScope(tenantId: string, merchantId: string): string {
  return getMerchantAccount(tenantId, merchantId).dataScopeId;
}
