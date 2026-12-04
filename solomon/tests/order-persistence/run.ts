#!/usr/bin/env tsx
/**
 * ORDER PERSISTENCE SUITE
 *
 * Proves that storefront orders — and their PAID state — are backed by the
 * governance SQLite spine and survive a restart, instead of living in a volatile
 * in-memory Map. Mirrors the CRM engine's append-only + audit-hash + tenant-
 * isolation guarantees.
 *
 * Acceptance:
 *   - Write an order, attach checkout, and mark it PAID.
 *   - RE-OPEN the store through a SEPARATE physical SQLite connection to the same
 *     file and read the order + PAID state back — the genuine "survives restart"
 *     proof (the data is on disk, not in a process Map).
 *   - Tenant B can never see tenant A's orders through the operator-facing lanes.
 *   - The PCI boundary holds: no PAN / track / card field is ever persisted; the
 *     ledger receipts are value-free.
 *   - The webhook truth rules stay intact: complete != paid, and the persisted
 *     order trusts the provider's amount over the client's.
 *
 * MUST run with an isolated SOLOMON_DATA_DIR (run-all wires this per suite) so it
 * never touches the operator's real solomon.db.
 */
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { initDb, getGovernanceStorage } from '../../server/src/storage/db.js';
import { createTenant } from '../../server/src/storage/tenants.js';
import { interpretEvent } from '../../server/src/runtime/stripe-webhook.js';
import {
  createStorefrontOrder,
  attachCheckoutSession,
  getStorefrontOrder,
  listStorefrontOrders,
  markStorefrontOrderPaid,
  markStorefrontOrderCancelled,
  markStorefrontOrderFulfilled,
} from '../../server/src/runtime/storefront-order-store.js';

interface Result { test: string; pass: boolean; detail: string; }
const results: Result[] = [];
const TENANT_A = 'order-persistence-tenant-a';
const TENANT_B = 'order-persistence-tenant-b';

function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

function isNonEmptyHash(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

/** A run of 13-19 consecutive digits — the shape of a real PAN. */
const PAN_SHAPE = /\d{13,19}/;
const CARD_FIELD = /\b(pan|cardnumber|card_number|track1|track2|track_data|cvv|cvc|cvv2|expiry|exp_month|exp_year|pin_block)\b/i;

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  SOLOMON ORDER PERSISTENCE SUITE');
  console.log('============================================================\n');

  initDb();
  createTenant(TENANT_A, 'Order Persistence Tenant A');
  createTenant(TENANT_B, 'Order Persistence Tenant B');

  const hashes: string[] = [];

  // OP-01: an order is captured and persisted in AWAITING_PAYMENT.
  const created = createStorefrontOrder({
    tenantId: TENANT_A,
    productId: 'sku-widget',
    productName: 'Solomon Widget',
    amountMinor: 4200,
    currency: 'USD',
    quantity: 2,
  });
  hashes.push(created.auditHash);
  const orderId = created.order.id;
  const afterCapture = getStorefrontOrder(orderId, TENANT_A);
  check(
    'OP-01 order captured and persisted as AWAITING_PAYMENT',
    afterCapture !== null && afterCapture.status === 'AWAITING_PAYMENT' && afterCapture.amountMinor === 4200 && afterCapture.quantity === 2,
    `id=${orderId} status=${afterCapture?.status} amount=${afterCapture?.amountMinor}`,
  );

  // OP-02: the hosted checkout session is attached (no card data — just the ref).
  const withCheckout = attachCheckoutSession({
    tenantId: TENANT_A,
    orderId,
    checkoutSessionId: 'cs_test_abc123',
    isTestPayment: true,
  });
  check(
    'OP-02 hosted checkout session attached',
    withCheckout !== null && withCheckout.checkoutSessionId === 'cs_test_abc123' && withCheckout.isTestPayment === true && withCheckout.status === 'AWAITING_PAYMENT',
    `session=${withCheckout?.checkoutSessionId} test=${withCheckout?.isTestPayment}`,
  );

  // OP-03: PAID transition trusts the PROVIDER's amount over the client's original.
  // Client captured 4200; the provider reports 4200 too here, but we also prove the
  // adjust path below with a second order.
  const paid = markStorefrontOrderPaid(orderId, { amountMinor: 4200, isTestPayment: true });
  assert.ok(paid, 'markStorefrontOrderPaid returned a result');
  hashes.push(paid!.auditHash);
  const afterPaid = getStorefrontOrder(orderId, TENANT_A);
  check(
    'OP-03 order marked PAID with paidAt set',
    afterPaid !== null && afterPaid.status === 'PAID' && typeof afterPaid.paidAt === 'string' && afterPaid.paidAt.length > 0,
    `status=${afterPaid?.status} paidAt=${afterPaid?.paidAt}`,
  );

  // OP-04: RESTART PROOF — open a SEPARATE physical connection to the SAME db file
  // and read the order + PAID state straight from disk. If orders lived in a
  // process Map this row would not exist.
  const dbPath = getGovernanceStorage().path;
  const reopened = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const row = reopened.prepare(
      'SELECT id, tenantId, status, paidAt, amountMinor, isTestPayment FROM storefront_orders WHERE id = ?',
    ).get(orderId) as { id: string; tenantId: string; status: string; paidAt: string | null; amountMinor: number; isTestPayment: number } | undefined;
    check(
      'OP-04 order + PAID state survive a re-open (independent SQLite connection)',
      !!row && row.status === 'PAID' && row.tenantId === TENANT_A && !!row.paidAt && row.amountMinor === 4200 && row.isTestPayment === 1,
      `disk-row status=${row?.status} paidAt=${row?.paidAt} test=${row?.isTestPayment}`,
    );

    // OP-05: the append-only transition log is on disk too (captured + checkout + paid).
    const eventRow = reopened.prepare(
      "SELECT COUNT(*) AS n FROM storefront_order_events WHERE orderId = ?",
    ).get(orderId) as { n: number } | undefined;
    const kinds = (reopened.prepare(
      'SELECT eventType FROM storefront_order_events WHERE orderId = ? ORDER BY createdAt ASC',
    ).all(orderId) as Array<{ eventType: string }>).map((r) => r.eventType);
    check(
      'OP-05 append-only order-event log persisted (captured -> checkout -> paid)',
      (eventRow?.n ?? 0) >= 3 && kinds.includes('order_captured') && kinds.includes('checkout_attached') && kinds.includes('order_paid'),
      `count=${eventRow?.n} kinds=[${kinds.join(',')}]`,
    );

    // OP-07: PCI boundary — the orders table has NO card/PAN/track column, and no
    // persisted value (row or ledger receipt) carries a PAN-shaped string.
    const columns = (reopened.prepare('PRAGMA table_info(storefront_orders)').all() as Array<{ name: string }>).map((c) => c.name);
    const noCardColumn = !columns.some((c) => CARD_FIELD.test(c));
    const rowJson = JSON.stringify(row ?? {});
    const ledgerRows = reopened.prepare(
      'SELECT requestPayload, responsePayload FROM ledger WHERE tenantId = ?',
    ).all(TENANT_A) as Array<{ requestPayload: string; responsePayload: string }>;
    const ledgerBlob = ledgerRows.map((r) => `${r.requestPayload} ${r.responsePayload}`).join(' ');
    const noPanInRow = !PAN_SHAPE.test(rowJson);
    const noPanInLedger = !PAN_SHAPE.test(ledgerBlob) && !CARD_FIELD.test(ledgerBlob);
    check(
      'OP-07 PCI boundary: no card/PAN/track column or value is ever persisted',
      noCardColumn && noPanInRow && noPanInLedger,
      `cols=[${columns.join(',')}] noPanRow=${noPanInRow} noPanLedger=${noPanInLedger}`,
    );
  } finally {
    reopened.close();
  }

  // OP-06: TENANT ISOLATION — tenant B captures its own order; neither operator
  // lane leaks the other tenant's orders.
  const bOrder = createStorefrontOrder({
    tenantId: TENANT_B,
    productId: 'sku-gadget',
    productName: 'Solomon Gadget',
    amountMinor: 9900,
    currency: 'USD',
    quantity: 1,
  });
  hashes.push(bOrder.auditHash);
  const aList = listStorefrontOrders(TENANT_A);
  const bList = listStorefrontOrders(TENANT_B);
  const aSeesOwn = aList.some((o) => o.id === orderId);
  const aSeesB = aList.some((o) => o.id === bOrder.order.id);
  const bSeesOwn = bList.some((o) => o.id === bOrder.order.id);
  const bSeesA = bList.some((o) => o.id === orderId);
  const crossGetNull = getStorefrontOrder(orderId, TENANT_B) === null && getStorefrontOrder(bOrder.order.id, TENANT_A) === null;
  check(
    'OP-06 tenant isolation: neither tenant can see the other\'s orders',
    aSeesOwn && !aSeesB && bSeesOwn && !bSeesA && crossGetNull,
    `A.seesOwn=${aSeesOwn} A.seesB=${aSeesB} B.seesOwn=${bSeesOwn} B.seesA=${bSeesA} crossGetNull=${crossGetNull}`,
  );

  // OP-08: provider amount is trusted over the client's captured figure. A second
  // order is captured at 1000 minor; the provider reports 1500; the persisted
  // order must reflect 1500 and flag the adjustment.
  const tampered = createStorefrontOrder({
    tenantId: TENANT_A,
    productId: 'sku-underpriced',
    productName: 'Underpriced Item',
    amountMinor: 1000,
    currency: 'USD',
    quantity: 1,
  });
  hashes.push(tampered.auditHash);
  const adjusted = markStorefrontOrderPaid(tampered.order.id, { amountMinor: 1500, isTestPayment: true });
  assert.ok(adjusted);
  hashes.push(adjusted!.auditHash);
  const afterAdjust = getStorefrontOrder(tampered.order.id, TENANT_A);
  check(
    'OP-08 PAID trusts the provider amount over the client\'s captured figure',
    adjusted!.amountAdjusted === true && afterAdjust?.amountMinor === 1500,
    `adjusted=${adjusted!.amountAdjusted} persistedAmount=${afterAdjust?.amountMinor}`,
  );

  // OP-09: webhook truth rule — a completed-but-UNPAID session is IGNORED, so it
  // must NEVER mark the order paid. The order stays AWAITING_PAYMENT.
  const awaiting = createStorefrontOrder({
    tenantId: TENANT_A,
    productId: 'sku-unpaid',
    productName: 'Unpaid Session Item',
    amountMinor: 3000,
    currency: 'USD',
    quantity: 1,
  });
  hashes.push(awaiting.auditHash);
  const unpaidOutcome = interpretEvent({
    id: 'evt_unpaid', type: 'checkout.session.completed', livemode: false,
    data: { object: { client_reference_id: awaiting.order.id, amount_total: 3000, currency: 'usd', payment_status: 'unpaid' } },
  } as never);
  // The route only marks paid on kind === 'PAID'; here it is IGNORED, so nothing runs.
  if (unpaidOutcome.kind === 'PAID') {
    markStorefrontOrderPaid(awaiting.order.id, { amountMinor: unpaidOutcome.amountMinor ?? undefined, isTestPayment: unpaidOutcome.isTestPayment });
  }
  const stillAwaiting = getStorefrontOrder(awaiting.order.id, TENANT_A);
  check(
    'OP-09 complete != paid: a completed-but-unpaid session never marks PAID',
    unpaidOutcome.kind === 'IGNORED' && stillAwaiting?.status === 'AWAITING_PAYMENT',
    `outcome=${unpaidOutcome.kind} status=${stillAwaiting?.status}`,
  );

  // OP-10: fulfilment gating + isolation. Only a PAID order owned by the tenant can
  // be fulfilled; a cross-tenant fulfil attempt reports not_found.
  const notPaidResult = markStorefrontOrderFulfilled(awaiting.order.id, TENANT_A);
  const crossTenantFulfil = markStorefrontOrderFulfilled(orderId, TENANT_B);
  const fulfilOk = markStorefrontOrderFulfilled(orderId, TENANT_A);
  if (fulfilOk.ok) hashes.push(fulfilOk.auditHash);
  const afterFulfil = getStorefrontOrder(orderId, TENANT_A);
  check(
    'OP-10 fulfilment gating: PAID-only, tenant-scoped',
    notPaidResult.ok === false && notPaidResult.reason === 'order_not_paid'
      && crossTenantFulfil.ok === false && crossTenantFulfil.reason === 'order_not_found'
      && fulfilOk.ok === true && afterFulfil?.status === 'FULFILLED',
    `notPaid=${notPaidResult.ok === false ? notPaidResult.reason : notPaidResult.ok} cross=${crossTenantFulfil.ok === false ? crossTenantFulfil.reason : 'leaked'} fulfil=${afterFulfil?.status}`,
  );

  // OP-11: a failed/expired checkout cancels the order (webhook FAILED path).
  const toCancel = createStorefrontOrder({
    tenantId: TENANT_A, productId: 'sku-cancel', productName: 'Cancel Me', amountMinor: 2000, currency: 'USD', quantity: 1,
  });
  hashes.push(toCancel.auditHash);
  const cancelled = markStorefrontOrderCancelled(toCancel.order.id);
  hashes.push(cancelled!.auditHash);
  const afterCancel = getStorefrontOrder(toCancel.order.id, TENANT_A);
  check(
    'OP-11 failed/expired checkout cancels the order',
    cancelled !== null && afterCancel?.status === 'CANCELLED',
    `status=${afterCancel?.status}`,
  );

  // OP-12: an unknown order id is safe on the webhook paths (returns null, never throws).
  const unknownPaid = markStorefrontOrderPaid('ord_does_not_exist', { amountMinor: 100, isTestPayment: true });
  const unknownCancel = markStorefrontOrderCancelled('ord_does_not_exist');
  check(
    'OP-12 unknown order id is a safe no-op on webhook paths',
    unknownPaid === null && unknownCancel === null,
    `paid=${unknownPaid} cancel=${unknownCancel}`,
  );

  // OP-13: every mutation returned a distinct non-empty audit hash (chained ledger).
  const uniqueHashes = new Set(hashes);
  check(
    'OP-13 every mutation returned a distinct non-empty audit hash',
    hashes.every(isNonEmptyHash) && uniqueHashes.size === hashes.length,
    `count=${hashes.length} unique=${uniqueHashes.size}`,
  );

  const passed = results.filter((r) => r.pass).length;
  const failed = results.length - passed;
  console.log('\n============================================================');
  console.log(`  ORDER PERSISTENCE: ${passed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('============================================================\n');
  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
