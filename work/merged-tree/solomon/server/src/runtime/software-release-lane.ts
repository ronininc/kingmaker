// SOFTWARE RELEASE LANE — selling software the customer actually owns.
//
// The operator's model: a customer buys a game or a tool from the site,
// downloads it, and OWNS IT FOREVER. Not a subscription, not a licence that
// lapses, not access that depends on the store still existing in that form.
//
// ── WHAT "FOREVER" HAS TO MEAN TO BE TRUE ────────────────────────────────────
//
// Most storefronts break this promise without meaning to, and always the same
// way: they ship v2, retire v1, and the customer who bought v1 finds their
// download gone. They still "own" it in some abstract sense and cannot obtain it,
// which is the same as not owning it.
//
// So an entitlement PINS THE VERSION THAT WAS BOUGHT. A purchase records the
// exact release, and that release stays retrievable regardless of what ships
// later. Upgrades are an offer, never a replacement. If a release must be
// withdrawn for a legal reason, that is recorded as a withdrawal WITH a reason —
// it never silently becomes a 404.
//
// ── THE SAAS DOOR, LEFT OPEN, NOT BUILT ──────────────────────────────────────
//
// The operator was explicit: do not divert into subscription management now, but
// do not close it off either. The cost of keeping it open is one field.
// Entitlements are PERPETUAL or TERM, and everything downstream asks
// isEntitlementActive() rather than assuming. Adding subscriptions later becomes
// a billing integration rather than a rewrite of every ownership check.
//
// PERPETUAL is the default everywhere, because a default that silently expires
// is the failure this whole module exists to prevent.
//
// ── THE GATE THAT MATTERS AT THE MOMENT MONEY MOVES ──────────────────────────
//
// A release cannot be listed for sale unless every asset inside it is cleared for
// resale. This is where the CC0 lane pays off: a build containing a Pexels photo,
// or a Commons file that Commons itself flags as trademarked, is REFUSED here —
// before a customer pays for it, rather than after somebody complains.

import { createHash } from 'node:crypto';
import type { AssetProvenance, Restriction } from './media-asset-lane.js';
import { clearCodeForSale, type CodeDependency } from './code-licence-gate.js';

// ── Pricing ──────────────────────────────────────────────────────────────────

export type ProductTier = 'AAA' | 'AA' | 'TOOL';

export interface TierDefinition {
  tier: ProductTier;
  /** In whole cents, because floating-point money is a bug waiting to happen. */
  defaultPriceCents: number;
  minPriceCents: number;
  maxPriceCents: number;
  description: string;
}

/** The operator's own bands. A price outside its band is refused, not clamped. */
export const TIERS: Record<ProductTier, TierDefinition> = {
  AAA: { tier: 'AAA', defaultPriceCents: 10_000, minPriceCents: 6_000, maxPriceCents: 12_000, description: 'A full game.' },
  AA: { tier: 'AA', defaultPriceCents: 5_000, minPriceCents: 3_000, maxPriceCents: 6_000, description: 'A smaller game or a substantial tool.' },
  TOOL: { tier: 'TOOL', defaultPriceCents: 1_500, minPriceCents: 1_000, maxPriceCents: 2_000, description: 'An app or utility. Price by how much work it does.' },
};

export function priceCheck(tier: ProductTier, priceCents: number): { ok: boolean; reason: string } {
  const band = TIERS[tier];
  if (!Number.isInteger(priceCents)) return { ok: false, reason: 'A price must be a whole number of cents. Fractional cents are a rounding bug that surfaces in accounting.' };
  if (priceCents < band.minPriceCents || priceCents > band.maxPriceCents) {
    return {
      ok: false,
      // Refused rather than clamped: a silently adjusted price is a price the
      // operator did not choose, discovered after it has been charged.
      reason: `$${(priceCents / 100).toFixed(2)} is outside the ${tier} band ($${(band.minPriceCents / 100).toFixed(2)}-$${(band.maxPriceCents / 100).toFixed(2)}). Set it deliberately or move the tier.`,
    };
  }
  return { ok: true, reason: `Within the ${tier} band.` };
}

// ── Releases ─────────────────────────────────────────────────────────────────

export type Platform = 'macos' | 'windows' | 'linux' | 'web';

export interface ReleaseArtifact {
  platform: Platform;
  path: string;
  bytes: number;
  /** The buyer can verify they got what was sold. */
  sha256: string;
}

export interface Release {
  productId: string;
  /** Immutable. A given version is always the same bytes, forever. */
  version: string;
  tier: ProductTier;
  priceCents: number;
  artifacts: ReleaseArtifact[];
  /** Every licensed asset inside the build. The basis of the sale clearance. */
  assets: AssetProvenance[];
  /**
   * Third-party CODE bundled into the build. Governs what the product is built
   * FROM, as opposed to what it depicts — a different problem with a different
   * failure mode, and the one nobody thinks about because "MIT" reads as "free".
   */
  dependencies?: CodeDependency[];
  publishedAt: string;
  /** Set only when a release is pulled, always WITH a reason. */
  withdrawn?: { at: string; reason: string };
  /** Present when this release ships a governed Vault capability (Kingmaker lifecycle → Release). */
  vaultLink?: VaultReleaseLink;
}

// ── Vault → Release link ─────────────────────────────────────────────────────
//
// The Kingmaker lifecycle ends Request → … → Vault → RELEASE. A release that ships a Vault capability
// carries the vault entry it came from and BOTH watermarks. The contributor never pays for having
// contributed: the price is the tier's standard price, computed without looking at the contributor at
// all, and the link records the price delta from contribution as a literal 0.

export interface VaultReleaseLink {
  vaultId: string;
  capabilityId: string;
  programId?: string;
  lifecycleId?: string;
  roninWatermark: 'Ronin Inc.';
  contributorWatermark?: string;
  creditPlain: string;
  priceDeltaFromContributionCents: 0;
}

/** The minimal Vault-entry shape this lane needs (structural, so the lane stays free of Vault imports). */
export interface ReleasableVaultEntry {
  vaultId: string;
  capabilityId: string;
  version: string;
  status: string;
  customerDataIncluded: false;
  noPriceIncreaseFromContribution: true;
  watermark: { roninWatermark: 'Ronin Inc.'; contributorWatermark?: string; creditPlain: string; priceIncreaseAllowed: false };
  lifecycle?: { programId: string; lifecycleId: string };
}

/** The standard price for a tier. Takes NO contributor input — contribution can never move the price. */
export function standardTierPriceCents(tier: ProductTier): number {
  return TIERS[tier].defaultPriceCents;
}

export function createReleaseFromVaultEntry(input: {
  entry: ReleasableVaultEntry;
  tier?: ProductTier;
  artifacts?: ReleaseArtifact[];
  publishedAt?: string;
}): Release | { refused: true; reason: string } {
  const e = input.entry;
  if (e.status !== 'RELEASED') {
    return { refused: true, reason: `Vault entry ${e.vaultId} is ${e.status}. Only a Vault entry released by a distinct approver may ship as a Release.` };
  }
  if (e.customerDataIncluded !== false) return { refused: true, reason: 'A Vault entry carrying customer data can never ship.' };
  if (e.noPriceIncreaseFromContribution !== true || e.watermark.priceIncreaseAllowed !== false) {
    return { refused: true, reason: 'The Vault entry does not carry the no-price-increase guarantee; refusing to price it.' };
  }
  if (e.watermark.roninWatermark !== 'Ronin Inc.') return { refused: true, reason: 'Missing the Ronin Inc. watermark.' };
  const tier: ProductTier = input.tier ?? 'TOOL';
  return {
    productId: `vault:${e.capabilityId}`,
    version: e.version,
    tier,
    priceCents: standardTierPriceCents(tier),
    artifacts: input.artifacts ?? [],
    assets: [],
    dependencies: [],
    publishedAt: input.publishedAt ?? new Date().toISOString(),
    vaultLink: {
      vaultId: e.vaultId,
      capabilityId: e.capabilityId,
      programId: e.lifecycle?.programId,
      lifecycleId: e.lifecycle?.lifecycleId,
      roninWatermark: 'Ronin Inc.',
      contributorWatermark: e.watermark.contributorWatermark,
      creditPlain: e.watermark.creditPlain,
      priceDeltaFromContributionCents: 0,
    },
  };
}

export type SaleClearance =
  | { sellable: true; reason: string }
  | { sellable: false; reason: string; blockers: Restriction[] };

/**
 * May this release be sold? Every asset must be clear for resale. A single
 * restricted asset blocks the sale, because a build is not divisible at the point
 * somebody objects to it.
 */
export function clearForSale(release: Release): SaleClearance {
  if (release.withdrawn) {
    return { sellable: false, reason: `This release was withdrawn on ${release.withdrawn.at}: ${release.withdrawn.reason}`, blockers: [] };
  }
  if (release.artifacts.length === 0) {
    return { sellable: false, reason: 'This release has no downloadable artifact, so there is nothing to sell.', blockers: [] };
  }
  const price = priceCheck(release.tier, release.priceCents);
  if (!price.ok) return { sellable: false, reason: price.reason, blockers: [] };

  const blockers: Restriction[] = [];
  const attributionOnly: string[] = [];
  for (const asset of release.assets) {
    for (const r of asset.restrictions) {
      if (!blockers.some((b) => b.code === r.code)) blockers.push(r);
    }
    if (asset.attributionRequired) attributionOnly.push(asset.assetId);
  }
  if (blockers.length > 0) {
    return {
      sellable: false,
      reason: `${blockers.length} asset restriction(s) block this sale. A build is not divisible at the moment somebody objects to it, so one restricted asset stops the whole release.`,
      blockers,
    };
  }
  if (attributionOnly.length > 0) {
    return {
      sellable: false,
      reason: `${attributionOnly.length} asset(s) require attribution, which this release does not carry a credit surface for. Either remove them or add credits and record them as discharged.`,
      blockers: [],
    };
  }

  // Bundled CODE is the second half of the same question. A build can be clean on
  // every image and still ship GPL code, or ship MIT code with no notice.
  const code = clearCodeForSale(release.dependencies ?? [], release.productId);
  if (!code.clear) {
    return {
      sellable: false,
      reason: `${code.reason} ${code.blockers.map((b) => `${b.dependency.name}: ${b.problem ?? b.obligation}`).join(' ')}`,
      blockers: [],
    };
  }

  return { sellable: true, reason: `All ${release.assets.length} asset(s) are cleared for resale, ${(release.dependencies ?? []).length} code dependenc(ies) are cleared for bundling, the price is within the ${release.tier} band, and ${release.artifacts.length} platform artifact(s) are available.` };
}

// ── Entitlements ─────────────────────────────────────────────────────────────

/**
 * PERPETUAL is what the operator sells today. TERM exists so a subscription can
 * be added later without touching a single ownership check — the door left open,
 * at the cost of one field.
 */
export type EntitlementKind = 'PERPETUAL' | 'TERM';

/**
 * HOW the customer receives the product, which decides what can honestly be
 * promised about it.
 *
 *   DOWNLOAD  runs on the CUSTOMER's machine. Once they have the bytes it works
 *             forever whatever happens to the store, so PERPETUAL is honest.
 *   HOSTED    runs on the OPERATOR's compute — the Decision Console as a paid
 *             runtime on the site. Every request costs the operator money for as
 *             long as it is offered.
 *
 * These are two businesses with incompatible promises, and conflating them is the
 * classic way to end up owing lifetime service on a monthly cost base. A
 * "lifetime licence" to hosted compute is a promise nobody can keep: it means
 * paying to serve that customer forever on a single payment, and the only ways
 * out are breaking the promise or shutting the service down.
 *
 * So the runtime refuses to write that entitlement rather than leaving it as a
 * decision somebody makes in a hurry during a launch sale.
 */
export type DeliveryModel = 'DOWNLOAD' | 'HOSTED';

export function allowedEntitlementKinds(delivery: DeliveryModel): EntitlementKind[] {
  // DOWNLOAD may also be sold as a term (a rental) — that is a real model and
  // costs the operator nothing to honour. HOSTED may not be perpetual.
  return delivery === 'DOWNLOAD' ? ['PERPETUAL', 'TERM'] : ['TERM'];
}

export interface Entitlement {
  entitlementId: string;
  productId: string;
  delivery: DeliveryModel;
  /** WHO owns it. Opaque here; this module never handles payment details. */
  ownerId: string;
  kind: EntitlementKind;
  /**
   * The exact version bought. Pinned so shipping v2 can never take away what
   * somebody paid for — the specific failure that makes "own forever" a lie.
   */
  purchasedVersion: string;
  purchasedAt: string;
  pricePaidCents: number;
  /** TERM only. A PERPETUAL entitlement with an expiry is a contradiction. */
  expiresAt?: string;
}

export function createEntitlement(input: {
  productId: string;
  ownerId: string;
  version: string;
  pricePaidCents: number;
  delivery?: DeliveryModel;
  kind?: EntitlementKind;
  expiresAt?: string;
  now?: () => Date;
}): Entitlement | { refused: true; reason: string } {
  const delivery: DeliveryModel = input.delivery ?? 'DOWNLOAD';
  // HOSTED defaults to TERM, DOWNLOAD to PERPETUAL — each to the only kind that
  // can be honoured without qualification.
  const kind = input.kind ?? (delivery === 'HOSTED' ? 'TERM' : 'PERPETUAL');
  if (!allowedEntitlementKinds(delivery).includes(kind)) {
    return {
      refused: true,
      reason: `A ${kind} entitlement cannot be issued for a ${delivery} product. Hosted access runs on your compute and costs you money for every request, so selling it once and owing it forever is a promise that can only be kept by shutting the service down. Sell hosted access as a TERM.`,
    };
  }
  if (kind === 'PERPETUAL' && input.expiresAt) {
    return { refused: true, reason: 'A PERPETUAL entitlement cannot have an expiry. If this is meant to lapse, it is a TERM entitlement and should say so.' };
  }
  if (kind === 'TERM' && !input.expiresAt) {
    return { refused: true, reason: 'A TERM entitlement needs an expiry date, or it is perpetual by accident.' };
  }
  const now = (input.now ?? (() => new Date()))();
  return {
    entitlementId: createHash('sha256').update(`${input.productId}|${input.ownerId}|${input.version}|${now.toISOString()}`).digest('hex').slice(0, 32),
    productId: input.productId,
    delivery,
    ownerId: input.ownerId,
    kind,
    purchasedVersion: input.version,
    purchasedAt: now.toISOString(),
    pricePaidCents: input.pricePaidCents,
    ...(input.expiresAt ? { expiresAt: input.expiresAt } : {}),
  };
}

/**
 * Is this entitlement currently good? Asked everywhere rather than assumed, which
 * is what makes adding subscriptions later a billing change instead of an audit
 * of every download path.
 */
export function isEntitlementActive(entitlement: Entitlement, now: Date = new Date()): { active: boolean; reason: string } {
  if (entitlement.kind === 'PERPETUAL') {
    return { active: true, reason: 'Perpetual. This was bought outright and does not lapse.' };
  }
  if (!entitlement.expiresAt) {
    // Fail closed: a TERM entitlement with no expiry is corrupt data, and
    // treating corrupt data as valid access is the wrong direction to guess in.
    return { active: false, reason: 'This term entitlement has no expiry recorded, so it cannot be verified. Treated as inactive.' };
  }
  const expires = new Date(entitlement.expiresAt);
  if (Number.isNaN(expires.getTime())) return { active: false, reason: 'The expiry date is unreadable, so the entitlement cannot be verified.' };
  return expires.getTime() > now.getTime()
    ? { active: true, reason: `Active until ${entitlement.expiresAt}.` }
    : { active: false, reason: `This term ended on ${entitlement.expiresAt}.` };
}

// ── Re-download: the promise, kept ───────────────────────────────────────────

export type DownloadGrant =
  | { granted: true; artifact: ReleaseArtifact; version: string; reason: string }
  | { granted: false; reason: string; code: 'NOT_ENTITLED' | 'EXPIRED' | 'VERSION_GONE' | 'NO_ARTIFACT_FOR_PLATFORM' };

/**
 * Serve a download to somebody who already paid. Resolves the version THEY
 * bought, not the newest — that is the whole difference between owning software
 * and renting access to whatever is current.
 */
export function grantDownload(input: {
  entitlement: Entitlement;
  /** Every release of this product, including superseded ones. */
  catalogue: Release[];
  platform: Platform;
  now?: Date;
}): DownloadGrant {
  if (input.entitlement.delivery === 'HOSTED') {
    return {
      granted: false,
      code: 'NOT_ENTITLED',
      reason: 'This is a hosted entitlement. There is no artifact to download — access is served by the runtime while the term is active.',
    };
  }
  const active = isEntitlementActive(input.entitlement, input.now ?? new Date());
  if (!active.active) return { granted: false, code: 'EXPIRED', reason: active.reason };

  const owned = input.catalogue.find(
    (r) => r.productId === input.entitlement.productId && r.version === input.entitlement.purchasedVersion,
  );
  if (!owned) {
    return {
      granted: false,
      code: 'VERSION_GONE',
      // Named explicitly because this is the promise being broken. It should be
      // loud in a log, not a quiet 404 the customer interprets as their mistake.
      reason: `Version ${input.entitlement.purchasedVersion} of ${input.entitlement.productId} is no longer in the catalogue. Someone paid for it, so this is a broken ownership promise and the release must be restored.`,
    };
  }
  // A withdrawal does NOT revoke an existing purchase. It stops NEW sales. What
  // somebody already paid for stays theirs.
  const artifact = owned.artifacts.find((a) => a.platform === input.platform);
  if (!artifact) {
    return {
      granted: false,
      code: 'NO_ARTIFACT_FOR_PLATFORM',
      reason: `Version ${owned.version} has no ${input.platform} build. Available: ${owned.artifacts.map((a) => a.platform).join(', ') || 'none'}.`,
    };
  }
  return {
    granted: true,
    artifact,
    version: owned.version,
    reason: owned.withdrawn
      ? `Serving version ${owned.version}, which was bought before the release was withdrawn. A withdrawal stops new sales; it does not take back what someone already owns.`
      : `Serving the exact version bought (${owned.version}), not the newest.`,
  };
}

/** Newer releases the owner could move to. An offer, never applied for them. */
export function upgradesAvailable(entitlement: Entitlement, catalogue: Release[]): Release[] {
  return catalogue
    .filter((r) => r.productId === entitlement.productId && !r.withdrawn && r.version !== entitlement.purchasedVersion)
    .filter((r) => r.publishedAt > (catalogue.find((c) => c.version === entitlement.purchasedVersion)?.publishedAt ?? ''))
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
}
