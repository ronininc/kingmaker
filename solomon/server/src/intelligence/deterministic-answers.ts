// DETERMINISTIC ANSWERS — questions that a real local tool settles exactly, with no model guessing.
//
// Doctrine (operator): "reach out for deterministic truth". A time value is a FIXED VARIABLE: the
// system clock settles it completely, so it must never be answered from a template or a model's
// recollection. These answers carry their reading as EVIDENCE (one deterministic source spot) and
// are LOCAL_PROVEN — truthfully local, never dressed up as an online source.
//
// This runs BEFORE the informational topic templates, because the failure it fixes was real:
// "what time is it" fell through to the GENERAL business template and returned
// "Solomon answers business-advice questions directly with practical levers..." at 0.9 confidence.

// ── WHY ARITHMETIC IS HERE ───────────────────────────────────────────────────
//
// The header above describes a failure that was fixed for THREE question kinds
// and left open for every other kind that a local tool settles exactly. "What is
// 2 plus 2?" fell through the same hole and produced the same sentence — the
// business-advice template — after searching the internet for it: three pages,
// two sites, six passages, confidence 0.2, and no "4" anywhere in the answer.
//
// Searching the web for 2+2 is not a weak answer, it is a category error. The
// value is FIXED, like the clock: nothing on the internet can make it more true,
// and a retrieved passage about it is strictly worse evidence than doing the sum.
//
// So the same doctrine extends: if a local tool settles it exactly, that tool
// answers, and no model or search is consulted at all.

export type DeterministicKind = 'time' | 'date' | 'weekday' | 'arithmetic';

export interface DeterministicAnswer {
  kind: DeterministicKind;
  /** The spoken/rendered answer — a real reading, not a template. */
  answer: string;
  /** The bare reading, for the evidence source value. */
  reading: string;
  sourceLabel: string;
  detail: string;
}

// Keyword-first candidate trigger, then question-shape validation. Whisper commonly
// contracts “what's the time” to “what's time”; requiring the filler word `the`
// sent that clean intent into web search. The surrounding question cue prevents a
// bare phrase such as “time management plan” from becoming a clock request.
// A trailing "zone" turns a clock request into a TIME-ZONE question ("what time zone is Phoenix
// in"), which must NOT be answered as the current clock reading — negative-lookahead each "time"
// alternative that could precede it, so "what's the time" still fires but "what time zone" doesn't.
const TIME_Q = /\bwhat(?:'?s| is)?\s+(?:the\s+)?time\b(?!\s+zones?\b)|\bwhat\s+time\s+is\s+it\b|\bcurrent\s+time\b(?!\s+zones?\b)|\btime\s+is\s+it\b|\b(?:tell|give|show)\s+me\s+(?:the\s+)?time\b(?!\s+zones?\b)|\bo'?clock\b/i;
const DATE_Q = /\bwhat(?:'?s| is)?\s+(?:the\s+)?(?:today'?s\s+)?date\b|\bwhat\s+day\s+of\s+the\s+month\b|\btoday'?s\s+date\b|\bwhat\s+is\s+today\b/i;
const WEEKDAY_Q = /\bwhat\s+day\s+(?:of\s+the\s+week\s+)?is\s+it\b|\bwhat\s+day\s+is\s+it\b|\bwhich\s+day\s+is\s+it\b/i;

function fmtTime(at: Date, timeZone?: string): string {
  return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short', timeZone }).format(at);
}
function fmtDate(at: Date, timeZone?: string): string {
  return new Intl.DateTimeFormat(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone }).format(at);
}
function fmtWeekday(at: Date, timeZone?: string): string {
  return new Intl.DateTimeFormat(undefined, { weekday: 'long', timeZone }).format(at);
}

// ── A NAMED PLACE ────────────────────────────────────────────────────────────
//
// "What time is it in Tokyo?" matched TIME_Q and was answered from the LOCAL clock at confidence
// 1.0 (measured 2026-09-23). The clock is only deterministic truth for the place it is in; for any
// other place the reading must be CONVERTED through the tz database, and when the place can't be
// resolved to exactly one zone the lane declines (returns null) rather than answer for the wrong
// place. The zone data is the runtime's own ICU tz database — offline, no lookup, no dataset.

/** Words after "in"/"for" that are about WHEN or HERE, not a place. */
const NOT_A_PLACE = /^(?:here|my area|my time ?zone|local(?: time)?|the (?:morning|afternoon|evening|world)|total|minutes|seconds|hours)$/i;
const TRAILING_FILLER = /\s+(?:right now|now|currently|today|at the moment|please|exactly)$/i;

/** The place a clock question names ("... in Tokyo right now?" → "Tokyo"), or null. */
function namedPlace(query: string): string | null {
  const m = /\b(?:in|for)\s+([a-z][a-z .'’-]*?)\s*[?!.]*$/i.exec(query.trim());
  if (!m) return null;
  let place = m[1]!.trim();
  for (let prev = ''; prev !== place;) { prev = place; place = place.replace(TRAILING_FILLER, '').trim(); }
  place = place.replace(/^the\s+/i, '').trim();
  if (!place || NOT_A_PLACE.test(place) || NOT_A_PLACE.test(`the ${place}`)) return null;
  return place;
}

const norm = (s: string) => s.toLowerCase().replace(/[_’'.]/g, ' ').replace(/\s+/g, ' ').trim();
let zoneIndex: Map<string, string[]> | null = null;

/** place name → candidate IANA zones: the city part of every zone id, plus every country's zones. */
function buildZoneIndex(): Map<string, string[]> {
  const index = new Map<string, string[]>();
  const add = (name: string, zones: string[]) => {
    const key = norm(name);
    const merged = new Set([...(index.get(key) ?? []), ...zones]);
    index.set(key, [...merged]);
  };
  const zones: string[] = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  for (const zone of zones) add(zone.split('/').pop()!, [zone]);
  // Country → zones needs Intl.Locale#getTimeZones (V8 ≥ 12); without it only cities resolve.
  const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });
  for (let a = 65; a <= 90; a++) {
    for (let b = 65; b <= 90; b++) {
      const code = String.fromCharCode(a, b);
      const locale = new Intl.Locale(`und-${code}`) as Intl.Locale & { getTimeZones?: () => string[] | undefined };
      const tz = locale.getTimeZones?.();
      if (!tz?.length) continue;
      const name = regionNames.of(code);
      if (name && name !== code) add(name, tz);
    }
  }
  return index;
}

/** Exactly one IANA zone for a place, or null when unknown or ambiguous (e.g. "United States"). */
export function resolvePlaceTimeZone(place: string): string | null {
  zoneIndex ??= buildZoneIndex();
  const zones = zoneIndex.get(norm(place));
  return zones?.length === 1 ? zones[0]! : null;
}

// ── ARITHMETIC ───────────────────────────────────────────────────────────────

const NUMBER_WORDS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8,
  nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
  sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30,
  forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100,
  thousand: 1000, million: 1000000,
};

/** A question form. A bare "20 percent" in conversation is NOT a sum to solve. */
const ASKS_A_SUM = /\b(?:what(?:'?s| is| are)?|how much is|how many is|calculate|compute|work out|whats)\b/i;

type Op = '+' | '-' | '*' | '/' | '%of';

const OPERATORS: Array<{ match: RegExp; op: Op }> = [
  { match: /\s*(?:\+|\bplus\b|\band\b|\badded to\b)\s*/i, op: '+' },
  { match: /\s*(?:-|\bminus\b|\bless\b|\btake away\b|\bsubtract(?:ed by)?\b)\s*/i, op: '-' },
  { match: /\s*(?:\*|×|\btimes\b|\bmultiplied by\b)\s*/i, op: '*' },
  { match: /\s*(?:\/|÷|\bdivided by\b|\bover\b)\s*/i, op: '/' },
];

/** "forty two" / "1,284.99" / "12" -> a number, or null. */
function parseNumber(text: string): number | null {
  const t = String(text || '').trim().toLowerCase().replace(/,/g, '');
  if (!t) return null;
  if (/^-?\d+(?:\.\d+)?$/.test(t)) return Number(t);
  const words = t.split(/[\s-]+/).filter(Boolean);
  if (words.length === 0 || !words.every((w) => w in NUMBER_WORDS || w === 'and')) return null;
  let total = 0;
  let current = 0;
  for (const w of words) {
    if (w === 'and') continue;
    const v = NUMBER_WORDS[w]!;
    if (v === 100) current = (current || 1) * 100;
    else if (v >= 1000) { total += (current || 1) * v; current = 0; }
    else current += v;
  }
  const n = total + current;
  return Number.isFinite(n) ? n : null;
}

/** Trim the question wrapper so only the expression is left. */
function stripQuestion(q: string): string {
  return q
    .replace(/^[^a-z0-9(+-]*/i, '')
    .replace(/\b(?:what(?:'?s| is| are)?|how much is|how many is|calculate|compute|work out|whats|please|tell me)\b/gi, ' ')
    .replace(/[?!.]+\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatNumber(n: number): string {
  if (Number.isInteger(n)) return String(n);
  // Two decimals unless more precision is genuinely present — "1.5" reads better
  // than "1.50", and "0.3333333" is noise rather than accuracy.
  const rounded = Math.round(n * 1e6) / 1e6;
  return String(Number(rounded.toFixed(6)));
}

/**
 * Solve a simple arithmetic question exactly.
 *
 * DELIBERATELY NARROW, and it returns null rather than guessing. Two operands and
 * one operator covers what people actually ask aloud; anything more elaborate
 * falls through to normal reasoning rather than being half-parsed into a
 * confident wrong number, which is the worst outcome available here.
 *
 * No eval, ever — the input is spoken text from an open microphone, and handing
 * that to an evaluator is a remote-code-execution hole with extra steps.
 */
export function resolveArithmetic(query: string): { reading: string; expression: string } | null {
  const raw = String(query || '');
  // A √ symbol, a caret power (2^3) or the words root/squared/cubed/power make a sum
  // just as much as a +/- symbol does — otherwise "square root of 16" would trip the
  // first guard and fall straight through to search, which is the exact miss being fixed.
  if (
    !ASKS_A_SUM.test(raw) &&
    !/[\d+\-*/×÷^√]/.test(raw) &&
    !/\b(?:square\s+root|sqrt|squared|cubed|to the power|raised to)\b/i.test(raw)
  ) {
    return null;
  }

  const body = stripQuestion(raw);
  if (!body) return null;

  // Percent-of is its own shape: "15% of 240", "15 percent of 240".
  const pct = /^(.+?)\s*(?:%|\bpercent\b|\bper ?cent\b)\s+of\s+(.+)$/i.exec(body);
  if (pct) {
    const a = parseNumber(pct[1]!);
    const b = parseNumber(pct[2]!);
    if (a === null || b === null) return null;
    return { reading: formatNumber((a / 100) * b), expression: `${formatNumber(a)}% of ${formatNumber(b)}` };
  }

  // Square root: "square root of 16", "sqrt of 16", "√16", "root of 144". A fixed value,
  // exactly like a sum — computed here, never searched for. Declines a negative radicand
  // rather than pretending a real answer exists.
  const sqrtMatch = /^(?:the\s+)?(?:square\s+root|sqrt|√)\s*(?:of\s+)?(.+)$/i.exec(body)
    ?? /^√\s*(.+)$/i.exec(raw.replace(/[?!.]+\s*$/, ''));
  if (sqrtMatch) {
    const n = parseNumber(sqrtMatch[1]!);
    if (n === null) return null;
    if (n < 0) return { reading: 'undefined — a negative number has no real square root', expression: `√${formatNumber(n)}` };
    return { reading: formatNumber(Math.sqrt(n)), expression: `√${formatNumber(n)}` };
  }

  // Powers: "2 to the power of 3", "2 raised to 3", "2^3", "5 squared", "3 cubed".
  const squared = /^(.+?)\s+squared$/i.exec(body);
  if (squared) {
    const base = parseNumber(squared[1]!);
    if (base === null) return null;
    return { reading: formatNumber(base ** 2), expression: `${formatNumber(base)}^2` };
  }
  const cubed = /^(.+?)\s+cubed$/i.exec(body);
  if (cubed) {
    const base = parseNumber(cubed[1]!);
    if (base === null) return null;
    return { reading: formatNumber(base ** 3), expression: `${formatNumber(base)}^3` };
  }
  const power = /^(.+?)\s*(?:\^|\*\*|to the power of|to the|raised to(?: the power of)?)\s*(.+)$/i.exec(body);
  if (power) {
    const base = parseNumber(power[1]!);
    const exp = parseNumber(power[2]!.replace(/\b(?:power|th|rd|nd|st)\b/gi, '').trim() || power[2]!);
    if (base === null || exp === null) return null;
    const value = base ** exp;
    if (!Number.isFinite(value)) return null;
    return { reading: formatNumber(value), expression: `${formatNumber(base)}^${formatNumber(exp)}` };
  }

  for (const { match, op } of OPERATORS) {
    // Split on the FIRST operator only — a two-operand sum. A chain would need
    // precedence rules, and getting those subtly wrong is worse than declining.
    const m = match.exec(body);
    if (!m || m.index === 0) continue;
    const left = body.slice(0, m.index);
    const right = body.slice(m.index + m[0].length);
    const a = parseNumber(left);
    const b = parseNumber(right);
    if (a === null || b === null) continue;

    if (op === '/' && b === 0) {
      // Not an answer, and not something to hand to a model either.
      return { reading: 'undefined — nothing can be divided by zero', expression: `${formatNumber(a)} ÷ 0` };
    }
    const value = op === '+' ? a + b : op === '-' ? a - b : op === '*' ? a * b : a / b;
    const symbol = op === '+' ? '+' : op === '-' ? '−' : op === '*' ? '×' : '÷';
    return { reading: formatNumber(value), expression: `${formatNumber(a)} ${symbol} ${formatNumber(b)}` };
  }
  return null;
}

/**
 * Resolve a question a local tool answers exactly. Returns null when no deterministic tool applies,
 * so the caller falls through to normal reasoning — this never guesses and never partially matches.
 */
export function resolveDeterministicAnswer(query: string, now: Date = new Date()): DeterministicAnswer | null {
  const q = String(query || '');
  // Order matters: weekday and date are more specific than the bare time matcher.
  const clockKind: DeterministicKind | null = WEEKDAY_Q.test(q) ? 'weekday' : DATE_Q.test(q) ? 'date' : TIME_Q.test(q) ? 'time' : null;
  if (clockKind) {
    const place = namedPlace(q);
    const timeZone = place ? resolvePlaceTimeZone(place) : null;
    // A place we can't pin to one zone: decline, so normal reasoning answers — never the local clock.
    if (place && !timeZone) return null;
    const where = place && timeZone ? ` in ${place}` : '';
    const detail = timeZone
      ? `System clock converted to ${timeZone} (tz database) — deterministic, not a model guess`
      : 'Local device clock — deterministic, not a model guess';
    const tz = timeZone ?? undefined;
    if (clockKind === 'weekday') {
      const reading = fmtWeekday(now, tz);
      return { kind: 'weekday', reading, answer: `It's ${reading}${where}.`, sourceLabel: 'System clock', detail };
    }
    if (clockKind === 'date') {
      const reading = fmtDate(now, tz);
      return { kind: 'date', reading, answer: where ? `It's ${reading}${where}.` : `Today is ${reading}.`, sourceLabel: 'System clock', detail };
    }
    const reading = fmtTime(now, tz);
    return { kind: 'time', reading, answer: `It's ${reading}${where}.`, sourceLabel: 'System clock', detail };
  }
  // LAST, because the clock questions are more specific. Arithmetic is checked
  // after them so "what day is it" is never mistaken for a subtraction.
  const sum = resolveArithmetic(q);
  if (sum) {
    return {
      kind: 'arithmetic',
      reading: sum.reading,
      answer: `${sum.expression} = ${sum.reading}.`,
      sourceLabel: 'Exact calculation',
      detail: 'Computed locally — deterministic, no model and no search',
    };
  }
  return null;
}

/** True when a local tool can settle this question exactly. */
export function isDeterministicQuery(query: string): boolean {
  return resolveDeterministicAnswer(query) !== null;
}
