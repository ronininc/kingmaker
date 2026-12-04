// WP5 — deterministic "when" parsing for goals and reminders. No model, no network.
//
// The clock is injected (`now`), so a test pins every result. Local time is used throughout: the
// operator says "tomorrow at 6pm" in the time zone of the machine they are talking to.
//
// Understood (case-insensitive, anywhere in the text):
//   ISO dates             2026-10-15, 2026-10-15T18:00, 2026-10-15 18:00
//   relative              in 2 hours, in an hour, in half an hour, in 30 minutes, in 3 days, in a week, in two weeks
//   day words             today, tonight, tomorrow (morning|afternoon|evening|night), end of day / eod
//   weekdays              monday … sunday, on friday, this friday, next friday, by friday
//   clock times           at 6pm, at 6:30 pm, at 18:00, at 6 (1–7 read as pm), at noon, at midnight
//   months                by March, by the end of March, by March 15, on March 15th, March 15
//   periods               this/next week|month|quarter|year, by the end of the week|month|quarter|year
// "next friday" means the next Friday to come (the same as "friday"); documented in docs/SOLOMON_GOALS.md.

export type WhenKind = 'instant' | 'deadline';

export interface ParsedWhen {
  /** ISO timestamp, or null when nothing in the text is a time. */
  dueAt: string | null;
  /** A short human label for the horizon ("this quarter", "by March", "tomorrow at 6:00 PM"). */
  horizon: string | null;
  /** The exact substring that was recognised, so callers can strip it from a title. */
  matched: string | null;
  /** 'instant' for a point in time (reminders), 'deadline' for an end-of-period target (goals). */
  kind: WhenKind | null;
}

export interface ParseWhenOptions {
  now?: Date;
  /** Hour used when a DAY is named without a clock time: 'end' → 23:59 (goal deadlines), 'morning' → 09:00 (reminders). */
  dayDefault?: 'end' | 'morning';
}

const NONE: ParsedWhen = { dueAt: null, horizon: null, matched: null, kind: null };

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MONTH_ALIASES: Record<string, number> = {
  jan: 0, feb: 1, mar: 2, apr: 3, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11,
};
const NUMBER_WORDS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11,
  twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, 'forty-five': 45, fortyfive: 45, sixty: 60, ninety: 90, couple: 2, few: 3,
};

function monthIndex(word: string): number {
  const w = word.toLowerCase().replace(/\.$/, '');
  const full = MONTHS.indexOf(w);
  if (full >= 0) return full;
  return MONTH_ALIASES[w] ?? -1;
}

function endOfDay(d: Date): Date { const x = new Date(d); x.setHours(23, 59, 0, 0); return x; }
function atHour(d: Date, h: number, m = 0): Date { const x = new Date(d); x.setHours(h, m, 0, 0); return x; }
function addDays(d: Date, n: number): Date { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
function dayDefaultOf(d: Date, opt: ParseWhenOptions): Date { return opt.dayDefault === 'morning' ? atHour(d, 9) : endOfDay(d); }

function formatClock(d: Date): string {
  let h = d.getHours();
  const m = d.getMinutes();
  const pm = h >= 12;
  h = h % 12 === 0 ? 12 : h % 12;
  return `${h}:${String(m).padStart(2, '0')} ${pm ? 'PM' : 'AM'}`;
}

/** "6pm", "6:30 pm", "18:00", "6", "noon", "midnight" → {h, m} or null. */
function parseClock(raw: string): { h: number; m: number } | null {
  const t = raw.trim().toLowerCase().replace(/\./g, '');
  if (t === 'noon' || t === 'midday') return { h: 12, m: 0 };
  if (t === 'midnight') return { h: 23, m: 59 };
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)?$/.exec(t);
  if (!m) return null;
  let h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  if (h > 23 || min > 59) return null;
  const mer = m[3];
  if (mer) {
    if (h > 12 || h === 0) return null;
    if (mer.startsWith('p') && h !== 12) h += 12;
    if (mer.startsWith('a') && h === 12) h = 0;
  } else if (!m[2] && h >= 1 && h <= 7) {
    h += 12; // "at 6" in conversation means 6 PM
  }
  return { h, m: min };
}

const CLOCK_RE = /\bat\s+(noon|midday|midnight|\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?|am|pm)?)(?![\w:])/i;
const PERIOD_RE = /\b(?:by\s+the\s+end\s+of\s+(?:the\s+|this\s+)?|(?:by\s+)?(this|next)\s+)(week|month|quarter|year)\b/i;
const RELATIVE_RE = /\bin\s+(?:(half\s+an?)\s+(hour)|(\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|forty-five|fortyfive|sixty|ninety|couple(?:\s+of)?|few)\s+(minutes?|mins?|hours?|hrs?|days?|weeks?|months?))\b/i;
const ISO_RE = /\b(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?\b/;
const MONTH_DAY_RE = /\b(?:(by|on|before)\s+)?(?:the\s+end\s+of\s+)?(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)\.?(?:\s+(\d{1,2})(?:st|nd|rd|th)?)?(?:,?\s+(\d{4}))?\b/i;
const DAYWORD_RE = /\b(?:(by)\s+)?(today|tonight|tomorrow|end\s+of\s+(?:the\s+)?day|eod)(?:\s+(morning|afternoon|evening|night))?\b/i;
const WEEKDAY_RE = /\b(?:(by|on|this|next|coming)\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/i;

function numberOf(word: string): number {
  const w = word.toLowerCase().replace(/\s+of$/, '');
  if (/^\d+$/.test(w)) return Number(w);
  return NUMBER_WORDS[w] ?? NaN;
}

function periodEnd(now: Date, unit: string, next: boolean): Date {
  const d = new Date(now);
  if (unit === 'week') {
    // End of the week = the coming Sunday 23:59 (Sunday itself counts as the end of this week).
    const toSunday = (7 - d.getDay()) % 7;
    return endOfDay(addDays(d, toSunday + (next ? 7 : 0)));
  }
  if (unit === 'month') {
    const month = d.getMonth() + (next ? 1 : 0);
    return endOfDay(new Date(d.getFullYear(), month + 1, 0));
  }
  if (unit === 'quarter') {
    const q = Math.floor(d.getMonth() / 3) + (next ? 1 : 0);
    return endOfDay(new Date(d.getFullYear(), q * 3 + 3, 0));
  }
  return endOfDay(new Date(d.getFullYear() + (next ? 1 : 0), 11, 31));
}

/**
 * Parse the first "when" in `text`. Deterministic for a given `now`. Returns NONE (all nulls) when
 * nothing in the text is a time — never a guess.
 */
export function parseWhen(text: string, options: ParseWhenOptions = {}): ParsedWhen {
  const now = options.now ?? new Date();
  const source = String(text ?? '');
  if (!source.trim()) return NONE;

  // ISO first: unambiguous.
  const iso = ISO_RE.exec(source);
  if (iso) {
    const [, y, mo, da, hh, mm] = iso;
    const base = new Date(Number(y), Number(mo) - 1, Number(da));
    if (!Number.isNaN(base.getTime()) && base.getMonth() === Number(mo) - 1) {
      const due = hh ? atHour(base, Number(hh), Number(mm)) : dayDefaultOf(base, options);
      return { dueAt: due.toISOString(), horizon: hh ? `${iso[0]}` : `by ${iso[0].slice(0, 10)}`, matched: iso[0], kind: hh ? 'instant' : 'deadline' };
    }
  }

  // "in 2 hours" / "in half an hour".
  const rel = RELATIVE_RE.exec(source);
  if (rel) {
    const half = Boolean(rel[1]);
    const amount = half ? 0.5 : numberOf(rel[3] ?? '');
    const unit = (half ? 'hour' : (rel[4] ?? '')).toLowerCase();
    if (Number.isFinite(amount) && amount > 0) {
      const due = new Date(now);
      if (unit.startsWith('min')) due.setMinutes(due.getMinutes() + amount);
      else if (unit.startsWith('h')) due.setMinutes(due.getMinutes() + Math.round(amount * 60));
      else if (unit.startsWith('day')) due.setDate(due.getDate() + amount);
      else if (unit.startsWith('week')) due.setDate(due.getDate() + 7 * amount);
      else if (unit.startsWith('month')) due.setMonth(due.getMonth() + amount);
      return { dueAt: due.toISOString(), horizon: rel[0].trim().toLowerCase(), matched: rel[0], kind: 'instant' };
    }
  }

  const clockMatch = CLOCK_RE.exec(source);
  const clock = clockMatch ? parseClock(clockMatch[1]) : null;

  // Periods: this quarter, next month, by the end of the year.
  const period = PERIOD_RE.exec(source);
  if (period) {
    const unit = period[2].toLowerCase();
    const next = (period[1] ?? '').toLowerCase() === 'next';
    const due = periodEnd(now, unit, next);
    const label = /^by\s+the\s+end/i.test(period[0]) ? `by the end of the ${unit}` : `${next ? 'next' : 'this'} ${unit}`;
    return { dueAt: due.toISOString(), horizon: label, matched: period[0], kind: 'deadline' };
  }

  // today / tonight / tomorrow [morning] / end of day.
  const dayword = DAYWORD_RE.exec(source);
  if (dayword) {
    const word = dayword[2].toLowerCase();
    const part = (dayword[3] ?? '').toLowerCase();
    const day = word === 'tomorrow' ? addDays(now, 1) : new Date(now);
    let due: Date;
    if (clock) due = atHour(day, clock.h, clock.m);
    else if (word === 'tonight' || part === 'night') due = atHour(day, 21);
    else if (part === 'morning') due = atHour(day, 9);
    else if (part === 'afternoon') due = atHour(day, 15);
    else if (part === 'evening') due = atHour(day, 19);
    else if (word.startsWith('end') || word === 'eod' || dayword[1]) due = endOfDay(day);
    else due = dayDefaultOf(day, options);
    const matched = clockMatch ? `${dayword[0]} ${clockMatch[0]}` : dayword[0];
    const label = clock || part || word === 'tonight' ? `${word === 'tomorrow' ? 'tomorrow' : 'today'} at ${formatClock(due)}` : (dayword[1] ? `by ${word}` : word.replace(/\s+/g, ' '));
    return { dueAt: due.toISOString(), horizon: label, matched, kind: clock || part || word === 'tonight' ? 'instant' : 'deadline' };
  }

  // Weekdays: friday, on friday, next friday, by friday.
  const wd = WEEKDAY_RE.exec(source);
  if (wd) {
    const target = WEEKDAYS.indexOf(wd[2].toLowerCase());
    let delta = (target - now.getDay() + 7) % 7;
    if (delta === 0) delta = 7; // "friday" said on a Friday means the next one
    const day = addDays(now, delta);
    const due = clock ? atHour(day, clock.h, clock.m) : dayDefaultOf(day, options);
    const name = wd[2][0].toUpperCase() + wd[2].slice(1).toLowerCase();
    const by = (wd[1] ?? '').toLowerCase() === 'by';
    return {
      dueAt: due.toISOString(),
      horizon: clock ? `${name} at ${formatClock(due)}` : `${by ? 'by ' : ''}${name}`,
      matched: clockMatch ? `${wd[0]} ${clockMatch[0]}` : wd[0],
      kind: clock ? 'instant' : 'deadline',
    };
  }

  // Months: by March, by the end of March, on March 15th, March 15 2027.
  const md = MONTH_DAY_RE.exec(source);
  if (md && monthIndex(md[2]) >= 0 && (md[1] || md[3] || /\bend\s+of\b/i.test(md[0]))) {
    const month = monthIndex(md[2]);
    const dayOfMonth = md[3] ? Number(md[3]) : null;
    let year = md[4] ? Number(md[4]) : now.getFullYear();
    const build = (y: number): Date => (dayOfMonth ? new Date(y, month, dayOfMonth) : new Date(y, month + 1, 0));
    let base = build(year);
    if (!md[4] && endOfDay(base).getTime() < now.getTime()) { year += 1; base = build(year); }
    if (dayOfMonth && base.getMonth() !== month) return NONE; // "February 31"
    const due = clock ? atHour(base, clock.h, clock.m) : dayDefaultOf(base, options);
    const monthName = MONTHS[month][0].toUpperCase() + MONTHS[month].slice(1);
    const label = dayOfMonth ? `${(md[1] ?? 'on').toLowerCase() === 'by' ? 'by ' : ''}${monthName} ${dayOfMonth}` : `by ${monthName}${year !== now.getFullYear() ? ` ${year}` : ''}`;
    return { dueAt: due.toISOString(), horizon: label, matched: clockMatch ? `${md[0]} ${clockMatch[0]}` : md[0], kind: clock ? 'instant' : 'deadline' };
  }

  // A bare clock time: today if still ahead, otherwise tomorrow.
  if (clock && clockMatch) {
    let due = atHour(now, clock.h, clock.m);
    if (due.getTime() <= now.getTime()) due = addDays(due, 1);
    const sameDay = due.getDate() === now.getDate();
    return { dueAt: due.toISOString(), horizon: `${sameDay ? 'today' : 'tomorrow'} at ${formatClock(due)}`, matched: clockMatch[0], kind: 'instant' };
  }

  return NONE;
}

/** Remove the recognised time phrase (and dangling joiners) from a title or reminder text. */
export function stripWhen(text: string, parsed: ParsedWhen): string {
  let out = String(text ?? '');
  if (parsed.matched) {
    for (const piece of parsed.matched.split(/\s+(?=at\s)/)) out = out.replace(piece, ' ');
  }
  return out
    .replace(/\s+/g, ' ')
    .replace(/\s+(?:by|on|at|in|before|for)\s*$/i, '')
    .replace(/^\s*(?:by|on|at|in)\s+/i, '')
    .replace(/[\s,.;:!-]+$/g, '')
    .trim();
}

/** A reminder read-back label: "Tue Sep 30, 6:00 PM". */
export function formatWhen(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const day = d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  return `${day}, ${formatClock(d)}`;
}
