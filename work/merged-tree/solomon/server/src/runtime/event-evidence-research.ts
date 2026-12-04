// EVENT-EVIDENCE RESEARCH — event-scoped article retrieval, ranked by date/time/location.
//
// Given an event descriptor { query, when?, where? } and an INJECTED fetcher, this returns the
// articles about that event RANKED so that pieces whose date/time AND location match the event sit on
// top. It is the retrieval half of "what actually happened at this event, on this day, in this place".
//
// ── WHY IT IS PURE AND FETCHER-INJECTED ──────────────────────────────────────────────────────────
//
// The dangerous, network-touching part (SSRF defence, DNS pinning, egress screening, Online-Mode
// gating) already lives in native-web-fetch.ts and must not be re-implemented here. So this module owns
// ONLY the deterministic reasoning: normalise dates and places, decide matchedWhen / matchedWhere, score
// relevance, and rank. The transport is injected, which means:
//   * the whole module is testable OFFLINE with a fake fetcher (no socket, no keys, no clock drift);
//   * the route wires in whichever real lane it wants (the OSIRIS news lane, a search provider, …);
//   * there is exactly ONE place that reaches the network, and it is the audited one.
//
// ── NO FABRICATION ────────────────────────────────────────────────────────────────────────────────
//
// Every returned article traces to something the fetcher actually returned. If the fetcher returns
// nothing — empty, null, or it throws — this returns [] (fail-closed). It never invents an article, a
// URL, or a date. A raw result missing a usable http(s) URL is DROPPED, not patched with a guess. The
// only derivation is honest: a missing `source` falls back to the URL's host, a missing `title` to that
// host — never to fiction.
//
// Import-clean and side-effect-free at module load: no top-level network, no clock read, no I/O.

import { fetchPublicPage, type FetchOutcome } from './native-web-fetch.js';
import { cleanSearchSnippet } from '../intelligence/search-snippet.js';

// ── Public types ──────────────────────────────────────────────────────────────────────────────────

/** The event to research. `when` / `where` are free text — an ISO date, "September 6 2026",
 *  "yesterday", "Phoenix, AZ", "Japan" — and are normalised deterministically below. */
export interface EventDescriptor {
  query: string;
  when?: string | null;
  where?: string | null;
}

/** A raw candidate as returned by a fetcher. Deliberately loose so the OSIRIS news lane, a SearchHit,
 *  an RSS item, or a JSON API row can all be mapped in without reshaping. Anything unusable is dropped
 *  during normalisation rather than repaired. */
export interface RawEventArticle {
  title?: string | null;
  url?: string | null;
  /** Publisher / outlet. Falls back to the URL host when absent. */
  source?: string | null;
  /** Any date-ish string; normalised via normalizeArticleDate. */
  publishedAt?: string | null;
  /** Description / passage / summary. */
  snippet?: string | null;
}

/** A ranked, normalised article. `publishedAt` is an ISO 8601 string or null (never a guess). */
export interface RankedEventArticle {
  title: string;
  url: string;
  source: string;
  publishedAt: string | null;
  snippet: string;
  /** Composite deterministic score in [0, 3): (matchedWhen?1:0) + (matchedWhere?1:0) + queryCoverage. */
  relevanceScore: number;
  matchedWhen: boolean;
  matchedWhere: boolean;
}

/** The injected transport. Given the descriptor (plus a compiled query the default fetcher uses to
 *  search), it returns raw candidates — or nothing. Returning null/undefined/[] all mean "no sources",
 *  and this module then returns [] without fabricating. */
export type EventFetcher = (input: {
  query: string;
  when: string | null;
  where: string | null;
  compiledQuery: string;
  /** Propagated from EventResearchOptions.signal so a cancelled turn stops the transport's read. */
  signal?: AbortSignal;
}) => Promise<RawEventArticle[] | null | undefined>;

export interface EventResearchOptions {
  /** The transport. Defaults to defaultEventFetcher (native web fetch of a public news feed). */
  fetch?: EventFetcher;
  /** Reference "now" for RELATIVE `when` terms ("today", "yesterday"). Pass a fixed Date for
   *  reproducibility; absolute dates need no clock. Defaults to new Date() only when a relative term
   *  is actually present. */
  now?: Date;
  /** How many days on either side of the event day still count as matchedWhen — the "same day/window".
   *  Default 1. Ignored for month/year-granularity windows, which match the whole period. */
  toleranceDays?: number;
  /** Cap on returned articles after ranking. Default 25. */
  maxResults?: number;
  /** Cancels the default fetcher's network read when the owning turn is abandoned. */
  signal?: AbortSignal;
}

const DEFAULT_TOLERANCE_DAYS = 1;
const DEFAULT_MAX_RESULTS = 25;
const MS_PER_DAY = 86_400_000;

// ── Date normalisation ──────────────────────────────────────────────────────────────────────────

const MONTHS: Record<string, number> = {
  jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3, may: 4,
  jun: 5, june: 5, jul: 6, july: 6, aug: 7, august: 7, sep: 8, sept: 8, september: 8,
  oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11,
};

/**
 * Parse a date-ish string to epoch ms (UTC), or null. NEVER guesses a value it cannot read.
 *
 * DATE-ONLY forms are pinned to UTC (via Date.UTC) rather than handed to Date.parse, because Date.parse
 * interprets a zoneless date in the machine's LOCAL timezone — so "September 6, 2026" would land on a
 * different UTC day depending on where the server runs, silently breaking day-window matching. Strings
 * that carry an explicit time zone (ISO 8601 "…Z"/offset, RFC 2822 "…GMT" RSS pubDate) DO go through
 * Date.parse, which honours that zone. Deterministic across machines for the date-only cases that matter.
 */
export function parseDateMs(input: string | null | undefined): number | null {
  const raw = String(input ?? '').trim();
  if (!raw) return null;

  // Date-only forms → UTC, machine-timezone-independent.
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (iso) return Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));

  const usSlash = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw); // MM/DD/YYYY (US convention)
  if (usSlash) {
    const m = Number(usSlash[1]) - 1; const d = Number(usSlash[2]);
    if (m >= 0 && m <= 11 && d >= 1 && d <= 31) return Date.UTC(Number(usSlash[3]), m, d);
  }

  // "September 6, 2026" / "Sep 6 2026" — month-first, comma optional.
  const monthFirst = /^([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})$/.exec(raw);
  if (monthFirst) {
    const month = MONTHS[monthFirst[1]!.toLowerCase()];
    if (month !== undefined) return Date.UTC(Number(monthFirst[3]), month, Number(monthFirst[2]));
  }

  // "6 September 2026" / "6 Sep 2026" — day-first.
  const dayFirst = /^(\d{1,2})\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})$/.exec(raw);
  if (dayFirst) {
    const month = MONTHS[dayFirst[2]!.toLowerCase()];
    if (month !== undefined) return Date.UTC(Number(dayFirst[3]), month, Number(dayFirst[1]));
  }

  // Anything with an explicit time/zone (ISO datetime, RFC 2822 pubDate) → Date.parse honours the zone.
  const direct = Date.parse(raw);
  return Number.isFinite(direct) ? direct : null;
}

/** Normalise an ARTICLE's publish date to an ISO string (or null when unreadable). */
export function normalizeArticleDate(input: string | null | undefined): string | null {
  const ms = parseDateMs(input);
  return ms === null ? null : new Date(ms).toISOString();
}

interface WhenWindow {
  startMs: number;
  endMs: number;
  granularity: 'day' | 'month' | 'year';
}

function utcDayStart(ms: number): number {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

/**
 * Resolve an event's `when` into a time WINDOW. Absolute dates need no clock; relative terms ("today",
 * "yesterday", "this week", "last N days") resolve against `now`. Returns null when `when` is absent or
 * unparseable — in which case nothing is treated as a date match (honest: you cannot match a date that
 * was never specified). Deterministic given (`when`, `now`, `toleranceDays`).
 */
export function resolveWhenWindow(
  when: string | null | undefined,
  now: Date,
  toleranceDays: number,
): WhenWindow | null {
  const raw = String(when ?? '').trim().toLowerCase();
  if (!raw) return null;
  const tol = Math.max(0, Math.floor(Number.isFinite(toleranceDays) ? toleranceDays : DEFAULT_TOLERANCE_DAYS));
  const nowMs = now.getTime();
  const dayWindow = (dayStartMs: number): WhenWindow => ({
    startMs: dayStartMs - tol * MS_PER_DAY,
    endMs: dayStartMs + MS_PER_DAY - 1 + tol * MS_PER_DAY,
    granularity: 'day',
  });

  // Relative terms.
  if (raw === 'today') return dayWindow(utcDayStart(nowMs));
  if (raw === 'yesterday') return dayWindow(utcDayStart(nowMs) - MS_PER_DAY);
  if (raw === 'tomorrow') return dayWindow(utcDayStart(nowMs) + MS_PER_DAY);
  if (raw === 'this week' || raw === 'past week' || raw === 'last 7 days') {
    return { startMs: utcDayStart(nowMs) - 6 * MS_PER_DAY, endMs: utcDayStart(nowMs) + MS_PER_DAY - 1, granularity: 'day' };
  }
  if (raw === 'last week') {
    const thisWeekStart = utcDayStart(nowMs) - 6 * MS_PER_DAY;
    return { startMs: thisWeekStart - 7 * MS_PER_DAY, endMs: thisWeekStart - 1, granularity: 'day' };
  }
  const lastNDays = /^last\s+(\d{1,3})\s+days?$/.exec(raw);
  if (lastNDays) {
    const n = Math.max(1, Number(lastNDays[1]));
    return { startMs: utcDayStart(nowMs) - (n - 1) * MS_PER_DAY, endMs: utcDayStart(nowMs) + MS_PER_DAY - 1, granularity: 'day' };
  }

  // Absolute: month+year ("September 2026", "2026-09").
  const monthYearName = /^([a-z]{3,9})\.?\s+(\d{4})$/.exec(raw);
  const monthYearNum = /^(\d{4})-(\d{1,2})$/.exec(raw);
  if (monthYearName && MONTHS[monthYearName[1]!] !== undefined) {
    const y = Number(monthYearName[2]); const m = MONTHS[monthYearName[1]!]!;
    return { startMs: Date.UTC(y, m, 1), endMs: Date.UTC(y, m + 1, 1) - 1, granularity: 'month' };
  }
  if (monthYearNum) {
    const y = Number(monthYearNum[1]); const m = Number(monthYearNum[2]) - 1;
    if (m >= 0 && m <= 11) return { startMs: Date.UTC(y, m, 1), endMs: Date.UTC(y, m + 1, 1) - 1, granularity: 'month' };
  }

  // Absolute: bare year.
  const yearOnly = /^(\d{4})$/.exec(raw);
  if (yearOnly) {
    const y = Number(yearOnly[1]);
    return { startMs: Date.UTC(y, 0, 1), endMs: Date.UTC(y + 1, 0, 1) - 1, granularity: 'year' };
  }

  // Absolute: a specific parseable date → a day window.
  const ms = parseDateMs(raw);
  if (ms !== null) return dayWindow(utcDayStart(ms));
  return null;
}

/** TRUE when an article's (already-parsed) publish ms falls inside the event window. */
export function matchesWhen(articleMs: number | null, window: WhenWindow | null): boolean {
  if (window === null || articleMs === null) return false;
  return articleMs >= window.startMs && articleMs <= window.endMs;
}

// ── Location matching ─────────────────────────────────────────────────────────────────────────────

// US state abbreviation ⇄ name, a bounded, deterministic geo-hint so "Phoenix, AZ" matches an article
// that names "Arizona" (and vice versa). Not an attempt at global geocoding — a small, real map for the
// most common ambiguity in US-local event coverage.
const STATE_ABBREV: Record<string, string> = {
  al: 'alabama', ak: 'alaska', az: 'arizona', ar: 'arkansas', ca: 'california', co: 'colorado',
  ct: 'connecticut', de: 'delaware', fl: 'florida', ga: 'georgia', hi: 'hawaii', id: 'idaho',
  il: 'illinois', in: 'indiana', ia: 'iowa', ks: 'kansas', ky: 'kentucky', la: 'louisiana',
  me: 'maine', md: 'maryland', ma: 'massachusetts', mi: 'michigan', mn: 'minnesota', ms: 'mississippi',
  mo: 'missouri', mt: 'montana', ne: 'nebraska', nv: 'nevada', nh: 'new hampshire', nj: 'new jersey',
  nm: 'new mexico', ny: 'new york', nc: 'north carolina', nd: 'north dakota', oh: 'ohio', ok: 'oklahoma',
  or: 'oregon', pa: 'pennsylvania', ri: 'rhode island', sc: 'south carolina', sd: 'south dakota',
  tn: 'tennessee', tx: 'texas', ut: 'utah', vt: 'vermont', va: 'virginia', wa: 'washington',
  wv: 'west virginia', wi: 'wisconsin', wy: 'wyoming', dc: 'district of columbia',
};
const STATE_NAME_TO_ABBREV: Record<string, string> = Object.fromEntries(
  Object.entries(STATE_ABBREV).map(([abbr, name]) => [name, abbr]),
);

function normalizeText(text: string): string {
  return String(text ?? '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** The significant tokens of a place, expanded with the state-name/abbrev geo-hint. Two-letter tokens
 *  survive ONLY when they are a known state abbreviation (so "AZ" counts but a stray "of" does not). */
export function placeMatchTokens(where: string | null | undefined): string[] {
  const norm = normalizeText(String(where ?? ''));
  if (!norm) return [];
  const out = new Set<string>();
  // Multi-word state names ("new york", "north carolina") — add before single-token filtering.
  for (const name of Object.keys(STATE_NAME_TO_ABBREV)) {
    if (name.includes(' ') && norm.includes(name)) {
      out.add(name);
      out.add(STATE_NAME_TO_ABBREV[name]!);
    }
  }
  for (const token of norm.split(' ')) {
    if (!token) continue;
    if (token.length >= 3) {
      out.add(token);
      if (STATE_NAME_TO_ABBREV[token]) out.add(STATE_NAME_TO_ABBREV[token]!); // full name → abbrev
    } else if (token.length === 2 && STATE_ABBREV[token]) {
      out.add(token);
      out.add(STATE_ABBREV[token]!); // abbrev → full name (geo-hint)
    }
  }
  return [...out];
}

/**
 * TRUE when the article text carries the event's place: the whole normalised phrase as a substring, or
 * any significant place token (with the state geo-hint). Returns false when no place was specified —
 * you cannot match a place that was never asked for.
 */
export function matchesWhere(where: string | null | undefined, haystack: string): boolean {
  const phrase = normalizeText(String(where ?? ''));
  if (!phrase) return false;
  const hay = normalizeText(haystack);
  if (!hay) return false;
  if (hay.includes(phrase)) return true;
  const hayTokens = new Set(hay.split(' '));
  const hayMulti = ` ${hay} `;
  for (const token of placeMatchTokens(where)) {
    if (token.includes(' ')) { if (hayMulti.includes(` ${token} `)) return true; }
    else if (hayTokens.has(token)) return true;
  }
  return false;
}

// ── Query relevance ─────────────────────────────────────────────────────────────────────────────

const QUERY_STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'did', 'do', 'does', 'for', 'from', 'had', 'has',
  'have', 'how', 'in', 'is', 'it', 'its', 'of', 'on', 'or', 'that', 'the', 'this', 'to', 'was', 'were',
  'what', 'when', 'where', 'which', 'who', 'why', 'will', 'with', 'you', 'your',
]);

/** Substantive query terms: lowercase alnum tokens ≥3 chars, minus function words. Deterministic. */
export function queryTerms(query: string): string[] {
  return [...new Set(normalizeText(query).split(' ').filter((t) => t.length >= 3 && !QUERY_STOPWORDS.has(t)))];
}

/** A haystack token matches a query term when equal, or is the term plus a ≤2-char inflection
 *  (quake→quakes). Asymmetric on purpose — mirrors the repo's grounding relevance convention. */
function tokenMatchesTerm(token: string, term: string): boolean {
  if (token === term) return true;
  return term.length >= 3 && token.startsWith(term) && token.length - term.length <= 2;
}

/** Fraction (0..1) of the query's substantive terms present in the article text. */
export function queryCoverage(query: string, haystack: string): number {
  const terms = queryTerms(query);
  if (terms.length === 0) return 0;
  const hayTokens = new Set(normalizeText(haystack).split(' ').filter(Boolean));
  const covered = terms.filter((term) => {
    for (const token of hayTokens) if (tokenMatchesTerm(token, term)) return true;
    return false;
  });
  return covered.length / terms.length;
}

// ── Normalisation + ranking ─────────────────────────────────────────────────────────────────────

function hostLabel(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
}

function usableUrl(raw: string | null | undefined): string | null {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  try {
    const u = new URL(text);
    return (u.protocol === 'http:' || u.protocol === 'https:') ? u.toString() : null;
  } catch { return null; }
}

function round6(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

/** Compare two ISO publish dates for descending recency; unreadable/absent dates sort last. */
function comparePublishedDesc(a: string | null, b: string | null): number {
  const av = a ? Date.parse(a) : NaN;
  const bv = b ? Date.parse(b) : NaN;
  const aok = Number.isFinite(av); const bok = Number.isFinite(bv);
  if (aok && bok) return bv - av;
  if (aok) return -1;
  if (bok) return 1;
  return 0;
}

/**
 * The PURE, deterministic core: given the descriptor and already-fetched raw articles, normalise, score
 * and rank. No network, no clock unless a relative `when` needs one (via options.now). Same inputs →
 * byte-identical output.
 *
 * Ranking: relevanceScore = (matchedWhen?1:0) + (matchedWhere?1:0) + queryCoverage. Because each match
 * is worth a whole point and coverage is fractional, an article matching BOTH date and place always
 * outranks one matching only one, which always outranks a query-only hit. Ties break by publishedAt
 * (most recent first, unknown dates last) then title then url — a total, stable order.
 */
export function rankEventArticles(
  descriptor: EventDescriptor,
  rawArticles: ReadonlyArray<RawEventArticle> | null | undefined,
  options: Pick<EventResearchOptions, 'now' | 'toleranceDays' | 'maxResults'> = {},
): RankedEventArticle[] {
  const raw = Array.isArray(rawArticles) ? rawArticles : [];
  if (raw.length === 0) return [];

  const query = String(descriptor.query ?? '');
  const where = descriptor.where ?? null;
  const toleranceDays = options.toleranceDays ?? DEFAULT_TOLERANCE_DAYS;
  const maxResults = options.maxResults ?? DEFAULT_MAX_RESULTS;

  // A window only needs a clock for RELATIVE terms; resolve `now` lazily so absolute-date callers stay
  // clock-free and fully deterministic.
  const window = resolveWhenWindow(descriptor.when ?? null, options.now ?? new Date(), toleranceDays);

  const seenUrls = new Set<string>();
  const ranked: RankedEventArticle[] = [];
  for (const item of raw) {
    const url = usableUrl(item?.url);
    if (!url) continue;                       // no fabrication: an article needs a real http(s) URL
    if (seenUrls.has(url)) continue;          // dedupe by URL, first occurrence wins (deterministic)
    seenUrls.add(url);

    const host = hostLabel(url);
    const title = String(item?.title ?? '').trim() || String(item?.source ?? '').trim() || host || url;
    const source = String(item?.source ?? '').trim() || host || 'source';
    const snippet = cleanSearchSnippet(String(item?.snippet ?? '')) ?? '';
    const publishedAt = normalizeArticleDate(item?.publishedAt);
    const articleMs = publishedAt ? Date.parse(publishedAt) : null;

    const haystack = `${title} ${snippet} ${source}`;
    const matchedWhen = matchesWhen(articleMs, window);
    const matchedWhere = matchesWhere(where, haystack);
    const coverage = queryCoverage(query, haystack);
    const relevanceScore = round6((matchedWhen ? 1 : 0) + (matchedWhere ? 1 : 0) + coverage);

    ranked.push({ title, url, source, publishedAt, snippet, relevanceScore, matchedWhen, matchedWhere });
  }

  ranked.sort((a, b) =>
    b.relevanceScore - a.relevanceScore
    || comparePublishedDesc(a.publishedAt, b.publishedAt)
    || a.title.localeCompare(b.title)
    || a.url.localeCompare(b.url),
  );

  return ranked.slice(0, Math.max(0, maxResults));
}

/** Search string a fetcher can hand to a provider: the query plus the place (a date term rarely helps
 *  a keyword search). Deterministic. */
export function compileEventQuery(descriptor: EventDescriptor): string {
  return [String(descriptor.query ?? '').trim(), String(descriptor.where ?? '').trim()]
    .filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
}

/**
 * THE HEADLINE EXPORT. Retrieve and rank articles about an event.
 *
 *   * Injectable fetcher → offline-testable; the network lives only in the (optional) default.
 *   * Fetcher returns nothing (empty/null/throws) → returns [] with NO fabrication.
 *   * Otherwise ranks via rankEventArticles so date+place matches lead.
 */
export async function retrieveEventArticles(
  descriptor: EventDescriptor,
  options: EventResearchOptions = {},
): Promise<RankedEventArticle[]> {
  const fetcher = options.fetch ?? defaultEventFetcher;
  const compiledQuery = compileEventQuery(descriptor);

  let raw: RawEventArticle[] | null | undefined;
  try {
    raw = await fetcher({
      query: String(descriptor.query ?? ''),
      when: descriptor.when ?? null,
      where: descriptor.where ?? null,
      compiledQuery,
      signal: options.signal,
    });
  } catch {
    // A transport that fails is "no sources", never an invented one. Fail closed.
    return [];
  }
  if (!Array.isArray(raw) || raw.length === 0) return [];

  return rankEventArticles(descriptor, raw, {
    now: options.now,
    toleranceDays: options.toleranceDays,
    maxResults: options.maxResults,
  });
}

// ── Default fetcher (delegates to the audited native web fetch) ──────────────────────────────────

/**
 * The default transport: a keyless GET of Google News' public RSS search feed through native-web-fetch
 * (so it inherits every SSRF / DNS-pin / redirect / egress / Online-Mode guard). It never fabricates —
 * on any block, failure, or empty feed it returns []. Not exercised by the offline tests, which inject
 * a fake fetcher; it exists so the module works end to end when the route does not supply one.
 */
export const defaultEventFetcher: EventFetcher = async ({ compiledQuery, query, signal }) => {
  const q = (compiledQuery || query || '').trim();
  if (!q) return [];
  const feedUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`;
  let outcome: FetchOutcome;
  try {
    outcome = await fetchPublicPage(feedUrl, { reason: 'event-scoped article research', signal });
  } catch {
    return [];
  }
  if (!outcome.ok) return [];
  return parseRssItems(outcome.body);
};

function decodeXmlEntities(text: string): string {
  return String(text ?? '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();
}

function firstTag(block: string, tag: string): string {
  const m = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i').exec(block);
  return m ? decodeXmlEntities(m[1]!) : '';
}

/** Deterministic RSS <item> parser: real feed rows in, RawEventArticle[] out. HTML is stripped from the
 *  description for the snippet. Returns [] when the body has no items — never a synthesised article. */
export function parseRssItems(xml: string): RawEventArticle[] {
  const body = String(xml ?? '');
  const items = body.match(/<item[\s\S]*?<\/item>/gi) ?? [];
  const out: RawEventArticle[] = [];
  for (const block of items) {
    const url = firstTag(block, 'link');
    if (!url) continue;
    out.push({
      title: firstTag(block, 'title') || null,
      url,
      source: firstTag(block, 'source') || null,
      publishedAt: firstTag(block, 'pubDate') || null,
      snippet: cleanSearchSnippet(firstTag(block, 'description').replace(/<[^>]+>/g, ' ')) ?? null,
    });
  }
  return out;
}
