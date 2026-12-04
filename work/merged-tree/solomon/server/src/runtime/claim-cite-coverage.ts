// CLAIM-LEVEL CITE COVERAGE — which of an answer's claims are actually cited, and by which source.
//
// The knowledge base already grounds an answer at the TOKEN level: guardrails/answer-grounding.ts
// pulls checkable specifics out of an answer and checks each against a FLATTENED corpus of every
// proven source, returning one supported/unsupported partition. That is the hallucination rail and it
// stays exactly where it is. What it does NOT do — and what full claim-level citation coverage needs —
// is three separate things this module adds, all in the sovereign-KB layer, none of them touching the
// rail:
//
//   1. CLAIM UNITS, NOT LOOSE TOKENS. Coverage is reported per CLAIM (a sentence/bullet the answer
//      asserts), so the operator can see "this sentence is cited, that one is not" rather than a bag
//      of specifics with no home.
//   2. TYPED CLAIMS. Each claim is classified numeric / temporal / entity / general, and the
//      claim→source binding uses TYPE-APPROPRIATE anchors: digit-equality for numbers (formatting
//      varies), month/year/date anchors for temporal claims (a first-class type, not folded into the
//      numeric bucket), and proper-noun / domain anchors for entities. Broadening the anchor set is the
//      "more claim types" the coverage gap called for.
//   3. PER-SOURCE BINDING + A COVERAGE FIELD. Each claim records WHICH sources cite it (citedBy) and a
//      per-claim `coverage` in [0,1] = the fraction of the claim's checkable anchors that appear in at
//      least one source. So an answer can report cited-vs-uncited claims, and how completely each cited
//      claim is backed — not merely "grounded / not".
//
// Deterministic and read-only: it never rewrites an answer and never invents a source. A claim with no
// checkable anchor (plain prose) is reported as `checkable:false` and is EXCLUDED from the coverage
// ratio, exactly as the rail returns NOT_APPLICABLE for specific-free answers — vague prose is handled
// by the confidence ceiling, not by a false "uncited" flag. No network, no model in the loop.

export type ClaimType = 'numeric' | 'temporal' | 'entity' | 'general';
export type ClaimAnchorKind = 'numeric' | 'temporal' | 'entity';

/** A checkable specific carried by a claim, tagged with the matching strategy to bind it to a source. */
export interface ClaimAnchor {
  kind: ClaimAnchorKind;
  /** The specific as written in the claim (for display). */
  value: string;
  /** Normalised comparison key: lowercased word for temporal-word/entity anchors. */
  norm: string;
  /** Digit key for numeric / year / date anchors (formatting-independent); '' for word anchors. */
  digits: string;
}

/** A source the coverage check may bind claims to. Only the text matters; id/label name it in citedBy. */
export interface ClaimCiteSource {
  id?: string;
  label?: string;
  /** Any of these supply the searchable text; the richest present is used. */
  text?: string;
  excerpt?: string;
  value?: string;
  detail?: string;
}

export interface ClaimCitation {
  /** The claim sentence/bullet, trimmed. */
  claim: string;
  /** Headline type: the most specific anchor kind the claim carries (numeric > temporal > entity). */
  type: ClaimType;
  /** Whether the claim carries at least one checkable anchor (general prose does not). */
  checkable: boolean;
  /** The claim's checkable anchors. */
  anchors: ClaimAnchor[];
  /** Anchors found in at least one source. */
  matchedAnchors: string[];
  /** Source ids/labels that cite (contain ≥1 of) this claim's anchors, in input order. */
  citedBy: string[];
  /** True when ≥1 anchor is cited by some source. */
  cited: boolean;
  /** True when EVERY checkable anchor is cited (coverage === 1). */
  fullyCited: boolean;
  /** matchedAnchors / anchors for a checkable claim; 0 for an uncited or uncheckable claim. */
  coverage: number;
}

export const CLAIM_CITE_COVERAGE_VERSION = 'claim-cite-coverage-v1' as const;

export interface ClaimCiteCoverageReport {
  schemaVersion: typeof CLAIM_CITE_COVERAGE_VERSION;
  claims: ClaimCitation[];
  /** Total claim units found. */
  totalClaims: number;
  /** Claims that carry ≥1 checkable anchor — the denominator for coverage. */
  checkableClaims: number;
  /** Checkable claims with ≥1 anchor cited by a source. */
  citedClaims: number;
  /** Checkable claims with NO anchor cited by any source — the honest "uncited" list count. */
  uncitedClaims: number;
  /** citedClaims / checkableClaims in [0,1]; 1 when nothing is checkable (nothing to cite). */
  coverage: number;
  /** False when the answer asserts no checkable specifics — coverage is not meaningful then. */
  applicable: boolean;
  /** Per-type tally over checkable claims (by headline type). */
  byType: Record<ClaimType, { total: number; cited: number }>;
  summaryPlain: string;
}

// Sentence-initial / structural tokens that read as proper nouns but assert nothing about the world.
// Kept deliberately close to the rail's list so the two surfaces agree on what is NOT an entity claim.
const NON_ENTITY_TOKENS = new Set([
  'the', 'this', 'that', 'these', 'those', 'there', 'their', 'they', 'them', 'then', 'than',
  'solomon', 'source', 'sources', 'evidence', 'proof', 'answer', 'summary', 'confidence',
  'and', 'but', 'for', 'from', 'with', 'without', 'into', 'about', 'over', 'under', 'between',
  'no', 'not', 'none', 'any', 'all', 'each', 'every', 'some', 'most', 'more', 'less',
  'local', 'online', 'internet', 'runtime', 'governed', 'next', 'first', 'second', 'third',
  'because', 'however', 'while', 'when', 'where', 'what', 'who', 'why', 'how', 'its',
  'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september',
  'october', 'november', 'december', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday',
  'saturday', 'sunday',
]);

// 'may' is deliberately absent: as a month it is indistinguishable from the ubiquitous modal verb
// ("prices may rise"), so admitting it would let an unrelated source "cite" a temporal claim on that
// one word. A real "May 2020" claim still binds on its YEAR anchor, so no genuine date is lost.
const MONTHS = new Set([
  'january', 'february', 'march', 'april', 'june', 'july', 'august',
  'september', 'october', 'november', 'december',
  'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec',
]);
const MONTH_CANON: Record<string, string> = {
  jan: 'january', feb: 'february', mar: 'march', apr: 'april', jun: 'june', jul: 'july',
  aug: 'august', sep: 'september', sept: 'september', oct: 'october', nov: 'november', dec: 'december',
};

/** Digits only — numbers as written vary (1,000 ↔ 1000 ↔ 1 000), so binding compares on digits alone. */
function digitsOnly(text: string): string {
  return String(text || '').replace(/[^0-9]/g, '');
}

/** Normalise for containment: lowercase, keep %/$/./- and word chars, collapse the rest to spaces. */
function normalise(text: string): string {
  return String(text || '')
    .toLowerCase()
    .replace(/[‐-―]/g, '-')
    .replace(/[^a-z0-9%$.\-\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanToken(token: string): string {
  return token.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');
}

/**
 * Split an answer into CLAIM UNITS — sentences and bullet lines. A period followed by whitespace is a
 * real sentence break; a decimal ("3.5") has no following space so numeric anchors stay intact. Newlines
 * and list markers also break claims so a bulleted answer is not read as one run-on claim.
 */
export function splitClaims(answer: string): string[] {
  return String(answer || '')
    .split(/(?<=[.!?])\s+|\n+/)
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim())
    .filter((line) => line.length > 0);
}

// A 4-digit run reads as a YEAR only inside a plausible range (1500–2099). This keeps a genuine quantity
// like "2400 units" out of the temporal bucket while catching real years. Documented heuristic, not a
// calendar: the failure mode is only mis-labelling a claim's headline TYPE, never a wrong cite binding
// (the digit anchor still binds either way).
function isYearDigits(digits: string): boolean {
  if (digits.length !== 4) return false;
  const n = Number(digits);
  return n >= 1500 && n <= 2099;
}

function pushAnchor(list: ClaimAnchor[], seen: Set<string>, anchor: ClaimAnchor): void {
  const key = `${anchor.kind}:${anchor.digits || anchor.norm}`;
  if (seen.has(key)) return;
  seen.add(key);
  list.push(anchor);
}

/**
 * Extract the claim's checkable anchors, bucketed by kind.
 *
 * TEMPORAL first (years, month names, ISO/numeric dates), so a bare year is not swallowed by the numeric
 * bucket — temporal is a first-class claim type here. NUMERIC next (percentages, money, multi-digit
 * quantities), skipping a bare-year token already taken as temporal. ENTITY last (proper nouns and
 * domains), skipping the sentence-initial word so an ordinary leading capital is not mistaken for a name.
 */
export function extractClaimAnchors(claim: string): ClaimAnchor[] {
  const text = String(claim || '');
  const anchors: ClaimAnchor[] = [];
  const seen = new Set<string>();
  const temporalYearDigits = new Set<string>();

  // ── TEMPORAL ──
  // ISO dates and numeric dates first (their digit key is the whole date).
  for (const m of text.matchAll(/\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g)) {
    const raw = m[0];
    const digits = digitsOnly(raw);
    if (digits.length >= 4) pushAnchor(anchors, seen, { kind: 'temporal', value: raw, norm: raw.toLowerCase(), digits });
  }
  // Quarters (Q1 2024) — anchor on the year digits.
  for (const m of text.matchAll(/\bQ[1-4]\s?(\d{4})\b/gi)) {
    const digits = digitsOnly(m[1]);
    if (isYearDigits(digits)) { temporalYearDigits.add(digits); pushAnchor(anchors, seen, { kind: 'temporal', value: m[0], norm: m[0].toLowerCase(), digits }); }
  }
  // Bare years in range.
  for (const m of text.matchAll(/\b(1[5-9]\d{2}|20\d{2})\b/g)) {
    const digits = m[1];
    if (isYearDigits(digits)) { temporalYearDigits.add(digits); pushAnchor(anchors, seen, { kind: 'temporal', value: m[1], norm: m[1], digits }); }
  }
  // Month names.
  for (const m of text.matchAll(/\b([A-Za-z]{3,9})\b/g)) {
    const lower = m[1].toLowerCase();
    if (MONTHS.has(lower)) {
      const canon = MONTH_CANON[lower] ?? lower;
      pushAnchor(anchors, seen, { kind: 'temporal', value: m[1], norm: canon, digits: '' });
    }
  }

  // ── NUMERIC ── (percentages, money, and multi-digit quantities), excluding bare years already temporal.
  for (const m of text.matchAll(/\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b|\b\d+(?:\.\d+)?%|\$\s?\d[\d,.]*|\b\d{2,}(?:\.\d+)?\b/g)) {
    const raw = m[0].trim();
    const digits = digitsOnly(raw);
    if (digits.length < 2) continue;
    // A bare 4-digit token that is a year already lives in the temporal bucket; don't double-count it as
    // a quantity. A percentage/money/comma-grouped number is numeric even if its digits look year-like.
    const bareYearToken = /^\d{4}$/.test(raw) && isYearDigits(digits) && temporalYearDigits.has(digits);
    if (bareYearToken) continue;
    pushAnchor(anchors, seen, { kind: 'numeric', value: raw, norm: raw.toLowerCase(), digits });
  }

  // ── ENTITY ── (proper nouns mid-sentence, and domains).
  for (const m of text.matchAll(/\b(?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s)]*)?/gi)) {
    const raw = m[0].trim();
    if (/\.[a-z]{2,}/i.test(raw) && !/^\d+(?:\.\d+)+$/.test(raw)) {
      pushAnchor(anchors, seen, { kind: 'entity', value: raw, norm: normalise(raw), digits: '' });
    }
  }
  const words = text.trim().split(/\s+/);
  // Group consecutive capitalised words into one entity phrase ("New York", "United Nations"), skipping
  // word 0 (sentence-initial capital). A phrase binds only when the source carries the WHOLE phrase, so a
  // source that mentions only "York" does not falsely cite "New York".
  let run: string[] = [];
  const flush = () => {
    if (run.length === 0) return;
    const phrase = run.join(' ');
    const norm = normalise(phrase);
    if (norm.replace(/[^a-z0-9]/g, '').length >= 3) {
      pushAnchor(anchors, seen, { kind: 'entity', value: phrase, norm, digits: '' });
    }
    run = [];
  };
  words.forEach((word, index) => {
    const bare = word.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '');
    const isProper = index > 0 && /^[A-Z][a-zA-Z'’-]*[a-zA-Z0-9]$/.test(bare) && bare.length >= 3
      && !NON_ENTITY_TOKENS.has(bare.toLowerCase());
    if (isProper) run.push(bare);
    else flush();
  });
  flush();

  return anchors;
}

/** The headline type: the most specific anchor kind present (numeric > temporal > entity), else general. */
export function classifyClaim(anchors: ClaimAnchor[]): ClaimType {
  if (anchors.some((a) => a.kind === 'numeric')) return 'numeric';
  if (anchors.some((a) => a.kind === 'temporal')) return 'temporal';
  if (anchors.some((a) => a.kind === 'entity')) return 'entity';
  return 'general';
}

interface NormalizedSource {
  id: string;
  norm: string;
  paddedNorm: string;
  tokens: Set<string>;
  digitTokens: Set<string>;
}

function sourceText(source: ClaimCiteSource): string {
  return String(source.text || source.excerpt || source.value || source.detail || '');
}

function normalizeSource(source: ClaimCiteSource, index: number): NormalizedSource {
  const norm = normalise(sourceText(source));
  const rawTokens = norm.split(' ').map(cleanToken).filter(Boolean);
  const tokens = new Set(rawTokens);
  const digitTokens = new Set<string>();
  for (const token of rawTokens) {
    const d = digitsOnly(token);
    if (d.length >= 2) digitTokens.add(d);
  }
  const id = String(source.id || source.label || '').trim() || `source-${index + 1}`;
  return { id, norm, paddedNorm: ` ${norm} `, tokens, digitTokens };
}

/** Does this source cite this anchor? Digit anchors match on digit-equality; word/phrase anchors on the
 *  source carrying the whole normalised token/phrase. */
function sourceCitesAnchor(source: NormalizedSource, anchor: ClaimAnchor): boolean {
  if (anchor.digits.length >= 2) return source.digitTokens.has(anchor.digits);
  if (!anchor.norm) return false;
  if (anchor.norm.includes(' ')) return source.paddedNorm.includes(` ${anchor.norm} `);
  return source.tokens.has(anchor.norm);
}

/** Bind ONE claim to the sources: which anchors matched, which sources cite it, and its coverage. */
export function bindClaim(claim: string, sources: NormalizedSource[]): ClaimCitation {
  const anchors = extractClaimAnchors(claim);
  const type = classifyClaim(anchors);
  const checkable = anchors.length > 0;
  const matchedAnchors: string[] = [];
  const matchedKeys = new Set<string>();
  const citedBy: string[] = [];

  for (const source of sources) {
    let sourceCitesThisClaim = false;
    for (const anchor of anchors) {
      if (!sourceCitesAnchor(source, anchor)) continue;
      sourceCitesThisClaim = true;
      const key = anchor.digits || anchor.norm;
      if (!matchedKeys.has(key)) { matchedKeys.add(key); matchedAnchors.push(anchor.value); }
    }
    if (sourceCitesThisClaim) citedBy.push(source.id);
  }

  const coverage = checkable ? matchedAnchors.length / anchors.length : 0;
  return {
    claim: claim.trim(),
    type,
    checkable,
    anchors,
    matchedAnchors,
    citedBy,
    cited: matchedAnchors.length > 0,
    fullyCited: checkable && coverage === 1,
    coverage,
  };
}

/**
 * Build the claim-level cite-coverage report for an answer against its sources.
 *
 * The coverage ratio is over CHECKABLE claims only, so plain prose never drags the number down — the
 * same judgement the rail makes when it returns NOT_APPLICABLE for a specific-free answer.
 */
export function buildClaimCiteCoverage(
  answer: string,
  sources: ClaimCiteSource[] | null | undefined,
): ClaimCiteCoverageReport {
  const normalized = (Array.isArray(sources) ? sources : []).map(normalizeSource);
  const claims = splitClaims(answer).map((claim) => bindClaim(claim, normalized));

  const byType: Record<ClaimType, { total: number; cited: number }> = {
    numeric: { total: 0, cited: 0 },
    temporal: { total: 0, cited: 0 },
    entity: { total: 0, cited: 0 },
    general: { total: 0, cited: 0 },
  };
  let checkableClaims = 0;
  let citedClaims = 0;
  for (const claim of claims) {
    byType[claim.type].total += 1;
    if (claim.cited) byType[claim.type].cited += 1;
    if (!claim.checkable) continue;
    checkableClaims += 1;
    if (claim.cited) citedClaims += 1;
  }
  const uncitedClaims = checkableClaims - citedClaims;
  const applicable = checkableClaims > 0;
  const coverage = applicable ? citedClaims / checkableClaims : 1;

  const summaryPlain = applicable
    ? `${citedClaims} of ${checkableClaims} checkable claim(s) are cited by a retrieved source; ${uncitedClaims} uncited.`
    : 'The answer asserts no checkable claims — nothing here can be bound to a source.';

  return {
    schemaVersion: CLAIM_CITE_COVERAGE_VERSION,
    claims,
    totalClaims: claims.length,
    checkableClaims,
    citedClaims,
    uncitedClaims,
    coverage,
    applicable,
    byType,
    summaryPlain,
  };
}

/**
 * The DISCLOSURE an answer carries when checkable claims went uncited — the claim-level companion to the
 * rail's token-level disclosure. Null when every checkable claim is cited (or none is checkable), so a
 * fully-backed answer adds no noise.
 */
export function claimCoverageDisclosure(report: ClaimCiteCoverageReport): string | null {
  if (!report.applicable || report.uncitedClaims === 0) return null;
  const uncited = report.claims
    .filter((claim) => claim.checkable && !claim.cited)
    .map((claim) => (claim.claim.length > 100 ? `${claim.claim.slice(0, 97)}…` : claim.claim));
  const named = uncited.slice(0, 4).join(' | ');
  const more = uncited.length > 4 ? ` (+${uncited.length - 4} more)` : '';
  return `UNCITED CLAIMS — ${report.uncitedClaims} of ${report.checkableClaims} checkable claim(s) have no `
    + `retrieved source citing their specifics: ${named}${more}. Treat these as unconfirmed.`;
}
