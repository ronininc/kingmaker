// ── SHARED MERCHANT/OPPORTUNITY CLASSIFIER — ronin-sop-v1 (one ecosystem SOP) ──
//
// The ONE ruleset both the TSS opportunity map and the ronininc-site AZ deal-engine map run, so a
// lead classifies IDENTICALLY everywhere. CANONICAL SOURCE: ronininc-site worker/pitch.ts (the CRM is
// the source of truth); this is the vendored TSS copy. Adopted VERBATIM from the AZ session as
// RULESET_VERSION 'ronin-sop-v1'. Dependency-free + pure (regex + tables) so it ports across runtimes
// (Electron server ↔ CF Worker); RULESET_FINGERPRINT lets either side detect drift, and Solomon
// regenerates both on upgrade. Do NOT edit the regexes here unilaterally — change the canonical copy
// and re-vendor, or the two maps diverge.

export const MERCHANT_RULESET_VERSION = 'ronin-sop-v1';

// ── PITCH DECISION (over lowercased name + tags + industry) ───────────────────
const CARD = /(restaurant|taquer|taco|pizza|burger|grill|kitchen|bbq|cafe|coffee|espresso|bakery|panader|deli|\bbar\b|cantina|\bpub\b|brewery|winery|sushi|birria|mariscos|never[ií]a|ice ?cream|dessert|smoke ?shop|vape|dispensary|cannabis|boutique|clothing|apparel|\bretail\b|\bshop\b|market|grocer|convenience|salon|nails?|barber|\bspa\b|beauty|tattoo|\bhair\b|lash|brow|florist|jewel)/;
const SERVICE = /(\blaw\b|attorney|legal|agency|marketing|consult|account(ing|ant)|bookkeep|insurance|real ?estate|realty|broker|plumb|\bhvac\b|roofing|electric|landscap|construction|remodel|contractor|cleaning|janitor|\btitle\b|mortgage|financial|advisor|notary)/;
const BOTHSET = /(dental|dentist|clinic|chiro|medical|med ?spa|physical ?therapy|veterinar|\bvet\b|\bauto\b|automotive|\btire\b|mechanic|collision|detail|\bgym\b|fitness|hotel|motel|pharmacy|urgent ?care)/;

// ── MAP SCOUT (over the OSM 'kind', anchored) ─────────────────────────────────
const MERCHANT = /^(restaurant|cafe|coffee|bar|pub|biergarten|fast_food|food_court|ice_cream|bakery|confectionery|pastry|deli|butcher|greengrocer|cheese|seafood|convenience|supermarket|marketplace|grocer|kiosk|newsagent|shop|.*[_-]shop|.*[_-]store|store|retail|mall|department_store|clothes|clothing|boutique|shoes|jewel|gift|florist|book|stationery|hardware|doityourself|electronics|mobile_phone|computer|furniture|pet|toy|sports|bicycle|hairdresser|barber|beauty|salon|spa|nail|tattoo|massage|gym|fitness|car_repair|car_parts|car_dealer|motorcycle|tyres|auto|hotel|motel|guest_house|hostel|pharmacy|chemist|optician|dentist|doctors|veterinary|laundry|dry_cleaning|copyshop|photo|travel_agency|estate_agent|bank|bureau_de_change|insurance|funeral|storage|winery|brewery|distillery|nightclub|cannabis|dispensary|smoke|vape)/;
const FUN = /^(park|garden|playground|viewpoint|attraction|museum|cinema|theatre|golf_course)$/;

/** A portable FNV-1a fingerprint of the ruleset sources — compare across the two copies for drift. */
export const RULESET_FINGERPRINT: string = (() => {
  const src = [CARD, SERVICE, BOTHSET, MERCHANT, FUN].map((r) => r.source).join('␟') + '|ronin-sop-v1';
  let h = 0x811c9dc5;
  for (let i = 0; i < src.length; i += 1) { h ^= src.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, '0');
})();

export type OpportunityKind = 'money' | 'recharge' | 'excluded';
/** The pitch angle before it maps to a vertical. */
export type PitchAngle = 'payments' | 'crm' | 'both';
/** payments→OROSOLU · crm→RONIN · both→BOTH. */
export type Vertical = 'orosolu' | 'ronin' | 'both';

export interface MerchantClassification {
  kind: OpportunityKind;
  /** True only for kind==='money' — a real pitch target. */
  pitchable: boolean;
  angle: PitchAngle;
  vertical: Vertical;
  /** The OSM 'kind' that decided the scout classification. */
  category: string;
  reasons: string[];
}

/** The OSM 'kind' AZ classifies over — the primary category value, lowercased. */
function osmKind(tags: Record<string, string>): string {
  for (const key of ['shop', 'amenity', 'leisure', 'tourism', 'office', 'craft', 'healthcare', 'building']) {
    const v = tags[key];
    if (v) return String(v).toLowerCase();
  }
  return 'place';
}

/** PITCH DECISION rule (ronin-sop-v1): CARD/SERVICE/BOTHSET over name+tags, gated by hasWebsite. */
export function pitchAngle(haystack: string, hasWebsite: boolean): PitchAngle {
  const card = CARD.test(haystack);
  const service = SERVICE.test(haystack);
  const both = BOTHSET.test(haystack);
  if (both || (card && service)) return 'both';
  if (card) return hasWebsite ? 'payments' : 'both';
  if (service) return 'crm';
  return 'both'; // discover
}

export function verticalFor(angle: PitchAngle): Vertical {
  return angle === 'payments' ? 'orosolu' : angle === 'crm' ? 'ronin' : 'both';
}

/**
 * Classify an OSM feature under ronin-sop-v1. MAP SCOUT decides money/recharge/excluded from the
 * anchored 'kind' (FUN → recharge, MERCHANT → money, else EXCLUDED — apartments/office/school/etc.
 * are never surfaced). For a money target, the PITCH DECISION sets the angle/vertical. An unnamed
 * feature is not a usable lead → excluded.
 */
export function classifyMerchant(input: { name?: string; tags: Record<string, string>; industry?: string }): MerchantClassification {
  const tags = input.tags || {};
  const kind = osmKind(tags);

  if (FUN.test(kind)) return { kind: 'recharge', pitchable: false, angle: 'both', vertical: 'both', category: kind, reasons: [`recharge (kind=${kind})`] };

  const isMerchant = MERCHANT.test(kind);
  if (!isMerchant) return { kind: 'excluded', pitchable: false, angle: 'both', vertical: 'both', category: kind, reasons: [`excluded (kind=${kind} is not a pitchable merchant)`] };
  if (!input.name || !input.name.trim()) return { kind: 'excluded', pitchable: false, angle: 'both', vertical: 'both', category: kind, reasons: ['unnamed feature — not a usable lead'] };

  const hasWebsite = Boolean(tags.website || tags['contact:website']);
  const haystack = [input.name, ...Object.values(tags), input.industry ?? ''].join(' ').toLowerCase();
  const angle = pitchAngle(haystack, hasWebsite);
  const vertical = verticalFor(angle);
  return { kind: 'money', pitchable: true, angle, vertical, category: kind, reasons: [`money (kind=${kind})`, `angle=${angle}`, `vertical=${vertical}`] };
}

// ── Cooper workability state (white/yellow/orange/red) — ronin-sop-v1 ──────────
/** white=cold · yellow=workable · orange=strong objective (hit now) · red=client capital-leak. */
export type CooperState = 'cold' | 'workable' | 'strong' | 'leak';

// Canonical Cooper hexes — the ORIGIN is the store /companion session (58311), not the map. Both
// maps + companion use these exact values so the state colors read identically across the ecosystem.
export const COOPER_COLORS: Record<CooperState, string> = {
  cold: '#e9e7e0', workable: '#e8c15a', strong: '#e08a3c', leak: '#e0544e',
};

export interface CooperSignals {
  /** Geo quality: 'exact' (device/precise) = 2, 'geocoded' = 1, 'none' = not-ok. */
  geo?: 'exact' | 'geocoded' | 'none';
  /** Has a website OR a known industry → +1. */
  hasWebsiteOrIndustry?: boolean;
  /** Pitch angle is not 'both' (i.e. a decided payments/crm angle) → +1. */
  angleDecided?: boolean;
  /** A CLIENT capital-leak (reserved: red is never a prospect, only a paying client losing money). */
  capitalLeak?: boolean;
}

/**
 * Cooper state (ronin-sop-v1): red reserved for a client capital-leak; geo-not-ok → white; otherwise
 * score = geo(2/1/0) + website|industry(1) + angleDecided(1); score>=3 → orange, >=1 → yellow, else white.
 */
export function cooperState(signals: CooperSignals = {}): CooperState {
  if (signals.capitalLeak) return 'leak';
  const geo = signals.geo ?? 'none';
  if (geo === 'none') return 'cold';
  let score = geo === 'exact' ? 2 : geo === 'geocoded' ? 1 : 0;
  if (signals.hasWebsiteOrIndustry) score += 1;
  if (signals.angleDecided) score += 1;
  if (score >= 3) return 'strong';
  if (score >= 1) return 'workable';
  return 'cold';
}
