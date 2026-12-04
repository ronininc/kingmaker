export const COMMERCE_MARGIN_POLICY = {
  minimumMarginBps: 2_000,
  targetMarginBps: 5_000,
  purchaseTrigger: 'PAID_CUSTOMER_ORDER_ONLY' as const,
  inventoryPrebuyAllowed: false as const,
  supplierApprovalRequired: true as const,
  translatedTermsApprovalRequired: true as const,
  externalPurchaseApprovalRequired: true as const,
};

export interface SupplierQuote {
  quoteId: string;
  supplierId: string;
  supplierName: string;
  productId: string;
  currency: string;
  unitCostMinor: number;
  shippingMinor: number;
  dutyAndTaxMinor: number;
  otherVariableCostMinor: number;
  minimumOrderQuantity: number;
  availableQuantity: number;
  expiresAt: string;
  supplierApproved: boolean;
  translatedTermsApproved: boolean;
  paymentProtection: 'PROVIDER_PROTECTED' | 'DIRECT_UNVERIFIED' | 'UNKNOWN';
}

export interface CustomerOrderEconomics {
  orderId: string;
  storeId: string;
  status: 'PAID' | 'PENDING' | 'CANCELLED' | 'REFUNDED';
  productId: string;
  quantity: number;
  revenueMinor: number;
  platformAndPaymentFeesMinor: number;
  returnAndFraudAllowanceMinor: number;
}

function money(value: unknown, field: string): number {
  if (!Number.isSafeInteger(value) || Number(value) < 0) throw new Error(`${field} must be a non-negative integer in minor currency units.`);
  return Number(value);
}

export function calculateQuoteMargin(order: CustomerOrderEconomics, quote: SupplierQuote) {
  const quantity = money(order.quantity, 'quantity');
  if (quantity < 1) throw new Error('quantity must be at least one.');
  const revenueMinor = money(order.revenueMinor, 'revenueMinor');
  if (revenueMinor < 1) throw new Error('revenueMinor must be positive.');
  const productCostMinor = money(quote.unitCostMinor, 'unitCostMinor') * quantity;
  const variableCostsMinor = productCostMinor
    + money(quote.shippingMinor, 'shippingMinor')
    + money(quote.dutyAndTaxMinor, 'dutyAndTaxMinor')
    + money(quote.otherVariableCostMinor, 'otherVariableCostMinor')
    + money(order.platformAndPaymentFeesMinor, 'platformAndPaymentFeesMinor')
    + money(order.returnAndFraudAllowanceMinor, 'returnAndFraudAllowanceMinor');
  const contributionMinor = revenueMinor - variableCostsMinor;
  const marginBps = Math.floor((contributionMinor * 10_000) / revenueMinor);
  return { productCostMinor, variableCostsMinor, contributionMinor, marginBps };
}

export function qualifySupplierQuotes(input: {
  order: CustomerOrderEconomics;
  quotes: SupplierQuote[];
  now?: Date;
  requirePaidOrder?: boolean;
}) {
  const now = input.now ?? new Date();
  const requirePaidOrder = input.requirePaidOrder !== false;
  const evaluations = input.quotes.slice(0, 100).map((quote) => {
    const reasons: string[] = [];
    if (requirePaidOrder && input.order.status !== 'PAID') reasons.push('CUSTOMER_ORDER_NOT_PAID');
    if (quote.productId !== input.order.productId) reasons.push('PRODUCT_MISMATCH');
    if (quote.minimumOrderQuantity > input.order.quantity) reasons.push('ORDER_BELOW_VENDOR_MINIMUM');
    if (quote.availableQuantity < input.order.quantity) reasons.push('VENDOR_INVENTORY_INSUFFICIENT');
    if (!Number.isFinite(Date.parse(quote.expiresAt)) || Date.parse(quote.expiresAt) <= now.getTime()) reasons.push('QUOTE_EXPIRED');
    if (!quote.supplierApproved) reasons.push('SUPPLIER_NOT_OPERATOR_APPROVED');
    if (!quote.translatedTermsApproved) reasons.push('TRANSLATED_TERMS_NOT_APPROVED');
    if (quote.paymentProtection === 'UNKNOWN') reasons.push('PAYMENT_PROTECTION_UNKNOWN');
    let economics: ReturnType<typeof calculateQuoteMargin> | null = null;
    try { economics = calculateQuoteMargin(input.order, quote); } catch (error) { reasons.push(error instanceof Error ? error.message : String(error)); }
    if (economics && economics.marginBps < COMMERCE_MARGIN_POLICY.minimumMarginBps) reasons.push('MARGIN_BELOW_20_PERCENT_FLOOR');
    return {
      quoteId: quote.quoteId,
      supplierId: quote.supplierId,
      supplierName: quote.supplierName,
      eligible: reasons.length === 0,
      reasons,
      economics,
      marginClass: !economics ? 'UNKNOWN' : economics.marginBps >= COMMERCE_MARGIN_POLICY.targetMarginBps ? 'TARGET_50_PLUS' : economics.marginBps >= COMMERCE_MARGIN_POLICY.minimumMarginBps ? 'ACCEPTABLE_20_TO_49_99' : 'BELOW_FLOOR',
    };
  }).sort((a, b) => (b.economics?.marginBps ?? -Infinity) - (a.economics?.marginBps ?? -Infinity));
  const eligible = evaluations.filter((evaluation) => evaluation.eligible);
  return {
    policy: COMMERCE_MARGIN_POLICY,
    orderId: input.order.orderId,
    storeId: input.order.storeId,
    selectedQuoteId: null,
    purchaseExecuted: false,
    eligibleQuotes: eligible,
    rejectedQuotes: evaluations.filter((evaluation) => !evaluation.eligible),
    status: input.order.status !== 'PAID'
      ? 'WAITING_FOR_PAID_CUSTOMER_ORDER'
      : eligible.length
        ? 'SUPPLIER_OPTIONS_READY_FOR_OPERATOR_APPROVAL'
        : 'BETTER_VENDOR_REQUIRED',
    nextAction: eligible.length
      ? 'Review the eligible supplier, translated terms, protection, landed costs, and margin. Approval creates a purchase proposal; it does not buy automatically.'
      : 'Search additional approved suppliers able to fulfill this exact quantity while preserving the 20% margin floor. No purchase is permitted.',
    riskDisclosure: 'The margin gate uses the supplied current costs and allowances. Returns, disputes, duties, taxes, chargebacks, price changes, and delivery failures can still reduce or eliminate realized profit.',
  };
}

export function buildJustInTimePurchaseProposal(input: {
  order: CustomerOrderEconomics;
  quote: SupplierQuote;
  operatorApprovedSupplier: boolean;
  operatorApprovedPurchase: boolean;
  /** Deterministic clock for replay/tests; production intentionally uses now. */
  now?: Date;
}) {
  const qualification = qualifySupplierQuotes({ order: input.order, quotes: [input.quote], now: input.now });
  const eligible = qualification.eligibleQuotes[0];
  const approved = Boolean(eligible && input.operatorApprovedSupplier && input.operatorApprovedPurchase);
  return {
    proposalType: 'JUST_IN_TIME_SUPPLIER_PURCHASE',
    orderId: input.order.orderId,
    storeId: input.order.storeId,
    quoteId: input.quote.quoteId,
    customerOrderPaid: input.order.status === 'PAID',
    marginBps: eligible?.economics?.marginBps ?? null,
    marginFloorBps: COMMERCE_MARGIN_POLICY.minimumMarginBps,
    targetMarginBps: COMMERCE_MARGIN_POLICY.targetMarginBps,
    status: approved ? 'APPROVED_PROPOSAL_REQUIRES_PROVIDER_EXECUTION' : 'BLOCKED',
    externalPurchaseExecuted: false,
    providerHostedPaymentRequired: true,
    idempotencyKeyRequired: true,
    reasons: [
      ...qualification.rejectedQuotes.flatMap((item) => item.reasons),
      ...(!input.operatorApprovedSupplier ? ['SUPPLIER_SELECTION_APPROVAL_REQUIRED'] : []),
      ...(!input.operatorApprovedPurchase ? ['PURCHASE_APPROVAL_REQUIRED'] : []),
    ],
    nextAction: approved
      ? 'Send this exact proposal through an approved supplier adapter with an idempotency key and provider-hosted payment. Verify the supplier receipt before updating fulfillment.'
      : qualification.nextAction,
  };
}
