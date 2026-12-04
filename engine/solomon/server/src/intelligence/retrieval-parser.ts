/**
 * Retrieval Parser — Natural-language date and filter extraction.
 *
 * Converts free-text retrieval requests into structured query parameters.
 * All date logic is deterministic: when dates are ambiguous or absent, a
 * default 30-day window is applied and the caller is told explicitly.
 *
 * Supported date forms:
 *   "Jan 1 to July 17"             → month-name range (current year assumed)
 *   "between 2026-01-01 and 2026-07-17" → ISO date range
 *   "from 2026-01-01 to 2026-07-17"    → ISO date range (alternate phrasing)
 *   "last 30 days" / "past 7 days"     → relative days
 *   "last 3 weeks"                     → relative weeks
 *   "last 2 months"                    → relative months
 *   "this month" / "last month"        → calendar month
 *   "this week" / "last week"          → calendar week (Sun–Sat)
 *   "today" / "yesterday"              → single day
 *   (nothing)                          → last 30 days (default; isDefaultRange: true)
 */

export interface ParsedRetrievalFilter {
  /** ISO 8601 datetime — start of requested window (inclusive) */
  fromDate: string;
  /** ISO 8601 datetime — end of requested window (inclusive) */
  toDate: string;
  /** Framework keyword if found in query, e.g. 'compliance', 'marketing' */
  framework?: string;
  /** Freetext search term if found in query */
  textSearch?: string;
  /** Explicit tenant override if user wrote "for tenant X" in the query */
  tenantOverride?: string;
  /** Human-readable description of the resolved date range, shown to the user */
  dateRangeLabel: string;
  /** True when no date was specified and the 30-day default was applied */
  isDefaultRange: boolean;
}

// ── Month-name lookup ─────────────────────────────────────────────────────────
const MONTH_MAP: Record<string, number> = {
  jan: 0, january: 0,
  feb: 1, february: 1,
  mar: 2, march: 2,
  apr: 3, april: 3,
  may: 4,
  jun: 5, june: 5,
  jul: 6, july: 6,
  aug: 7, august: 7,
  sep: 8, sept: 8, september: 8,
  oct: 9, october: 9,
  nov: 10, november: 10,
  dec: 11, december: 11,
};

// Month-name alternation for regex (longest first to avoid prefix swallowing)
const MONTH_ALT = Object.keys(MONTH_MAP)
  .sort((a, b) => b.length - a.length)
  .join('|');

// ── Framework keyword → domain mapping ───────────────────────────────────────
// Only exact business-domain words — prevents accidental matches on common words.
const FRAMEWORK_MAP: Array<[RegExp, string]> = [
  [/\bcompliance\b/i,  'compliance'],
  [/\bsecurity\b/i,    'security'],
  [/\bmarketing\b/i,   'marketing'],
  [/\binvestment\b/i,  'investment'],
  [/\bprocurement\b/i, 'procurement'],
  [/\blegal\b/i,       'legal'],
  [/\b(?:hr|hiring)\b/i, 'hr'],
  [/\boperational\b/i, 'operational'],
  [/\brisk\b/i,        'risk'],
];

// ── Date helpers ──────────────────────────────────────────────────────────────

function startOfDay(d: Date): string {
  const c = new Date(d);
  c.setHours(0, 0, 0, 0);
  return c.toISOString();
}

function endOfDay(d: Date): string {
  const c = new Date(d);
  c.setHours(23, 59, 59, 999);
  return c.toISOString();
}

function addDays(base: Date, n: number): Date {
  const c = new Date(base);
  c.setDate(c.getDate() + n);
  return c;
}

function addMonths(base: Date, n: number): Date {
  const c = new Date(base);
  c.setMonth(c.getMonth() + n);
  return c;
}

function fmt(d: Date): string {
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

// ── Main parser ───────────────────────────────────────────────────────────────

export function parseRetrievalQuery(query: string): ParsedRetrievalFilter {
  const q     = query.toLowerCase().trim();
  const now   = new Date();
  const year  = now.getFullYear();

  let fromDate: string | null   = null;
  let toDate:   string | null   = null;
  let dateRangeLabel            = '';
  let isDefaultRange            = false;

  // ── 1. ISO date range ─────────────────────────────────────────────────────
  // "between 2026-01-01 and 2026-07-17"
  // "from 2026-01-01 to 2026-07-17"
  // Parsed as UTC midnight / end-of-day to match the UTC timestamps stored in
  // the ledger (all ledger entries use new Date().toISOString() = UTC).
  const isoRange = q.match(
    /(?:between|from)\s+(\d{4}-\d{2}-\d{2})\s+(?:and|to)\s+(\d{4}-\d{2}-\d{2})/,
  );
  if (isoRange) {
    fromDate       = `${isoRange[1]}T00:00:00.000Z`;
    toDate         = `${isoRange[2]}T23:59:59.999Z`;
    // Use the raw ISO date strings for the label — avoids local-timezone
    // display skew when the server is running behind or ahead of UTC.
    dateRangeLabel = `${isoRange[1]} – ${isoRange[2]}`;
  }

  // ── 2. Named month-day range ──────────────────────────────────────────────
  // "Jan 1 to July 17"   "January 1st to July 17th, 2025"
  // "from March 3 to November 15"
  if (!fromDate) {
    const mRe = new RegExp(
      `(?:from\\s+)?(${MONTH_ALT})\\s+(\\d{1,2})(?:st|nd|rd|th)?` +
      `(?:,?\\s+(\\d{4}))?` +
      `\\s+(?:to|through|-)\\s+` +
      `(${MONTH_ALT})\\s+(\\d{1,2})(?:st|nd|rd|th)?` +
      `(?:,?\\s+(\\d{4}))?`,
    );
    const mMatch = q.match(mRe);
    if (mMatch) {
      const fromYear  = parseInt(mMatch[3] ?? String(year), 10);
      const toYear    = parseInt(mMatch[6] ?? String(year), 10);
      const from      = new Date(fromYear, MONTH_MAP[mMatch[1]], parseInt(mMatch[2], 10));
      const to        = new Date(toYear,   MONTH_MAP[mMatch[4]], parseInt(mMatch[5], 10));
      fromDate        = startOfDay(from);
      toDate          = endOfDay(to);
      dateRangeLabel  = `${fmt(from)} – ${fmt(to)}`;
    }
  }

  // ── 3. Relative: last / past N days | weeks | months ─────────────────────
  if (!fromDate) {
    const relMatch = q.match(/(?:last|past)\s+(\d+)\s+(days?|weeks?|months?)/);
    if (relMatch) {
      const n    = parseInt(relMatch[1], 10);
      const unit = relMatch[2];
      let from: Date;
      if (unit.startsWith('day')) {
        from           = addDays(now, -n);
        dateRangeLabel = `Last ${n} day${n === 1 ? '' : 's'}`;
      } else if (unit.startsWith('week')) {
        from           = addDays(now, -(n * 7));
        dateRangeLabel = `Last ${n} week${n === 1 ? '' : 's'}`;
      } else {
        from           = addMonths(now, -n);
        dateRangeLabel = `Last ${n} month${n === 1 ? '' : 's'}`;
      }
      fromDate = startOfDay(from);
      toDate   = endOfDay(now);
    }
  }

  // ── 4. Named calendar periods ─────────────────────────────────────────────
  if (!fromDate) {
    if (/\btoday\b/.test(q)) {
      fromDate       = startOfDay(now);
      toDate         = now.toISOString();
      dateRangeLabel = `Today (${fmt(now)})`;

    } else if (/\byesterday\b/.test(q)) {
      const yest     = addDays(now, -1);
      fromDate       = startOfDay(yest);
      toDate         = endOfDay(yest);
      dateRangeLabel = `Yesterday (${fmt(yest)})`;

    } else if (/\bthis\s+month\b/.test(q)) {
      const from     = new Date(now.getFullYear(), now.getMonth(), 1);
      fromDate       = startOfDay(from);
      toDate         = endOfDay(now);
      dateRangeLabel = `This month (${now.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })})`;

    } else if (/\blast\s+month\b/.test(q)) {
      const from     = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const to       = new Date(now.getFullYear(), now.getMonth(), 0); // last day of prev month
      fromDate       = startOfDay(from);
      toDate         = endOfDay(to);
      dateRangeLabel = from.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });

    } else if (/\bthis\s+week\b/.test(q)) {
      const dow      = now.getDay(); // 0 = Sun
      const from     = addDays(now, -dow);
      fromDate       = startOfDay(from);
      toDate         = endOfDay(now);
      dateRangeLabel = `This week (${fmt(from)} – ${fmt(now)})`;

    } else if (/\blast\s+week\b/.test(q)) {
      const dow      = now.getDay();
      const lastSun  = addDays(now, -(dow + 7));
      const lastSat  = addDays(now, -(dow + 1));
      fromDate       = startOfDay(lastSun);
      toDate         = endOfDay(lastSat);
      dateRangeLabel = `Last week (${fmt(lastSun)} – ${fmt(lastSat)})`;
    }
  }

  // ── 5. Single named month: "in January" / "in March 2025" ────────────────
  if (!fromDate) {
    const smRe  = new RegExp(`\\bin\\s+(${MONTH_ALT})(?:\\s+(\\d{4}))?\\b`);
    const smMatch = q.match(smRe);
    if (smMatch) {
      const mYear    = parseInt(smMatch[2] ?? String(year), 10);
      const month    = MONTH_MAP[smMatch[1]];
      const from     = new Date(mYear, month, 1);
      const to       = new Date(mYear, month + 1, 0); // last day of month
      fromDate       = startOfDay(from);
      toDate         = endOfDay(to);
      dateRangeLabel = from.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    }
  }

  // ── 6. Default fallback: last 30 days (stated explicitly) ─────────────────
  if (!fromDate) {
    const from     = addDays(now, -30);
    fromDate       = startOfDay(from);
    toDate         = endOfDay(now);
    dateRangeLabel = 'Last 30 days (default — no date range specified in query)';
    isDefaultRange = true;
  }

  // ── Framework extraction ──────────────────────────────────────────────────
  let framework: string | undefined;
  for (const [re, fw] of FRAMEWORK_MAP) {
    if (re.test(query)) { framework = fw; break; }
  }

  // ── Text-search extraction ────────────────────────────────────────────────
  // Only applies when no framework was matched — avoids double-filtering.
  let textSearch: string | undefined;
  if (!framework) {
    const searchMatch = q.match(
      /\b(churn|retention|pricing|revenue|hiring|sales|acquisition|growth|onboarding|escalat)\b/,
    );
    if (searchMatch) textSearch = searchMatch[1];
  }

  // ── Tenant override extraction ────────────────────────────────────────────
  // "for tenant meeting", "tenant primary", "in tenant strict"
  let tenantOverride: string | undefined;
  const tenantMatch = q.match(/(?:for\s+tenant|tenant\s+(?:id\s+)?)\s+(\w+)/);
  if (tenantMatch) tenantOverride = tenantMatch[1];

  return {
    fromDate:      fromDate!,
    toDate:        toDate!,
    framework,
    textSearch,
    tenantOverride,
    dateRangeLabel,
    isDefaultRange,
  };
}

