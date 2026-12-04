// EVIDENCE RECEIPT — what Solomon actually did, instead of a confidence score.
//
// This file previously implemented a "scientific method" scaffold that classified
// each retrieved passage as SUPPORTS / CONTRADICTS / QUALIFIES / NEUTRAL by regex,
// counted them, and emitted a confidence float. An adversarial review killed it,
// and running the old classifier over realistic sentences proved the review right:
//
//   "most effective lever a restaurant has on margin, BUT phase it in"  -> CONTRADICTS
//   "Analysts WARN operators who hold prices flat will not survive"     -> CONTRADICTS
//   "HOWEVER, a study of 1,200 venues found no churn effect"            -> CONTRADICTS
//   "Our platform helps you INCREASE margins"  (vendor marketing)       -> SUPPORTS
//   "This PROVEN BEST PRACTICE is highly EFFECTIVE and WORKS"  (spam)   -> SUPPORTS
//
// The caution lexicon (however / but / warns / risk) is the vocabulary of careful
// trade writing. The support lexicon (proven / effective / works / best practice)
// is verbatim marketing copy. So the classifier was ANTI-CORRELATED with source
// quality: it rewarded the worst sources and penalised the best. The middle three
// are outright inversions — all argue FOR raising prices.
//
// ── WHY NOT JUST WEIGHT IT BETTER ────────────────────────────────────────────
//
// Because no arithmetic repairs an inverted signal; it inherits it. And a
// likelihood ratio is P(E|H)/P(E|~H), which is undefined for a function that
// never receives H — the old classifyStance took only the passage, never the
// question. Replacing "3 for, 1 against" with "posterior odds 4.7:1" would have
// destroyed the one honest property the count still had: that it was visibly a
// tally the operator could audit. Log-odds is unbounded, so six passages can
// express 14,000:1 — a certainty the input can never support — and it hides the
// tally behind arithmetic no founder can check.
//
// ── WHAT REPLACES IT ─────────────────────────────────────────────────────────
//
// A RECEIPT. Every field is a fact I can defend under challenge: how many
// pages it fetched, how many DISTINCT registrable domains those were, whether it
// searched for counter-evidence, which passages carry a checkable figure. No score.
//
// Three rules carry most of the value:
//
//   1. Promotional language may only ever DOWNGRADE a source. It can never count
//      toward support, because that is exactly the inversion above.
//   2. The only sound contradiction detection over plain text is two passages
//      asserting materially different figures for the same quantity. Rhetorical
//      polarity is not disagreement.
//   3. "None of the sources contradict it" is BANNED unless a counter-search
//      actually ran. Not having looked is not evidence of absence, and printing
//      it as though it were is the most dangerous sentence this file can emit.

import type { GroundingResult, GroundedPassage } from './grounded-answer.js';
import { domainSettlementTests, domainPitfalls, matchDomain } from './domain-frameworks.js';
import { parseSuperlativeAsk, superlativeAffinity } from './superlative-question.js';

/**
 * What a passage's WORDING is, which is all a regex can honestly detect. This is
 * deliberately NOT called a stance: it says nothing about whether the passage
 * supports or opposes the question, and it is never aggregated.
 */
export type RhetoricalRegister =
  | 'PROMOTIONAL_LANGUAGE'
  | 'CAUTION_LANGUAGE'
  | 'CONDITIONAL_LANGUAGE'
  | 'PLAIN';

export interface ReadPassage {
  text: string;
  source: string;
  url: string;
  /** TRUE when found by searching for the case AGAINST. */
  fromCounterSearch: boolean;
  register: RhetoricalRegister;
  /** Why it was labelled that way, so the operator can disagree with the reading. */
  registerNote: string;
  /** TRUE when the passage contains a figure, which is checkable. */
  carriesFigure: boolean;
}

export interface NumericConflict {
  quantity: string;
  left: { value: number; unit: string; text: string; url: string };
  right: { value: number; unit: string; text: string; url: string };
}

export interface EvidenceReceipt {
  pagesFetched: number;
  /** Distinct REGISTRABLE DOMAINS, not distinct URLs. Three pages on one site
   *  are one source; three sites syndicating one wire story look like three and
   *  are not, which is why this is reported alongside, never as corroboration. */
  distinctDomains: number;
  domains: string[];
  passagesKept: number;
  passagesWithFigures: number;
  promotionalPassages: number;
  /** The truncation policy, so a count is never mistaken for a sample size. */
  truncationPolicy: string;
  /** Whether Solomon actually looked for evidence AGAINST the proposition. */
  searchedForCounterEvidence: boolean;
  /** The hostile queries actually issued. */
  counterQueries: string[];
  /** How many passages came from looking for problems. */
  counterFindings: number;
  /** Counter-search results discarded as off-topic before reading. */
  counterHitsRejected: number;
  /** Plain description of weak sources in the mix. Empty when all are solid. */
  sourceMix: string;
  searchProvider: string;
}

export interface ReasonedAnswer {
  method: 'EVIDENCE_RECEIPT_V2';
  question: string;
  hypothesis: string;
  wouldSettleIt: string[];
  passages: ReadPassage[];
  receipt: EvidenceReceipt;
  /** The only contradictions this can soundly detect. */
  numericConflicts: NumericConflict[];
  /** A plain statement of what was done. Contains NO score. */
  standing: string;
  wouldChangeIt: string[];
  unknowns: string[];
}

// ── Register detection ───────────────────────────────────────────────────────

/**
 * Marketing vocabulary. Its ONLY effect is to downgrade — it can never count as
 * support. This is the exact inversion that killed the previous design.
 */
// NOTE: bare "effective" is deliberately NOT here. "the most effective lever on
// margin" is ordinary analytical writing, and flagging it as marketing would be
// the same inversion in the opposite direction. Only marketing COLLOCATIONS count.
const PROMOTIONAL = /\b(?:proven|best practice|highly effective|works for (?:every|all|any)|guarantee(?:d|s)?|revolutionary|game[- ]chang\w+|trusted by|industry[- ]leading|seamless|effortless|supercharge|unlock (?:your|the|higher|more))\b/i;

const CAUTION = /\b(?:however|although|despite|nevertheless|warn(?:s|ed|ing)?|caution(?:s|ed)?|risk(?:s|y)?|backfire|pitfall|mistake)\b/i;

const CONDITIONAL = /\b(?:depends on|varies|only if|unless|provided that|in some cases|context[- ]dependent)\b/i;

export function detectRhetoricalRegister(passage: string): { register: RhetoricalRegister; note: string } {
  const text = String(passage ?? '');
  const promo = PROMOTIONAL.exec(text);
  if (promo) {
    return {
      register: 'PROMOTIONAL_LANGUAGE',
      note: `marketing vocabulary ("${promo[0]}") — a reason for MORE suspicion of this source, not less`,
    };
  }
  const caution = CAUTION.exec(text);
  if (caution) {
    return {
      register: 'CAUTION_LANGUAGE',
      note: `hedged or cautionary wording ("${caution[0]}") — typical of careful writing, and NOT a sign the passage disagrees with you`,
    };
  }
  const conditional = CONDITIONAL.exec(text);
  if (conditional) {
    return { register: 'CONDITIONAL_LANGUAGE', note: `states a condition ("${conditional[0]}")` };
  }
  return { register: 'PLAIN', note: 'plain declarative wording' };
}

// ── Figures, and the only sound conflict detection ───────────────────────────

// Two orders, because currency SYMBOLS precede the number ("$250") while every
// other unit follows it ("40%", "250 bps"). Matching only one order silently
// dropped every price from the evidence.
const SUFFIX_UNIT = String.raw`(-?\d+(?:\.\d+)?)\s*(%|percent|per cent|dollars?|usd|bps|basis points)`;
const PREFIX_CURRENCY = String.raw`(?:\$|usd\s*)(-?\d+(?:\.\d+)?)`;

export function carriesFigure(text: string): boolean {
  const source = String(text ?? '');
  return new RegExp(SUFFIX_UNIT, 'i').test(source) || new RegExp(PREFIX_CURRENCY, 'i').test(source);
}

function normaliseUnit(raw: string): string {
  const u = raw.toLowerCase();
  if (u === '%' || u.startsWith('percent') || u === 'per cent') return '%';
  if (u === '$' || u.startsWith('dollar') || u === 'usd') return 'USD';
  if (u === 'bps' || u.startsWith('basis')) return 'bps';
  return u;
}

export interface ExtractedFigure { value: number; unit: string }

export function extractFigures(text: string): ExtractedFigure[] {
  const source = String(text ?? '');
  const found: Array<{ index: number; figure: ExtractedFigure }> = [];

  const suffix = new RegExp(SUFFIX_UNIT, 'gi');
  let m: RegExpExecArray | null;
  while ((m = suffix.exec(source))) {
    const value = Number(m[1]);
    if (Number.isFinite(value)) found.push({ index: m.index, figure: { value, unit: normaliseUnit(m[2] ?? '') } });
  }

  const prefix = new RegExp(PREFIX_CURRENCY, 'gi');
  while ((m = prefix.exec(source))) {
    const value = Number(m[1]);
    // Skip anything already captured by the suffix pass, so "$250 dollars" is
    // one figure rather than two.
    if (Number.isFinite(value) && !found.some((f) => Math.abs(f.index - m!.index) < 4)) {
      found.push({ index: m.index, figure: { value, unit: 'USD' } });
    }
  }

  // Reading order, so the output matches how the passage reads.
  return found.sort((a, b) => a.index - b.index).map((f) => f.figure);
}

/**
 * The ONLY contradiction this system can soundly detect: two passages asserting
 * materially different figures in the same unit. Anything else — one source
 * hedging while another does not — requires reading comprehension this does not
 * have, and calling it disagreement would be inventing a finding.
 */
export function findNumericConflicts(passages: ReadPassage[], toleranceRatio = 0.5): NumericConflict[] {
  const byUnit = new Map<string, Array<{ value: number; passage: ReadPassage }>>();
  for (const passage of passages) {
    for (const figure of extractFigures(passage.text)) {
      const list = byUnit.get(figure.unit) ?? [];
      list.push({ value: figure.value, passage });
      byUnit.set(figure.unit, list);
    }
  }

  const conflicts: NumericConflict[] = [];
  for (const [unit, entries] of byUnit) {
    for (let i = 0; i < entries.length; i += 1) {
      for (let j = i + 1; j < entries.length; j += 1) {
        const a = entries[i]!;
        const b = entries[j]!;
        // Two figures on the SAME page are not a disagreement between sources.
        if (a.passage.url === b.passage.url) continue;
        const larger = Math.max(Math.abs(a.value), Math.abs(b.value));
        if (larger === 0) continue;
        if (Math.abs(a.value - b.value) / larger < toleranceRatio) continue;
        conflicts.push({
          quantity: unit,
          left: { value: a.value, unit, text: a.passage.text, url: a.passage.url },
          right: { value: b.value, unit, text: b.passage.text, url: b.passage.url },
        });
      }
    }
  }
  return conflicts;
}

// ── Provenance ───────────────────────────────────────────────────────────────

const MULTI_PART_TLD = /\.(?:co|com|org|net|gov|ac|edu)\.[a-z]{2}$/i;

/**
 * The registrable domain, so three pages on one site count as ONE source.
 * Approximate by design — a full public-suffix list is not warranted here, and
 * the number is reported as provenance, never used to manufacture corroboration.
 */
export function registrableDomain(url: string): string {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
    const parts = host.split('.');
    const take = MULTI_PART_TLD.test(host) ? 3 : 2;
    return parts.length <= take ? host : parts.slice(-take).join('.');
  } catch {
    return '';
  }
}

// ── Framing ──────────────────────────────────────────────────────────────────

export function toHypothesis(question: string): string {
  const text = String(question ?? '').trim().replace(/\?+$/, '');
  const shouldMatch = /^should\s+(?:i|we|you)\s+(.+)$/i.exec(text);
  if (shouldMatch) return `Doing this is the right move: ${shouldMatch[1]!.trim()}.`;
  const whatIsMatch = /^what(?:'s| is| are)\s+(?:a\s+|the\s+)?(.+)$/i.exec(text);
  if (whatIsMatch) return `There is a definite, sourceable answer for ${whatIsMatch[1]!.trim()}.`;
  const howMatch = /^how\s+(?:do|does|can|should)\s+(?:i|we|you)\s+(.+)$/i.exec(text);
  if (howMatch) return `There is an established method to ${howMatch[1]!.trim()}.`;
  return `There is a defensible, evidence-backed answer to: ${text}.`;
}

export function whatWouldSettleIt(question: string): string[] {
  // A matched domain replaces the generic tests entirely. "Your contribution
  // margin per cover" is a question the operator can go and answer; "reported
  // outcomes from operators who did it" is not.
  const domainTests = domainSettlementTests(question);
  if (domainTests.length > 0) {
    return [...domainTests, 'Your own numbers, which override every general figure above'];
  }

  const text = String(question ?? '').toLowerCase();
  const tests: string[] = [];
  if (/\b(?:should|worth|better|best)\b/.test(text)) {
    tests.push('Reported outcomes from operators who actually did it, not advice about doing it');
    tests.push('A documented case where it went wrong, and why');
  }
  if (/\b(?:margin|price|cost|profit|revenue|percent|%|rate)\b/.test(text)) {
    tests.push('The same figure from two sources that did not copy each other');
    tests.push('The conditions the figure assumes — margins rarely transfer between businesses');
  }
  if (/\b(?:how|method|process|steps)\b/.test(text)) {
    tests.push('A described procedure that two independent sources agree on');
  }
  if (tests.length === 0) {
    tests.push('A statement from a source that is not selling the thing being asked about');
  }
  tests.push('Your own numbers, which override every general figure above');
  return tests;
}

// ── The receipt ──────────────────────────────────────────────────────────────

export interface ReasonOptions {
  /** Set TRUE only when a genuine counter-search was performed. */
  searchedForCounterEvidence?: boolean;
  truncationPolicy?: string;
}

export function reason(question: string, grounding: GroundingResult, options: ReasonOptions = {}): ReasonedAnswer {
  const hypothesis = toHypothesis(question);
  const wouldSettleIt = whatWouldSettleIt(question);
  // Driven by what the grounding pass ACTUALLY did, not by a caller's claim.
  const searchedForCounterEvidence = options.searchedForCounterEvidence
    ?? (grounding.grounded && grounding.searchedForCounterEvidence === true);
  const truncationPolicy = options.truncationPolicy ?? 'at most 2 passages per page, across at most 3 pages';

  if (!grounding.grounded) {
    return {
      method: 'EVIDENCE_RECEIPT_V2',
      question, hypothesis, wouldSettleIt,
      passages: [],
      receipt: {
        pagesFetched: 0, distinctDomains: 0, domains: [], passagesKept: 0,
        passagesWithFigures: 0, promotionalPassages: 0, truncationPolicy,
        searchedForCounterEvidence: false, counterQueries: [], counterFindings: 0, counterHitsRejected: 0, sourceMix: '', searchProvider: 'none',
      },
      numericConflicts: [],
      standing: `I have nothing to go on. ${grounding.reason}`,
      wouldChangeIt: ['Any readable source that addresses the question.'],
      unknowns: ['Everything — no evidence was gathered, so nothing here is established.'],
    };
  }

  const passages: ReadPassage[] = grounding.passages.map((p: GroundedPassage) => {
    const { register, note } = detectRhetoricalRegister(p.text);
    return {
      text: p.text, source: p.title || p.url, url: p.url,
      fromCounterSearch: p.fromCounterSearch === true,
      register, registerNote: note, carriesFigure: carriesFigure(p.text),
    };
  });

  const domains = [...new Set(passages.map((p) => registrableDomain(p.url)).filter(Boolean))];
  const promotional = passages.filter((p) => p.register === 'PROMOTIONAL_LANGUAGE');
  const withFigures = passages.filter((p) => p.carriesFigure);
  const numericConflicts = findNumericConflicts(passages);

  const receipt: EvidenceReceipt = {
    pagesFetched: grounding.sources.length,
    distinctDomains: domains.length,
    domains,
    passagesKept: passages.length,
    passagesWithFigures: withFigures.length,
    promotionalPassages: promotional.length,
    truncationPolicy,
    searchedForCounterEvidence,
    counterQueries: grounding.counterQueries ?? [],
    counterFindings: passages.filter((p) => p.fromCounterSearch).length,
    counterHitsRejected: grounding.counterHitsRejected ?? 0,
    sourceMix: grounding.sourceMix ?? '',
    searchProvider: grounding.searchProvider,
  };

  // A statement of what was DONE. No score, no verdict on the proposition.
  const parts: string[] = [];
  parts.push(
    `I read ${receipt.pagesFetched} page(s) across ${receipt.distinctDomains} distinct site(s) and kept ${receipt.passagesKept} passage(s) — ${truncationPolicy}, so that count describes my search, not the state of the evidence.`,
  );
  if (receipt.distinctDomains < 2) {
    parts.push('Everything below comes from a single site, so nothing here is corroborated.');
  }
  // What the evidence is MADE of, before anything about what it says.
  if (receipt.sourceMix) parts.push(receipt.sourceMix);
  if (promotional.length > 0) {
    parts.push(`${promotional.length} passage(s) are written in marketing language, which is a reason for MORE suspicion of those sources, not less.`);
  }
  if (withFigures.length === 0) {
    parts.push('No passage carried a checkable figure, so there is nothing here you could test against your own numbers.');
  }
  if (numericConflicts.length > 0) {
    parts.push(`${numericConflicts.length} pair(s) of sources give materially different figures for the same quantity — that disagreement is the finding.`);
  }
  // The banned sentence, made impossible: absence of counter-evidence may only be
  // reported when a counter-search actually ran.
  if (searchedForCounterEvidence) {
    // Only name the queries when there are some; an empty dash pair reads as a
    // formatting fault and, worse, claims a search without saying what it was.
    const queries = receipt.counterQueries.length > 0
      ? ` — ${receipt.counterQueries.map((q) => `"${q}"`).join(' and ')} —`
      : '';
    const queryCount = receipt.counterQueries.length;
    const restsOn = queryCount > 0 ? `, though it rests on ${queryCount} quer${queryCount === 1 ? 'y' : 'ies'}` : '';
    if (receipt.counterFindings > 0) {
      parts.push(`I also searched specifically for evidence against this${queries} and ${receipt.counterFindings} of the passages above came from that search.`);
    } else if (receipt.counterHitsRejected > 0) {
      // CRITICAL DISTINCTION: discarding off-topic results is NOT the same as
      // finding no counter-evidence, and claiming the latter would be a lie.
      parts.push(`I searched specifically for evidence against this${queries} but the ${receipt.counterHitsRejected} result(s) it returned were about other subjects, so I discarded them. That is NOT the same as finding no case against this: the counter-search did not work here.`);
    } else {
      parts.push(`I also searched specifically for evidence against this${queries} and the search returned nothing arguing the other way. That is a real absence rather than an unexamined one${restsOn}.`);
    }
  } else {
    parts.push('I did NOT search for evidence against this — I searched your question as you asked it, which tends to return sources that already agree. Absence of disagreement above means nothing.');
  }

  const unknowns: string[] = [];
  if (receipt.distinctDomains < 2) unknowns.push('Whether any independent source agrees — only one site was read.');
  if (!searchedForCounterEvidence) unknowns.push('What the strongest case against this would be. It was not looked for.');
  if (numericConflicts.length > 0) unknowns.push('Which of the conflicting figures applies to a business like yours.');
  unknowns.push('Your own numbers. No source read here knows your costs, margins or customers.');
  // Known traps in this domain, named so they are not discovered the hard way.
  for (const pitfall of domainPitfalls(question).slice(0, 2)) {
    unknowns.push(`Whether you are hitting a known trap here: ${pitfall}`);
  }

  const wouldChangeIt: string[] = [];
  if (numericConflicts.length > 0) {
    const c = numericConflicts[0]!;
    wouldChangeIt.push(`Resolving which figure is right: ${c.left.value}${c.left.unit} vs ${c.right.value}${c.right.unit}.`);
  }
  if (!searchedForCounterEvidence) wouldChangeIt.push('Searching for the case against this, which has not been done.');
  wouldChangeIt.push('Your actual figures, which override general guidance.');

  return {
    method: 'EVIDENCE_RECEIPT_V2',
    question, hypothesis, wouldSettleIt,
    passages, receipt, numericConflicts,
    standing: parts.join(' '),
    wouldChangeIt, unknowns,
  };
}

function truncate(text: string, max = 200): string {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1)}…`;
}

/** Render the receipt. Every line is a fact about what was done or what was read. */
export function renderReasoning(result: ReasonedAnswer): string {
  const lines: string[] = [];
  lines.push(result.standing);
  lines.push('');

  if (result.passages.length > 0) {
    lines.push('What the sources said:');
    for (const p of result.passages) {
      // The badge describes the WORDING, never a stance toward the question.
      const badge = p.register === 'PROMOTIONAL_LANGUAGE' ? 'MARKETING LANGUAGE'
        : p.register === 'CAUTION_LANGUAGE' ? 'HEDGED WORDING'
          : p.register === 'CONDITIONAL_LANGUAGE' ? 'CONDITIONAL'
            : p.carriesFigure ? 'HAS A FIGURE' : 'PLAIN';
      const origin = p.fromCounterSearch ? ' (found when looking for problems)' : '';
      lines.push(`  [${badge}]${origin} "${truncate(p.text)}"`);
      lines.push(`         — ${p.source} (${p.url})`);
    }
    lines.push('');
  }

  if (result.numericConflicts.length > 0) {
    lines.push('Sources that disagree on a number:');
    for (const c of result.numericConflicts) {
      lines.push(`  • ${c.left.value}${c.left.unit} (${registrableDomain(c.left.url)}) vs ${c.right.value}${c.right.unit} (${registrableDomain(c.right.url)})`);
    }
    lines.push('');
  }

  lines.push('What would change this:');
  for (const w of result.wouldChangeIt) lines.push(`  • ${w}`);
  lines.push('');
  lines.push('Still unknown:');
  for (const u of result.unknowns) lines.push(`  • ${u}`);
  lines.push('');
  lines.push('What would settle it:');
  for (const t of result.wouldSettleIt) lines.push(`  • ${t}`);
  return lines.join('\n');
}

// ── EXTRACTIVE CITATION-BOUND COMPOSER ───────────────────────────────────────
// renderReasoning above emits a RECEIPT (quotes + what-would-settle-it), never a
// direct answer. This composes one — STRICTLY from the passages the reasoner already
// accepted. Every sentence is a VERBATIM span taken from a passage and carries an
// inline [n] marker bound to that passage's source; nothing is invented and no claim
// is uncited. It returns null when there is nothing accepted to compose from, so the
// honest receipt / NOT_GROUNDED path is left untouched (fail-closed, additive).
export interface AnswerCitation {
  n: number;
  source: string;
  url: string;
}
export interface ComposedAnswer {
  answer: string;
  citations: AnswerCitation[];
}

// QA-LITE ANSWER AFFINITY — bias the LEAD toward the passage that actually ANSWERS the question,
// not merely the most keyword-similar one. "Who won the 2022 World Cup" is most-SIMILAR to
// "The 2022 FIFA World Cup was the 22nd…" (verbatim query overlap), yet the ANSWER lives in
// "…Argentina won…". Detect the question's WH-answer type and reward a span that carries that
// answer SHAPE — a result/identity verb + a candidate entity NOT already in the question, a number
// for a measurement, a date for "when", a place for "where". Returns 0 for anything without a clear
// WH type, so composeRank (figure-bearing plain first) is unchanged for advice/opinion/generic
// questions — including the composer's own tests, whose question is a bare "q".
// Capitalized words that are NOT entities even when they open a sentence — determiners, pronouns,
// conjunctions, prepositions, and WH-words. Used to keep sentence-initial function words from being
// mistaken for the "new" named answer content that drives answer-affinity.
const NON_ENTITY_CAPITALS = new Set<string>([
  'the', 'a', 'an', 'this', 'that', 'these', 'those', 'it', 'its', 'their', 'they', 'his', 'her', 'our',
  'your', 'we', 'you', 'in', 'on', 'at', 'of', 'for', 'and', 'but', 'or', 'as', 'by', 'to', 'from',
  'with', 'when', 'where', 'what', 'which', 'who', 'how', 'why', 'while', 'after', 'before', 'during',
  'there', 'here', 'both', 'each', 'some', 'many', 'most', 'according',
]);

const NUM = String.raw`\b\d[\d,.]*\s*[-\u2013]?\s*`;
const DIMENSIONS: Array<{ asks: RegExp; unit: RegExp; word: RegExp }> = [
  { // length / height / distance
    asks: /\bhow\s+(tall|high|deep|long|far|wide)\b|\b(height|elevation|altitude|distance|length|depth|width|tallest|highest|longest|deepest|widest)\b/,
    unit: new RegExp(String.raw`${NUM}(?:m|metres?|meters?|ft|feet|foot|km|kilometres?|kilometers?|mi|miles?|cm|mm|inches|in|yards?|storeys?|stories)\b`, 'i'),
    // Filled per question by askedDimension: "how tall" wants tall/height, not "28 feet DEEP".
    word: /(?!)/,
  },
  { // mass
    asks: /\bhow\s+heavy\b|\bweigh(s|t)?\b/,
    unit: new RegExp(String.raw`${NUM}(?:kg|kilograms?|g|grams?|lbs?|pounds?|tons?|tonnes?|t)\b`, 'i'),
    word: /\b(weigh|weighs|weight|mass|heavy)\b/,
  },
  { // money
    asks: /\bhow\s+much\b.*\b(cost|price|pay|charge|worth|fee)|\b(price|cost|fee)\b/,
    unit: /(?:[$\u20ac\u00a3]\s?\d|\b\d[\d,.]*\s*(?:usd|dollars?|euros?|pounds?|cents?)\b|\b\d[\d,.]*\s*(?:million|billion)\s+(?:dollars|usd))/i,
    word: /\b(cost|costs|price|priced|fee|charges?|worth)\b/,
  },
  { // count / population
    asks: /\bhow\s+many\b|\b(population|number\s+of)\b/,
    unit: /\b\d{1,3}(?:,\d{3})+\b|\b\d[\d,.]*\s*(?:million|billion|thousand|hundred)\b|\b\d+\s+(?:people|residents|inhabitants|members|employees|units)\b/i,
    word: /\b(population|residents|inhabitants|people|total|number|counted|estimated)\b/,
  },
  { // speed — "what is the speed of light" was scored like any sentence with a name in it (2026-10-18)
    asks: /\bhow\s+fast\b|\b(speed|velocity)\b/,
    unit: new RegExp(String.raw`${NUM}(?:km\/s|m\/s|km\/h|kph|mph|knots?|(?:kilo)?met(?:re|er)s?\s+per\s+(?:second|hour)|miles?\s+(?:per|an)\s+(?:second|hour))`, 'i'),
    // A speed unit states a speed by itself: "The value 299,792,458 metres per second is …".
    word: /\b(speed|velocity|travels?|moves?|fast|mph|kph)\b|\bper\s+(?:second|hour)\b|\b(?:km|m)\/[sh]\b/,
  },
  { // age
    asks: /\bhow\s+old\b|\bage\b/,
    unit: /\b\d+\s*(?:years?|yrs?)\s*(?:old)?\b|\bage(?:d)?\s+\d+\b|\bborn\b/i,
    word: /\b(old|age|aged|born)\b/,
  },
];
// Which length word the question asks about, and the words a sentence uses to state that one.
const LENGTH_WORDS: Array<{ asks: RegExp; word: RegExp }> = [
  { asks: /\b(tall|high|height|elevation|altitude|tallest|highest)\b/, word: /\b(tall|height|high|elevation|altitude|stands|rises|summit)\b/ },
  { asks: /\b(deep|depth|deepest)\b/, word: /\b(deep|depth)\b/ },
  { asks: /\b(long|length|longest)\b/, word: /\b(long|length)\b/ },
  { asks: /\b(far|distance)\b/, word: /\b(far|distance|away)\b/ },
  { asks: /\b(wide|width|widest)\b/, word: /\b(wide|width|across)\b/ },
];
/** Share (0..1) of a page title's words that are the question's own words, ignoring a "Title - Site"
 *  suffix: "Empire State Building" → 1, "Empire State Building (Spokane, Washington)" → 0.6. */
export function titleFocus(question: string, title: string): number {
  const qWords = new Set(String(question ?? '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2));
  const words = String(title ?? '').toLowerCase().replace(/\s[-\u2013|]\s.*$/, '').split(/[^a-z0-9]+/).filter(Boolean);
  if (words.length === 0) return 0;
  return words.filter((w) => qWords.has(w) || [...qWords].some((q) => w.startsWith(q) && w.length - q.length <= 2)).length / words.length;
}

// "who <made> X": the words a sentence uses to state that same kind of making.
const MAKING_FAMILIES: Array<{ asks: RegExp; says: RegExp }> = [
  { asks: /^(wrote|write|writes|authored)$/, says: /\b(written|wrote|writes|authored|author|novelist|writer|novel\s+by|poet|playwright)\b/ },
  { asks: /^composed$/, says: /\b(composed|composer|composition\s+by)\b/ },
  { asks: /^painted$/, says: /\b(painted|painter|painting\s+by|artist)\b/ },
  { asks: /^directed$/, says: /\b(directed|director)\b/ },
  { asks: /^designed$/, says: /\b(designed|designer|architect)\b/ },
  { asks: /^built$/, says: /\b(built|constructed|builder|architect)\b/ },
  { asks: /^created$/, says: /\b(created|creator|co-?created)\b/ },
  { asks: /^invented$/, says: /\b(invented|inventor|invention\s+of)\b/ },
  { asks: /^discovered$/, says: /\b(discovered|discoverer|discovery|co-?discovered)\b/ },
  { asks: /^founded$/, says: /\b(founded|founder|founders|co-?founded|co-?founder|established)\b/ },
  { asks: /^sang$/, says: /\b(sang|sung|singer|performed|recorded)\b/ },
  { asks: /^(made|produced)$/, says: /\b(made|produced|producer|manufactured|maker)\b/ },
];
// "who is the <role> of X": words that state a role other than by its own name.
const ROLE_SYNONYMS: Record<string, RegExp> = {
  ceo: /\b(ceo|chief\s+executive)\b/,
  cfo: /\b(cfo|chief\s+financial)\b/,
  cto: /\b(cto|chief\s+technology)\b/,
  president: /\b(president|presidents|presidency)\b/,
  pm: /\b(prime\s+minister|premier)\b/,
  leader: /\b(leader|leads|led|head)\b/,
  head: /\b(head|heads|headed|leader|chief)\b/,
  owner: /\b(owner|owns|owned)\b/,
  founder: /\b(founded|founder|founders|co-?founded|co-?founder)\b/,
  king: /\b(king|monarch|reign|reigning)\b/,
  queen: /\b(queen|monarch|reign|reigning)\b/,
};

/** "Who IS the CEO of Apple" — a role held NOW. A page tells its holders in order, so among sentences that answer
 *  equally the LATER one is the more current holder ("Cook succeeded him as CEO" in 2011, then "John Ternus
 *  succeeded him as CEO" in 2026). */
export function asksPresentRole(question: string): boolean {
  const q = String(question ?? '').toLowerCase();
  return /\bwho\s+(?:is|are)\s+(?:the\s+)?(?:current\s+|new\s+)?[a-z]{2,}\s+(?:of|at|for|in)\b/.test(q)
    && !/\b(was|were|did|first|originally|histor\w*|former)\b/.test(q);
}

/** The proper-noun subject a question names ("Arizona", "Mount Everest"), regex-escaped; null when it names none. */
function subjectNameOf(question: string): string | null {
  const words = String(question ?? '').trim().split(/\s+/).slice(1);
  const run = words.join(' ').match(/\b[A-Z][A-Za-z.'-]+(?:\s+[A-Z][A-Za-z.'-]+)*/)?.[0];
  if (!run || NON_ENTITY_CAPITALS.has(run.toLowerCase())) return null;
  return run.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function askedDimension(question: string): { unit: RegExp; word: RegExp } | null {
  const dimension = DIMENSIONS.find((d) => d.asks.test(question));
  if (!dimension) return null;
  if (dimension !== DIMENSIONS[0]) return dimension;
  const length = LENGTH_WORDS.find((l) => l.asks.test(question));
  return { unit: dimension.unit, word: length?.word ?? /(?!)/ };
}

export function answerAffinity(question: string, span: string): number {
  const q = String(question ?? '').toLowerCase();
  const s = String(span ?? '');
  const sl = s.toLowerCase();
  const qWords = new Set(q.split(/[^a-z0-9]+/).filter((w) => w.length > 2));
  // A proper-noun run in the span whose first token is not already in the question = "new" answer content.
  // A sentence-initial capitalized FUNCTION word (The, A, This, It, In...) is NOT an entity — counting it
  // as one handed definitional passages ("The capital of France is...") spurious answer-affinity and let
  // them out-rank the passage that actually names the answer, so those are excluded here.
  const hasNewEntity = (s.match(/\b[A-Z][a-z]{2,}(?:\s+[A-Z][a-z]{2,})*/g) || [])
    .some((n) => {
      const first = n.toLowerCase().split(' ')[0];
      return !qWords.has(first) && !NON_ENTITY_CAPITALS.has(first);
    });
  const hasNumber = /\b\d/.test(s);
  // A MEASURED figure: a number carrying a unit, a magnitude word, or digit grouping. A bare year is not
  // an answer to "how tall" — "built in 1958" out-ranked the sentence that gives the height.
  const hasMeasure = /\b\d[\d,.]*\s*(?:m|metres?|meters?|ft|feet|foot|km|kilometres?|kilometers?|mi|miles?|cm|mm|in|inches|kg|kilograms?|lbs?|pounds?|tons?|tonnes?|%|percent|million|billion|thousand|hundred|people|residents|inhabitants|years?\s+old)\b/i.test(s)
    || /\b\d{1,3}(?:,\d{3})+\b/.test(s);
  let score = 0;
  // A NUMBERED identity ("Apollo 11", "Windows 11", "Super Bowl 50") is a different thing under any other
  // number: "Apollo 14 (January 31 – February 9, 1971) … the third to land on the Moon" answered "when did
  // Apollo 11 land on the moon" (live, 2026-09-26).
  for (const [, name, num] of q.matchAll(/\b([a-z]{3,})\s+(\d{1,4})\b/g)) {
    const others = [...sl.matchAll(new RegExp(`\\b${name}\\s+(\\d{1,4})\\b`, 'g'))].map((m) => m[1]);
    if (others.length > 0 && !others.includes(num)) score -= 3;
  }
  if (/\b(who|which)\b/.test(q)) {
    // Authorship / making: "who wrote Pride and Prejudice" is answered by "the second novel BY English
    // novelist Jane Austen" — an agent introduced by "by" — not by a sentence where something "led to" mash-ups.
    const making = q.match(/\bwho\s+(wrote|write|writes|authored|composed|painted|directed|designed|built|created|invented|discovered|founded|sang|made|produced)\b/)?.[1];
    if (making) {
      // The SAME kind of making: "who founded Microsoft" is not answered by "the logo, designed by Scott Baker"
      // (live, 2026-10-18 — it led over "founded by Bill Gates and Paul Allen").
      const family = MAKING_FAMILIES.find((f) => f.asks.test(making));
      if (family ? family.says.test(sl) : /\b(written|wrote|authored|composed|painted|directed|designed|novelist|author|writer|composer|painter|director|architect)\b/.test(sl)) score += 3;
      if (/\bby\s+(?:[A-Za-z]+\s+){0,3}[A-Z][a-z]+\s+[A-Z][a-z]+/.test(s)) score += 2;
    } else if (/\b(won|win|wins|beat|defeated|champion|winner|victor|elected|leads?|led|holds?|became|crowned|lifted|founded|invented|created|discovered|succeeded|appointed)\b/.test(sl)) score += 3;
    if (hasNewEntity) score += 2;
    // WHO IS THE <ROLE> OF X ("the CEO of Apple", "the president of France"): the answer states the role. A
    // sentence without it is about X, not about who holds the role — "apple trees became particularly well
    // adapted" scored as an answer on the apple FRUIT article (live, 2026-10-18).
    const role = q.match(/\bwho\s+(?:is|are|was|were)\s+(?:the\s+)?(?:current\s+|new\s+|first\s+)?([a-z]{2,})\s+(?:of|at|for|in)\b/)?.[1];
    if (role && !NON_ENTITY_CAPITALS.has(role)) {
      const says = ROLE_SYNONYMS[role] ?? new RegExp(`\\b${role}(?:s|es)?\\b`);
      score += says.test(sl) ? 3 : -3;
      // A sentence ABOUT A DIFFERENT OFFICE that mentions this one in passing: "The prime minister, who is Sébastien
      // Lecornu since 2025, is the head of government, appointed by the president" led "who is the president of France".
      const opener = sl.replace(/^(?:\W*\[\s*\d+\s*\])*\W*/, '').match(/^(?:the\s+)?(prime\s+minister|vice[\s-]+president|deputy\s+\w+|chairman|chairwoman|chair|chief\s+\w+\s+officer|ceo|cfo|cto|coo|president|governor|mayor|premier|king|queen|speaker|chancellor)\b/)?.[1];
      if (opener && !says.test(opener)) score -= 3;
      // Who holds it NOW: a successor or an incumbent answers; someone interim, former or stepping down does not.
      // "Tim Cook stepped down as CEO … John Ternus succeeded him" (live, 2026-10-18).
      if (asksPresentRole(question)) {
        if (/\b(succeeded|succeeds|replaced|took\s+over|current|currently|incumbent|since\s+\d{4})\b/.test(sl)) score += 1;
        if (/\b(stepped\s+down|steps\s+down|resigned|retired|former|ousted|interim|acting|predecessor|until\s+\d{4})\b/.test(sl)) score -= 3;
      }
    }
    // WHO WON <X> asks for the winner of X itself. Any win scored alike above, so "England won the group",
    // "the UAE won the Global Qualifier" and "Ecuador beat Qatar in the opening match" tied the sentence
    // naming the champion (sbench sb-muincwgn, live 2026-09-27). Winning the title / the final leads; a
    // win of a stage inside X, with no title claim, is a different result.
    if (/\bwho\s+(?:won|wins|win)\b/.test(q)) {
      // Decisive: the title itself changed hands. "champions"/"title" alone also appear in expectations and
      // all-time tallies, so they count only in a decisive phrasing.
      const decisive = /\b(crowned|(?:won|winning|wins|lifted)\s+the\s+(?:final|tournament|championship|title|trophy|cup)|became\s+(?:the\s+)?champions?)\b/.test(sl);
      if (decisive) score += 3;
      // Not the result of THIS X: a stage win, a match scoreline, an all-time tally ("four titles each"), an
      // expectation ("defending champions … favourites to win"), or a generic subject ("a team won …").
      const stage = /\b(group(?:\s+stage)?|round\s+of\s+\d+|quarter-?finals?|semi-?finals?|qualif\w*|opening\s+match|heats?|(?:first|second)\s+leg)\b/.test(sl);
      const scoreline = /\b(?:won|beat|defeated)\s+(?:\w+\s+)?\d+\s*[\u2013-]\s*\d+\b/.test(sl);
      const tally = /\b(?:\w+|\d+)\s+titles\b|\btitles\s+each\b|\bmost\s+titles\b|\bother\s+(?:\w+\s+){0,2}winners\b/.test(sl);
      const expectation = /\b(defending\s+champions?|title\s+holders?|favou?rites?|expected\s+to\s+win|tipped)\b/.test(sl);
      const generic = /\b(?:a|any|no)\s+(?:team|side|nation|country|player|club)\s+(?:has\s+|had\s+)?(?:won|win)\b/.test(sl);
      if (!decisive && (stage || scoreline || expectation)) score -= 2;
      if (tally || generic) score -= 3;
    }
  }
  // SUPERLATIVE identity ("what is the tallest mountain in Arizona"): only a superlative of the asked kind
  // INSIDE the asked scope answers; the same superlative scoped elsewhere is a different fact.
  const superlative = parseSuperlativeAsk(question);
  if (superlative) {
    const sup = superlativeAffinity(superlative, s);
    score += sup;
    if (sup > 0 && hasNewEntity) score += 1;
  }
  if (/\bhow\s+(many|much|tall|old|far|long|high|deep|wide|fast|big|heavy)\b/.test(q)
    || /\bwhat\s+(is|was)\s+the\s+(height|population|record|score|distance|weight|length|price|cost|age|number|speed|velocity|depth|elevation|area)\b/.test(q)) {
    // The figure must be of the DIMENSION asked about. "How tall is the Empire State Building" matched 61
    // sentences on its own article under "any unit" — tenants, dollars, tons, LED colours — and the one
    // giving the height (1,454 ft) lost among them. A known dimension needs its own units, and a sentence
    // that also names the dimension ("tall", "height", "elevation") is the one stating it.
    const dimension = askedDimension(q);
    if (dimension) {
      // A figure in the right units that ALSO names the asked dimension is the statement of it; a figure
      // in those units about something else on the page ("office space 28 feet deep") is incidental.
      // A money amount is not a count: "the sum of $15 million in compensation" is not Arizona's population.
      const unit = dimension.unit.test(dimension === DIMENSIONS[3] ? s.replace(/[$\u20ac\u00a3]\s?\d[\d,.]*(?:\s*(?:million|billion|thousand))?/g, '') : s);
      const word = dimension.word.test(sl);
      if (unit && word) score += 4;
      else if (unit || hasNumber) score += 1;
      // A DIFFERENT thing of the same kind is that thing's figure: "The Chrysler Building … a height of
      // 1,046 feet" under a question about the Empire State BUILDING, "Tokyo Tower" under the Eiffel TOWER.
      // Only a new name ending in the question's own kind-word counts — "in Paris" is not a rival tower.
      const rival = (s.match(/\b[A-Z][a-z]{2,}(?:\s+[A-Z][a-z]{2,})+/g) || []).some((name) => {
        const words = name.toLowerCase().split(/\s+/);
        while (words.length > 0 && NON_ENTITY_CAPITALS.has(words[0]!)) words.shift(); // "The Chrysler Building"
        return words.length >= 2 && qWords.has(words[words.length - 1]!) && !words.slice(0, -1).some((w) => qWords.has(w));
      });
      if (rival) score -= 2;
      // An illustration is not the statement of the figure: "For example, … light in glass travels at ≈ 200 000 km/s"
      // tied "The value 299,792,458 metres per second" under "what is the speed of light" (2026-10-18).
      if (/^\W*(?:\[\s*\d+\s*\]\s*)?(?:for\s+example|for\s+instance|e\.g\.|by\s+comparison|in\s+comparison)\b/i.test(s)) score -= 1;
      // The figure OF THE SUBJECT: "Arizona is the 14th most populous state with 7,151,502 inhabitants" over "With
      // 212,635 residents, this cluster of towns is the state's third largest metropolitan area" (2026-10-18). Only
      // when the subject is the sentence's subject ("Arizona is/has …") or the figure is named "of" it.
      const named = subjectNameOf(question);
      // A present figure ("what IS the population") stated for a year long past is a stale one: "According to the 2010
      // census, Arizona had a population of 6,392,017" tied the 2020 count (2026-10-18).
      const years = [...s.matchAll(/\b(1[89]\d{2}|20\d{2})\b/g)].map((m) => Number(m[1]));
      if (unit && years.length && /\b(?:is|are)\b/.test(q) && !/\b(was|were|did|in\s+(?:1[89]|20)\d{2})\b/.test(q) && Math.max(...years) < new Date().getFullYear() - 10) score -= 1;
      if (named && unit && new RegExp(`\\b${named}(?:'s)?\\s+(?:is|was|has|had|stands|rises|measures)\\b|\\b(?:population|height|length|area|elevation|depth)\\s+of\\s+(?:the\\s+)?${named}\\b`, 'i').test(s)) score += 1;
    } else {
      if (hasMeasure) score += 3;
      else if (hasNumber) score += 1;
      // Only without a known dimension: under "how tall is the Empire State Building" a NEW name in the
      // sentence (the Chrysler Building) marks a different subject's figure, not the answer.
      if (hasNewEntity) score += 1;
    }
    // A prediction or plan is not the fact: "the 1,250-foot-tall building WOULD BE the world's tallest".
    if (/\b(would|could|might|will\s+(?:be|not)|predicted|planned|proposed|expected|envisioned|originally\s+designed|announces?|announced)\b/.test(sl)) score -= 1;
  }
  // "what / which is the X" identity questions — the answer is a NAMED entity the question does not
  // already contain (capital, author, winner, CEO, title...). Reward the passage that actually supplies
  // it, so a definitional or merely-similar passage no longer out-ranks the one that names the answer.
  // Numeric "what is the height/population..." already scored above; this is the non-numeric identity case.
  // Not for a MEASURABLE question ("what is the population of Tokyo"): there the answer is a figure, and a
  // capitalised word ("Between 1940 and 1945, the population … dwindled") out-ranked "over 14 million".
  if (/\b(what|which)\b/.test(q) && /\b(is|are|was|were|remains?|serves?\s+as|named)\b/.test(q) && hasNewEntity && !askedDimension(q)) score += 2;
  // The ATTRIBUTE asked for must be in the sentence: "what is the capital of Australia" is answered by the
  // sentence that says "capital" ("Canberra is the nation's capital"), not by any sentence with a name in
  // it ("The ancestors of Aboriginal Australians …" won on its capitals alone).
  const attribute = q.match(/\bwhat\s+(?:is|was|are|were)\s+the\s+([a-z]+)\s+(?:of|in|for)\b/)?.[1];
  if (attribute && !askedDimension(q) && hasNewEntity && new RegExp(`\\b${attribute}(?:s|es)?\\b`).test(sl)) score += 2;
  // "what CURRENCY does Japan use", "what LANGUAGE do they speak in Brazil": the asked thing is the word after
  // "what", and only a sentence that names it answers. Every sentence on the page scored 0 before, so the answer
  // was the page's lead plus date scraps ("Aug 18, 2026 ...") under "what currency does Japan use" (2026-10-18).
  const asked = q.match(/\bwhat\s+([a-z]{4,})\s+(?:does|do|did|is|are|was|were)\b/)?.[1];
  if (asked && !['time', 'kind', 'type', 'sort', 'year', 'day'].includes(asked) && new RegExp(`\\b${asked}(?:s|es)?\\b`).test(sl)) {
    score += hasNewEntity ? 3 : 2;
    // A sentence that names ONE of that kind ("The Japanese yen IS the world's third-largest reserve CURRENCY")
    // answers even when the name is lowercase; a sentence about the kind in general ("Governments … could use
    // currency as an instrument of policy", whose capital G passes for a name) does not.
    if (new RegExp(`\\b(?:is|was|are|were)\\s+(?:the|a|an|its|their)\\s+(?:[\\w'-]+\\s+){0,4}${asked}(?:s|es)?\\b`).test(sl)) score += 2;
  }
  // A PRESENT-tense identity ("what IS the capital of Japan", "who IS the CEO of Apple") is not answered by history:
  // "In 784, Emperor Kanmu moved the capital, settling on Heian-kyō" led the answer for Japan's capital (2026-10-18).
  // A sentence dated well in the past and told in the past tense loses to one that states the fact now.
  if (/\b(?:what|who|which)\s+(?:is|are)\b/.test(q) && !/\b(was|were|did|first|originally|histor\w*|ancient|former)\b/.test(q)) {
    const year = Number(sl.match(/\b(?:in|by|from|until|since)\s+(\d{3,4})\b/)?.[1] ?? NaN);
    if (Number.isFinite(year) && year < new Date().getFullYear() - 30 && /\b(moved|was|were|became|had|ruled|served|founded|established|settled|settling)\b/.test(sl)) score -= 2;
    // Told as history or hedged by a negation, it does not state what IS: "Throughout history, the national capital
    // of Japan has been in locations other than Tokyo"; "While no laws have designated Tokyo as the Japanese capital"
    // (the "Capital of Japan" article, 2026-10-18).
    else if (/\b(throughout\s+history|historically|in\s+the\s+past|formerly|previously|used\s+to)\b/.test(sl)) score -= 2;
    if (/\b(no|not|never|neither|nor)\b/.test(sl)) score -= 1;
  }
  if (/\bwhen\b/.test(q) && /\b(1[0-9]{3}|20[0-9]{2}|january|february|march|april|may|june|july|august|september|october|november|december)\b/.test(sl)) {
    score += 3;
    // A full date ("9 November 1989") states WHEN; a bare year in a caption ("graffiti art in 1986") does not.
    if (/\b\d{1,2}\s+(january|february|march|april|may|june|july|august|september|october|november|december)\s+\d{4}\b|\b(january|february|march|april|may|june|july|august|september|october|november|december)\s+\d{1,2},?\s+\d{4}\b/.test(sl)) score += 1;
  }
  if (/\bwhere\b/.test(q) && hasNewEntity) score += 3;
  return score;
}

// Promotional wording can only downgrade, so it never leads; figure-bearing plain
// text is the most checkable, so it leads. Mirrors renderReasoning's badge order.
function composeRank(p: ReadPassage): number {
  if (p.register === 'PLAIN' && p.carriesFigure) return 0;
  if (p.register === 'PLAIN') return 1;
  if (p.register === 'CONDITIONAL_LANGUAGE') return 2;
  if (p.register === 'CAUTION_LANGUAGE') return 3;
  return 4; // PROMOTIONAL_LANGUAGE is filtered out before ranking; defensive.
}

// Abbreviations whose trailing period is NOT a sentence boundary (lowercased, dots kept for U.S. etc).
const SENTENCE_ABBREV = new Set([
  'mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st', 'vs', 'etc', 'al', 'inc', 'corp', 'ltd', 'co',
  'dept', 'fig', 'no', 'approx', 'est', 'vol', 'pp', 'ca', 'cf', 'e.g', 'i.e', 'a.m', 'p.m', 'u.s',
  'u.k', 'u.n', 'ph.d',
]);
// True when a candidate sentence "ends" at a period that is really an abbreviation or a lone initial
// (U.S., Corp., e.g., J.) — in which case it is NOT a real sentence boundary and must be extended.
function endsAtAbbreviation(sentence: string): boolean {
  const m = sentence.match(/([A-Za-z][A-Za-z.&]*)\.$/);
  if (!m) return false;
  const token = m[1].toLowerCase().replace(/\.+$/, '');
  return SENTENCE_ABBREV.has(token) || /^[a-z](\.[a-z])+$/i.test(m[1]) || /^[A-Z]$/.test(m[1]);
}

// The first substantive sentence of a passage, VERBATIM (always a substring of the
// passage — never rewritten), bounded so one long passage cannot dominate the answer.
function leadSpan(text: string, maxChars = 320): string {
  for (const sentence of completeSentences(text)) {
    if (sentence.length >= 12 && sentence.length <= maxChars) return sentence;
  }
  return '';
}

// The sentence of a passage that ANSWERS the question, VERBATIM. The lead sentence of a page is usually its
// definition ("The Eiffel Tower is a lattice tower on the Champ de Mars"), and the figure or name that was
// asked for sits further down ("It is 330 metres tall"). Picks the highest answer-affinity sentence within
// the length bound; ties go to the one carrying more of the question's words, then to the earlier one.
// Falls back to the lead sentence when no sentence answers, so non-WH questions compose exactly as before.
function answerSpan(question: string, text: string, maxChars = 320): { span: string; aff: number } {
  const qWords = new Set(String(question ?? '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !NON_ENTITY_CAPITALS.has(w)));
  let best = { span: '', aff: 0, overlap: -1 };
  for (const sentence of completeSentences(text)) {
    if (sentence.length < 12 || sentence.length > maxChars) continue;
    const aff = answerAffinity(question, sentence);
    const words = new Set(sentence.toLowerCase().split(/[^a-z0-9]+/));
    const overlap = [...qWords].filter((w) => words.has(w)).length;
    if (aff > best.aff || (aff === best.aff && aff > 0 && overlap > best.overlap)) best = { span: sentence, aff, overlap };
  }
  return best.aff > 0 ? { span: best.span, aff: best.aff } : { span: leadSpan(text, maxChars), aff: 0 };
}

function completeSentences(text: string): string[] {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  // Return the first COMPLETE sentence within the length bound — NEVER truncate mid-sentence. A cut
  // after a qualification or negation ("...safe, unless the dose exceeds X") would invert the cited
  // meaning, and this span is presented as a verbatim, citation-bound claim. A boundary is terminal
  // punctuation followed by whitespace + a sentence-start (capital/digit/quote) or end; boundaries
  // that fall on an abbreviation (U.S., Corp.) are MERGED so a fragment is never emitted. If no
  // complete sentence fits, return '' so the composer SKIPS this passage rather than mislead.
  const boundary = /[.!?]+(?=\s+["'(\[]?[A-Z0-9]|\s*$)/g;
  const sentences: string[] = [];
  let start = 0;
  let m: RegExpExecArray | null;
  while ((m = boundary.exec(clean)) !== null) {
    const end = m.index + m[0].length;
    const candidate = clean.slice(start, end).trim();
    if (endsAtAbbreviation(candidate)) continue; // not a real boundary — keep extending
    sentences.push(candidate);
    start = end;
  }
  if (start < clean.length) sentences.push(clean.slice(start).trim());
  return sentences;
}

// Source text may carry its OWN bracketed footnote markers ([1], [2-3], [4,5]). Left in the span they
// would collide with the composer's [n] marker — which alone maps to the emitted Sources list — making
// the source's footnote look like Solomon's citation. Strip source-native NUMERIC markers (only) before
// the composer appends its own, and tidy the spacing left behind. Non-numeric brackets ([sic]) are kept.
function stripSourceMarkers(span: string): string {
  return span
    // Only a STANDALONE bracketed small integer is treated as a citation marker: it must have a non-
    // alphanumeric boundary on BOTH sides (whitespace/punctuation/edge). So a footnote ref like
    // "...prior year [1] versus" is stripped, but data ATTACHED to an identifier — a subscript/index
    // like "beta[1]" or "x[3]" — is preserved (the [ touches a letter/digit, so it is not a marker).
    .replace(/(?<![A-Za-z0-9])\[\s*\d{1,3}\s*\](?![A-Za-z0-9])/g, '')
    // Wikipedia's lettered notes and maintenance tags, standalone and SPACED the way its reader extracts them:
    // "World War II, [ b ] or the Second World War", "as of 2026, [ update ] is the Burj Khalifa" (2026-10-18).
    .replace(/(?<![A-Za-z0-9])\[\s*(?:[a-z]|update|citation needed|clarification needed|when\?|who\?|nb\s*\d{1,2}|note\s*\d{1,2})\s*\](?![A-Za-z0-9])/g, '')
    // COMPOUND source-native footnotes — a RANGE [2-3] or a two-ref LIST [4,5] / [4, 5] — are equally
    // the source's own markers, and a leftover [2-3] collides with the composer's freshly mapped [n]
    // just as a bare [1] does. Strip a STANDALONE bracket that holds EXACTLY TWO small integers joined
    // by a single '-'/','. The signal is kept deliberately NARROW to avoid deleting bracketed numeric
    // DATA presented in the quoted passage: a THREE-OR-MORE element list/vector/matrix ([1, 2, 3], a
    // coordinate triple) is left verbatim — only a two-element citation range/pair is a marker. Still
    // data-safe on the pair too: a footnote index is a POSITIVE integer, so a pair containing 0 (an
    // interval like [0, 1]) or a decimal (like [0.5], whose '.' the pattern never matches) is preserved.
    .replace(/(?<![A-Za-z0-9])\[\s*\d{1,3}\s*[,-]\s*\d{1,3}\s*\](?![A-Za-z0-9])/g, (match) => {
      const numbers = match.slice(1, -1).split(/[,-]/).map((part) => Number(part.trim()));
      const isCitationPair = numbers.length === 2 && numbers.every((value) => Number.isInteger(value) && value >= 1);
      return isCitationPair ? '' : match;
    })
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([.,;:!?])/g, '$1')
    .trim();
}

/**
 * Compose a direct, source-bound answer from a ReasonedAnswer's accepted passages.
 * Extractive and citation-bound: every sentence is a verbatim span from a passage and
 * ends with an [n] marker; `citations` maps each [n] to that passage's source/url, so
 * a marker can never point at a passage that was not used. Returns null when there is
 * nothing to compose (no passages, or only promotional wording), leaving the caller's
 * existing receipt path unchanged.
 */
// A move between two things has a DIRECTION. "How do I migrate a site from Cloudflare Pages to Workers" was answered
// (live 2026-10-07, 90% confident) with "You have successfully migrated your Workers Sites project to Cloudflare
// Pages": the reverse guide, ranked just as high because it names both. When the question says "from X to Y", a
// sentence that goes Y → X is the wrong answer, however on-topic its words are.
const DIRECTION_ASK = /\bfrom\s+(?:the\s+|my\s+|our\s+)?([a-z0-9][\w.+#-]*(?:\s+[a-z0-9][\w.+#-]*){0,3}?)\s+(?:to|into|onto)\s+(?:the\s+|my\s+|our\s+)?([a-z0-9][\w.+#-]*(?:\s+[a-z0-9][\w.+#-]*){0,3}?)(?=\s*(?:[?.!,;:]|$|\s+(?:and|but|so|for|with|without|using|in|on|by)\b))/i;
const keyWord = (phrase: string): string => (phrase.toLowerCase().match(/[a-z0-9][\w.+#-]*/g) ?? []).pop() ?? '';

/** The two ends of a "from X to Y" move, by their last word ("Cloudflare Pages" → pages). Null when none is asked. */
export function askedDirection(question: string): { from: string; to: string } | null {
  const m = DIRECTION_ASK.exec(String(question ?? ''));
  if (!m) return null;
  const from = keyWord(m[1] ?? '');
  const to = keyWord(m[2] ?? '');
  return from && to && from !== to ? { from, to } : null;
}

/** Does this sentence move from `a` to `b`? `a` is named first and `b` is the target of to/into/onto within a few words. */
function movesBetween(text: string, a: string, b: string): boolean {
  const words = String(text ?? '').toLowerCase().match(/[a-z0-9][\w.+#-]*/g) ?? [];
  const at = (w: string, from = 0) => words.findIndex((x, i) => i >= from && (x === w || (x.startsWith(w) && x.length - w.length <= 2)));
  const ia = at(a);
  if (ia < 0) return false;
  const ib = at(b, ia + 1);
  if (ib < 0) return false;
  return words.slice(Math.max(ia + 1, ib - 3), ib).some((w) => w === 'to' || w === 'into' || w === 'onto');
}

/** A sentence that goes the OTHER way (to → from) and never the asked way. */
export function goesTheWrongWay(text: string, dir: { from: string; to: string }): boolean {
  return movesBetween(text, dir.to, dir.from) && !movesBetween(text, dir.from, dir.to);
}

export function composeExtractiveAnswer(reasoned: ReasonedAnswer, maxClaims = 6): ComposedAnswer | null {
  const passages = Array.isArray(reasoned?.passages) ? reasoned.passages : [];
  if (passages.length === 0) return null;
  const question = String(reasoned?.question ?? '');
  const direction = askedDirection(question);
  const ranked = passages
    .filter((p): p is ReadPassage => !!p && typeof p.text === 'string' && p.text.trim().length > 0)
    .filter((p) => p.register !== 'PROMOTIONAL_LANGUAGE') // marketing copy never leads the answer
    .map((p) => ({ p, ...answerSpan(question, p.text), rank: composeRank(p) }))
    // A passage that actually ANSWERS the question leads (aff DESC); ties fall back to composeRank
    // (figure-bearing plain first). aff is 0 for non-WH questions, so this is a no-op there.
    .sort((a, b) => (b.aff - a.aff) || (a.rank - b.rank));
  // Drop the wrong-way spans when the right way is also on the pages; if every span goes the wrong way, keep them
  // (the miss is then visible in the answer instead of hidden behind an empty one).
  // A scrap is not a sentence: a search result's date line ("Aug 18, 2026 ...") or a few words cut off by "…".
  // Quoted as part of the answer it read as noise (four of them under "what currency does Japan use", 2026-10-18).
  const isScrap = (span: string): boolean => {
    const t = String(span ?? '').trim();
    return /^(?:[A-Z][a-z]{2}\s+\d{1,2},\s+\d{4}|\d{1,2}\s+[A-Z][a-z]{2}\s+\d{4})\b[\s.…]*$/.test(t) || (t.match(/[A-Za-z]{2,}/g) ?? []).length < 4
      // A reference-list entry ("↑ "Currency Composition of Official Foreign Exchange Reserve".") is a citation, not a claim.
      || /^\s*(?:↑|\^)\s*/.test(t);
  };
  const sound = ranked.filter((x) => !isScrap(x.span));
  const rightWay = direction ? (sound.length ? sound : ranked).filter((x) => !goesTheWrongWay(x.span, direction)) : (sound.length ? sound : ranked);
  const eligible = rightWay.length > 0 ? rightWay : ranked;
  if (eligible.length === 0) return null;
  // When some passage clearly answers (a winner, a measured figure, a date), the answer is THOSE spans —
  // not the answer followed by five sentences that merely mention the subject (Tokyo Tower, a bamboo
  // replica and a tour guide under "how tall is the Eiffel Tower").
  const bestAff = eligible[0]!.aff;
  // When some passage clearly answers, quote the answer from the page that IS the subject. Same-named
  // pages state their own figures just as plainly: "the six-story, 96 foot tall Empire State Building"
  // (Spokane) and "letters about 60 cm tall" (the list of names on the Eiffel Tower) tied the real
  // height on affinity. The best-answering passages from the most on-subject title win; ties keep order.
  const answering = eligible.filter((x) => x.aff >= Math.max(3, bestAff));
  const topFocus = Math.max(...answering.map((x) => titleFocus(question, x.p.source)));
  // A typed result/superlative question with NO answering sentence has no answer on these pages. Stitching
  // their lead sentences under it presented "Sugarloaf Mountain … tallest peak in the Hummingbird Springs
  // Wilderness", Máni and Olympus Mons as the tallest mountain in Arizona. Return null: the honest receipt
  // ("I read N pages…") leads instead of an unrelated quote.
  if (bestAff < 3 && (parseSuperlativeAsk(question) || /\bwho\s+(?:won|wins|win)\b/i.test(question))) return null;
  const chosen = bestAff >= 3
    ? answering.filter((x) => titleFocus(question, x.p.source) === topFocus).slice(0, 2)
    : eligible.slice(0, Math.max(1, maxClaims));
  const citations: AnswerCitation[] = [];
  const sentences: string[] = [];
  for (const { p, span: picked } of chosen) {
    const span = stripSourceMarkers(picked);
    if (span.length < 12) continue; // nothing (or too little after stripping markers) to cite
    const n = citations.length + 1;
    citations.push({ n, source: String(p.source ?? 'source'), url: String(p.url ?? '') });
    // A counter-search span was surfaced while probing for PROBLEMS, not as plain support — so it
    // must never read as unqualified corroboration. Append the same origin qualifier renderReasoning
    // uses (line ~458) before the [n] marker, so the composed answer states where the span came from.
    const origin = p.fromCounterSearch ? ' (found when looking for problems)' : '';
    sentences.push(`${span}${origin} [${n}]`);
  }
  if (sentences.length === 0) return null;
  return { answer: sentences.join(' '), citations };
}
