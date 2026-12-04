export const CARD_DATA_BOUNDARY = {
  policy: 'CARD_ENTRY_PROVIDER_HOSTED_ONLY' as const,
  cardDataAcceptedBySolomon: false as const,
  cardDataStoredBySolomon: false as const,
  instruction: 'Enter payment-card data only on the supplier, commerce, or payment provider hosted portal. Solomon accepts connection grants and provider references, never PAN, CVV/CVC, PIN, or magnetic-stripe data.',
};

export interface DropshippingStrategySource {
  id: string;
  category: 'DEMAND' | 'CREATIVE' | 'COMMERCE' | 'ADVERTISING' | 'COMPLIANCE' | 'SUPPLIER';
  title: string;
  url: string;
  use: string;
  primary: boolean;
}

export const DROPSHIPPING_STRATEGY_SOURCES: DropshippingStrategySource[] = [
  {
    id: 'google-trends-trending-now',
    category: 'DEMAND',
    title: 'Google Trends — Trending Now',
    url: 'https://support.google.com/trends/answer/3076011?hl=en',
    use: 'Refresh current search demand by country and timeframe; use relative movement, never an uncited winner label.',
    primary: true,
  },
  {
    id: 'tiktok-creative-center-top-ads',
    category: 'CREATIVE',
    title: 'TikTok Creative Center — Top Ads',
    url: 'https://ads.tiktok.com/help/article/how-to-use-the-top-ads-dashboard',
    use: 'Study current creative patterns by region, industry, objective, and measured ad signals.',
    primary: true,
  },
  {
    id: 'youtube-most-popular',
    category: 'DEMAND',
    title: 'YouTube Data API — popular videos by region/category',
    url: 'https://developers.google.com/youtube/v3/guides/implementation/videos',
    use: 'Cross-check topic velocity and regional interest using a separate first-party dataset.',
    primary: true,
  },
  {
    id: 'google-product-data',
    category: 'COMMERCE',
    title: 'Google Search — Product structured data and Merchant Center',
    url: 'https://developers.google.com/search/docs/appearance/structured-data/product',
    use: 'Build product pages and feeds that expose price, availability, shipping, and return facts accurately.',
    primary: true,
  },
  {
    id: 'google-ads-performance-max-retail',
    category: 'ADVERTISING',
    title: 'Google Ads — Performance Max for retail',
    url: 'https://developers.google.com/google-ads/api/performance-max/retail',
    use: 'Structure a Merchant Center-linked retail campaign only after catalog, conversion, and approved spend controls exist.',
    primary: true,
  },
  {
    id: 'ftc-mail-internet-order-rule',
    category: 'COMPLIANCE',
    title: 'FTC — Mail, Internet, or Telephone Order Merchandise Rule',
    url: 'https://www.ftc.gov/business-guidance/resources/business-guide-ftcs-mail-internet-or-telephone-order-merchandise-rule',
    use: 'Gate shipment promises, delay notices, cancellation consent, and prompt refunds.',
    primary: true,
  },
  {
    id: 'ftc-online-reviews',
    category: 'COMPLIANCE',
    title: 'FTC — Soliciting and Paying for Online Reviews',
    url: 'https://www.ftc.gov/business-guidance/resources/soliciting-paying-online-reviews-guide-marketers',
    use: 'Prevent fabricated reviews and require truthful incentive disclosure.',
    primary: true,
  },
];

export type DropshippingMissionPhase =
  | 'REFRESH_MARKET_EVIDENCE'
  | 'SCORE_PRODUCT_THESES'
  | 'QUALIFY_SUPPLIERS'
  | 'PROVE_UNIT_ECONOMICS'
  | 'BUILD_DRAFT_CATALOG'
  | 'COMPLIANCE_REVIEW'
  | 'CONTROLLED_LAUNCH'
  | 'MONITOR_AND_ADAPT';

export interface DropshippingMissionInput {
  tenantId: string;
  storeId?: string;
  objective: string;
  region?: string;
  currency?: string;
  budgetMinor?: number;
  now?: Date;
}

export interface DropshippingMission {
  missionType: 'DROPSHIPPING_OPERATOR';
  tenantId: string;
  storeId: string;
  objective: string;
  generatedAt: string;
  evidenceFreshUntil: string;
  region: string;
  currency: string;
  selectedProduct: null;
  profitGuaranteed: false;
  researchExecution: {
    refreshEndpoint: '/api/commerce/research/refresh';
    latestEndpoint: '/api/commerce/research/latest';
    automaticallyRequestedByMission: true;
    operatorConfirmationRequired: true;
    minimumIndependentDomains: 2;
  };
  cardBoundary: typeof CARD_DATA_BOUNDARY;
  phases: Array<{
    phase: DropshippingMissionPhase;
    goal: string;
    completionEvidence: string[];
    externalAction: boolean;
    approvalRequired: boolean;
  }>;
  supplierLanes: Array<{
    provider: 'ALIBABA' | 'SANMAR' | 'CJ_DROPSHIPPING' | 'PRINTFUL' | 'PRINTIFY';
    role: string;
    readiness: 'PUBLIC_API' | 'PROVIDER_APPROVAL_REQUIRED';
  }>;
  strategySources: DropshippingStrategySource[];
  operatingRules: string[];
}

const DROPSHIPPING_TERMS = /\b(drop\s*ship(?:ping|per|ped)?|product\s+research|winning\s+product|trending\s+(?:item|product)|wholesale\s+store|supplier\s+sourcing|print\s+on\s+demand)\b/i;

export function isDropshippingMission(value: string): boolean {
  return DROPSHIPPING_TERMS.test(value);
}

export function calculateContributionMarginMinor(input: {
  salePriceMinor: number;
  productCostMinor: number;
  shippingMinor: number;
  platformAndPaymentFeesMinor: number;
  returnAllowanceMinor: number;
  acquisitionCostMinor: number;
}): number {
  const values = Object.values(input);
  if (values.some((value) => !Number.isSafeInteger(value) || value < 0)) {
    throw new Error('Contribution-margin inputs must be non-negative safe integers in minor currency units.');
  }
  return input.salePriceMinor
    - input.productCostMinor
    - input.shippingMinor
    - input.platformAndPaymentFeesMinor
    - input.returnAllowanceMinor
    - input.acquisitionCostMinor;
}

export function buildDropshippingMission(input: DropshippingMissionInput): DropshippingMission {
  const tenantId = input.tenantId.trim();
  if (!tenantId) throw new Error('A tenantId is required for a dropshipping mission.');
  const storeId = input.storeId?.trim() || 'store_primary';
  const now = input.now ?? new Date();
  const evidenceFreshUntil = new Date(now.getTime() + 6 * 60 * 60 * 1000);

  return {
    missionType: 'DROPSHIPPING_OPERATOR',
    tenantId,
    storeId,
    objective: input.objective.trim() || 'Build and operate a governed dropshipping store.',
    generatedAt: now.toISOString(),
    evidenceFreshUntil: evidenceFreshUntil.toISOString(),
    region: input.region?.trim() || 'US',
    currency: input.currency?.trim().toUpperCase() || 'USD',
    selectedProduct: null,
    profitGuaranteed: false,
    researchExecution: {
      refreshEndpoint: '/api/commerce/research/refresh',
      latestEndpoint: '/api/commerce/research/latest',
      automaticallyRequestedByMission: true,
      operatorConfirmationRequired: true,
      minimumIndependentDomains: 2,
    },
    cardBoundary: CARD_DATA_BOUNDARY,
    phases: [
      {
        phase: 'REFRESH_MARKET_EVIDENCE',
        goal: 'Acquire current demand, creative, competition, and regional evidence before proposing products.',
        completionEvidence: ['At least two independent current demand sources', 'Source URLs and captured timestamps', 'Region and comparison window'],
        externalAction: false,
        approvalRequired: false,
      },
      {
        phase: 'SCORE_PRODUCT_THESES',
        goal: 'Rank product theses by evidence strength, demonstrability, saturation risk, seasonality, and operational fit.',
        completionEvidence: ['Claim-to-source map', 'Rejected candidates and reasons', 'No winner claim based on reputation or one source'],
        externalAction: false,
        approvalRequired: false,
      },
      {
        phase: 'QUALIFY_SUPPLIERS',
        goal: 'Compare accessible suppliers using current price, stock, variant, shipping, return, sample, quality, and marketplace-policy facts.',
        completionEvidence: ['Supplier product identifier', 'Inventory timestamp', 'Shipping service/region', 'Return and marketplace restrictions'],
        externalAction: false,
        approvalRequired: false,
      },
      {
        phase: 'PROVE_UNIT_ECONOMICS',
        goal: 'Calculate contribution margin from landed cost, fees, return allowance, and acquisition cost; unknown values remain UNKNOWN.',
        completionEvidence: ['Integer minor-unit calculation', 'Every cost component sourced or explicitly unknown', 'Stop threshold recorded'],
        externalAction: false,
        approvalRequired: false,
      },
      {
        phase: 'BUILD_DRAFT_CATALOG',
        goal: 'Create tenant/store-scoped draft products, policies, feeds, structured data, and creative test assets without publishing.',
        completionEvidence: ['Draft provider IDs', 'Store-specific catalog mapping', 'Product claims supported by supplier facts'],
        externalAction: true,
        approvalRequired: true,
      },
      {
        phase: 'COMPLIANCE_REVIEW',
        goal: 'Verify shipment promises, refund/delay handling, product restrictions, privacy, and review/endorsement truth before launch.',
        completionEvidence: ['Fulfillment SLA basis', 'Delay/refund workflow', 'No fabricated reviews', 'Provider marketplace rules checked'],
        externalAction: false,
        approvalRequired: false,
      },
      {
        phase: 'CONTROLLED_LAUNCH',
        goal: 'Publish only approved products and campaigns under explicit budget, inventory, and rollback limits.',
        completionEvidence: ['Stored approval bound to idempotency key', 'Budget and stop conditions', 'Live-provider receipts'],
        externalAction: true,
        approvalRequired: true,
      },
      {
        phase: 'MONITOR_AND_ADAPT',
        goal: 'Refresh inventory, orders, fulfillment, conversion, returns, complaints, and contribution margin; pause on breached thresholds.',
        completionEvidence: ['Order/inventory sync timestamp', 'Measured outcomes', 'Pause/continue decision with evidence'],
        externalAction: true,
        approvalRequired: true,
      },
    ],
    supplierLanes: [
      { provider: 'CJ_DROPSHIPPING', role: 'Dropshipping catalog, inventory, logistics, and provider-hosted order payment', readiness: 'PUBLIC_API' },
      { provider: 'PRINTFUL', role: 'Print-on-demand catalog and draft fulfillment orders', readiness: 'PUBLIC_API' },
      { provider: 'PRINTIFY', role: 'Multi-shop print-on-demand catalog and order operations', readiness: 'PUBLIC_API' },
      { provider: 'SANMAR', role: 'Apparel wholesale catalog, pricing, inventory, and order integration', readiness: 'PROVIDER_APPROVAL_REQUIRED' },
      { provider: 'ALIBABA', role: 'Global supplier discovery and buyer sourcing through an approved Open Platform app', readiness: 'PROVIDER_APPROVAL_REQUIRED' },
    ],
    strategySources: DROPSHIPPING_STRATEGY_SOURCES.map((source) => ({ ...source })),
    operatingRules: [
      'Never call a product a winner until fresh multi-source demand evidence and measured store outcomes support the claim.',
      'Keep every store isolated by tenantId and storeId; never reuse a provider target implicitly across stores.',
      'Create drafts before publication and require approval for catalog publication, supplier orders, ad spend, or customer messaging.',
      'Do not accept or store card data. Open the provider-hosted billing or payment portal for the operator.',
      'Pause products when inventory, fulfillment SLA, contribution margin, refund, complaint, or policy thresholds fail.',
      'No income or profit guarantee; every scale decision follows measured contribution margin and customer outcomes.',
    ],
  };
}
