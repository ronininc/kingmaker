import type { CustomerOrderEconomics, SupplierQuote } from './commerce-supplier-operations.js';

export const ALIBABA_BUYER_PORTAL = 'https://www.alibaba.com/';
export const ALIBABA_OPEN_PLATFORM = 'https://openapi.alibaba.com/';
export const ALIBABA_OPEN_PLATFORM_DOCS = 'https://openapi.alibaba.com/doc/doc.htm';

function configured(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

export function normalizeAlibabaProductUrl(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) throw new Error('An Alibaba product URL is required.');
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error('Alibaba product URL must be a valid HTTPS URL.'); }
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  if (url.protocol !== 'https:' || (host !== 'alibaba.com' && !host.endsWith('.alibaba.com'))) {
    throw new Error('Supplier handoffs are restricted to HTTPS Alibaba domains.');
  }
  url.hash = '';
  return url.toString();
}

export function getAlibabaDropshippingReadiness(input: {
  tenantId: string;
  env?: Record<string, unknown>;
}) {
  const env = input.tenantId === 'primary' ? input.env ?? {} : {};
  const requirements = [
    { key: 'ALIBABA_APP_KEY', configured: configured(env.ALIBABA_APP_KEY) },
    { key: 'ALIBABA_APP_SECRET', configured: configured(env.ALIBABA_APP_SECRET) },
    { key: 'ALIBABA_ACCESS_TOKEN', configured: configured(env.ALIBABA_ACCESS_TOKEN) },
  ];
  const credentialsPresent = requirements.every((item) => item.configured);
  return {
    provider: 'ALIBABA',
    tenantId: input.tenantId,
    buyerPortal: {
      state: 'PORTAL_ASSISTED_READY' as const,
      url: ALIBABA_BUYER_PORTAL,
      externalActionTaken: false as const,
      operatorLoginRequired: true as const,
      paymentProviderHosted: true as const,
      summary: 'I can open the signed-in Alibaba buyer portal, capture a product/quote handoff, enforce landed-cost and margin gates, and prepare a paid-order fulfillment handoff. The operator completes provider login and payment on Alibaba.',
    },
    officialApi: {
      state: credentialsPresent ? 'CREDENTIALS_PRESENT_ADAPTER_NOT_LIVE' as const : 'PROVIDER_APP_APPROVAL_REQUIRED' as const,
      credentialsPresent,
      requirements,
      setupUrl: ALIBABA_OPEN_PLATFORM,
      documentationUrl: ALIBABA_OPEN_PLATFORM_DOCS,
      externalExecutionAvailable: false as const,
      summary: credentialsPresent
        ? 'Alibaba app credentials are present, but I have no verified production buyer-order transport for this approved app contract yet. No API execution is claimed.'
        : 'Alibaba requires an approved Open Platform application, API permissions, and tenant-bound credentials before I can claim official API execution.',
    },
    financialPolicy: {
      minimumMarginBps: 2_000,
      targetMarginBps: 5_000,
      purchaseTrigger: 'PAID_CUSTOMER_ORDER_ONLY' as const,
      inventoryPrebuyAllowed: false as const,
      cardDataAcceptedBySolomon: false as const,
    },
  };
}

export function buildAlibabaSourcingHandoff(input: {
  tenantId: string;
  storeId: string;
  productUrl: unknown;
  quote: SupplierQuote;
}) {
  const productUrl = normalizeAlibabaProductUrl(input.productUrl);
  for (const [label, value] of [
    ['quote ID', input.quote.quoteId],
    ['supplier ID', input.quote.supplierId],
    ['supplier name', input.quote.supplierName],
    ['product ID', input.quote.productId],
  ] as const) {
    if (typeof value !== 'string' || !value.trim()) throw new Error(`Alibaba ${label} is required.`);
  }
  return {
    handoffType: 'ALIBABA_PORTAL_SUPPLIER_QUOTE' as const,
    tenantId: input.tenantId,
    storeId: input.storeId,
    productUrl,
    quote: input.quote,
    status: 'READY_FOR_MARGIN_QUALIFICATION' as const,
    externalActionTaken: false as const,
    credentialsCaptured: false as const,
    cardDataCaptured: false as const,
    operatorChecks: [
      'Confirm the supplier identity, company history, certifications, sample evidence, and dispute/protection terms in the signed-in Alibaba portal.',
      'Confirm unit price, variant, quantity, shipping service, destination, delivery window, duty/tax assumptions, return terms, and quote expiry.',
      'Treat chat translations as drafts. Review numeric terms and approve the supplier before qualification.',
    ],
  };
}

export function buildAlibabaPurchaseHandoff(input: {
  tenantId: string;
  order: CustomerOrderEconomics;
  quote: SupplierQuote;
  productUrl: unknown;
  proposalStatus: string;
}) {
  if (input.proposalStatus !== 'APPROVED_PROPOSAL_REQUIRES_PROVIDER_EXECUTION') {
    throw new Error('An approved paid-order purchase proposal is required before an Alibaba fulfillment handoff.');
  }
  return {
    handoffType: 'ALIBABA_PORTAL_JUST_IN_TIME_PURCHASE' as const,
    tenantId: input.tenantId,
    storeId: input.order.storeId,
    orderId: input.order.orderId,
    quoteId: input.quote.quoteId,
    productUrl: normalizeAlibabaProductUrl(input.productUrl),
    quantity: input.order.quantity,
    status: 'PROVIDER_HOSTED_PAYMENT_REQUIRED' as const,
    externalPurchaseExecuted: false as const,
    customerOrderPaid: true as const,
    cardDataAcceptedBySolomon: false as const,
    idempotencyReference: `${input.tenantId}:${input.order.storeId}:${input.order.orderId}:${input.quote.quoteId}`,
    nextAction: 'Open the Alibaba product page, verify the exact approved quote and shipping destination, and complete payment in Alibaba. Return the provider order/receipt reference to Solomon before fulfillment is marked ordered.',
  };
}
