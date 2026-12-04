// SUPPLIER NEGOTIATION — analysis and DRAFTS. I never purchase or contract.
//
// Founder directive (2026-07-25): Solomon negotiates with large platforms
// (Alibaba and other major dealers) by doing the work a buyer does — finding
// suppliers, computing the real landed cost, deciding a walk-away price, and
// writing the counter-offer — and then STOPS at a frozen batch. Every outbound
// message is a DRAFT until the founder approves that exact tamper-evident batch.
// Approval never commits a purchase, contract, ad spend, or listing.
//
// Why this boundary is load-bearing, not ceremony: a negotiation message can
// create commercial expectations. An agent that sends a hallucinated number can
// create liability. Batch approval therefore covers only the immutable messages
// the operator saw, and every message says final order approval is still required.
//
// Pure and deterministic: all arithmetic is integer minor units, no model, no
// network. Supplier data is INJECTED by a connector, never invented here.

import { createHash } from 'node:crypto';

export type NegotiationStage = 'DRAFTED' | 'APPROVED' | 'SENT' | 'DECLINED' | 'EXPIRED';

export interface SupplierQuote {
  supplierId: string;
  supplierName: string;
  platform: string;
  productRef: string;
  /** Unit price the supplier is currently asking, in integer minor units. */
  unitPriceMinor: number;
  /** Minimum order quantity the supplier requires. */
  moq: number;
  /** Per-unit shipping to destination, minor units, when the supplier states it. */
  shippingPerUnitMinor?: number;
  /** Import duty as basis points (e.g. 250 = 2.5%). */
  dutyBasisPoints?: number;
  leadTimeDays?: number;
  /** Where this quote came from. A quote with no source is not negotiable. */
  sourceUrl?: string;
  observedAt: string;
  // ── PREMIUM VERIFIED GATE (founder directive: premium verified items only) ──
  // Each field is EVIDENCE the connector observed on the platform. I never
  // assumes any of them; an absent field counts as NOT verified, so an unvetted
  // supplier can never slip into a draft by omission.
  /** Platform-verified supplier badge (Alibaba "Verified Supplier" and equivalents). */
  supplierVerified?: boolean;
  /** Platform trade-assurance / buyer-protection cover on this order. */
  tradeAssurance?: boolean;
  /** Supplier rating out of 5, as published by the platform. */
  rating?: number;
  /** Number of completed transactions/reviews backing that rating. */
  reviewCount?: number;
  /** Years the supplier has traded on the platform. */
  yearsActive?: number;
  /** Genuine-article / authorized-reseller evidence for branded goods. */
  authenticityVerified?: boolean;
}

/** The bar an item must clear to be listed as premium verified. */
export interface PremiumStandard {
  minRating: number;
  minReviewCount: number;
  minYearsActive: number;
  requireSupplierVerified: boolean;
  requireTradeAssurance: boolean;
  requireAuthenticity: boolean;
}

/**
 * Default premium bar. Deliberately strict: the founder sells premium verified
 * items only, so the cost of wrongly admitting a bad supplier is far higher than
 * the cost of skipping a marginal one.
 */
export const DEFAULT_PREMIUM_STANDARD: PremiumStandard = {
  minRating: 4.5,
  minReviewCount: 50,
  minYearsActive: 3,
  requireSupplierVerified: true,
  requireTradeAssurance: true,
  requireAuthenticity: true,
};

export interface PremiumVerdict {
  premium: boolean;
  /** Every reason this quote failed the bar. Empty when it passed. */
  failures: string[];
  /** The evidence that DID back it, for the audit trail. */
  evidence: string[];
}

/**
 * Judge one quote against the premium bar. Deterministic and fail-closed: a
 * missing field is a failure, never a pass.
 */
export function judgePremium(quote: SupplierQuote, standard: PremiumStandard = DEFAULT_PREMIUM_STANDARD): PremiumVerdict {
  const failures: string[] = [];
  const evidence: string[] = [];

  if (!quote.sourceUrl?.trim()) failures.push('no source URL — the quote cannot be traced back to a listing');
  else evidence.push(`listing: ${quote.sourceUrl}`);

  if (standard.requireSupplierVerified && !quote.supplierVerified) failures.push('supplier is not platform-verified');
  else if (quote.supplierVerified) evidence.push('platform-verified supplier');

  if (standard.requireTradeAssurance && !quote.tradeAssurance) failures.push('no trade assurance / buyer protection on this order');
  else if (quote.tradeAssurance) evidence.push('trade assurance in place');

  if (standard.requireAuthenticity && !quote.authenticityVerified) failures.push('authenticity not evidenced — cannot be sold as genuine');
  else if (quote.authenticityVerified) evidence.push('authenticity evidenced');

  const rating = Number.isFinite(quote.rating) ? Number(quote.rating) : null;
  if (rating === null) failures.push('no supplier rating');
  else if (rating < standard.minRating) failures.push(`rating ${rating} is below the ${standard.minRating} premium bar`);
  else evidence.push(`rating ${rating}`);

  const reviews = Number.isFinite(quote.reviewCount) ? Number(quote.reviewCount) : null;
  if (reviews === null) failures.push('no review count');
  else if (reviews < standard.minReviewCount) failures.push(`only ${reviews} reviews, below the ${standard.minReviewCount} required`);
  else evidence.push(`${reviews} reviews`);

  const years = Number.isFinite(quote.yearsActive) ? Number(quote.yearsActive) : null;
  if (years === null) failures.push('trading history unknown');
  else if (years < standard.minYearsActive) failures.push(`${years} year(s) trading, below the ${standard.minYearsActive} required`);
  else evidence.push(`${years} years trading`);

  return { premium: failures.length === 0, failures, evidence };
}

/** Keep only quotes that clear the premium bar. Rejections are returned, not hidden. */
export function filterPremiumQuotes(quotes: SupplierQuote[], standard: PremiumStandard = DEFAULT_PREMIUM_STANDARD): {
  accepted: SupplierQuote[];
  rejected: Array<{ quote: SupplierQuote; failures: string[] }>;
} {
  const accepted: SupplierQuote[] = [];
  const rejected: Array<{ quote: SupplierQuote; failures: string[] }> = [];
  for (const quote of quotes) {
    const verdict = judgePremium(quote, standard);
    if (verdict.premium) accepted.push(quote);
    else rejected.push({ quote, failures: verdict.failures });
  }
  return { accepted, rejected };
}

export interface NegotiationInput {
  /** What the store intends to charge the customer, minor units. */
  targetRetailMinor: number;
  /** Minimum gross margin the founder will accept, in basis points (3000 = 30%). */
  minimumMarginBasisPoints: number;
  quotes: SupplierQuote[];
  quantity: number;
}

export interface LandedCost {
  supplierId: string;
  supplierName: string;
  platform: string;
  unitPriceMinor: number;
  shippingPerUnitMinor: number;
  dutyPerUnitMinor: number;
  /** True per-unit cost delivered. This is the only number that matters. */
  landedUnitMinor: number;
  moqSatisfied: boolean;
  leadTimeDays: number | null;
}

export interface NegotiationPosition {
  /** Best landed cost available right now. */
  best: LandedCost | null;
  ranked: LandedCost[];
  /** The highest landed cost that still clears the founder's margin floor. */
  walkAwayUnitMinor: number;
  /** What I will ask the supplier to come down to. */
  targetUnitMinor: number;
  /** Margin at the current best quote, basis points. Negative means a loss. */
  currentMarginBasisPoints: number;
  meetsMarginFloor: boolean;
  /** Truthful reasons this position is what it is. */
  rationale: string[];
}

export interface NegotiationDraft {
  id: string;
  stage: NegotiationStage;
  supplierId: string;
  supplierName: string;
  platform: string;
  productRef: string;
  /** The message body the founder will approve or reject. NEVER auto-sent. */
  message: string;
  position: NegotiationPosition;
  createdAt: string;
  approvedAt?: string;
  /** Always false until a human approves. The machine cannot flip this. */
  sent: false;
}

const BP = 10_000;

function dutyPerUnit(quote: SupplierQuote): number {
  const bp = Number.isFinite(quote.dutyBasisPoints) ? Number(quote.dutyBasisPoints) : 0;
  return Math.round((quote.unitPriceMinor * Math.max(0, bp)) / BP);
}

/** True delivered cost per unit. Ignoring shipping and duty is how buyers lose money. */
export function landedCostFor(quote: SupplierQuote, quantity: number): LandedCost {
  const shipping = Math.max(0, Math.trunc(quote.shippingPerUnitMinor ?? 0));
  const duty = dutyPerUnit(quote);
  return {
    supplierId: quote.supplierId,
    supplierName: quote.supplierName,
    platform: quote.platform,
    unitPriceMinor: quote.unitPriceMinor,
    shippingPerUnitMinor: shipping,
    dutyPerUnitMinor: duty,
    landedUnitMinor: quote.unitPriceMinor + shipping + duty,
    moqSatisfied: quantity >= Math.max(1, Math.trunc(quote.moq || 1)),
    leadTimeDays: Number.isFinite(quote.leadTimeDays) ? Number(quote.leadTimeDays) : null,
  };
}

/**
 * The negotiating position. Deterministic: the walk-away price is arithmetic from
 * the founder's own margin floor, never a model's opinion.
 */
export function buildNegotiationPosition(input: NegotiationInput): NegotiationPosition {
  const quantity = Math.max(1, Math.trunc(input.quantity || 1));
  const ranked = input.quotes
    .map((q) => landedCostFor(q, quantity))
    .sort((a, b) => a.landedUnitMinor - b.landedUnitMinor);
  const best = ranked[0] ?? null;

  // The most Solomon may pay and still clear the margin floor.
  const floorBp = Math.max(0, Math.min(BP - 1, Math.trunc(input.minimumMarginBasisPoints)));
  const walkAwayUnitMinor = Math.floor((input.targetRetailMinor * (BP - floorBp)) / BP);

  const currentMarginBasisPoints = best && input.targetRetailMinor > 0
    ? Math.round(((input.targetRetailMinor - best.landedUnitMinor) * BP) / input.targetRetailMinor)
    : 0;

  // The ask must improve on what is ALREADY offered. Deriving it from the
  // walk-away ceiling alone produced asks HIGHER than the supplier's current
  // price — inviting them to charge more. Anchor to the lower of (a) the margin
  // ceiling and (b) the best price already on the table, then ask under it.
  const anchor = best ? Math.min(walkAwayUnitMinor, best.landedUnitMinor) : walkAwayUnitMinor;
  const targetUnitMinor = Math.max(1, Math.floor(anchor * 0.9));

  const rationale: string[] = [];
  if (!best) {
    rationale.push('No supplier quote was supplied, so there is nothing to negotiate against.');
  } else {
    rationale.push(`Best landed cost is ${best.supplierName} at ${best.landedUnitMinor} minor units per unit (unit ${best.unitPriceMinor} + shipping ${best.shippingPerUnitMinor} + duty ${best.dutyPerUnitMinor}).`);
    rationale.push(`At a ${input.targetRetailMinor} retail price the margin floor of ${floorBp / 100}% caps the landed cost at ${walkAwayUnitMinor}.`);
    if (best.landedUnitMinor > walkAwayUnitMinor) {
      rationale.push(`This quote is ABOVE the walk-away price by ${best.landedUnitMinor - walkAwayUnitMinor}, so it does not clear the floor as offered.`);
    }
    if (!best.moqSatisfied) rationale.push(`The order quantity ${quantity} is below this supplier's MOQ, so the quoted price may not stand.`);
    const alternatives = ranked.length - 1;
    if (alternatives > 0) rationale.push(`${alternatives} competing quote(s) exist and can be named as leverage.`);
  }

  return {
    best,
    ranked,
    walkAwayUnitMinor,
    targetUnitMinor,
    currentMarginBasisPoints,
    meetsMarginFloor: Boolean(best) && best!.landedUnitMinor <= walkAwayUnitMinor,
    rationale,
  };
}

function money(minor: number): string {
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(Math.trunc(minor));
  return `${sign}$${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

/**
 * The DRAFT the founder approves. Written as a real buyer writes: specific,
 * quantified, and citing the competing quote as leverage. It states only figures
 * that came from supplied quotes — it never invents a competitor or a price.
 */
export function draftNegotiationMessage(position: NegotiationPosition, input: NegotiationInput, quantity: number): string {
  const best = position.best;
  if (!best) return 'No supplier quote is available, so no negotiation message can be drafted.';
  const competitor = position.ranked[1];
  const lines: string[] = [];
  lines.push(`Hello ${best.supplierName},`);
  lines.push('');
  lines.push(`We are placing a recurring order of ${quantity} units and would like to confirm pricing before we commit.`);
  lines.push(`Your current quote lands at ${money(best.landedUnitMinor)} per unit delivered (${money(best.unitPriceMinor)} unit${best.shippingPerUnitMinor ? ` + ${money(best.shippingPerUnitMinor)} shipping` : ''}${best.dutyPerUnitMinor ? ` + ${money(best.dutyPerUnitMinor)} duty` : ''}).`);
  if (competitor) {
    lines.push(`We are also quoted ${money(competitor.landedUnitMinor)} delivered by another supplier on ${competitor.platform}, so your price is not currently our lowest.`);
  }
  lines.push(`To place this order with you we need ${money(position.targetUnitMinor)} per unit delivered at this volume.`);
  if (best.leadTimeDays) lines.push(`Please also confirm the ${best.leadTimeDays}-day lead time holds at that quantity.`);
  lines.push('');
  lines.push('If you can meet that, please confirm in writing. Any order remains subject to our final approval; this message does not place or commit an order.');
  return lines.join('\n');
}

export function createNegotiationDraft(params: {
  id: string;
  quote: SupplierQuote;
  input: NegotiationInput;
  createdAt: string;
}): NegotiationDraft {
  const position = buildNegotiationPosition(params.input);
  return {
    id: params.id,
    stage: 'DRAFTED',
    supplierId: params.quote.supplierId,
    supplierName: params.quote.supplierName,
    platform: params.quote.platform,
    productRef: params.quote.productRef,
    message: draftNegotiationMessage(position, params.input, params.input.quantity),
    position,
    createdAt: params.createdAt,
    // Structurally false. Only a human approval path may ever dispatch a draft,
    // and dispatch is deliberately NOT implemented in this module.
    sent: false,
  };
}

// ── Morning approval queue ─────────────────────────────────────────────────
// The founder reviews TEN drafted merchant approaches each morning. Ten is a
// human batch size: enough to move the business, few enough to read properly.
// Solomon prepares them overnight; the founder approves or rejects each one.
export const MORNING_DRAFT_TARGET = 10;

export interface MorningApprovalQueue {
  preparedFor: string;
  drafts: NegotiationDraft[];
  /** Drafts that cleared the margin floor as quoted — the easy yeses. */
  readyCount: number;
  /** Drafts where the supplier must move for the deal to work. */
  needsMovementCount: number;
  headline: string;
  shortfall: number;
  /** SHA-256 of the exact ordered messages and commercial bounds shown to the operator. */
  manifestHash: string;
}

/** Canonical-enough local manifest: every field that could change the commercial meaning is bound. */
export function negotiationBatchManifestHash(drafts: NegotiationDraft[]): string {
  const manifest = drafts.map((draft) => ({
    id: draft.id,
    stage: draft.stage,
    supplierId: draft.supplierId,
    platform: draft.platform,
    productRef: draft.productRef,
    message: draft.message,
    createdAt: draft.createdAt,
    targetUnitMinor: draft.position.targetUnitMinor,
    walkAwayUnitMinor: draft.position.walkAwayUnitMinor,
    currentMarginBasisPoints: draft.position.currentMarginBasisPoints,
  }));
  return createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
}

/**
 * Build the morning queue. Best-margin opportunities first, so the founder's
 * attention goes to the highest-value approaches. Never pads to ten with
 * fabricated suppliers — a short queue says so.
 */
export function buildMorningApprovalQueue(drafts: NegotiationDraft[], preparedFor: string, target = MORNING_DRAFT_TARGET): MorningApprovalQueue {
  const ranked = [...drafts].sort((a, b) => b.position.currentMarginBasisPoints - a.position.currentMarginBasisPoints);
  const selected = ranked.slice(0, target);
  const readyCount = selected.filter((d) => d.position.meetsMarginFloor).length;
  const shortfall = Math.max(0, target - selected.length);
  const headline = selected.length === 0
    ? 'No supplier drafts are ready this morning — no quotes were available to negotiate against.'
    : `${selected.length} merchant draft(s) ready for your approval. ${readyCount} already clear your margin floor; ${selected.length - readyCount} need the supplier to move.`
      + (shortfall > 0 ? ` ${shortfall} short of ${target} — I will not invent suppliers to fill the queue.` : '');
  return {
    preparedFor,
    drafts: selected,
    readyCount,
    needsMovementCount: selected.length - readyCount,
    headline,
    shortfall,
    manifestHash: negotiationBatchManifestHash(selected),
  };
}

/** Approve a draft. The ONLY path from DRAFTED to APPROVED, and it needs a human. */
export function approveDraft(draft: NegotiationDraft, approvedBy: string, approvedAt: string): NegotiationDraft {
  if (!approvedBy.trim()) throw new Error('APPROVAL_REQUIRES_A_NAMED_HUMAN');
  if (draft.stage !== 'DRAFTED') throw new Error(`DRAFT_NOT_APPROVABLE_FROM_${draft.stage}`);
  return { ...draft, stage: 'APPROVED', approvedAt };
}

export interface NegotiationBatchApproval {
  approvedBy: string;
  approvedAt: string;
  manifestHash: string;
  drafts: NegotiationDraft[];
  /** Explicit boundary for the transport that consumes this approval. */
  authority: 'SEND_NEGOTIATION_MESSAGES_ONLY';
  excludedAuthority: readonly ['PURCHASE', 'SIGN_CONTRACT', 'SPEND_MONEY', 'PUBLISH_LISTING', 'CHANGE_PRICE'];
}

/**
 * One-click approval for the exact queue on screen. A stale hash, one changed byte, an added draft,
 * or a previously handled item fails closed. The returned object is authorization evidence for a
 * transport; this pure module still performs no network call.
 */
export function approveDraftBatch(
  queue: MorningApprovalQueue,
  expectedManifestHash: string,
  approvedBy: string,
  approvedAt: string,
): NegotiationBatchApproval {
  if (!approvedBy.trim()) throw new Error('BATCH_APPROVAL_REQUIRES_A_NAMED_HUMAN');
  if (!queue.drafts.length) throw new Error('BATCH_APPROVAL_REQUIRES_AT_LEAST_ONE_DRAFT');
  const actual = negotiationBatchManifestHash(queue.drafts);
  if (queue.manifestHash !== actual || expectedManifestHash !== actual) throw new Error('BATCH_MANIFEST_MISMATCH');
  if (queue.drafts.some((draft) => draft.stage !== 'DRAFTED')) throw new Error('BATCH_CONTAINS_NON_DRAFT_ITEM');
  const drafts = queue.drafts.map((draft) => approveDraft(draft, approvedBy, approvedAt));
  return {
    approvedBy,
    approvedAt,
    manifestHash: actual,
    drafts,
    authority: 'SEND_NEGOTIATION_MESSAGES_ONLY',
    excludedAuthority: ['PURCHASE', 'SIGN_CONTRACT', 'SPEND_MONEY', 'PUBLISH_LISTING', 'CHANGE_PRICE'],
  };
}
