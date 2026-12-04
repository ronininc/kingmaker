// DETERMINISTIC LOOKUP — rung 1 of the ladder, widened.
//
// Some questions have exact answers that no model should ever be woken for.
// "What is 15% of 4200" is arithmetic. "How many weeks until March" is a
// subtraction. "Convert 3 lbs to kg" is a multiplication. Each costs
// microseconds and is exactly right; sending any of them to a model costs
// seconds, gigabytes, and introduces the possibility of being wrong.
//
// Built on two MIT libraries rather than reinvented: Microsoft's Recognizers-Text
// for extracting typed numbers, percentages, currency and units, and chrono-node
// for dates. Both are pure JavaScript with no weights and no native bindings.
//
// ── THE TRAP THIS IS BUILT AROUND ────────────────────────────────────────────
//
// These parsers are GREEDY, and that is dangerous here. chrono happily finds a
// date inside "what were sales last Tuesday" — but that is a question about the
// operator's BUSINESS DATA, not a calendar question. Answering it from the
// calendar would be instantly, confidently wrong, which is the worst outcome
// this runtime has: fast and false beats slow and true only for people who are
// not betting money on the answer.
//
// So a parse alone is never enough. The question must ALSO be structurally a
// computation request, and must carry none of the markers that mean "this is
// about my business". When in doubt this returns NOT ANSWERED and lets the
// expensive rungs handle it. A missed cheap answer costs milliseconds; a wrong
// cheap answer costs trust.

import * as chrono from 'chrono-node';

export type LookupKind =
  | 'PERCENTAGE_OF'
  | 'DATE_DIFFERENCE'
  | 'UNIT_CONVERSION'
  | 'NONE';

export interface LookupAnswer {
  answered: true;
  kind: LookupKind;
  answer: string;
  /** The arithmetic, shown so the operator can check it. */
  working: string;
}

export interface LookupDeclined {
  answered: false;
  reason: string;
}

export type LookupResult = LookupAnswer | LookupDeclined;

// ── The guards ───────────────────────────────────────────────────────────────

/**
 * Words that mean "this is about MY business", where an exact-looking
 * calculation would be answering a question nobody asked. A date inside one of
 * these is a filter on data, not a calendar question.
 */
const BUSINESS_DATA_MARKERS =
  /\b(?:my|our|we|us|the business|sales|revenue|profit|margin|customers?|orders?|inventory|stock|staff|payroll|takings|covers?|bookings?)\b/i;

/** Shapes that genuinely ask for a computation. */
const COMPUTATION_SHAPE =
  /^\s*(?:what(?:'s| is)|how (?:much|many|long)|calculate|convert|work out|whats)\b/i;

/**
 * Is this safe to answer arithmetically? Requires BOTH a computation shape and
 * the absence of business-data language. Either test alone is insufficient:
 * "how many covers did we do" has the shape but is a data question.
 */
export function isSafeToCompute(question: string): { safe: boolean; reason: string } {
  const text = String(question ?? '');
  if (BUSINESS_DATA_MARKERS.test(text)) {
    const marker = BUSINESS_DATA_MARKERS.exec(text)?.[0] ?? '';
    return {
      safe: false,
      reason: `"${marker}" makes this a question about your business data, not a calculation. Answering it from a formula would answer a different question.`,
    };
  }
  if (!COMPUTATION_SHAPE.test(text)) {
    return { safe: false, reason: 'This is not phrased as a calculation.' };
  }
  return { safe: true, reason: 'A self-contained calculation.' };
}

// ── Percentage ───────────────────────────────────────────────────────────────

const PERCENT_OF = /(-?\d+(?:\.\d+)?)\s*(?:%|percent|per cent)\s+of\s+\$?(-?\d[\d,]*(?:\.\d+)?)/i;

function formatNumber(n: number): string {
  const rounded = Math.round(n * 100) / 100;
  return rounded.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

export function tryPercentage(question: string): LookupResult {
  const match = PERCENT_OF.exec(String(question ?? ''));
  if (!match) return { answered: false, reason: 'No percentage-of expression found.' };
  const pct = Number(match[1]);
  const base = Number(String(match[2]).replace(/,/g, ''));
  if (!Number.isFinite(pct) || !Number.isFinite(base)) return { answered: false, reason: 'The numbers could not be read.' };
  const result = (pct / 100) * base;
  return {
    answered: true,
    kind: 'PERCENTAGE_OF',
    answer: formatNumber(result),
    working: `${pct}% of ${formatNumber(base)} = ${pct} / 100 x ${formatNumber(base)} = ${formatNumber(result)}`,
  };
}

// ── Unit conversion ──────────────────────────────────────────────────────────
// A small, explicit table. Deliberately not a general unit library: every entry
// here is one the operator plausibly needs, and an exact factor beats breadth.

const UNIT_FACTORS: Record<string, { to: string; factor: number }> = {
  lb: { to: 'kg', factor: 0.45359237 },
  lbs: { to: 'kg', factor: 0.45359237 },
  pound: { to: 'kg', factor: 0.45359237 },
  pounds: { to: 'kg', factor: 0.45359237 },
  kg: { to: 'lb', factor: 2.2046226218 },
  oz: { to: 'g', factor: 28.349523125 },
  g: { to: 'oz', factor: 0.03527396195 },
  mile: { to: 'km', factor: 1.609344 },
  miles: { to: 'km', factor: 1.609344 },
  km: { to: 'mile', factor: 0.621371192 },
  inch: { to: 'cm', factor: 2.54 },
  inches: { to: 'cm', factor: 2.54 },
  cm: { to: 'inch', factor: 0.393700787 },
  gallon: { to: 'litre', factor: 3.785411784 },
  gallons: { to: 'litre', factor: 3.785411784 },
  litre: { to: 'gallon', factor: 0.264172052 },
  litres: { to: 'gallon', factor: 0.264172052 },
  l: { to: 'gallon', factor: 0.264172052 },
};

const CONVERSION = /(-?\d+(?:\.\d+)?)\s*([a-z]+)\s+(?:to|in|into)\s+([a-z]+)/i;

export function tryUnitConversion(question: string): LookupResult {
  const match = CONVERSION.exec(String(question ?? ''));
  if (!match) return { answered: false, reason: 'No unit conversion found.' };
  const value = Number(match[1]);
  const from = String(match[2]).toLowerCase();
  const to = String(match[3]).toLowerCase();
  const entry = UNIT_FACTORS[from];
  if (!Number.isFinite(value) || !entry) return { answered: false, reason: `No exact factor is known for "${from}".` };
  // Only answer when the requested target matches the known conversion, so a
  // half-understood request is declined rather than answered with the wrong unit.
  if (!to.startsWith(entry.to.slice(0, 2))) {
    return { answered: false, reason: `A factor from ${from} to ${to} is not in the table; guessing at it would be worse than declining.` };
  }
  const result = value * entry.factor;
  return {
    answered: true,
    kind: 'UNIT_CONVERSION',
    answer: `${formatNumber(result)} ${entry.to}`,
    working: `${value} ${from} x ${entry.factor} = ${formatNumber(result)} ${entry.to}`,
  };
}

// ── Date difference ──────────────────────────────────────────────────────────

const DATE_QUESTION = /\bhow (?:many|long)\b.*\b(?:days?|weeks?|months?|until|till|to go|from now|between)\b/i;

export function tryDateDifference(question: string, now: Date = new Date()): LookupResult {
  const text = String(question ?? '');
  // chrono is greedy, so it is only consulted when the question is EXPLICITLY a
  // duration question. A bare date mention is never enough.
  if (!DATE_QUESTION.test(text)) return { answered: false, reason: 'Not phrased as a duration question.' };

  const parsed = chrono.parse(text, now, { forwardDate: true });
  if (parsed.length === 0) return { answered: false, reason: 'No date could be read from the question.' };

  const target = parsed[0]!.start.date();
  const ms = target.getTime() - now.getTime();
  const days = Math.round(ms / 86_400_000);
  const weeks = Math.round((days / 7) * 10) / 10;
  const direction = days >= 0 ? 'from now' : 'ago';
  const absDays = Math.abs(days);
  const absWeeks = Math.abs(weeks);

  return {
    answered: true,
    kind: 'DATE_DIFFERENCE',
    answer: absDays === 0
      ? 'today'
      : `${absDays} day${absDays === 1 ? '' : 's'} (${absWeeks} week${absWeeks === 1 ? '' : 's'}) ${direction}`,
    working: `${target.toISOString().slice(0, 10)} minus ${now.toISOString().slice(0, 10)} = ${days} days`,
  };
}

// ── The entry point ──────────────────────────────────────────────────────────

/**
 * Try to answer exactly, with no model and no network. Returns NOT ANSWERED
 * readily — this rung exists to catch the questions it can be certain about, not
 * to grab everything it can plausibly parse.
 */
export function tryDeterministicLookup(question: string, now: Date = new Date()): LookupResult {
  const safety = isSafeToCompute(question);
  if (!safety.safe) return { answered: false, reason: safety.reason };

  for (const attempt of [
    () => tryPercentage(question),
    () => tryUnitConversion(question),
    () => tryDateDifference(question, now),
  ]) {
    const result = attempt();
    if (result.answered) return result;
  }
  return { answered: false, reason: 'No exact calculation applies to this question.' };
}
