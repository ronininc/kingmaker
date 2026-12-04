// RONIN SUPPLY — supplier sourcing (store Phase 1).
//
// Every product the store sells comes through here. Robbie's rule: a product
// carries its supplier cost, an estimated shipping time to the US, and the
// supplier's name, all three verified, or it does not go live. On top of that:
//
//   - $0 new spend. Only free supplier accounts are used. A paid plan is Robbie's
//     tap, shown with its cost first; nothing here signs up for one.
//   - Nothing goes live until Robbie has seen three sourced products end-to-end
//     (lookup → cost → shipping estimate → listing draft) and approved the demo.
//   - Ordering from a supplier is a handoff, never an automatic purchase: only a
//     PAID, real (non-test) customer order produces one, and payment happens on
//     the supplier's own site.
//
// Lanes, measured against what each platform actually offers (2026-10):
//   CJ Dropshipping  — free account with an official API: product, variant, and
//                      freight (delivery window to the US) are read live.
//   Made-in-China    — no official free buyer API. The only "APIs" are paid
//                      third-party scrapers, which are new spend and scraping, so
//                      they are not used. Quotes are captured from the portal.
//   Yiwugo           — product/order API is offered only to approved partners.
//                      Applying is Robbie's call; until then, portal capture.
//   Alibaba (agent)  — dropship-agent quotes captured from the portal. The Open
//                      Platform API needs an approved app (alibaba-dropshipping-operator.ts).

import { createHash } from 'node:crypto';
import { COMMERCE_MARGIN_POLICY } from '../commerce-supplier-operations.js';
import {
  DEFAULT_PRICING,
  fetchCjProductDetail,
  fetchCjShippingEstimate,
  resolveCjCredentials,
  retailPriceFor,
  type CjShippingOption,
  type FeedTransport,
  type PacingOptions,
  type PricingRule,
} from '../cj-product-feed.js';
import type { StorefrontBrief, StorefrontNiche, StorefrontProduct } from '../codegen-storefront.js';
import { RONIN_SUPPLY_SHIPPING_APOLOGY } from './shipping-apology.js';

export type SupplierPlatform = 'CJ_DROPSHIPPING' | 'MADE_IN_CHINA' | 'YIWUGO' | 'ALIBABA_AGENT';
export type PortalPlatform = Exclude<SupplierPlatform, 'CJ_DROPSHIPPING'>;
export type FulfillmentMode = 'SUPPLIER_DIRECT' | 'OWN_STOCK';
export type EvidenceBasis = 'SUPPLIER_API' | 'PORTAL_QUOTE';
export type SourcedStatus = 'SOURCED' | 'DRAFT' | 'LIVE';

export interface SupplierPlatformLane {
  platform: SupplierPlatform;
  label: string;
  lane: 'API' | 'PORTAL_ASSISTED';
  /** Every wired lane runs on a free account. */
  accountCost: 'FREE';
  /** Hosts a captured product URL must belong to (subdomains allowed). */
  hosts: string[];
  apiStatus: string;
  howToSource: string;
}

export const SUPPLIER_PLATFORMS: Record<SupplierPlatform, SupplierPlatformLane> = {
  CJ_DROPSHIPPING: {
    platform: 'CJ_DROPSHIPPING',
    label: 'CJ Dropshipping',
    lane: 'API',
    accountCost: 'FREE',
    hosts: ['cjdropshipping.com'],
    apiStatus: 'Official API on a free account (CJ_ACCESS_TOKEN + CJ_EMAIL). Product cost and the delivery window to the US are read live.',
    howToSource: 'Search by keyword, then source a product id: cost comes from the variant, shipping time from CJ freight.',
  },
  MADE_IN_CHINA: {
    platform: 'MADE_IN_CHINA',
    label: 'Made-in-China.com',
    lane: 'PORTAL_ASSISTED',
    accountCost: 'FREE',
    hosts: ['made-in-china.com'],
    apiStatus: 'No official free buyer API. Paid third-party scraper APIs exist and are not used (new spend, and scraped data is not a verified quote).',
    howToSource: 'Get the quote in the signed-in portal (unit price, US shipping cost, and delivery window), then capture it with the product URL.',
  },
  YIWUGO: {
    platform: 'YIWUGO',
    label: 'Yiwugo (Yiwu market)',
    lane: 'PORTAL_ASSISTED',
    accountCost: 'FREE',
    hosts: ['yiwugo.com'],
    apiStatus: 'The product/order API is only offered to approved Yiwugo partners. Applying is Robbie\'s call.',
    howToSource: 'Get the quote from the shop in the portal (unit price, US shipping cost, and delivery window), then capture it with the product URL.',
  },
  ALIBABA_AGENT: {
    platform: 'ALIBABA_AGENT',
    label: 'Alibaba (dropship agent)',
    lane: 'PORTAL_ASSISTED',
    accountCost: 'FREE',
    hosts: ['alibaba.com', '1688.com'],
    apiStatus: 'Open Platform API needs an approved app. The dropship agent\'s quote is captured from the portal.',
    howToSource: 'Capture the agent\'s per-unit price, US shipping cost, and delivery window against the Alibaba/1688 product URL.',
  },
};

/** Paid or unproven platforms from the research pass. Not wired; any paid plan is Robbie's tap. */
export const DEFERRED_PLATFORMS = [
  { name: 'Zendrop', note: 'Automation and private labeling. Its paid plans are Robbie\'s tap (cost shown first); not wired.' },
  { name: 'Spocket', note: 'Monthly fees. Skip until volume justifies it.' },
] as const;

// ── Research findings (the short version Robbie handed over) ───────────────

/** Categories the store never sources. Over-blocking costs nothing; a bad listing costs the store. */
export const BLOCKED_PRODUCT_CATEGORIES: Array<{ id: string; match: RegExp; reason: string }> = [
  {
    id: 'hardware-wallet',
    match: /\b(?:hardware|cold|crypto|bitcoin)[\s-]*(?:storage[\s-]*)?wallets?\b|\bledger\s*nano\b|\btrezor\b/i,
    reason: 'Hardware wallets are never dropshipped: counterfeit-device attacks have drained $9.5M+. Brand-direct channels only.',
  },
  {
    id: 'de-googled-phone',
    match: /\bde-?googled?\b|\bgrapheneos\b|\bcalyxos\b/i,
    reason: 'De-Googled phones sell through brand-controlled channels only.',
  },
  {
    id: 'raspberry-pi-kit',
    match: /\braspberry\s*pi\b/i,
    reason: 'Raspberry Pi kits have no margin spread and carry trademark risk.',
  },
];

/** Strongest margin band from the research. Informational: it ranks, it never bypasses a gate. */
export const PRIORITY_CATEGORIES = [
  {
    id: 'faraday',
    match: /\bfaraday\b|\brf[\s-]*shield|\bsignal[\s-]*block/i,
    note: 'Faraday gear: pouches wholesale $0.55-2.55 and retail up to $30; backpacks $9.55-16 against $60-150 DTC. Differentiate on certified shielding, not price.',
  },
] as const;

export function blockedCategoryFor(text: string): { id: string; reason: string } | null {
  const hit = BLOCKED_PRODUCT_CATEGORIES.find((entry) => entry.match.test(String(text ?? '')));
  return hit ? { id: hit.id, reason: hit.reason } : null;
}

// ── The sourced product ─────────────────────────────────────────────────────

export interface ShippingEstimateToUs {
  destination: 'US';
  /** ISO country the item ships from ("CN", or "US" for a US warehouse). */
  origin: string;
  minDays: number;
  maxDays: number;
  method?: string;
  /** Per-unit shipping cost to the US, in minor units (0 when the quote includes it). */
  costMinor: number;
}

export interface SourcingEvidence {
  basis: EvidenceBasis;
  costObservedAt: string;
  shippingObservedAt: string;
  capturedBy: string;
  quoteRef?: string;
  /** Required before a listing may claim certification (e.g. certified shielding). */
  certificationEvidence?: string;
}

export interface ListingDraft {
  product: StorefrontProduct;
  landedCostMinor: number;
  marginBps: number;
  shippingWindow: string;
  draftedAt: string;
}

export interface SourcedProduct {
  id: string;
  tenantId: string;
  platform: SupplierPlatform;
  supplierName: string;
  /** CJ "pid:vid", or the normalized portal product URL. */
  supplierRef: string;
  productUrl?: string;
  title: string;
  imageUrl?: string;
  category?: string;
  currency: 'USD';
  supplierCostMinor: number;
  shippingToUs: ShippingEstimateToUs;
  evidence: SourcingEvidence;
  fulfillment: FulfillmentMode;
  status: SourcedStatus;
  listing?: ListingDraft;
  liveAt?: string;
  createdAt: string;
  updatedAt: string;
}

export class SourcingInputError extends Error {}

function fail(message: string): never {
  throw new SourcingInputError(message);
}

function text(value: unknown, field: string, max = 160): string {
  const out = typeof value === 'string' ? value.trim() : '';
  if (!out) fail(`${field} is required.`);
  if (out.length > max) fail(`${field} must be at most ${max} characters.`);
  return out;
}

function minor(value: unknown, field: string, { allowZero = false } = {}): number {
  if (!Number.isSafeInteger(value) || Number(value) < (allowZero ? 0 : 1)) {
    fail(`${field} must be a ${allowZero ? 'non-negative' : 'positive'} integer in cents.`);
  }
  return Number(value);
}

function days(value: unknown, field: string): number {
  if (!Number.isInteger(value) || Number(value) < 1 || Number(value) > 120) fail(`${field} must be a whole number of days between 1 and 120.`);
  return Number(value);
}

function isoAt(value: unknown, field: string, now: Date): string {
  if (value === undefined || value === null || value === '') return now.toISOString();
  const ms = Date.parse(String(value));
  if (!Number.isFinite(ms)) fail(`${field} must be an ISO date.`);
  if (ms > now.getTime() + 5 * 60_000) fail(`${field} cannot be in the future.`);
  return new Date(ms).toISOString();
}

function httpsImage(value: unknown): string | undefined {
  const raw = typeof value === 'string' ? value.trim() : '';
  return /^https:\/\//i.test(raw) ? raw : undefined;
}

function shortHash(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 12);
}

/** HTTPS + the platform's own hosts only. Supplier handoffs never point anywhere else. */
export function normalizeSupplierProductUrl(platform: SupplierPlatform, value: unknown): string {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) fail(`A ${SUPPLIER_PLATFORMS[platform].label} product URL is required.`);
  let url: URL;
  try { url = new URL(raw); } catch { fail('The product URL must be a valid HTTPS URL.'); }
  const host = url.hostname.toLowerCase();
  const allowed = SUPPLIER_PLATFORMS[platform].hosts;
  if (url.protocol !== 'https:' || !allowed.some((h) => host === h || host.endsWith(`.${h}`))) {
    fail(`${SUPPLIER_PLATFORMS[platform].label} product URLs must be HTTPS on ${allowed.join(' or ')}.`);
  }
  url.hash = '';
  return url.toString();
}

function isPortalPlatform(value: unknown): value is PortalPlatform {
  return value === 'MADE_IN_CHINA' || value === 'YIWUGO' || value === 'ALIBABA_AGENT';
}

/**
 * Portal-assisted intake (Made-in-China, Yiwugo, Alibaba agent). Fail-closed: a
 * quote missing the supplier name, the cost, or the US delivery window is refused
 * outright and never stored.
 */
export function captureSupplierQuote(input: {
  tenantId: string;
  platform: unknown;
  productUrl: unknown;
  supplierName: unknown;
  title: unknown;
  supplierCostMinor: unknown;
  shippingCostMinor: unknown;
  shippingMinDays: unknown;
  shippingMaxDays: unknown;
  shippingOrigin?: unknown;
  shippingMethod?: unknown;
  quoteObservedAt?: unknown;
  quoteRef?: unknown;
  category?: unknown;
  imageUrl?: unknown;
  certificationEvidence?: unknown;
  capturedBy: string;
  now?: Date;
}): SourcedProduct {
  const now = input.now ?? new Date();
  if (!isPortalPlatform(input.platform)) {
    fail('platform must be MADE_IN_CHINA, YIWUGO, or ALIBABA_AGENT. CJ products are sourced through the CJ API lane.');
  }
  const platform = input.platform;
  const productUrl = normalizeSupplierProductUrl(platform, input.productUrl);
  const minDays = days(input.shippingMinDays, 'shippingMinDays');
  const maxDays = days(input.shippingMaxDays, 'shippingMaxDays');
  if (maxDays < minDays) fail('shippingMaxDays must be at least shippingMinDays.');
  const origin = typeof input.shippingOrigin === 'string' && /^[A-Za-z]{2}$/.test(input.shippingOrigin.trim())
    ? input.shippingOrigin.trim().toUpperCase()
    : 'CN';
  const observedAt = isoAt(input.quoteObservedAt, 'quoteObservedAt', now);
  const method = typeof input.shippingMethod === 'string' && input.shippingMethod.trim() ? input.shippingMethod.trim().slice(0, 80) : undefined;
  const quoteRef = typeof input.quoteRef === 'string' && input.quoteRef.trim() ? input.quoteRef.trim().slice(0, 120) : undefined;
  const category = typeof input.category === 'string' && input.category.trim() ? input.category.trim().slice(0, 60) : undefined;
  const certificationEvidence = typeof input.certificationEvidence === 'string' && input.certificationEvidence.trim()
    ? input.certificationEvidence.trim().slice(0, 400)
    : undefined;
  const stamp = now.toISOString();
  return {
    id: `rs-${platform.toLowerCase().replace(/_/g, '-')}-${shortHash(productUrl)}`,
    tenantId: input.tenantId,
    platform,
    supplierName: text(input.supplierName, 'supplierName', 120),
    supplierRef: productUrl,
    productUrl,
    title: text(input.title, 'title', 120),
    ...(httpsImage(input.imageUrl) ? { imageUrl: httpsImage(input.imageUrl) } : {}),
    ...(category ? { category } : {}),
    currency: 'USD',
    supplierCostMinor: minor(input.supplierCostMinor, 'supplierCostMinor'),
    shippingToUs: {
      destination: 'US',
      origin,
      minDays,
      maxDays,
      ...(method ? { method } : {}),
      costMinor: minor(input.shippingCostMinor, 'shippingCostMinor', { allowZero: true }),
    },
    evidence: {
      basis: 'PORTAL_QUOTE',
      costObservedAt: observedAt,
      shippingObservedAt: observedAt,
      capturedBy: input.capturedBy,
      ...(quoteRef ? { quoteRef } : {}),
      ...(certificationEvidence ? { certificationEvidence } : {}),
    },
    fulfillment: 'SUPPLIER_DIRECT',
    status: 'SOURCED',
    createdAt: stamp,
    updatedAt: stamp,
  };
}

export type CjSourcingResult =
  | { ok: true; product: SourcedProduct; shippingOptions: CjShippingOption[] }
  | { ok: false; state: string; reason: string };

/**
 * CJ API lane: product + variant cost, then CJ freight for the US delivery window.
 * Any missing piece means the product is not pulled in, with the reason stated.
 */
export async function sourceFromCj(input: {
  tenantId: string;
  pid: string;
  vid?: string;
  /** "US" sources from CJ's US warehouse when the variant is stocked there. */
  startCountryCode?: string;
  category?: string;
  capturedBy: string;
  transport: FeedTransport;
  env?: NodeJS.ProcessEnv;
  pacing?: PacingOptions;
  now?: Date;
}): Promise<CjSourcingResult> {
  const now = input.now ?? new Date();
  const detail = await fetchCjProductDetail({ pid: input.pid, transport: input.transport, env: input.env, pacing: input.pacing });
  if (!detail.ok) return detail;
  const wantedVid = String(input.vid ?? '').trim();
  const variant = wantedVid
    ? detail.product.variants.find((v) => v.vid === wantedVid)
    : detail.product.variants.find((v) => v.costMinor !== undefined) ?? detail.product.variants[0];
  if (!variant) {
    return { ok: false, state: 'INCOMPLETE', reason: wantedVid ? `CJ product ${input.pid} has no variant ${wantedVid}.` : `CJ product ${input.pid} lists no variants, so no freight quote is possible.` };
  }
  const costMinor = variant.costMinor ?? detail.product.costMinor;
  if (costMinor === undefined) return { ok: false, state: 'INCOMPLETE', reason: `CJ stated no supplier cost for ${detail.product.name}; not pulled in.` };
  const freight = await fetchCjShippingEstimate({
    vid: variant.vid,
    startCountryCode: input.startCountryCode,
    endCountryCode: 'US',
    transport: input.transport,
    env: input.env,
    pacing: input.pacing,
  });
  if (!freight.ok) return { ok: false, state: freight.state, reason: `No verified shipping time to the US: ${freight.reason}. Not pulled in.` };
  const blocked = blockedCategoryFor(`${detail.product.name} ${input.category ?? ''}`);
  if (blocked) return { ok: false, state: 'BLOCKED_CATEGORY', reason: blocked.reason };
  const stamp = now.toISOString();
  const title = variant.name && !detail.product.name.toLowerCase().includes(variant.name.toLowerCase())
    ? `${detail.product.name} (${variant.name})`.slice(0, 120)
    : detail.product.name;
  const category = typeof input.category === 'string' && input.category.trim() ? input.category.trim().slice(0, 60) : undefined;
  return {
    ok: true,
    shippingOptions: freight.options,
    product: {
      id: `rs-cj-${`${detail.product.pid}-${variant.vid}`.replace(/[^A-Za-z0-9-]+/g, '').slice(0, 80)}`,
      tenantId: input.tenantId,
      platform: 'CJ_DROPSHIPPING',
      supplierName: SUPPLIER_PLATFORMS.CJ_DROPSHIPPING.label,
      supplierRef: `${detail.product.pid}:${variant.vid}`,
      title,
      ...(detail.product.imageUrl ? { imageUrl: detail.product.imageUrl } : {}),
      ...(category ? { category } : {}),
      currency: 'USD',
      supplierCostMinor: costMinor,
      shippingToUs: {
        destination: 'US',
        origin: freight.origin,
        minDays: freight.selected.minDays,
        maxDays: freight.selected.maxDays,
        method: freight.selected.method,
        costMinor: freight.selected.costMinor,
      },
      evidence: { basis: 'SUPPLIER_API', costObservedAt: stamp, shippingObservedAt: stamp, capturedBy: input.capturedBy },
      fulfillment: 'SUPPLIER_DIRECT',
      status: 'SOURCED',
      createdAt: stamp,
      updatedAt: stamp,
    },
  };
}

// ── Listing draft ───────────────────────────────────────────────────────────

export function landedCostMinor(product: Pick<SourcedProduct, 'supplierCostMinor' | 'shippingToUs'>): number {
  return product.supplierCostMinor + product.shippingToUs.costMinor;
}

export function shippingWindowText(estimate: Pick<ShippingEstimateToUs, 'minDays' | 'maxDays'>): string {
  return estimate.minDays === estimate.maxDays
    ? `Est. delivery ${estimate.minDays} days to the US.`
    : `Est. delivery ${estimate.minDays}-${estimate.maxDays} days to the US.`;
}

/**
 * Draft the storefront listing. The price is Robbie's when he sets one, otherwise
 * the founder margin rule on the LANDED cost (supplier cost + US shipping), so the
 * shipping a supplier charges can never silently eat the margin.
 */
export function draftListing(product: SourcedProduct, options: { priceMinor?: unknown; pricing?: PricingRule; now?: Date } = {}): SourcedProduct {
  const landed = landedCostMinor(product);
  let priceMinor: number;
  if (options.priceMinor !== undefined && options.priceMinor !== null) {
    priceMinor = minor(options.priceMinor, 'priceMinor');
    if (priceMinor <= landed) fail(`priceMinor (${priceMinor}) must be above the landed cost (${landed}).`);
  } else {
    priceMinor = retailPriceFor(landed, options.pricing ?? DEFAULT_PRICING);
  }
  const marginBps = Math.floor(((priceMinor - landed) * 10_000) / priceMinor);
  const stamp = (options.now ?? new Date()).toISOString();
  const shippingWindow = shippingWindowText(product.shippingToUs);
  return {
    ...product,
    status: product.status === 'LIVE' ? 'LIVE' : 'DRAFT',
    updatedAt: stamp,
    listing: {
      landedCostMinor: landed,
      marginBps,
      shippingWindow,
      draftedAt: stamp,
      product: {
        id: product.id,
        name: product.title,
        priceMinor,
        sourceCostMinor: landed,
        currency: 'USD',
        priceVerified: true,
        ...(product.imageUrl ? { imageUrl: product.imageUrl } : {}),
        blurb: shippingWindow,
        fulfillment: product.fulfillment,
        shippingEstimate: { minDays: product.shippingToUs.minDays, maxDays: product.shippingToUs.maxDays, destination: 'US' },
      },
    },
  };
}

// ── The go-live gate ────────────────────────────────────────────────────────

export type GoLiveBlockCode =
  | 'SUPPLIER_NAME_MISSING'
  | 'SUPPLIER_COST_MISSING'
  | 'SHIPPING_TIME_TO_US_MISSING'
  | 'EVIDENCE_MISSING'
  | 'QUOTE_STALE'
  | 'BLOCKED_CATEGORY'
  | 'UNBACKED_CLAIM'
  | 'NO_LISTING_DRAFT'
  | 'MARGIN_BELOW_FLOOR'
  | 'DEMO_NOT_APPROVED';

export interface DemoApproval {
  demoId: string;
  tenantId: string;
  approvedBy: string;
  approvedAt: string;
  productIds: string[];
}

export const MAX_QUOTE_AGE_DAYS = 30;

/**
 * Can this product go live? Re-checks everything intake checked (stored records
 * age and can be edited), then the store-level rules. Every block is named.
 */
export function evaluateGoLive(product: SourcedProduct, context: { demoApproval: DemoApproval | null; now?: Date; maxQuoteAgeDays?: number }): {
  allowed: boolean;
  blocks: Array<{ code: GoLiveBlockCode; detail: string }>;
} {
  const now = context.now ?? new Date();
  const blocks: Array<{ code: GoLiveBlockCode; detail: string }> = [];
  if (!product.supplierName?.trim()) blocks.push({ code: 'SUPPLIER_NAME_MISSING', detail: 'No supplier name.' });
  if (!Number.isSafeInteger(product.supplierCostMinor) || product.supplierCostMinor < 1) {
    blocks.push({ code: 'SUPPLIER_COST_MISSING', detail: 'No verified supplier cost.' });
  }
  const ship = product.shippingToUs;
  if (!ship || ship.destination !== 'US' || !Number.isInteger(ship.minDays) || !Number.isInteger(ship.maxDays)
    || ship.minDays < 1 || ship.maxDays < ship.minDays || !Number.isSafeInteger(ship.costMinor) || ship.costMinor < 0) {
    blocks.push({ code: 'SHIPPING_TIME_TO_US_MISSING', detail: 'No verified shipping time to the US.' });
  }
  const evidence = product.evidence;
  const costAt = Date.parse(evidence?.costObservedAt ?? '');
  const shipAt = Date.parse(evidence?.shippingObservedAt ?? '');
  if (!evidence || !evidence.basis || !Number.isFinite(costAt) || !Number.isFinite(shipAt)) {
    blocks.push({ code: 'EVIDENCE_MISSING', detail: 'Cost and shipping time have no recorded source.' });
  } else {
    const maxAgeMs = (context.maxQuoteAgeDays ?? MAX_QUOTE_AGE_DAYS) * 24 * 60 * 60 * 1000;
    const oldest = Math.min(costAt, shipAt);
    if (now.getTime() - oldest > maxAgeMs) {
      blocks.push({ code: 'QUOTE_STALE', detail: `The supplier quote is older than ${context.maxQuoteAgeDays ?? MAX_QUOTE_AGE_DAYS} days. Re-verify cost and shipping time.` });
    }
  }
  const blocked = blockedCategoryFor(`${product.title} ${product.category ?? ''}`);
  if (blocked) blocks.push({ code: 'BLOCKED_CATEGORY', detail: blocked.reason });
  if (/\bcertif/i.test(product.title) && !evidence?.certificationEvidence) {
    blocks.push({ code: 'UNBACKED_CLAIM', detail: 'The title claims certification, but no certification evidence is attached.' });
  }
  if (!product.listing) {
    blocks.push({ code: 'NO_LISTING_DRAFT', detail: 'Draft the listing first so the price and margin can be checked.' });
  } else {
    // The draft must still match the record: a re-captured quote invalidates it.
    const landed = landedCostMinor(product);
    const price = product.listing.product.priceMinor;
    const marginBps = price > 0 ? Math.floor(((price - landed) * 10_000) / price) : -Infinity;
    if (product.listing.landedCostMinor !== landed) {
      blocks.push({ code: 'NO_LISTING_DRAFT', detail: 'The listing draft is out of date with the current supplier quote. Re-draft it.' });
    } else if (marginBps < COMMERCE_MARGIN_POLICY.minimumMarginBps) {
      blocks.push({ code: 'MARGIN_BELOW_FLOOR', detail: `Margin on landed cost is ${(marginBps / 100).toFixed(2)}%, below the ${COMMERCE_MARGIN_POLICY.minimumMarginBps / 100}% floor.` });
    }
  }
  if (!context.demoApproval) {
    blocks.push({ code: 'DEMO_NOT_APPROVED', detail: 'Robbie has not yet approved the three-product sourcing demo. Nothing goes live before that.' });
  }
  return { allowed: blocks.length === 0, blocks };
}

export function markLive(product: SourcedProduct, context: { demoApproval: DemoApproval | null; now?: Date }): SourcedProduct {
  const gate = evaluateGoLive(product, context);
  if (!gate.allowed) fail(`Not live: ${gate.blocks.map((b) => b.code).join(', ')}.`);
  const stamp = (context.now ?? new Date()).toISOString();
  return { ...product, status: 'LIVE', liveAt: stamp, updatedAt: stamp };
}

/**
 * Switch fulfillment. Moving to OWN_STOCK is the apology's kill condition for this
 * product: the listing and every placement stop showing it from that moment.
 */
export function switchFulfillment(product: SourcedProduct, mode: unknown, now: Date = new Date()): SourcedProduct {
  if (mode !== 'SUPPLIER_DIRECT' && mode !== 'OWN_STOCK') fail('fulfillment must be SUPPLIER_DIRECT or OWN_STOCK.');
  const stamp = now.toISOString();
  return {
    ...product,
    fulfillment: mode,
    updatedAt: stamp,
    ...(product.listing ? { listing: { ...product.listing, product: { ...product.listing.product, fulfillment: mode } } } : {}),
  };
}

// ── The three-product demo ──────────────────────────────────────────────────

export interface SourcingDemoStep {
  productId: string;
  lookup: { platform: SupplierPlatform; supplierName: string; supplierRef: string; basis: EvidenceBasis; observedAt: string };
  cost: { supplierCostMinor: number; shippingCostMinor: number; landedCostMinor: number };
  shipping: { origin: string; minDays: number; maxDays: number; method?: string };
  listingDraft: { name: string; priceMinor: number; marginBps: number; shippingWindow: string } | null;
  /** Every gate block except the demo approval itself. */
  blocks: Array<{ code: GoLiveBlockCode; detail: string }>;
  complete: boolean;
}

export interface SourcingDemo {
  demoId: string;
  tenantId: string;
  createdAt: string;
  steps: SourcingDemoStep[];
  readyForRobbie: boolean;
  reasons: string[];
}

export const DEMO_PRODUCT_COUNT = 3;

/** Lay out the end-to-end walk-through Robbie sees before anything goes live. */
export function buildSourcingDemo(input: { tenantId: string; products: SourcedProduct[]; now?: Date }): SourcingDemo {
  const now = input.now ?? new Date();
  const steps: SourcingDemoStep[] = input.products.map((product) => {
    const blocks = evaluateGoLive(product, { demoApproval: null, now }).blocks.filter((b) => b.code !== 'DEMO_NOT_APPROVED');
    return {
      productId: product.id,
      lookup: { platform: product.platform, supplierName: product.supplierName, supplierRef: product.supplierRef, basis: product.evidence.basis, observedAt: product.evidence.costObservedAt },
      cost: { supplierCostMinor: product.supplierCostMinor, shippingCostMinor: product.shippingToUs.costMinor, landedCostMinor: landedCostMinor(product) },
      shipping: { origin: product.shippingToUs.origin, minDays: product.shippingToUs.minDays, maxDays: product.shippingToUs.maxDays, ...(product.shippingToUs.method ? { method: product.shippingToUs.method } : {}) },
      listingDraft: product.listing
        ? { name: product.listing.product.name, priceMinor: product.listing.product.priceMinor, marginBps: product.listing.marginBps, shippingWindow: product.listing.shippingWindow }
        : null,
      blocks,
      complete: blocks.length === 0,
    };
  });
  const reasons: string[] = [];
  const unique = new Set(steps.map((s) => s.productId));
  if (unique.size !== steps.length) reasons.push('The demo lists the same product more than once.');
  const complete = steps.filter((s) => s.complete).length;
  if (complete < DEMO_PRODUCT_COUNT) {
    reasons.push(`${complete} of ${DEMO_PRODUCT_COUNT} products are complete end-to-end (lookup, cost, shipping estimate, listing draft).`);
  }
  for (const step of steps.filter((s) => !s.complete)) {
    reasons.push(`${step.productId}: ${step.blocks.map((b) => b.code).join(', ')}`);
  }
  const stamp = now.toISOString();
  return {
    demoId: `rsdemo_${shortHash(`${input.tenantId}:${stamp}:${[...unique].join(',')}`)}`,
    tenantId: input.tenantId,
    createdAt: stamp,
    steps,
    readyForRobbie: reasons.length === 0 && steps.length >= DEMO_PRODUCT_COUNT,
    reasons,
  };
}

/** Robbie's tap. Refused unless the demo really showed three complete products. */
export function approveSourcingDemo(demo: SourcingDemo, approvedBy: string, now: Date = new Date()): DemoApproval {
  if (!demo.readyForRobbie) fail(`The demo is not ready: ${demo.reasons.join(' ')}`);
  if (!approvedBy.trim()) fail('approvedBy is required.');
  return { demoId: demo.demoId, tenantId: demo.tenantId, approvedBy, approvedAt: now.toISOString(), productIds: demo.steps.map((s) => s.productId) };
}

// ── Supplier order placement (a handoff, never an automatic purchase) ───────

export function buildSupplierOrderHandoff(input: {
  product: SourcedProduct;
  order: { id: string; status: string; quantity: number; isTestPayment: boolean };
}) {
  const { product, order } = input;
  if (order.status !== 'PAID') fail(`Only a PAID customer order produces a supplier order; this one is ${order.status}.`);
  if (order.isTestPayment) fail('This order was a TEST payment. No money moved and nothing is ordered from a supplier.');
  if (product.status !== 'LIVE') fail('The product is not live.');
  if (product.fulfillment === 'OWN_STOCK') {
    return {
      handoffType: 'SHIP_FROM_OWN_STOCK' as const,
      orderId: order.id,
      productId: product.id,
      quantity: order.quantity,
      supplierOrderRequired: false as const,
      externalPurchaseExecuted: false as const,
      nextAction: 'Ship from your own stock, then mark the order fulfilled.',
    };
  }
  const lane = SUPPLIER_PLATFORMS[product.platform];
  return {
    handoffType: 'SUPPLIER_DIRECT_ORDER' as const,
    orderId: order.id,
    productId: product.id,
    platform: product.platform,
    supplierName: product.supplierName,
    supplierRef: product.supplierRef,
    ...(product.productUrl ? { productUrl: product.productUrl } : {}),
    quantity: order.quantity,
    shippingMethod: product.shippingToUs.method ?? null,
    expectedLandedCostMinor: landedCostMinor(product) * order.quantity,
    purchaseTrigger: COMMERCE_MARGIN_POLICY.purchaseTrigger,
    providerHostedPaymentRequired: true as const,
    externalPurchaseExecuted: false as const,
    cardDataAcceptedBySolomon: false as const,
    idempotencyReference: `${product.tenantId}:${order.id}:${product.id}`,
    nextAction: product.platform === 'CJ_DROPSHIPPING'
      ? `Place the order in your CJ account for variant ${product.supplierRef.split(':')[1]}${product.shippingToUs.method ? ` with ${product.shippingToUs.method}` : ''} to the customer's address, pay in CJ, then record the CJ order number and mark the order fulfilled.`
      : `Open ${lane.label}, confirm the quoted price and delivery window still hold, order to the customer's address, and pay on ${lane.label}. Then record the supplier order number and mark the order fulfilled.`,
  };
}

// ── Readiness + storefront ──────────────────────────────────────────────────

export function getSourcingReadiness(env: NodeJS.ProcessEnv = process.env) {
  const cj = resolveCjCredentials(env);
  return {
    newSpend: 0 as const,
    paidPlansRequireRobbieApproval: true as const,
    lanes: Object.values(SUPPLIER_PLATFORMS).map((lane) => ({
      ...lane,
      state: lane.lane === 'API'
        ? (cj.ok ? 'API_READY' : 'FREE_ACCOUNT_KEY_REQUIRED')
        : 'PORTAL_CAPTURE_READY',
      ...(lane.lane === 'API' && !cj.ok ? { nextStep: cj.reason } : {}),
    })),
    deferredPlatforms: DEFERRED_PLATFORMS,
    blockedCategories: BLOCKED_PRODUCT_CATEGORIES.map(({ id, reason }) => ({ id, reason })),
    priorityCategories: PRIORITY_CATEGORIES.map(({ id, note }) => ({ id, note })),
    goLiveRequires: ['supplier name', 'verified supplier cost', 'verified shipping time to the US', `a quote under ${MAX_QUOTE_AGE_DAYS} days old`, 'a listing draft above the margin floor', 'Robbie\'s approval of the three-product demo'],
  };
}

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'gear';
}

/**
 * Storefront overrides for Ronin Supply: LIVE listings only, grouped by category,
 * with the shipping policy page carrying Robbie's apology. The "live supplier
 * pricing" badge is claimed only when every price came from a supplier API.
 */
export function roninSupplyStorefrontOverrides(products: SourcedProduct[]): Partial<StorefrontBrief> {
  const live = products.filter((p) => p.status === 'LIVE' && p.listing);
  const groups = new Map<string, StorefrontNiche>();
  for (const product of live) {
    const label = product.category ?? 'Gear';
    const key = slug(label);
    const niche = groups.get(key) ?? { slug: key, title: label, navLabel: label, intro: label, products: [] };
    niche.products.push({ ...product.listing!.product, fulfillment: product.fulfillment });
    groups.set(key, niche);
  }
  return {
    siteName: 'Ronin Supply',
    currency: 'USD',
    niches: [...groups.values()],
    claims: live.length > 0 && live.every((p) => p.evidence.basis === 'SUPPLIER_API') ? { pricesFromSupplierFeed: true } : {},
    shippingPolicy: { supplierDirectNotice: RONIN_SUPPLY_SHIPPING_APOLOGY },
  };
}
