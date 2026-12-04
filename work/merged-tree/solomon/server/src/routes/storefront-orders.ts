import { Router, type Request, type Response } from 'express';
import { createCheckoutSession, resolveStripeConfig, type CheckoutTransport } from '../runtime/stripe-checkout-adapter.js';
import { buildHostedCheckoutUrl, hostedCheckoutConfigured } from '../mobile-backend/adapters/hosted-checkout-adapter.js';
import { logger } from '../utils/logging.js';
import { buildDropshippingView } from '../runtime/dropshipping-operational-view.js';
import { getCodegenProjectsDir } from '../utils/runtime-paths.js';
import { verifyStripeWebhook, interpretEvent, isDuplicateEvent, rememberEvent } from '../runtime/stripe-webhook.js';
import { fulfilmentNotice, listNotices, resolvePortal } from '../runtime/customer-service-portal.js';
import {
  createStorefrontOrder,
  attachCheckoutSession,
  listStorefrontOrders,
  markStorefrontOrderPaid,
  markStorefrontOrderCancelled,
  markStorefrontOrderFulfilled,
  type StorefrontOrder,
  type OrderStatus,
} from '../runtime/storefront-order-store.js';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { resolveStorefrontTenant } from '../runtime/storefront-binding-store.js';
import { LOCAL_PRIMARY_TENANT } from '../runtime/tenant-constants.js';
import { bookPaidOrder } from '../runtime/ronin-supply/order-books.js';
import { getDemoApproval, listSourcedProducts } from '../runtime/ronin-supply/store.js';
import { join } from 'node:path';

// STOREFRONT ORDERS — the endpoint the generated storefront's Buy button calls.
//
// Flow: capture the order locally -> create a hosted checkout session -> hand the
// customer the provider URL. Card data never reaches Solomon; the customer enters
// it on the provider's page.
//
// The fulfilment queue is deliberately LOCAL and phone-free: a paid order lands
// here and the operator works it from this box. No email/2FA is required for the
// loop to function.

export const storefrontOrdersRouter = Router();

// The order model and its durable store now live in storefront-order-store.ts,
// backed by the governance SQLite spine so orders and their PAID state survive a
// restart. These re-exports preserve the original import surface.
export type { StorefrontOrder, OrderStatus };

const nodeTransport: CheckoutTransport = async ({ url, headers, body }) => {
  const response = await fetch(url, { method: 'POST', headers, body });
  const parsed = await response.json().catch(() => ({}));
  return { status: response.status, body: parsed };
};

storefrontOrdersRouter.post('/orders', async (req: Request, res: Response) => {
  let tenantId: string;
  try {
    // The order's owning tenant is derived from SERVER-OWNED authority only, never a
    // client-selected tenant value. In priority:
    //   1. A signed-in account is pinned to its own default tenant.
    //   2. Otherwise the storefront's server-issued binding id (embedded at generation,
    //      echoed back on checkout) resolves the owning tenant — so an anonymous shopper
    //      on a non-primary merchant's storefront is attributed to that merchant, not the
    //      primary fallback. The id names exactly one tenant and cannot select another.
    //   3. Otherwise the local single-tenant device's primary tenant.
    const sessionTenantId = typeof res.locals?.authSession?.account?.defaultTenantId === 'string'
      ? res.locals.authSession.account.defaultTenantId
      : null;
    const boundStorefrontTenantId = sessionTenantId ? null : resolveStorefrontTenant(req.body?.storefrontId);
    tenantId = requireBoundTenantIdFromRequest(req, res, {
      includeBody: true,
      guestTenantId: boundStorefrontTenantId ?? LOCAL_PRIMARY_TENANT,
    });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return;
    throw error;
  }

  const productId = String(req.body?.productId ?? '').trim();
  const amountMinor = Number(req.body?.amountMinor);
  const currency = String(req.body?.currency ?? 'USD').trim().toUpperCase();
  const quantity = Number.isInteger(req.body?.quantity) && req.body.quantity > 0 ? req.body.quantity : 1;
  const productName = String(req.body?.productName ?? productId).trim();

  if (!productId || !Number.isInteger(amountMinor) || amountMinor <= 0) {
    return res.status(400).json({ ok: false, error: 'invalid_order', message: 'A productId and a positive integer amountMinor are required.' });
  }

  // Persist the order BEFORE checkout is attempted, so a real customer intent is
  // never lost even if checkout is unconfigured or the process restarts.
  const { order } = createStorefrontOrder({ tenantId, productId, productName, amountMinor, currency, quantity });

  // PARTNER-AGNOSTIC HOSTED CHECKOUT: when HOSTED_CHECKOUT_BASE is configured, the Pay button gets the
  // SIGNED hosted-checkout link (HMAC when HOSTED_CHECKOUT_LINK_SIGNING_SECRET is set). The link carries
  // amount/currency/order ref only — never card data (the adapter rejects anything card-shaped) — and
  // nothing is charged here: the customer enters payment on the partner's own page. The order stays
  // AWAITING_PAYMENT until the provider confirms it.
  if (hostedCheckoutConfigured()) {
    const link = buildHostedCheckoutUrl({ amountMinor: amountMinor * quantity, currency, orderRef: order.id, description: productName });
    if (!link.ok) {
      logger.info('storefront', 'Order captured but the hosted-checkout link was refused', { orderId: order.id, error: link.error });
      return res.status(200).json({ ok: false, data: { order, checkoutUrl: null, checkoutState: 'LINK_REFUSED', reason: `Checkout link refused (${link.error}). Your order was recorded.` } });
    }
    logger.info('storefront', 'Hosted-checkout link issued', { orderId: order.id, signed: link.signed });
    return res.status(200).json({ ok: true, data: { order, checkoutUrl: link.url, provider: 'hosted-checkout', signed: link.signed, carriesCardData: false } });
  }

  const session = await createCheckoutSession({
    lines: [{ name: productName, amountMinor, quantity, currency }],
    orderRef: order.id,
    transport: nodeTransport,
  });

  if (!session.ok) {
    // The order is KEPT even when checkout is unconfigured, so a real customer
    // intent is never lost — and the reason is stated rather than hidden.
    logger.info('storefront', 'Order captured but checkout is not available', { orderId: order.id, state: session.state, reason: session.reason });
    return res.status(200).json({
      ok: false,
      data: { order, checkoutUrl: null, checkoutState: session.state, reason: session.reason },
    });
  }

  const persisted = attachCheckoutSession({
    tenantId,
    orderId: order.id,
    checkoutSessionId: session.sessionId,
    isTestPayment: session.isTestPayment,
  }) ?? order;
  logger.info('storefront', 'Checkout session created', { orderId: order.id, mode: session.mode, isTestPayment: session.isTestPayment });
  return res.status(200).json({ ok: true, data: { order: persisted, checkoutUrl: session.checkoutUrl, mode: session.mode, isTestPayment: session.isTestPayment } });
});

/** The operator's phone-free fulfilment queue, scoped to the caller's tenant. */
storefrontOrdersRouter.get('/orders', (req: Request, res: Response) => {
  let tenantId: string;
  try {
    tenantId = requireBoundTenantIdFromRequest(req, res, { includeQuery: true, guestTenantId: LOCAL_PRIMARY_TENANT });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return;
    throw error;
  }
  const list = listStorefrontOrders(tenantId);
  const paid = list.filter((o) => o.status === 'PAID');
  const testPaid = paid.filter((o) => o.isTestPayment).length;
  return res.json({
    ok: true,
    data: {
      orders: list,
      awaitingFulfilment: paid.length,
      // Test payments are counted separately so a demo can never be mistaken for revenue.
      testPaymentsIncluded: testPaid,
      realRevenueOrders: paid.length - testPaid,
      checkout: resolveStripeConfig().ok ? 'CONFIGURED' : 'CONFIG_REQUIRED',
    },
  });
});

/** Mark an order fulfilled once the operator has actually placed the supplier order. */
storefrontOrdersRouter.post('/orders/:orderId/fulfilled', (req: Request, res: Response) => {
  let tenantId: string;
  try {
    tenantId = requireBoundTenantIdFromRequest(req, res, { includeBody: true, guestTenantId: LOCAL_PRIMARY_TENANT });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return;
    throw error;
  }
  const result = markStorefrontOrderFulfilled(String(req.params.orderId), tenantId);
  if (!result.ok && result.reason === 'order_not_found') {
    return res.status(404).json({ ok: false, error: 'order_not_found' });
  }
  if (!result.ok && result.reason === 'order_not_paid') {
    return res.status(409).json({ ok: false, error: 'order_not_paid', message: `Only a PAID order can be fulfilled; this one is ${result.status}.` });
  }
  if (result.ok) {
    return res.json({ ok: true, data: { order: result.order } });
  }
  return res.status(500).json({ ok: false, error: 'order_fulfil_failed' });
});


/**
 * FULL OPERATIONAL VIEW — "show me my dropshipping store".
 *
 * Every moving part is probed live and returned as its own evidence box, with a
 * spoken narration generated FROM those boxes so the words and the screen can
 * never disagree. Full explanations are the default; ?depth=brief is the opt-in.
 */
storefrontOrdersRouter.get('/support-portal', (req: Request, res: Response) => {
  let tenantId: string;
  try {
    tenantId = requireBoundTenantIdFromRequest(req, res, { includeQuery: true, guestTenantId: LOCAL_PRIMARY_TENANT });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return;
    throw error;
  }
  const portal = resolvePortal();
  // The portal notice queue is process-global with no tenant field, so scope the
  // view to the caller by keeping only notices whose order belongs to this tenant.
  // An unauthenticated caller sees the local primary tenant's notices only; a
  // notice with no resolvable order for this tenant is never exposed cross-tenant.
  const ownOrderIds = new Set(listStorefrontOrders(tenantId).map((o) => o.id));
  const notices = listNotices().filter((n) => n.orderId != null && ownOrderIds.has(n.orderId));
  return res.json({ ok: true, data: { portal, notices } });
});

storefrontOrdersRouter.get('/operational-view', async (req: Request, res: Response) => {
  let tenantId: string;
  try {
    tenantId = requireBoundTenantIdFromRequest(req, res, { includeQuery: true, guestTenantId: LOCAL_PRIMARY_TENANT });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return;
    throw error;
  }
  // Terse by default; the full spoken walk-through is an explicit opt-in (?depth=full).
  const depth = String(req.query?.depth ?? '').toLowerCase() === 'full' ? 'FULL' : 'BRIEF';
  const view = await buildDropshippingView({
    // Use the runtime's OWN resolver — a hand-built path silently reported
    // "no storefront generated" while several existed on disk.
    projectsRoot: join(getCodegenProjectsDir(), tenantId),
    orders: listStorefrontOrders(tenantId).map((o) => ({ id: o.id, status: o.status, isTestPayment: o.isTestPayment, amountMinor: o.amountMinor })),
    draftCount: 0,
    sourcing: (() => {
      const sourced = listSourcedProducts(tenantId);
      return {
        total: sourced.length,
        drafted: sourced.filter((p) => p.status === 'DRAFT').length,
        live: sourced.filter((p) => p.status === 'LIVE').length,
        demoApproved: getDemoApproval(tenantId) !== null,
      };
    })(),
  });
  if (depth === 'FULL') {
    const { narrate } = await import('../runtime/operational-view.js');
    view.spoken = narrate(view, 'FULL');
  }
  return res.json({ ok: true, data: view });
});


/**
 * STRIPE WEBHOOK — the ONLY path that may mark an order PAID.
 *
 * Mounted with express.raw() upstream: the signature covers the exact bytes
 * Stripe sent, so a parsed-and-reserialised body cannot be verified.
 *
 * Every failure returns 400 so Stripe retries, EXCEPT an unknown order, which
 * returns 200 — retrying would never fix it and Stripe would back off for days.
 */
export function handleStripeWebhook(req: Request, res: Response) {
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from(String(req.body ?? ''), 'utf8');
  const verdict = verifyStripeWebhook({
    rawBody: raw,
    signatureHeader: String(req.headers['stripe-signature'] ?? ''),
    secret: String(process.env.STRIPE_WEBHOOK_SECRET ?? ''),
  });
  if (!verdict.ok) {
    // Never log the raw body of a rejected event — it is attacker-controlled.
    logger.info('storefront', 'Stripe webhook rejected', { code: verdict.code });
    return res.status(400).json({ ok: false, error: verdict.code, message: verdict.reason });
  }

  // Stripe retries until it gets a 2xx, so the same event WILL arrive again.
  if (isDuplicateEvent(verdict.event.id)) {
    return res.status(200).json({ ok: true, data: { duplicate: true, eventId: verdict.event.id } });
  }
  // Remember the event ID only AFTER its outcome durably commits (below). If a PAID/FAILED transition
  // throws on a transient storage failure the event must NOT be deduped — otherwise Stripe's retry takes
  // the duplicate branch, gets a 200, and a successfully charged order is stranded in AWAITING_PAYMENT.

  const outcome = interpretEvent(verdict.event);
  if (!outcome.orderRef) {
    rememberEvent(verdict.event.id);
    return res.status(200).json({ ok: true, data: { applied: false, reason: 'event carries no order reference' } });
  }

  if (outcome.kind === 'PAID') {
    // Persisted PAID transition — looked up by id alone because the provider has
    // no tenant session. The provider's amount is trusted over the client's.
    const paid = markStorefrontOrderPaid(outcome.orderRef, {
      amountMinor: outcome.amountMinor ?? undefined,
      isTestPayment: outcome.isTestPayment,
    });
    // The transition committed (or returned null) without throwing — now safe to dedup future retries.
    rememberEvent(verdict.event.id);
    if (!paid) {
      logger.info('storefront', 'Stripe webhook for an unknown order', { orderRef: outcome.orderRef, kind: outcome.kind });
      return res.status(200).json({ ok: true, data: { applied: false, reason: 'unknown order reference' } });
    }
    if (!paid.transitioned) {
      // The order was already past AWAITING_PAYMENT (a webhook replay). Ack idempotently WITHOUT queuing
      // fulfilment again — re-queuing would risk a duplicate supplier shipment.
      logger.info('storefront', 'Paid webhook replay for an already-processed order — no re-queue', { orderId: paid.order.id, status: paid.order.status });
      return res.status(200).json({ ok: true, data: { applied: false, reason: 'order already processed', orderId: paid.order.id, status: paid.order.status } });
    }
    if (paid.amountAdjusted) {
      logger.info('storefront', 'Paid amount differs from the captured order', { orderRef: paid.order.id, paid: paid.order.amountMinor });
    }
    // Address the fulfilment work to the configured customer-service portal.
    // This QUEUES the notice; it does not send mail (no transport is wired).
    const notice = fulfilmentNotice(paid.order, new Date().toISOString());
    logger.info('storefront', 'Order PAID — queued for fulfilment', { orderId: paid.order.id, isTestPayment: paid.order.isTestPayment, notifyTo: notice.to, delivery: notice.deliveryState });
    // Book the sale (revenue + COGS; held stock relieves INVENTORY). Bookkeeping can
    // never fail the webhook: the payment is real either way, so a posting problem is
    // logged for the operator and the provider still gets its 200.
    try {
      const booked = bookPaidOrder(paid.order.id);
      logger.info('storefront', booked.posted ? 'Sale posted to the store books' : 'Sale not posted to the store books', { orderId: paid.order.id, reason: booked.reason });
    } catch (error) {
      logger.info('storefront', 'Store bookkeeping failed for a paid order — needs operator review', { orderId: paid.order.id, error: error instanceof Error ? error.message : String(error) });
    }
    return res.status(200).json({ ok: true, data: { applied: true, kind: outcome.kind, orderId: paid.order.id, isTestPayment: outcome.isTestPayment } });
  }

  if (outcome.kind === 'FAILED') {
    const cancelled = markStorefrontOrderCancelled(outcome.orderRef);
    rememberEvent(verdict.event.id);
    if (!cancelled) {
      logger.info('storefront', 'Stripe webhook for an unknown order', { orderRef: outcome.orderRef, kind: outcome.kind });
      return res.status(200).json({ ok: true, data: { applied: false, reason: 'unknown order reference' } });
    }
    return res.status(200).json({ ok: true, data: { applied: true, kind: outcome.kind, orderId: cancelled.order.id, isTestPayment: outcome.isTestPayment } });
  }

  // IGNORED (e.g. completed-but-unpaid). Nothing to persist; the order stays as-is.
  rememberEvent(verdict.event.id);
  return res.status(200).json({ ok: true, data: { applied: false, kind: outcome.kind, orderRef: outcome.orderRef, isTestPayment: outcome.isTestPayment } });
}
