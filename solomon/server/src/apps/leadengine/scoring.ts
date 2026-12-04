// NATIVE EXTRACTION — leadengine's universal money-lead model, native in Solomon's spine. Ports
// apps/leadengine/backend/app/scoring/money_model.py. Pure logic, no dependencies.
//
//   MoneyScore = (Fit x Trigger x Reachability x AbilityToPay - Friction) x Timing-decay
//
// It MULTIPLIES: a perfect-fit lead with no live trigger, or no reachable channel, collapses toward zero.
// Reachability is a HARD GATE. Every sub-score lives on the LeadRecord so the exporter can show *why* it
// scored — the model never asserts a number the record can't justify.
import { LeadRecord } from './lead-record.js';

export interface Pack {
  industry?: string;
  fit?: { keywords?: string[] };
  abilityToPay?: { default?: number };
  trigger?: { decayDays?: number };
  /** `source: 'assessor-maricopa'` routes the run to the residential (motivated-seller) motion. */
  universe?: { osmSelectors?: string[]; seedTarget?: number; source?: string };
  limitations?: string[];
}

export const DEFAULT_PACK: Pack = { industry: 'generic', fit: { keywords: [] }, abilityToPay: { default: 0.35 }, trigger: { decayDays: 120 } };

const STOPWORDS = new Set(['the', 'and', 'for', 'with', 'who', 'are', 'our', 'your', 'you', 'that', 'this', 'looking',
  'leads', 'lead', 'them', 'into', 'from', 'want', 'need', 'targeting', 'target', 'company',
  'business', 'clients', 'clientele', 'customers', 'specialist', 'coordinator', 'generation',
  'any', 'field', 'kind', 'buy', 'box', 'etc', "i'm", 'im', 'a', 'an', 'in', 'of', 'to']);
const HIGH_TICKET = new Set(['car', 'car_repair', 'furniture', 'jewelry', 'doityourself', 'hardware', 'trade', 'boat']);

/**
 * Python's round(x, ndigits), exactly: decided on the double's EXACT decimal expansion, ties to even.
 * `Math.round(x * 1000) / 1000` is NOT equivalent — 1 - 0.45*0.55 is stored as 0.752499999…, which Python
 * rounds to 0.752 while the scaled Math.round gives 0.753 (caught by the residential parity proof).
 */
export function pyRound(x: number, ndigits: number): number {
  if (!Number.isFinite(x)) return x;
  const neg = x < 0;
  const exact = Math.abs(x).toFixed(100); // exact decimal expansion of the double (up to 100 places)
  const [intPart, frac] = exact.split('.');
  const kept = frac.slice(0, ndigits);
  const rest = frac.slice(ndigits);
  const digits = (intPart + kept).replace(/^0+(?=\d)/, '');
  let n = BigInt(digits || '0');
  const first = rest.charCodeAt(0) - 48;
  const tail = rest.slice(1).replace(/0+$/, '');
  if (first > 5 || (first === 5 && tail.length > 0) || (first === 5 && tail.length === 0 && n % 2n === 1n)) n += 1n;
  const out = Number(n) / 10 ** ndigits;
  return neg ? -out : out;
}

const round3 = (n: number): number => pyRound(n, 3);
const clamp01 = (w: number): number => Math.max(0, Math.min(1, w));

export function tokenize(text: string | null | undefined): Set<string> {
  if (!text) return new Set();
  const words = [...text].map((c) => (/[a-z0-9]/i.test(c) || /\s/.test(c) ? c.toLowerCase() : ' ')).join('').split(/\s+/).filter(Boolean);
  return new Set(words.filter((w) => w.length >= 3 && !STOPWORDS.has(w)));
}

/** Combine independent signals so they stack but stay in [0,1]: 1 - prod(1 - w). */
export function stack(weights: number[]): number {
  if (!weights.length) return 0;
  return 1 - weights.map(clamp01).reduce((acc, w) => acc * (1 - w), 1);
}

function haystack(rec: LeadRecord): string {
  const tagBlob = Object.entries(rec.osmTags || {}).map(([k, v]) => `${k} ${v}`).join(' ');
  return `${rec.businessName} ${tagBlob}`.toLowerCase();
}

export function computeFit(rec: LeadRecord, pack: Pack, targetTokens: Set<string>): number {
  const hay = haystack(rec);
  const kw = (pack.fit?.keywords ?? []).map((k) => k.toLowerCase());
  const kwHits = kw.filter((k) => hay.includes(k)).length;
  const tgtHits = [...targetTokens].filter((t) => hay.includes(t)).length;
  let score = 0.2; // baseline: a real, named business inside the requested area
  score += Math.min(0.5, 0.14 * tgtHits);
  score += Math.min(0.3, 0.10 * kwHits);
  if (tgtHits || kwHits) rec.addSignal(`Matches target profile (${tgtHits + kwHits} keyword hit(s))`);
  rec.fit = round3(Math.min(1, score));
  return rec.fit;
}

export function computeTrigger(rec: LeadRecord, _pack: Pack): number {
  const tags = rec.osmTags || {};
  const weights: number[] = [];
  if (!rec.website) { weights.push(0.9); rec.addSignal('No website on file — likely needs web presence / ordering / booking'); }
  if (['restaurant', 'cafe', 'fast_food', 'bar', 'pub'].includes(tags.amenity) && !(rec.website || tags.delivery || tags.takeaway)) {
    weights.push(0.7); rec.addSignal('Food/hospitality with no online ordering or delivery link');
  }
  if (Object.keys(tags).filter((k) => !k.startsWith('addr:')).length <= 3) { weights.push(0.4); rec.addSignal('Sparse public footprint — underserved'); }
  if (rec.mediaRecentDays !== null && rec.mediaRecentDays <= 30) { weights.push(0.8); rec.addSignal('Recently active on social/video — marketing-aware'); }
  rec.trigger = round3(stack(weights));
  return rec.trigger;
}

/** Rank-only proxy from free data: Fit x Trigger, nudged by whether any channel already exists. */
export function cheapScore(rec: LeadRecord, pack: Pack, targetTokens: Set<string>): number {
  computeFit(rec, pack, targetTokens);
  computeTrigger(rec, pack);
  const hasChannel = 0.5 + (rec.website || rec.phone ? 0.5 : 0);
  return rec.fit * rec.trigger * hasChannel;
}

/** HARD GATE — best available channel via the waterfall. */
export function computeReachability(rec: LeadRecord, _pack: Pack): number {
  const observed = rec.observedEmails();
  let val: number;
  if (rec.verifiedEmails.length) { rec.reachabilityStatus = 'verified_email'; val = 1.0; }
  else if (rec.phone && rec.phoneValid) { rec.reachabilityStatus = 'osm_phone'; val = 0.8; }
  else if (observed.length) { rec.reachabilityStatus = 'unverified_email'; rec.addFlag('email_unverified'); val = 0.45; }
  else if (rec.phone && !rec.flags.includes('phone_invalid') && !rec.flags.includes('phone_unparseable')) { rec.reachabilityStatus = 'unverified_phone'; rec.addFlag('phone_unverified'); val = 0.4; }
  else if (rec.website) { rec.reachabilityStatus = 'website_contact'; val = 0.35; }
  else if (Object.keys(rec.socials).length) { rec.reachabilityStatus = 'social_dm'; val = 0.3; }
  else { rec.reachabilityStatus = 'none'; rec.addFlag('no_verified_channel'); val = 0.0; }
  if (rec.emails.length && !observed.length) rec.addFlag('email_pattern_unverified'); // only synthesized inboxes exist
  rec.reachability = val;
  return val;
}

function abilityLabel(val: number): string {
  if (val >= 0.65) return 'High (multi-location / high-ticket signals)';
  if (val >= 0.45) return 'Medium (established web presence)';
  return 'Low/Unknown (single-site, thin signals)';
}

export function computeAbility(rec: LeadRecord, pack: Pack): number {
  const tags = rec.osmTags || {};
  const candidates = [pack.abilityToPay?.default ?? 0.35];
  if (rec.website) candidates.push(0.5);
  if (tags.brand || tags.operator) { candidates.push(0.7); rec.addSignal('Brand/operator tagged — multi-location ability-to-pay'); }
  if (HIGH_TICKET.has(tags.shop) || tags.office) candidates.push(0.6);
  const val = Math.max(...candidates);
  rec.abilityToPay = round3(val);
  rec.abilityEstimate = abilityLabel(val);
  return val;
}

export function computeFriction(rec: LeadRecord, _pack: Pack): number {
  const tags = rec.osmTags || {};
  const weights: number[] = [];
  if (('disused' in tags) || ('abandoned' in tags) || tags.opening_hours === 'closed') { weights.push(0.9); rec.addFlag('closed_or_disused'); }
  if (tags.brand && (tags['brand:wikidata'] || tags['operator:type'] === 'national')) { weights.push(0.5); rec.addFlag('likely_national_chain'); }
  // DNC is a compliance-stamp concern, not a score input — no real DNC feed is wired, so we apply no
  // phantom uniform DNC penalty here (it would deflate every lead equally).
  rec.friction = round3(stack(weights));
  return rec.friction;
}

export function computeTimingDecay(rec: LeadRecord, pack: Pack): number {
  const decayDays = pack.trigger?.decayDays ?? 120;
  if (rec.mediaRecentDays === null) { rec.timingDecay = 1.0; return 1.0; }
  let val: number;
  if (rec.mediaRecentDays <= 30) val = 1.0;
  else if (rec.mediaRecentDays >= decayDays) val = 0.6;
  else val = 1.0 - 0.4 * ((rec.mediaRecentDays - 30) / Math.max(1, decayDays - 30));
  rec.timingDecay = round3(val);
  return val;
}

export function tierOf(rec: LeadRecord): string {
  if (rec.reachability >= 0.8 && rec.trigger >= 0.5 && rec.abilityToPay >= 0.5 && rec.moneyScore >= 25) return 'A';
  if (rec.reachability >= 0.4 && rec.moneyScore >= 12) return 'B';
  return 'C';
}

/** Full money model. Assumes cheapScore already set fit+trigger; enrichment set the rest. */
export function score(rec: LeadRecord, pack: Pack): number {
  if (rec.fit === 0 && rec.trigger === 0) { computeFit(rec, pack, new Set()); computeTrigger(rec, pack); }
  computeReachability(rec, pack);
  computeAbility(rec, pack);
  computeFriction(rec, pack);
  computeTimingDecay(rec, pack);

  const base = rec.fit * rec.trigger * rec.reachability * rec.abilityToPay;
  const val = Math.max(0, base - rec.friction) * rec.timingDecay;
  rec.moneyScore = pyRound(val * 100, 1);
  rec.tier = tierOf(rec);
  return rec.moneyScore;
}
