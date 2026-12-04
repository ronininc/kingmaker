// NATIVE EXTRACTION — leadengine's vertical-pack loader + industry inference, native in Solomon's spine.
// Ports apps/leadengine/backend/app/packs/__init__.py (+ the generic/home-services/b2b YAML packs, embedded
// here as TS data so there is no YAML dependency and no runtime file read for the packaging pipeline to drop).
//
// A run carries two free-text fields (yourBusiness, target). We infer an industry from that text, load the
// matching pack (falling back to generic), and attach the industry label + honest reachability caveats. The
// scorer reads only fit.keywords / abilityToPay.default / trigger.decayDays / universe.*, so those are the
// fields modeled here; the YAML's richer trigger/ability proxy tables are encoded as scoring.ts logic.
import type { Pack } from './scoring.js';

const GENERIC_SELECTORS = [
  'shop', 'office', 'craft',
  'amenity~"restaurant|cafe|bar|fast_food|pub|clinic|dentist|veterinary|car_repair|fuel|pharmacy"',
  'healthcare',
];

// Industry -> honest free-data reachability caveats surfaced in the run + UI. Never fake around these.
export const REACH_LIMITED: Record<string, string[]> = {
  'real-estate': [
    'Free/open data cannot skip-trace consumer or homeowner CELL numbers — that is proprietary data.',
    'For homeowner/seller targeting, only public-records identity + mailing address are reachable; phone numbers are marked Unknown, never invented.',
    'This engine targets the reachable BUSINESS side of real estate (agents, brokerages, wholesalers, cash-buyer LLCs, contractors) through public channels.',
  ],
};

// First matching industry wins; order matters (more specific verticals before broad ones).
const INDUSTRY_KEYWORDS: Array<[string, string[]]> = [
  ['real-estate', ['real estate', 'realtor', 'wholesal', 'buy box', 'motivated seller', 'cash buyer', 'fix and flip', 'fsbo', 'off market', 'landlord', 'rei ', 'property investor']],
  ['home-services', ['landscap', 'lawn', 'handyman', 'roof', 'hvac', 'plumb', 'electrician', 'cleaning', 'pest', 'pool', 'painting', 'remodel', 'contractor', 'fencing', 'concrete', 'junk removal']],
  ['food-beverage', ['restaurant', 'cafe', 'coffee', ' bar', 'food truck', 'catering', 'bakery', 'diner']],
  ['retail', ['retail', 'boutique', 'storefront', 'ecommerce', 'e-commerce', 'dispensary', 'smoke shop']],
  ['b2b', ['b2b', 'saas', 'agency', 'wholesale', 'distributor', 'manufactur', 'supplier', 'logistics', 'consulting', 'enterprise']],
];

export function inferIndustry(...texts: Array<string | null | undefined>): string {
  const blob = texts.filter(Boolean).join(' ').toLowerCase();
  for (const [industry, kws] of INDUSTRY_KEYWORDS) {
    if (kws.some((k) => blob.includes(k))) return industry;
  }
  return 'generic';
}

// The packs that have dedicated behaviour (generic, the stubs that extend it, and the residential real-estate
// motion). Verticals without a dedicated entry (food-beverage, retail) use generic behaviour but keep their label + caveats.
const PACKS: Record<string, Pack> = {
  generic: { industry: 'generic', fit: { keywords: [] }, abilityToPay: { default: 0.35 }, trigger: { decayDays: 120 }, universe: { osmSelectors: GENERIC_SELECTORS, seedTarget: 400 } },
  'home-services': {
    industry: 'home-services', abilityToPay: { default: 0.35 }, trigger: { decayDays: 120 }, universe: { osmSelectors: GENERIC_SELECTORS, seedTarget: 400 },
    fit: { keywords: ['landscaping', 'lawn', 'handyman', 'roofing', 'hvac', 'plumbing', 'electrician', 'cleaning', 'pest control', 'pool', 'painting', 'remodel', 'contractor', 'fencing', 'concrete'] },
  },
  // Residential motion (real-estate.yaml). The universe comes from the Maricopa County Assessor (public parcel
  // records), NOT OpenStreetMap — `universe.source` routes the pipeline to the residential seed + the
  // motivated-seller scorer (residential-scoring.ts), with NO homeowner OSINT (public records + direct mail only).
  'real-estate': {
    industry: 'real-estate', abilityToPay: { default: 0.35 }, trigger: { decayDays: 120 },
    universe: { source: 'assessor-maricopa', seedTarget: 400 },
    fit: { keywords: ['motivated seller', 'absentee', 'wholesale', 'as-is', 'off market', 'tired landlord', 'inherited'] },
  },
  b2b: {
    industry: 'b2b', abilityToPay: { default: 0.35 }, trigger: { decayDays: 120 }, universe: { osmSelectors: ['office', 'shop~"trade|wholesale|car|hardware"', 'craft'], seedTarget: 400 },
    fit: { keywords: ['agency', 'saas', 'wholesale', 'distributor', 'manufacturer', 'manufacturing', 'consulting', 'logistics', 'supplier', 'services', 'enterprise', 'b2b'] },
  },
};

/** Resolve the pack for an industry label, sanitizing the (possibly user-supplied) label to a safe slug. */
export function loadPack(industry: string | null | undefined): Pack {
  const slug = (industry || 'generic').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'generic';
  const base = PACKS[slug] ?? PACKS.generic;
  return { ...base, industry: slug, limitations: REACH_LIMITED[slug] ?? [] };
}

/** Top-level entry: honour the override, else infer from the run's free-text, then load. */
export function resolvePack(yourBusiness: string | null | undefined, target: string | null | undefined, industryOverride?: string | null): Pack {
  const industry = (industryOverride || '').trim() || inferIndustry(yourBusiness, target);
  return loadPack(industry);
}
