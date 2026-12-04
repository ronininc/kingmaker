import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { getGovernanceStorage } from '../storage/db.js';
import { appendLedger } from '../storage/ledger.js';
import { generateId } from '../utils/ids.js';
import { logger } from '../utils/logging.js';
import { normalizeTenantId } from './tenant-context.js';

// STOREFRONT ORDER STORE — the durable spine behind the storefront's Buy button.
//
// Orders used to live in an in-memory Map, so a restart erased every order AND
// its PAID state. They are now backed by the governance SQLite database, mirroring
// the CRM engine: a mutable entity row (`storefront_orders`) plus an append-only
// transition log (`storefront_order_events`), with a chained ledger audit hash
// recorded for every mutation. Each order is tenant-scoped — one operator can never
// read another's orders through the operator-facing lanes.
//
// PCI boundary: NO card data (PAN / track / CVV) is ever written here. The customer
// enters their card on the provider's hosted page; Solomon persists only the
// product, the provider-confirmed amount, and the hosted checkout session id.

export type OrderStatus = 'AWAITING_PAYMENT' | 'PAID' | 'FULFILLING' | 'FULFILLED' | 'CANCELLED';

export interface StorefrontOrder {
  id: string;
  productId: string;
  productName: string;
  amountMinor: number;
  currency: string;
  quantity: number;
  status: OrderStatus;
  checkoutSessionId?: string;
  /** TRUE when this order was paid with a Stripe TEST key — never real revenue. */
  isTestPayment: boolean;
  createdAt: string;
  paidAt?: string;
}

interface OrderRow {
  id: string;
  tenantId: string;
  productId: string;
  productName: string;
  amountMinor: number;
  currency: string;
  quantity: number;
  status: string;
  checkoutSessionId: string | null;
  isTestPayment: number;
  createdAt: string;
  updatedAt: string;
  paidAt: string | null;
}

const ORDER_USER_ID = 'storefront-runtime';

function nowIso(): string {
  return new Date().toISOString();
}

function mapOrder(row: OrderRow): StorefrontOrder {
  return {
    id: row.id,
    productId: row.productId,
    productName: row.productName,
    amountMinor: row.amountMinor,
    currency: row.currency,
    quantity: row.quantity,
    status: row.status as OrderStatus,
    checkoutSessionId: row.checkoutSessionId ?? undefined,
    isTestPayment: Boolean(row.isTestPayment),
    createdAt: row.createdAt,
    paidAt: row.paidAt ?? undefined,
  };
}

function appendOrderAudit(
  tenantId: string,
  action: string,
  requestPayload: Record<string, unknown>,
  responsePayload: Record<string, unknown>,
): string {
  const ledger = appendLedger({
    tenantId,
    userId: ORDER_USER_ID,
    requestPayload: { action, ...requestPayload },
    responsePayload,
    recordType: 'ACTION',
  });
  return ledger.hash;
}

function appendOrderEvent(
  db: DatabaseSync,
  params: {
    tenantId: string;
    orderId: string;
    eventType: string;
    summary: string;
    details?: Record<string, unknown>;
  },
): void {
  db.prepare(`
    INSERT INTO storefront_order_events (id, tenantId, orderId, eventType, summary, detailsJson, createdAt)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    generateId('sfevt'),
    params.tenantId,
    params.orderId,
    params.eventType,
    params.summary,
    JSON.stringify(params.details ?? {}),
    nowIso(),
  );
}

function readOrderRow(db: DatabaseSync, orderId: string, tenantId: string): OrderRow | undefined {
  return db.prepare(`
    SELECT * FROM storefront_orders WHERE id = ? AND tenantId = ? LIMIT 1
  `).get(orderId, tenantId) as OrderRow | undefined;
}

/** Cross-tenant lookup by id ALONE — used only by the webhook, which is the
 * payment provider calling back and has no tenant session. Order ids are globally
 * unique, and the provider only ever knows the id it was handed at checkout. */
function readOrderRowById(db: DatabaseSync, orderId: string): OrderRow | undefined {
  return db.prepare(`
    SELECT * FROM storefront_orders WHERE id = ? LIMIT 1
  `).get(orderId) as OrderRow | undefined;
}

export interface CreateStorefrontOrderInput {
  tenantId: string;
  productId: string;
  productName: string;
  amountMinor: number;
  currency: string;
  quantity: number;
}

/** Capture a new order in AWAITING_PAYMENT. The order is persisted BEFORE checkout
 * is attempted, so a real customer intent is never lost even if checkout is
 * unconfigured. */
export function createStorefrontOrder(input: CreateStorefrontOrderInput): { order: StorefrontOrder; auditHash: string } {
  const tenantId = normalizeTenantId(input.tenantId);
  const createdAt = nowIso();
  const row: OrderRow = {
    id: `ord_${randomUUID()}`,
    tenantId,
    productId: input.productId,
    productName: input.productName,
    amountMinor: input.amountMinor,
    currency: input.currency,
    quantity: input.quantity,
    status: 'AWAITING_PAYMENT',
    checkoutSessionId: null,
    isTestPayment: 0,
    createdAt,
    updatedAt: createdAt,
    paidAt: null,
  };

  return getGovernanceStorage().transaction('createStorefrontOrder', (db) => {
    db.prepare(`
      INSERT INTO storefront_orders
        (id, tenantId, productId, productName, amountMinor, currency, quantity, status, checkoutSessionId, isTestPayment, createdAt, updatedAt, paidAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?, ?, NULL)
    `).run(
      row.id, row.tenantId, row.productId, row.productName, row.amountMinor,
      row.currency, row.quantity, row.status, row.createdAt, row.updatedAt,
    );
    appendOrderEvent(db, {
      tenantId,
      orderId: row.id,
      eventType: 'order_captured',
      summary: `Order captured: ${input.quantity} x ${input.productName}`,
      details: { productId: input.productId, amountMinor: input.amountMinor, currency: input.currency },
    });
    const order = mapOrder(row);
    const auditHash = appendOrderAudit(
      tenantId,
      'storefront.order.capture',
      { orderId: row.id, productId: input.productId, amountMinor: input.amountMinor },
      { order },
    );
    logger.audit('storefront', 'Order captured', { orderId: row.id, tenantId, auditHash });
    return { order, auditHash };
  });
}

/** Record the hosted checkout session handed back to the customer. */
export function attachCheckoutSession(input: {
  tenantId: string;
  orderId: string;
  checkoutSessionId: string;
  isTestPayment: boolean;
}): StorefrontOrder | null {
  const tenantId = normalizeTenantId(input.tenantId);
  return getGovernanceStorage().transaction('attachCheckoutSession', (db) => {
    const existing = readOrderRow(db, input.orderId, tenantId);
    if (!existing) return null;
    const timestamp = nowIso();
    db.prepare(`
      UPDATE storefront_orders
      SET checkoutSessionId = ?, isTestPayment = ?, updatedAt = ?
      WHERE id = ? AND tenantId = ?
    `).run(input.checkoutSessionId, input.isTestPayment ? 1 : 0, timestamp, input.orderId, tenantId);
    appendOrderEvent(db, {
      tenantId,
      orderId: input.orderId,
      eventType: 'checkout_attached',
      summary: `Hosted checkout session attached${input.isTestPayment ? ' (TEST)' : ''}.`,
      details: { isTestPayment: input.isTestPayment },
    });
    const order = mapOrder({
      ...existing,
      checkoutSessionId: input.checkoutSessionId,
      isTestPayment: input.isTestPayment ? 1 : 0,
      updatedAt: timestamp,
    });
    appendOrderAudit(tenantId, 'storefront.order.checkout', { orderId: input.orderId }, { order });
    return order;
  });
}

/** Tenant-scoped single-order read. Returns null if the id is unknown OR belongs
 * to another tenant — the isolation boundary for the operator-facing lanes. */
export function getStorefrontOrder(orderId: string, tenantIdInput: string): StorefrontOrder | null {
  const tenantId = normalizeTenantId(tenantIdInput);
  return getGovernanceStorage().read('getStorefrontOrder', (db) => {
    const row = readOrderRow(db, orderId, tenantId);
    return row ? mapOrder(row) : null;
  });
}

/** Cross-tenant lookup by order id OR hosted-checkout session id, for the paths the
 * payment provider drives and that carry no tenant session: the order confirmation
 * screen the customer returns to, and booking a paid sale. Both references are
 * unguessable (ord_<uuid>, provider session ids). */
export function findStorefrontOrderByReference(ref: { orderId?: string; checkoutSessionId?: string }): { order: StorefrontOrder; tenantId: string } | null {
  const orderId = String(ref.orderId ?? '').trim();
  const sessionId = String(ref.checkoutSessionId ?? '').trim();
  if (!orderId && !sessionId) return null;
  return getGovernanceStorage().read('findStorefrontOrderByReference', (db) => {
    const row = orderId
      ? readOrderRowById(db, orderId)
      : db.prepare('SELECT * FROM storefront_orders WHERE checkoutSessionId = ? LIMIT 1').get(sessionId) as OrderRow | undefined;
    return row ? { order: mapOrder(row), tenantId: row.tenantId } : null;
  });
}

/** The operator's phone-free fulfilment queue for ONE tenant, newest first. */
export function listStorefrontOrders(tenantIdInput: string): StorefrontOrder[] {
  const tenantId = normalizeTenantId(tenantIdInput);
  return getGovernanceStorage().read('listStorefrontOrders', (db) => {
    const rows = db.prepare(`
      SELECT * FROM storefront_orders
      WHERE tenantId = ?
      ORDER BY createdAt DESC, id DESC
    `).all(tenantId) as unknown as OrderRow[];
    return rows.map(mapOrder);
  });
}

export interface MarkPaidInput {
  /** Provider-confirmed amount. Trusted over the client's original figure. */
  amountMinor?: number;
  isTestPayment: boolean;
}

/** Mark an order PAID from a VERIFIED webhook. Looked up by id alone because the
 * provider has no tenant session; the row's own tenantId scopes the audit. Returns
 * null when the id is unknown (the caller answers 200 so the provider stops
 * retrying an event that can never apply). */
export function markStorefrontOrderPaid(
  orderId: string,
  input: MarkPaidInput,
): { order: StorefrontOrder; auditHash: string; amountAdjusted: boolean; transitioned: boolean } | null {
  return getGovernanceStorage().transaction('markStorefrontOrderPaid', (db) => {
    const existing = readOrderRowById(db, orderId);
    if (!existing) return null;
    // Idempotent + non-regressing: a webhook REPLAY (a Stripe retry after a restart, once the in-memory
    // seenEventIds dedup is gone) must NOT reopen a PAID/FULFILLING/FULFILLED/CANCELLED order — that would
    // re-queue fulfilment and risk a DUPLICATE supplier shipment. Only AWAITING_PAYMENT advances to PAID.
    if (existing.status !== 'AWAITING_PAYMENT') {
      return { order: mapOrder(existing), auditHash: '', amountAdjusted: false, transitioned: false };
    }
    const tenantId = existing.tenantId;
    const timestamp = nowIso();
    // Trust the PROVIDER's amount, not the client's. A tampered browser could have
    // posted any price; the provider reports what was actually captured.
    const amountAdjusted = typeof input.amountMinor === 'number' && input.amountMinor !== existing.amountMinor;
    const amountMinor = amountAdjusted ? (input.amountMinor as number) : existing.amountMinor;
    db.prepare(`
      UPDATE storefront_orders
      SET status = 'PAID', paidAt = ?, isTestPayment = ?, amountMinor = ?, updatedAt = ?
      WHERE id = ?
    `).run(timestamp, input.isTestPayment ? 1 : 0, amountMinor, timestamp, orderId);
    appendOrderEvent(db, {
      tenantId,
      orderId,
      eventType: 'order_paid',
      summary: `Order marked PAID${input.isTestPayment ? ' (TEST payment — not revenue)' : ''}.`,
      details: { amountMinor, isTestPayment: input.isTestPayment, amountAdjusted },
    });
    const order = mapOrder({
      ...existing,
      status: 'PAID',
      paidAt: timestamp,
      isTestPayment: input.isTestPayment ? 1 : 0,
      amountMinor,
      updatedAt: timestamp,
    });
    const auditHash = appendOrderAudit(
      tenantId,
      'storefront.order.paid',
      { orderId, isTestPayment: input.isTestPayment },
      { order },
    );
    logger.audit('storefront', 'Order PAID', { orderId, tenantId, isTestPayment: input.isTestPayment, auditHash });
    return { order, auditHash, amountAdjusted, transitioned: true };
  });
}

/** Mark an order CANCELLED from a VERIFIED failed/expired webhook. Looked up by id
 * alone, like the PAID path. Returns null when the id is unknown. */
export function markStorefrontOrderCancelled(orderId: string): { order: StorefrontOrder; auditHash: string } | null {
  return getGovernanceStorage().transaction('markStorefrontOrderCancelled', (db) => {
    const existing = readOrderRowById(db, orderId);
    if (!existing) return null;
    // Only an AWAITING_PAYMENT order may be cancelled by a failed/expired webhook. A verified failed event
    // arriving AFTER the order reached PAID/FULFILLING/FULFILLED must NOT regress it to CANCELLED — that
    // would drop a paid order from the fulfilment queue and write a misleading cancellation audit. Return
    // the current order unchanged so the late event is acknowledged idempotently.
    if (existing.status !== 'AWAITING_PAYMENT') {
      return { order: mapOrder(existing), auditHash: '' };
    }
    const tenantId = existing.tenantId;
    const timestamp = nowIso();
    db.prepare(`
      UPDATE storefront_orders SET status = 'CANCELLED', updatedAt = ? WHERE id = ?
    `).run(timestamp, orderId);
    appendOrderEvent(db, {
      tenantId,
      orderId,
      eventType: 'order_cancelled',
      summary: 'Order marked CANCELLED (checkout failed or expired).',
    });
    const order = mapOrder({ ...existing, status: 'CANCELLED', updatedAt: timestamp });
    const auditHash = appendOrderAudit(tenantId, 'storefront.order.cancelled', { orderId }, { order });
    return { order, auditHash };
  });
}

export type FulfilResult =
  | { ok: true; order: StorefrontOrder; auditHash: string }
  | { ok: false; reason: 'order_not_found' }
  | { ok: false; reason: 'order_not_paid'; status: OrderStatus };

/** Operator marks an order fulfilled once the supplier order is actually placed.
 * Tenant-scoped: only PAID orders belonging to this tenant can be fulfilled. */
export function markStorefrontOrderFulfilled(orderId: string, tenantIdInput: string): FulfilResult {
  const tenantId = normalizeTenantId(tenantIdInput);
  return getGovernanceStorage().transaction('markStorefrontOrderFulfilled', (db) => {
    const existing = readOrderRow(db, orderId, tenantId);
    if (!existing) return { ok: false, reason: 'order_not_found' } as const;
    if (existing.status !== 'PAID') {
      return { ok: false, reason: 'order_not_paid', status: existing.status as OrderStatus } as const;
    }
    const timestamp = nowIso();
    db.prepare(`
      UPDATE storefront_orders SET status = 'FULFILLED', updatedAt = ? WHERE id = ? AND tenantId = ?
    `).run(timestamp, orderId, tenantId);
    appendOrderEvent(db, {
      tenantId,
      orderId,
      eventType: 'order_fulfilled',
      summary: 'Order marked FULFILLED by the operator.',
    });
    const order = mapOrder({ ...existing, status: 'FULFILLED', updatedAt: timestamp });
    const auditHash = appendOrderAudit(tenantId, 'storefront.order.fulfilled', { orderId }, { order });
    logger.audit('storefront', 'Order fulfilled', { orderId, tenantId, auditHash });
    return { ok: true, order, auditHash } as const;
  });
}
