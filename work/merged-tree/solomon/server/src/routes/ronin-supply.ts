import { Router, type Request, type Response } from 'express';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { buildStorefrontFiles } from '../runtime/codegen-storefront.js';
import { fetchCjProducts, nodeFeedTransport } from '../runtime/cj-product-feed.js';
import { bindStorefrontToTenant } from '../runtime/storefront-binding-store.js';
import { findStorefrontOrderByReference, getStorefrontOrder } from '../runtime/storefront-order-store.js';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { getCodegenProjectsDir } from '../utils/runtime-paths.js';
import {
  approveSourcingDemo,
  buildSourcingDemo,
  buildSupplierOrderHandoff,
  captureSupplierQuote,
  draftListing,
  evaluateGoLive,
  getSourcingReadiness,
  markLive,
  roninSupplyStorefrontOverrides,
  sourceFromCj,
  SourcingInputError,
  switchFulfillment,
  type SourcedProduct,
} from '../runtime/ronin-supply/sourcing.js';
import {
  getDemoApproval,
  getSourcedProduct,
  getSourcingDemo,
  listSourcedProducts,
  saveDemoApproval,
  saveSourcedProduct,
  saveSourcingDemo,
} from '../runtime/ronin-supply/store.js';
import { renderOrderConfirmationHtml, resolveOrderEmailReadiness, shippingApologyFor } from '../runtime/ronin-supply/shipping-apology.js';
import { InventoryClassificationError, loadStoreLedger, postToStoreLedger } from '../runtime/ronin-supply/inventory-accounting.js';

// RONIN SUPPLY — the store's sourcing, go-live, and books API.
//
// Mounted behind authSessionMiddleware + an operator role (index.ts): supplier
// costs and margins never reach a shopper. Robbie's taps (demo approval, go-live)
// additionally need an OWNER/ROOT session and operatorConfirmed:true.

export const roninSupplyRouter = Router();

function tenant(req: Request, res: Response): string {
  return requireBoundTenantIdFromRequest(req, res, { includeBody: req.method !== 'GET', includeQuery: req.method === 'GET', guestTenantId: 'primary' });
}

function actor(res: Response): string {
  const id = res.locals?.authSession?.account?.id;
  return typeof id === 'string' && id ? id : 'local-operator';
}

/** Robbie's tap: an owner-level session plus an explicit confirmation in the request. */
function requireOwnerTap(req: Request, res: Response): boolean {
  const role = String(res.locals?.authSession?.account?.role ?? '').toUpperCase();
  if (!['ROOT', 'OWNER'].includes(role)) {
    res.status(403).json({ ok: false, data: { status: 'OWNER_APPROVAL_REQUIRED', message: 'Only the store owner can approve this.' } });
    return false;
  }
  if (req.body?.operatorConfirmed !== true) {
    res.status(409).json({ ok: false, data: { status: 'CONFIRMATION_REQUIRED', message: 'Resend with operatorConfirmed:true to approve.' } });
    return false;
  }
  return true;
}

function fail(res: Response, error: unknown): Response {
  if (sendTenantAccessDenied(res, error)) return res;
  const message = error instanceof Error ? error.message : String(error);
  const status = error instanceof InventoryClassificationError ? 422 : error instanceof SourcingInputError ? 400 : 409;
  return res.status(status).json({ ok: false, data: { status: error instanceof InventoryClassificationError ? 'CLASSIFICATION_REFUSED' : 'REFUSED', message } });
}

function withGate(product: SourcedProduct, tenantId: string) {
  return { ...product, goLive: evaluateGoLive(product, { demoApproval: getDemoApproval(tenantId) }) };
}

function loadProduct(res: Response, tenantId: string, productId: string): SourcedProduct | null {
  const product = getSourcedProduct(tenantId, productId);
  if (!product) res.status(404).json({ ok: false, data: { status: 'PRODUCT_NOT_FOUND' } });
  return product;
}

// ── Sourcing ─────────────────────────────────────────────────────────────────

roninSupplyRouter.get('/sourcing/readiness', (req, res) => {
  try {
    const tenantId = tenant(req, res);
    const products = listSourcedProducts(tenantId);
    return res.json({
      ok: true,
      data: {
        ...getSourcingReadiness(),
        demoApproval: getDemoApproval(tenantId),
        products: { total: products.length, live: products.filter((p) => p.status === 'LIVE').length },
        orderConfirmationEmail: resolveOrderEmailReadiness(),
      },
    });
  } catch (error) { return fail(res, error); }
});

roninSupplyRouter.get('/sourcing/products', (req, res) => {
  try {
    const tenantId = tenant(req, res);
    return res.json({ ok: true, data: { products: listSourcedProducts(tenantId).map((p) => withGate(p, tenantId)) } });
  } catch (error) { return fail(res, error); }
});

/** Portal-assisted intake: Made-in-China, Yiwugo, Alibaba agent. */
roninSupplyRouter.post('/sourcing/capture', (req, res) => {
  try {
    const tenantId = tenant(req, res);
    const captured = captureSupplierQuote({ ...req.body, tenantId, capturedBy: actor(res) });
    // A re-captured quote replaces the old one and drops back to SOURCED, so a stale
    // draft can never stay live on a changed price. Fulfillment mode is kept.
    const existing = getSourcedProduct(tenantId, captured.id);
    const product = saveSourcedProduct(existing ? { ...captured, fulfillment: existing.fulfillment, createdAt: existing.createdAt } : captured);
    return res.status(existing ? 200 : 201).json({ ok: true, data: { product: withGate(product, tenantId), replacedLiveListing: existing?.status === 'LIVE' } });
  } catch (error) { return fail(res, error); }
});

roninSupplyRouter.post('/sourcing/cj/search', async (req, res) => {
  try {
    tenant(req, res);
    const result = await fetchCjProducts({ keyword: String(req.body?.keyword ?? ''), transport: nodeFeedTransport, limit: Number(req.body?.limit) || 12 });
    return res.status(result.ok ? 200 : 409).json({ ok: result.ok, data: result });
  } catch (error) { return fail(res, error); }
});

roninSupplyRouter.post('/sourcing/cj/source', async (req, res) => {
  try {
    const tenantId = tenant(req, res);
    const result = await sourceFromCj({
      tenantId,
      pid: String(req.body?.pid ?? ''),
      vid: typeof req.body?.vid === 'string' ? req.body.vid : undefined,
      startCountryCode: typeof req.body?.startCountryCode === 'string' ? req.body.startCountryCode : undefined,
      category: typeof req.body?.category === 'string' ? req.body.category : undefined,
      capturedBy: actor(res),
      transport: nodeFeedTransport,
    });
    if (!result.ok) return res.status(409).json({ ok: false, data: result });
    const existing = getSourcedProduct(tenantId, result.product.id);
    const product = saveSourcedProduct(existing ? { ...result.product, fulfillment: existing.fulfillment, createdAt: existing.createdAt } : result.product);
    return res.status(existing ? 200 : 201).json({ ok: true, data: { product: withGate(product, tenantId), shippingOptions: result.shippingOptions } });
  } catch (error) { return fail(res, error); }
});

roninSupplyRouter.post('/sourcing/products/:productId/draft', (req, res) => {
  try {
    const tenantId = tenant(req, res);
    const product = loadProduct(res, tenantId, String(req.params.productId));
    if (!product) return res;
    const drafted = saveSourcedProduct(draftListing(product, { priceMinor: req.body?.priceMinor }));
    return res.json({ ok: true, data: { product: withGate(drafted, tenantId) } });
  } catch (error) { return fail(res, error); }
});

roninSupplyRouter.post('/sourcing/demo', (req, res) => {
  try {
    const tenantId = tenant(req, res);
    const ids: unknown = req.body?.productIds;
    const all = listSourcedProducts(tenantId);
    const products = Array.isArray(ids)
      ? ids.map((id) => all.find((p) => p.id === id)).filter((p): p is SourcedProduct => Boolean(p))
      : all.filter((p) => p.listing);
    if (Array.isArray(ids) && products.length !== ids.length) {
      return res.status(404).json({ ok: false, data: { status: 'PRODUCT_NOT_FOUND', message: 'One or more productIds are not sourced for this store.' } });
    }
    const demo = saveSourcingDemo(buildSourcingDemo({ tenantId, products }));
    return res.json({ ok: true, data: { demo } });
  } catch (error) { return fail(res, error); }
});

roninSupplyRouter.post('/sourcing/demo/:demoId/approve', (req, res) => {
  try {
    const tenantId = tenant(req, res);
    if (!requireOwnerTap(req, res)) return res;
    const demo = getSourcingDemo(tenantId, String(req.params.demoId));
    if (!demo) return res.status(404).json({ ok: false, data: { status: 'DEMO_NOT_FOUND' } });
    const approval = saveDemoApproval(approveSourcingDemo(demo, actor(res)));
    return res.json({ ok: true, data: { approval } });
  } catch (error) { return fail(res, error); }
});

roninSupplyRouter.post('/sourcing/products/:productId/go-live', (req, res) => {
  try {
    const tenantId = tenant(req, res);
    if (!requireOwnerTap(req, res)) return res;
    const product = loadProduct(res, tenantId, String(req.params.productId));
    if (!product) return res;
    const gate = evaluateGoLive(product, { demoApproval: getDemoApproval(tenantId) });
    if (!gate.allowed) return res.status(409).json({ ok: false, data: { status: 'GO_LIVE_BLOCKED', blocks: gate.blocks } });
    const live = saveSourcedProduct(markLive(product, { demoApproval: getDemoApproval(tenantId) }));
    return res.json({ ok: true, data: { product: live } });
  } catch (error) { return fail(res, error); }
});

/** OWN_STOCK is the apology's kill condition for this product. */
roninSupplyRouter.post('/sourcing/products/:productId/fulfillment', (req, res) => {
  try {
    const tenantId = tenant(req, res);
    const product = loadProduct(res, tenantId, String(req.params.productId));
    if (!product) return res;
    const updated = saveSourcedProduct(switchFulfillment(product, req.body?.fulfillment));
    return res.json({ ok: true, data: { product: updated, shippingApologyActive: shippingApologyFor(updated) !== null } });
  } catch (error) { return fail(res, error); }
});

roninSupplyRouter.post('/sourcing/products/:productId/supplier-order', (req, res) => {
  try {
    const tenantId = tenant(req, res);
    const product = loadProduct(res, tenantId, String(req.params.productId));
    if (!product) return res;
    const order = getStorefrontOrder(String(req.body?.orderId ?? ''), tenantId);
    if (!order) return res.status(404).json({ ok: false, data: { status: 'ORDER_NOT_FOUND' } });
    if (order.productId !== product.id) return res.status(409).json({ ok: false, data: { status: 'PRODUCT_MISMATCH', message: `Order ${order.id} is for ${order.productId}.` } });
    return res.json({ ok: true, data: { handoff: buildSupplierOrderHandoff({ product, order }) } });
  } catch (error) { return fail(res, error); }
});

/** Generate the Ronin Supply storefront from LIVE listings, shipping policy page included. */
roninSupplyRouter.post('/storefront/build', (req, res) => {
  try {
    const tenantId = tenant(req, res);
    if (req.body?.operatorConfirmed !== true) {
      return res.status(409).json({ ok: false, data: { status: 'CONFIRMATION_REQUIRED', message: 'Resend with operatorConfirmed:true to write the storefront files.' } });
    }
    const overrides = roninSupplyStorefrontOverrides(listSourcedProducts(tenantId));
    if (!overrides.niches?.length) return res.status(409).json({ ok: false, data: { status: 'NO_LIVE_PRODUCTS', message: 'No product has passed the go-live gate yet.' } });
    const projectName = 'ronin-supply';
    const storefrontId = bindStorefrontToTenant(tenantId, projectName);
    const files = buildStorefrontFiles('Ronin Supply', '', overrides, storefrontId);
    const root = join(getCodegenProjectsDir(), tenantId, projectName);
    for (const [path, content] of Object.entries(files)) {
      const target = join(root, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content, 'utf8');
    }
    return res.json({ ok: true, data: { root, files: Object.keys(files).sort(), storefrontId } });
  } catch (error) { return fail(res, error); }
});

// ── Books ────────────────────────────────────────────────────────────────────

roninSupplyRouter.get('/accounting/pnl', (req, res) => {
  try {
    const tenantId = tenant(req, res);
    const from = typeof req.query.from === 'string' ? req.query.from : undefined;
    const to = typeof req.query.to === 'string' ? req.query.to : undefined;
    return res.json({ ok: true, data: loadStoreLedger(tenantId).profitAndLoss({ from, to }) });
  } catch (error) { return fail(res, error); }
});

roninSupplyRouter.get('/accounting/balance-sheet', (req, res) => {
  try {
    const tenantId = tenant(req, res);
    return res.json({ ok: true, data: loadStoreLedger(tenantId).balanceSheet(typeof req.query.asOf === 'string' ? req.query.asOf : undefined) });
  } catch (error) { return fail(res, error); }
});

roninSupplyRouter.get('/accounting/export.csv', (req, res) => {
  try {
    const tenantId = tenant(req, res);
    res.setHeader('content-type', 'text/csv; charset=utf-8');
    res.setHeader('content-disposition', 'attachment; filename="ronin-supply-journal.csv"');
    return res.send(loadStoreLedger(tenantId).exportCsv());
  } catch (error) { return fail(res, error); }
});

/** Stock bought to hold. Booked to INVENTORY; any other classification is refused. */
roninSupplyRouter.post('/accounting/inventory-purchase', (req, res) => {
  try {
    const tenantId = tenant(req, res);
    const entry = postToStoreLedger(tenantId, (ledger) => ledger.postInventoryPurchase({
      reference: String(req.body?.reference ?? ''),
      productId: String(req.body?.productId ?? ''),
      quantity: req.body?.quantity,
      unitCostMinor: req.body?.unitCostMinor,
      paidWith: req.body?.paidWith === 'PAYABLE' ? 'PAYABLE' : 'CASH',
      classification: req.body?.classification,
      date: typeof req.body?.date === 'string' ? req.body.date : undefined,
    }));
    return res.status(201).json({ ok: true, data: { entry } });
  } catch (error) { return fail(res, error); }
});

roninSupplyRouter.post('/accounting/supplier-payment', (req, res) => {
  try {
    const tenantId = tenant(req, res);
    const entry = postToStoreLedger(tenantId, (ledger) => ledger.postSupplierPayment({
      reference: String(req.body?.reference ?? ''),
      amountMinor: req.body?.amountMinor,
      date: typeof req.body?.date === 'string' ? req.body.date : undefined,
    }));
    return res.status(201).json({ ok: true, data: { entry } });
  } catch (error) { return fail(res, error); }
});

// ── The order confirmation screen (public: the customer returns here) ────────

export const roninSupplyOrderPagesRouter = Router();

/**
 * Where the hosted checkout returns the customer (STRIPE_SUCCESS_URL default:
 * /order/success?session=…; a partner checkout may return ?order=…). Robbie's
 * apology shows only when the ordered product is known to ship supplier-direct.
 */
roninSupplyOrderPagesRouter.get('/success', (req, res) => {
  const found = findStorefrontOrderByReference({
    checkoutSessionId: typeof req.query.session === 'string' ? req.query.session : undefined,
    orderId: typeof req.query.order === 'string' ? req.query.order : undefined,
  });
  const product = found ? getSourcedProduct(found.tenantId, found.order.productId) : null;
  res.setHeader('cache-control', 'no-store');
  res.type('html').send(renderOrderConfirmationHtml({
    ...(product ? { storeName: 'Ronin Supply' } : {}),
    orderId: found?.order.id,
    productName: found?.order.productName,
    apology: shippingApologyFor(product),
  }));
});
