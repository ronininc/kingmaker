export type DropshippingSkillId =
  | 'business-foundation'
  | 'market-evidence'
  | 'supplier-due-diligence'
  | 'product-safety'
  | 'unit-economics'
  | 'storefront-trust'
  | 'catalog-truth'
  | 'payments-checkout'
  | 'shipping-promises'
  | 'returns-refunds'
  | 'tax-customs'
  | 'seo-free-listings'
  | 'controlled-marketing'
  | 'order-fulfillment'
  | 'customer-support'
  | 'measurement-optimization';

export interface DropshippingSuccessSkill {
  id: DropshippingSkillId;
  title: string;
  outcome: string;
  automation: 'AUTOMATED' | 'OPERATOR_APPROVAL' | 'PROVIDER_PORTAL' | 'PROFESSIONAL_REVIEW';
  criticalBeforeLaunch: boolean;
  evidenceKeys: string[];
  sources: Array<{ title: string; url: string }>;
}

const SHOPIFY_LEGAL = { title: 'Shopify dropshipping legal requirements', url: 'https://help.shopify.com/en/manual/compliance/legal/dropshipping' };
const SHOPIFY_CHECKLIST = { title: 'Shopify general store checklist', url: 'https://help.shopify.com/en/manual/intro-to-shopify/initial-setup/new-to-shopify-checklists/general-checklist' };
const SHOPIFY_FULFILLMENT = { title: 'Shopify dropshipping fulfillment guide', url: 'https://www.shopify.com/blog/dropshipping-fulfillment' };
const FTC_SHIPPING = { title: 'FTC Mail, Internet, or Telephone Order Merchandise Rule', url: 'https://www.ftc.gov/business-guidance/resources/business-guide-ftcs-mail-internet-or-telephone-order-merchandise-rule' };
const GOOGLE_LISTINGS = { title: 'Google Merchant Center free listings', url: 'https://support.google.com/merchants/answer/13889434?hl=en-A' };
const GOOGLE_CHECKOUT = { title: 'Google Merchant Center checkout requirements', url: 'https://support.google.com/merchants/answer/9158778?hl=en' };
const CPSC_SAFETY = { title: 'CPSC Online Sellers Safety Guide', url: 'https://www.cpsc.gov/Business--Manufacturing/Online-Sellers-Safety-Guide' };
const ALIBABA_ASSURANCE = { title: 'Alibaba Trade Assurance', url: 'https://buyer.alibaba.com/page/trade_Assurance.html' };

export const DROPSHIPPING_SUCCESS_SKILLS: DropshippingSuccessSkill[] = [
  {
    id: 'business-foundation', title: 'Business, market, and policy foundation',
    outcome: 'Store identity, contact details, target markets, currency, policies, tax posture, domain, and notification email are configured.',
    automation: 'PROFESSIONAL_REVIEW', criticalBeforeLaunch: true,
    evidenceKeys: ['business_identity', 'store_contact', 'target_market', 'store_policies'], sources: [SHOPIFY_CHECKLIST, SHOPIFY_LEGAL],
  },
  {
    id: 'market-evidence', title: 'Current product and competition research',
    outcome: 'Product theses use fresh, independent demand and competition evidence; Solomon records rejected candidates and unknowns.',
    automation: 'AUTOMATED', criticalBeforeLaunch: true,
    evidenceKeys: ['fresh_market_research', 'independent_demand_sources', 'competition_review'], sources: [{ title: 'Shopify dropshipping guide', url: 'https://www.shopify.com/blog/dropshipping-guide' }],
  },
  {
    id: 'supplier-due-diligence', title: 'Supplier, sample, and service-level qualification',
    outcome: 'Supplier identity, samples, quality, stock, processing time, delivery, returns, certifications, and exact terms are verified before approval.',
    automation: 'OPERATOR_APPROVAL', criticalBeforeLaunch: true,
    evidenceKeys: ['supplier_identity', 'sample_review', 'supplier_sla', 'trade_assurance_order'], sources: [ALIBABA_ASSURANCE, SHOPIFY_FULFILLMENT],
  },
  {
    id: 'product-safety', title: 'Product safety and recall controls',
    outcome: 'Safety rules, warnings, certifications, age restrictions, prohibited goods, and recall monitoring are checked for the destination market.',
    automation: 'PROFESSIONAL_REVIEW', criticalBeforeLaunch: true,
    evidenceKeys: ['product_safety_review', 'certification_review', 'recall_monitoring'], sources: [CPSC_SAFETY, SHOPIFY_LEGAL],
  },
  {
    id: 'unit-economics', title: 'Landed-cost and contribution-margin proof',
    outcome: 'Price covers product, shipping, duty/tax, platform/payment fees, returns/fraud allowance, and acquisition cost under the configured margin floor.',
    automation: 'AUTOMATED', criticalBeforeLaunch: true,
    evidenceKeys: ['current_supplier_quote', 'landed_cost', 'contribution_margin'], sources: [SHOPIFY_FULFILLMENT],
  },
  {
    id: 'storefront-trust', title: 'Storefront trust and usability',
    outcome: 'Branded domain, clear navigation, contact/about pages, secure checkout, accessible design, and customer-facing policies are visible and tested.',
    automation: 'OPERATOR_APPROVAL', criticalBeforeLaunch: true,
    evidenceKeys: ['branded_domain', 'trust_pages', 'storefront_qa'], sources: [SHOPIFY_CHECKLIST, GOOGLE_CHECKOUT],
  },
  {
    id: 'catalog-truth', title: 'Accurate product catalog and feed',
    outcome: 'Titles, descriptions, images, variants, price, availability, brand, GTIN/MPN, shipping, and product claims match the supplier and storefront.',
    automation: 'OPERATOR_APPROVAL', criticalBeforeLaunch: true,
    evidenceKeys: ['catalog_source_map', 'price_availability_match', 'product_identifiers'], sources: [GOOGLE_LISTINGS, GOOGLE_CHECKOUT],
  },
  {
    id: 'payments-checkout', title: 'Provider-hosted payments and checkout',
    outcome: 'Shopify-hosted payment entry, checkout, taxes, notifications, and a real test order are verified without Solomon handling card data.',
    automation: 'PROVIDER_PORTAL', criticalBeforeLaunch: true,
    evidenceKeys: ['payment_provider', 'test_order', 'checkout_qa'], sources: [SHOPIFY_CHECKLIST, GOOGLE_CHECKOUT],
  },
  {
    id: 'shipping-promises', title: 'Defensible shipping promises',
    outcome: 'Processing and delivery promises have a reasonable basis; delays, cancellation choices, and refunds are handled on time.',
    automation: 'AUTOMATED', criticalBeforeLaunch: true,
    evidenceKeys: ['shipping_rate', 'shipping_sla_basis', 'delay_workflow'], sources: [FTC_SHIPPING, SHOPIFY_LEGAL],
  },
  {
    id: 'returns-refunds', title: 'Returns, refunds, and supplier RMA',
    outcome: 'Customer policy matches supplier constraints and defines returns, RMAs, refund timing, damaged goods, and customer communications.',
    automation: 'OPERATOR_APPROVAL', criticalBeforeLaunch: true,
    evidenceKeys: ['return_policy', 'supplier_rma', 'refund_workflow'], sources: [SHOPIFY_FULFILLMENT, { title: 'Google Merchant Center return policies', url: 'https://support.google.com/merchants/answer/17081382?hl=en' }],
  },
  {
    id: 'tax-customs', title: 'Tax, VAT, duties, and customs posture',
    outcome: 'Registration and collection obligations, import duties, customs disclosure, and cross-border responsibilities are reviewed for every market.',
    automation: 'PROFESSIONAL_REVIEW', criticalBeforeLaunch: true,
    evidenceKeys: ['tax_review', 'customs_review'], sources: [SHOPIFY_LEGAL, SHOPIFY_CHECKLIST],
  },
  {
    id: 'seo-free-listings', title: 'SEO and free product distribution',
    outcome: 'Search structure, product metadata, Merchant Center requirements, shipping, returns, and feed consistency are ready for discovery.',
    automation: 'AUTOMATED', criticalBeforeLaunch: false,
    evidenceKeys: ['seo_qa', 'merchant_feed', 'free_listing_eligibility'], sources: [GOOGLE_LISTINGS, { title: 'Shopify SEO guide', url: 'https://help.shopify.com/en/manual/promoting-marketing/seo/optimize-site' }],
  },
  {
    id: 'controlled-marketing', title: 'Measured creative and acquisition tests',
    outcome: 'Campaign hypotheses use truthful creative, bounded spend, conversion instrumentation, stop conditions, and no fabricated reviews or outcomes.',
    automation: 'OPERATOR_APPROVAL', criticalBeforeLaunch: false,
    evidenceKeys: ['creative_claim_evidence', 'campaign_budget', 'campaign_stop_rules'], sources: [{ title: 'FTC reviews and endorsements guidance', url: 'https://www.ftc.gov/business-guidance/resources/soliciting-paying-online-reviews-guide-marketers' }],
  },
  {
    id: 'order-fulfillment', title: 'Paid-order fulfillment and tracking',
    outcome: 'Only paid orders become supplier purchase handoffs; quantity, stock, address handling, tracking, exceptions, and idempotency are controlled.',
    automation: 'OPERATOR_APPROVAL', criticalBeforeLaunch: true,
    evidenceKeys: ['shopify_order_read', 'paid_order_gate', 'tracking_workflow'], sources: [SHOPIFY_FULFILLMENT],
  },
  {
    id: 'customer-support', title: 'Customer support and exception handling',
    outcome: 'Support channels, response targets, delivery exceptions, complaints, cancellations, refunds, and escalation ownership are established.',
    automation: 'OPERATOR_APPROVAL', criticalBeforeLaunch: true,
    evidenceKeys: ['support_channel', 'support_sla', 'exception_playbook'], sources: [SHOPIFY_FULFILLMENT, SHOPIFY_LEGAL],
  },
  {
    id: 'measurement-optimization', title: 'Outcome measurement and continuous optimization',
    outcome: 'Conversion, contribution margin, delivery, refund, chargeback, complaint, and repeat-purchase outcomes drive pause, continue, or scale decisions.',
    automation: 'AUTOMATED', criticalBeforeLaunch: false,
    evidenceKeys: ['analytics_connected', 'outcome_baseline', 'pause_thresholds'], sources: [SHOPIFY_CHECKLIST],
  },
];

export function assessDropshippingReadiness(input: { storeId?: string; completedEvidenceKeys?: unknown }): {
  storeId: string;
  score: number;
  readyToLaunch: boolean;
  completedSkills: DropshippingSkillId[];
  partialSkills: DropshippingSkillId[];
  blockers: Array<{ skillId: DropshippingSkillId; title: string; missingEvidence: string[] }>;
  nextAction: string;
  profitGuaranteed: false;
} {
  const evidence = new Set(Array.isArray(input.completedEvidenceKeys)
    ? input.completedEvidenceKeys.filter((item): item is string => typeof item === 'string').map((item) => item.trim()).filter(Boolean)
    : []);
  const completedSkills: DropshippingSkillId[] = [];
  const partialSkills: DropshippingSkillId[] = [];
  const blockers: Array<{ skillId: DropshippingSkillId; title: string; missingEvidence: string[] }> = [];
  let completeEvidence = 0;
  let totalEvidence = 0;
  for (const skill of DROPSHIPPING_SUCCESS_SKILLS) {
    const missingEvidence = skill.evidenceKeys.filter((key) => !evidence.has(key));
    const present = skill.evidenceKeys.length - missingEvidence.length;
    completeEvidence += present;
    totalEvidence += skill.evidenceKeys.length;
    if (missingEvidence.length === 0) completedSkills.push(skill.id);
    else if (present > 0) partialSkills.push(skill.id);
    if (skill.criticalBeforeLaunch && missingEvidence.length > 0) blockers.push({ skillId: skill.id, title: skill.title, missingEvidence });
  }
  return {
    storeId: input.storeId?.trim() || 'store_primary',
    score: totalEvidence ? Math.round((completeEvidence / totalEvidence) * 100) : 0,
    readyToLaunch: blockers.length === 0,
    completedSkills,
    partialSkills,
    blockers,
    nextAction: blockers.length
      ? `Close ${blockers[0].title}: prove ${blockers[0].missingEvidence[0].replaceAll('_', ' ')}.`
      : 'All critical launch evidence is present. Run a final storefront and test-order review before an approved launch.',
    profitGuaranteed: false,
  };
}

export type CommerceVoiceOperation =
  | 'START_MISSION'
  | 'REFRESH_RESEARCH'
  | 'ASSESS_READINESS'
  | 'OPEN_SHOPIFY_SETUP'
  | 'OPEN_ALIBABA'
  | 'QUALIFY_QUOTE'
  | 'CREATE_DRAFT'
  | 'LOAD_PUBLICATIONS'
  | 'PUBLISH_PRODUCT'
  | 'READ_ORDERS'
  | 'PREPARE_PURCHASE'
  | 'SHOW_SKILLS';

export function planDropshippingVoiceCommand(commandValue: unknown): {
  operation: CommerceVoiceOperation;
  approvalRequired: boolean;
  mutatesProvider: boolean;
  narration: string;
} {
  const command = typeof commandValue === 'string' ? commandValue.trim().toLowerCase() : '';
  if (!command) throw new Error('A dropshipping voice command is required.');
  if (/\b(configure|connect|set ?up|log ?in).*(shopify)|shopify.*\b(configure|connect|set ?up|log ?in)\b/.test(command))
    return { operation: 'OPEN_SHOPIFY_SETUP', approvalRequired: true, mutatesProvider: false, narration: 'Opening the sealed Shopify connection setup.' };
  if (/\b(publish|go live|make .* live)\b/.test(command))
    return { operation: 'PUBLISH_PRODUCT', approvalRequired: true, mutatesProvider: true, narration: 'Preparing the exact product and sales-channel publication gate.' };
  if (/\b(create|build|make|add).*(draft|product)|draft.*product\b/.test(command))
    return { operation: 'CREATE_DRAFT', approvalRequired: true, mutatesProvider: true, narration: 'Preparing the approved Shopify draft-product action.' };
  if (/\b(channel|publication|sales channel)\b/.test(command))
    return { operation: 'LOAD_PUBLICATIONS', approvalRequired: false, mutatesProvider: false, narration: 'Reading the configured Shopify sales channels.' };
  if (/\b(orders?|sales)\b.*\b(check|read|refresh|show|status)|\b(check|read|refresh|show).*\b(orders?|sales)\b/.test(command))
    return { operation: 'READ_ORDERS', approvalRequired: false, mutatesProvider: false, narration: 'Reading recent Shopify order states without customer PII.' };
  if (/\b(buy|purchase|fulfill|place).*(supplier|alibaba|paid order|order)\b/.test(command))
    return { operation: 'PREPARE_PURCHASE', approvalRequired: true, mutatesProvider: false, narration: 'Preparing the paid-order supplier handoff; no purchase is claimed.' };
  if (/\b(qualify|verify|check|compare).*(supplier|quote|margin)|\b(supplier|quote).*(qualify|verify|check|compare)\b/.test(command))
    return { operation: 'QUALIFY_QUOTE', approvalRequired: true, mutatesProvider: false, narration: 'Qualifying the current supplier quote and contribution margin.' };
  if (/\b(open|find|search|source).*(alibaba|supplier)|\b(alibaba).*(open|search|source)\b/.test(command))
    return { operation: 'OPEN_ALIBABA', approvalRequired: false, mutatesProvider: false, narration: 'Opening Alibaba supplier discovery.' };
  if (/\b(research|trend|product idea|product thesis|what.*sell)\b/.test(command))
    return { operation: 'REFRESH_RESEARCH', approvalRequired: true, mutatesProvider: false, narration: 'Refreshing current multi-source product evidence.' };
  if (/\b(ready|readiness|audit|checklist|what.*missing)\b/.test(command))
    return { operation: 'ASSESS_READINESS', approvalRequired: false, mutatesProvider: false, narration: 'Assessing the store against the governed launch evidence checklist.' };
  if (/\b(skill|capabilit|what can).*(drop|store|shopify|commerce)|\bshow.*skills\b/.test(command))
    return { operation: 'SHOW_SKILLS', approvalRequired: false, mutatesProvider: false, narration: 'Showing the complete dropshipping operating skill set.' };
  return { operation: 'START_MISSION', approvalRequired: false, mutatesProvider: false, narration: 'Starting the governed Shopify dropshipping mission.' };
}
