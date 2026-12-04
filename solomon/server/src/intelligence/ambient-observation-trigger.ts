// AMBIENT OBSERVATION TRIGGER — what makes Solomon notice something worth saying.
//
// proactive-surfacing.ts decides WHETHER an observation may be spoken. This
// decides whether there is an observation at all: it reads what the operator said
// in passing, finds a quantified claim about their own business, looks up what
// the world says, and reports the gap.
//
// ── THE EGRESS RULE IS THE WHOLE DESIGN ──────────────────────────────────────
//
// The operator says "our supplier quoted us $47 a case for tomatoes". To know
// whether that is high, I have to look something up. What it must look up is
//
//     wholesale tomato case price
//
// and NEVER
//
//     our supplier quoted us $47 a case for tomatoes
//
// Their figure is the thing being CHECKED; it is not a search term. Sending it
// would push the operator's commercial position — what they pay, who they buy
// from — to a search engine in order to ask a question they could have asked
// generically. That is precisely the inbound-only rule: pull information in,
// never push their data out.
//
// So buildSafeLookupQuery strips every number, currency amount and possessive
// before anything leaves, and stripLeaked is asserted against in tests rather
// than trusted. A leak here would not announce itself.
//
// ── AND IT ONLY LOOKS AT WHAT IT ALREADY HAS ─────────────────────────────────
//
// This reads ambient fragments the runtime already retained under the existing
// privacy rules — it does not open a microphone, extend retention, or reach for
// anything new. If the ambient layer discarded something as sensitive, it was
// never buffered and this never sees it.

/** A quantified claim the operator made about their own business. */
export interface QuantifiedClaim {
  /** What it is about — "tomato case price". Never includes their figure. */
  subject: string;
  /** The number they stated. Stays LOCAL. */
  statedValue: number;
  unit: 'currency' | 'percent' | 'count';
  /** The fragment it came from, kept local for the operator to see. */
  raw: string;
}

const CURRENCY = /(?:\$|usd\s*)(\d+(?:[.,]\d+)?)/i;
const PERCENT = /(\d+(?:\.\d+)?)\s*(?:%|percent)/i;

/** Words that mean the operator is describing their OWN commercial position. */
const OWNED = /\b(?:my|our|we|us)\b/i;
/** A price/cost claim, as opposed to any sentence containing a number. */
const COMMERCIAL =
  /\b(?:quote[sd]?|quoting|charg\w+|pric\w+|cost\w*|paying|paid|pay|rate|invoice[sd]?|bill\w*|per case|a case|per unit|wholesale|supplier|vendor|distributor)\b/i;

/**
 * Noise words to drop when reducing a fragment to a lookup subject.
 *
 * Includes the WHO ("supplier", "vendor") and the WHEN ("week", "today"). The
 * first pass kept both and produced "supplier case tomatoes week average
 * wholesale price" — a query noisy enough to return the wrong benchmarks, and a
 * wrong benchmark becomes a wrong remark said out loud. What is being priced is
 * the commodity; who quoted it and when are the operator's context, not the
 * market's.
 */
const STOPWORDS = new Set([
  'the', 'a', 'an', 'our', 'my', 'we', 'us', 'is', 'are', 'was', 'were', 'for', 'of', 'to', 'at',
  'on', 'in', 'and', 'or', 'but', 'that', 'this', 'it', 'they', 'them', 'just', 'now', 'got',
  'quoted', 'quote', 'quotes', 'charging', 'charged', 'paying', 'paid', 'pay', 'says', 'said',
  'me', 'him', 'her', 'per', 'each', 'about', 'around', 'from', 'up', 'down', 'been', 'have', 'has',
  // WHO — the counterparty is the operator's business relationship, not a market term.
  'supplier', 'suppliers', 'vendor', 'vendors', 'distributor', 'distributors', 'guy', 'company',
  // WHEN — a time reference narrows a market query to nothing useful.
  'week', 'weeks', 'today', 'yesterday', 'tomorrow', 'month', 'months', 'year', 'years',
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'lately',
  'currently', 'right', 'still', 'again',
]);

/** Units of sale, kept because they are what a price is quoted PER. */
const UNIT_WORDS = new Set(['case', 'cases', 'unit', 'units', 'pound', 'pounds', 'lb', 'lbs', 'kg', 'litre', 'liter', 'gallon', 'box', 'boxes', 'bag', 'bags', 'hour', 'hours']);

/**
 * Find a quantified claim about the operator's own business, or nothing.
 *
 * Requires BOTH a possessive and commercial language. A number alone is not a
 * claim — "there were 40 people in here" is not something to fact-check, and
 * treating it as one is how an assistant becomes tiresome.
 */
export function extractQuantifiedClaim(text: string): QuantifiedClaim | null {
  const t = String(text ?? '').trim();
  if (!t || !OWNED.test(t) || !COMMERCIAL.test(t)) return null;

  const currency = CURRENCY.exec(t);
  const percent = PERCENT.exec(t);
  const match = currency ?? percent;
  if (!match) return null;

  const statedValue = Number(String(match[1]).replace(/,/g, ''));
  if (!Number.isFinite(statedValue) || statedValue <= 0) return null;

  return {
    subject: subjectOf(t),
    statedValue,
    unit: currency ? 'currency' : 'percent',
    raw: t,
  };
}

/**
 * Reduce a fragment to the thing being priced.
 *
 * The COMMODITY leads and the unit follows, so the query reads the way a market
 * question is actually phrased — "tomatoes case", not "case tomatoes week". Two
 * words is deliberate: more terms narrow a search toward nothing, and the
 * benchmark is the point.
 */
function subjectOf(text: string): string {
  const words = text
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOPWORDS.has(w));
  const units = words.filter((w) => UNIT_WORDS.has(w));
  const goods = words.filter((w) => !UNIT_WORDS.has(w));
  const subject = [goods[0], units[0]].filter(Boolean).join(' ').trim();
  return subject || goods.slice(0, 2).join(' ').trim() || 'pricing';
}

/**
 * The query that may leave the machine.
 *
 * Every number, currency amount and possessive is removed, so what goes out is a
 * generic market question and never the operator's position. Their figure is what
 * is being checked; it is not a search term.
 */
export function buildSafeLookupQuery(claim: QuantifiedClaim): string {
  const generic = claim.subject
    .replace(/\d[\d.,]*/g, ' ')
    .replace(/\b(?:my|our|we|us|their)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const suffix = claim.unit === 'currency' ? 'average wholesale price' : 'typical benchmark';
  return `${generic} ${suffix}`.replace(/\s+/g, ' ').trim();
}

/**
 * Does this query still carry anything of the operator's? Used as an assertion
 * rather than a comment — a leak would not announce itself, and the query is the
 * one thing here that actually crosses the boundary.
 */
export function leaksOperatorData(query: string, claim: QuantifiedClaim): string[] {
  const leaks: string[] = [];
  if (/\d/.test(query)) leaks.push('a numeric value');
  if (query.includes(String(claim.statedValue))) leaks.push(`the stated figure ${claim.statedValue}`);
  if (/\b(?:my|our|we|us)\b/i.test(query)) leaks.push('a possessive');
  if (/\$/.test(query)) leaks.push('a currency amount');
  return leaks;
}

export interface ComparisonSource {
  url: string;
  extract: string;
}

export interface ObservationCandidate {
  text: string;
  subject: string;
  sources: ComparisonSource[];
  magnitude: number;
  /**
   * Always true here. extractQuantifiedClaim requires a possessive AND commercial
   * language, so ownership is settled before a candidate can exist — and the
   * subject is then sanitised for the outbound lookup, which removes the very
   * words a downstream re-test would look for.
   */
  concernsOperatorBusiness: true;
  observedAt: string;
}

/**
 * Compare what the operator said against what was retrieved.
 *
 * Returns nothing unless a benchmark figure was actually FOUND in the retrieved
 * text. An absent benchmark is not a zero and not an average — it means the
 * lookup did not answer the question, and inventing a comparison from that would
 * be exactly the fabrication the surfacing rules exist to prevent.
 */
export function observationFromComparison(
  claim: QuantifiedClaim,
  sources: ComparisonSource[],
  now: () => Date = () => new Date(),
): ObservationCandidate | null {
  const usable = (sources ?? []).filter((s) => s?.url && s?.extract?.trim());
  if (usable.length === 0) return null;

  const benchmarks: number[] = [];
  for (const source of usable) {
    const pattern = claim.unit === 'currency' ? /(?:\$|usd\s*)(\d+(?:[.,]\d+)?)/gi : /(\d+(?:\.\d+)?)\s*(?:%|percent)/gi;
    let m: RegExpExecArray | null;
    while ((m = pattern.exec(source.extract))) {
      const value = Number(String(m[1]).replace(/,/g, ''));
      if (Number.isFinite(value) && value > 0) benchmarks.push(value);
    }
  }
  if (benchmarks.length === 0) return null;

  // MEDIAN, not mean. One outlier in a snippet — a premium listing, a typo —
  // should not move the comparison enough to trigger a remark.
  benchmarks.sort((a, b) => a - b);
  const mid = Math.floor(benchmarks.length / 2);
  const benchmark = benchmarks.length % 2 === 0 ? (benchmarks[mid - 1]! + benchmarks[mid]!) / 2 : benchmarks[mid]!;
  if (benchmark <= 0) return null;

  const magnitude = (claim.statedValue - benchmark) / benchmark;
  const pct = Math.round(Math.abs(magnitude) * 100);
  const direction = magnitude > 0 ? 'above' : 'below';
  // Formatted for SPEECH, not for a log. "$41.5" is read aloud as "forty-one
  // point five" — a currency amount has two decimal places or none, and a
  // half-spoken number sounds like a fault in the assistant rather than a price.
  const shown = claim.unit === 'currency'
    ? `$${Number.isInteger(benchmark) ? benchmark : benchmark.toFixed(2)}`
    : `${Number.isInteger(benchmark) ? benchmark : benchmark.toFixed(1)}%`;

  return {
    // Phrased as an observation the operator can push back on, not a verdict.
    // "I'm seeing" is honest about it being what Solomon retrieved rather than
    // what is true.
    text: `That ${claim.subject} is ${pct}% ${direction} what I'm seeing — around ${shown} across ${usable.length} source${usable.length === 1 ? '' : 's'}.`,
    subject: claim.subject,
    sources: usable,
    magnitude,
    // Established at extraction — see the field's note. Not re-derivable from the
    // sanitised subject, by design.
    concernsOperatorBusiness: true,
    observedAt: now().toISOString(),
  };
}
