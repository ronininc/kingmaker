// OFFICIAL SOURCES FIRST — when a question names products, the makers' own docs are read before
// blogs and case studies.
//
// Measured 2026-09-23 (sbench reasoning run): "Should I host new client restaurant sites on Cloudflare
// Workers or Cloudflare Pages?" was grounded on a Cloudflare customer case study and a web-agency
// blog; Cloudflare's own documentation (which is what settles it) never entered the candidate set,
// and "Stripe or Square" got one generic Forbes line. The ranking itself does not demote docs
// (a /docs path is a PUBLICATION) — they were simply never searched for.
//
// Two levers, both universal (no vendor list baked in):
//   1. BRANDS come from the question itself — the capitalised product names around "or"/"vs".
//   2. OFFICIAL = a source whose registrable domain IS that brand (cloudflare.com, stripe.com,
//      squareup.com), recognised from the results, never guessed. Docs/developer/support subdomains
//      of it lead. Official sources are read FIRST; nothing is dropped, and every claim is still
//      held to the same passage gates downstream.
// For a comparison, one extra search asks for the brands' documentation when the first pass found
// none — so the makers' pages are at least candidates.

import { registrableDomain } from './reasoning-scaffold.js';

const NOT_A_BRAND = new Set([
  'should', 'would', 'could', 'which', 'what', 'whats', 'when', 'where', 'why', 'how', 'is', 'are', 'do', 'does', 'can', 'i', 'we', 'you',
  'the', 'a', 'an', 'my', 'our', 'for', 'or', 'and', 'vs', 'versus', 'between', 'better', 'best', 'use', 'host', 'pick', 'choose',
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december', 'us', 'usa', 'ai', 'api',
]);

/** Capitalised product phrases in the question ("Cloudflare Workers", "Stripe", "Square"). */
export function productPhrases(question: string): string[] {
  const text = String(question || '');
  const phrases: string[] = [];
  const re = /\b([A-Z][\w.+-]*(?:\s+[A-Z][\w.+-]*){0,2})/g;
  for (const m of text.matchAll(re)) {
    const words = m[1]!.split(/\s+/).filter((w) => !NOT_A_BRAND.has(w.toLowerCase().replace(/[^a-z]/g, '')));
    if (words.length) phrases.push(words.join(' '));
  }
  return [...new Set(phrases)];
}

/** The maker's name per product: the first word of each phrase ("Cloudflare Workers" → "cloudflare"). */
export function brandsOf(question: string): string[] {
  return [...new Set(productPhrases(question).map((p) => p.split(/\s+/)[0]!.toLowerCase().replace(/[^a-z0-9]/g, '')).filter((b) => b.length >= 4))];
}

const COMPARISON = /\b(?:or|vs\.?|versus|compared?\s+(?:to|with)|comparison|difference\s+between|better\s+than|instead\s+of|alternative\s+to)\b/i;
/** A question weighing named products against each other. */
export function isProductComparison(question: string): boolean {
  return COMPARISON.test(question) && productPhrases(question).length >= 2;
}

/** Is this URL the brand's own site? The registrable domain's name must BE the brand (squareup ⊃ square). */
export function officialBrandOf(url: string, brands: string[]): string | null {
  const dom = registrableDomain(url);
  const label = dom.split('.')[0] ?? '';
  if (!label) return null;
  return brands.find((b) => label === b || (label.startsWith(b) && label.length - b.length <= 3)) ?? null;
}

const DOCS_HOST = /^(?:docs?|developers?|dev|support|help|learn|kb|knowledge)\./i;
function officialRank(url: string, brands: string[]): number {
  if (!officialBrandOf(url, brands)) return 0;
  let host = '';
  try { host = new URL(url).hostname.toLowerCase(); } catch { /* ranked as plain official */ }
  const path = (() => { try { return new URL(url).pathname.toLowerCase(); } catch { return ''; } })();
  return DOCS_HOST.test(host) || /\/(?:docs?|documentation|developers?|guides?|help|learn)(?:\/|$)/.test(path) ? 2 : 1;
}

/** Stable re-order: the brands' docs, then their other pages, then everything else in its existing order. */
export function preferOfficial<T extends { url: string }>(hits: T[], brands: string[]): T[] {
  if (!brands.length) return hits;
  return hits.map((hit, i) => ({ hit, i, r: officialRank(hit.url, brands) }))
    .sort((a, b) => b.r - a.r || a.i - b.i)
    .map((x) => x.hit);
}

/** The maker's own documentation for a product the question names — on-topic by construction. */
export function isOfficialDocs(url: string, brands: string[]): boolean { return officialRank(url, brands) === 2; }

/** A maker's DOCUMENTATION page is among the hits (a case study or pricing page on their domain is not docs). */
export function hasOfficialDocsHit(hits: Array<{ url: string }>, brands: string[]): boolean {
  return hits.some((h) => officialRank(h.url, brands) === 2);
}

/** One extra query for a comparison whose first pass found no maker's DOCS page: ask for their documentation. */
export function officialDocsQuery(question: string): string | null {
  if (!isProductComparison(question)) return null;
  const phrases = productPhrases(question);
  return phrases.length ? `${phrases.join(' vs ')} official documentation` : null;
}

// ── WHAT AN OFFICIAL PAGE CAN SETTLE ──────────────────────────────────────────
// Live 2026-09-23: squareup.com and stripe.com were READ and then rejected ("nothing in it addressed the
// question") because the passage gate wants 60% of the QUESTION's words in one sentence — and a maker's
// pricing page never says "taco shop". What a maker's own page CAN settle in a comparison is a deciding
// attribute of its product: a price, rate or fee, or an explicit recommendation. Such a sentence, on the
// maker's own domain, touching at least one of the question's words, is evidence for the comparison.
const DECIDING_ATTRIBUTE = /\d+(?:\.\d+)?\s*%|[$€£]\s?\d|\d+\s?¢|\bper\s+(?:successful\s+)?(?:transaction|charge|swipe|payment|tap|dip|month|year|request|user)\b|\bfees?\b|\b(?:no|free|flat)\s+(?:monthly|setup|fee|rate)\b|\brecommend(?:s|ed)?\b|\bstart\s+new\s+projects\b|\b(?:is|are)\s+(?:now\s+)?(?:the\s+)?(?:recommended|preferred|default)\b/i;
// Embedded JSON-LD / escaped markup that page extraction let through (measured on squareup.com:
// `\u003Ca href=\\"…\\">See all processing rates` and `{"@type":"Question"`) is not a sentence.
const MARKUP_DEBRIS = /\\u00[0-9a-f]{2}|\\"|[{}]|"@type"|<\/?[a-z][^>]*>|&[a-z]+;/i;
export function officialPassageQualifies(sentence: string, questionTermCoverage: number): boolean {
  return DECIDING_ATTRIBUTE.test(sentence) && questionTermCoverage > 0 && !MARKUP_DEBRIS.test(sentence) && sentence.length <= 400;
}

/** Rank a qualifying official sentence: a concrete figure (%, ¢, $) beats a vague mention of "fees". */
export function officialPassageStrength(sentence: string, questionTermCoverage: number): number {
  let score = questionTermCoverage;
  if (/\d+(?:\.\d+)?\s*%|\d+\s?¢|[$€£]\s?\d/.test(sentence)) score += 2;
  if (/\bper\s+(?:successful\s+)?(?:transaction|charge|swipe|payment|tap|dip)\b/i.test(sentence)) score += 1;
  if (/\brecommend(?:s|ed)?\b|\bstart\s+new\s+projects\b/i.test(sentence)) score += 2;
  return score;
}

/**
 * Pricing cards render a figure and its unit as separate short lines — "2.9% + 30¢" / "per successful
 * transaction for domestic cards" on stripe.com — which the prose splitter drops (too short, no final
 * punctuation). On a maker's own page, join a figure line with the line that qualifies it into one statement.
 */
const FIGURE_LINE = /^(?:[$€£]\s?\d[\d,.]*|\d+(?:\.\d+)?\s*%|\d+\s?¢|free\b)[\s\S]{0,30}$/i;
export function officialFigureStatements(text: string): string[] {
  const lines = String(text || '').split(/\n+/).map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < lines.length - 1; i++) {
    const line = lines[i]!;
    const next = lines[i + 1]!;
    if (!FIGURE_LINE.test(line) || line.length > 40) continue;
    if (!/^(?:per|for|on|in|\+|plus|each|a\s|an\s|\/)/i.test(next) || next.length > 160) continue;
    out.push(`${line} ${next}`.replace(/[.!?]*$/, '.'));
  }
  return out;
}

/** The question's words minus the products' own names — what an official sentence must actually touch. */
export function nonProductTerms(terms: string[], question: string): string[] {
  const product = new Set(productPhrases(question).flatMap((p) => p.toLowerCase().split(/\s+/)));
  return terms.filter((t) => !product.has(t.toLowerCase()));
}
