// EVIDENCE CACHE — stop paying for the same answer twice, and stop getting banned.
//
// Every grounded answer costs a search plus one fetch per source. Asking the same
// question twice therefore pays the full price twice, which is exactly the wasted
// compute the founder objected to. Worse, it is how the whole lane dies: search
// engines rate-limit and then block a client that hammers them, and when the
// search goes the answer path falls back to the canned template. A capability
// with no cache and no politeness has a fuse in it.
//
// ── STALENESS IS AN HONESTY PROBLEM, NOT A PERFORMANCE ONE ───────────────────
//
// A cache that serves week-old evidence as though it were read just now is
// lying. So every cached answer carries WHEN its evidence was read, and the
// answer says so. Freshness requirements differ by question:
//
//   "what is a good gross margin"     — stable, hours of cache is fine
//   "what is bitcoin trading at"      — volatile, must NEVER be cached
//   "what did supplier X post today"  — explicitly about now, must not be cached
//
// Getting that wrong in the volatile direction is the dangerous one: a confident
// stale price is worse than a slow fresh one. So the classifier fails CLOSED —
// anything that looks time-sensitive is not cached at all.

import { createHash } from 'node:crypto';

export interface CachedEvidence<T> {
  value: T;
  /** When the underlying pages were actually read. */
  readAt: number;
  /** When this entry stops being served. */
  expiresAt: number;
  query: string;
}

export interface CacheStats {
  hits: number;
  misses: number;
  stores: number;
  skipped: number;
}

// ── Volatility ───────────────────────────────────────────────────────────────

/**
 * Words that mean "right now". A question containing any of these is about the
 * present moment, so a cached answer to it is a wrong answer.
 */
const VOLATILE_MARKERS = [
  // "current" was missing: "What's the CURRENT population of Phoenix?" was cached as stable knowledge and
  // served a stale figure for hours (measured 2026-09-23).
  /\b(?:today|tonight|right now|current|currently|at the moment|this morning|this week|latest|newest|most recent|as of|up[- ]to[- ]date|breaking)\b/i,
  // Plurals matter: "which STOCKS have been bullish" slipped past /\bstock\b/ and was answered from a
  // dictionary entry (2026-09-27 04:33).
  /\b(?:prices?|costs?|rates?|quotes?|stocks?|shares?|tickers?|exchange rates?|trading at|worth now|markets?|bullish|bearish|crypto(?:currency|currencies)?|bitcoin|earnings)\b/i,
  // A time WINDOW or a forecast is about the present/future, never stable knowledge.
  /\b(?:(?:last|past|next|coming|previous)\s+(?:\d+|few|couple(?:\s+of)?|several|one|two|three|four|five|six|seven|eight|nine|ten|twelve)\s+(?:days?|weeks?|months?|quarters?|years?)|recently|lately|so far this|year[- ]to[- ]date|ytd|likely to|going to be|will (?:be|go|rise|fall)|predict|projection|outlook)\b/i,
  /\b(?:weather|forecast|score|standings|news|headline)\b/i,
  /\b(?:in stock|availability|available now|shipping time|lead time)\b/i,
  /\b(?:20\d\d|q[1-4])\b/i,
];

/**
 * Decide whether an answer to this question may be cached at all.
 * Fails CLOSED: anything that smells time-sensitive is not cached, because a
 * confidently stale figure is worse than a slow fresh one.
 */
export function isCacheable(query: string): { cacheable: boolean; reason: string } {
  const text = String(query ?? '');
  for (const pattern of VOLATILE_MARKERS) {
    const match = pattern.exec(text);
    if (match) {
      return {
        cacheable: false,
        reason: `"${match[0]}" makes this question about the present moment, so a stored answer would be a stale one.`,
      };
    }
  }
  return { cacheable: true, reason: 'The question is about stable general knowledge.' };
}

/** Default lifetime for a cached grounded answer. */
export const DEFAULT_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours

// ── Key ──────────────────────────────────────────────────────────────────────

/**
 * Normalise a question to a cache key. "Should I raise prices?" and "should i
 * raise prices" are the same question; punctuation and spacing are not.
 */
export function cacheKey(query: string): string {
  const normalized = String(query ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .sort()          // word order should not create a second entry
    .join(' ');
  return createHash('sha256').update(normalized).digest('hex').slice(0, 32);
}

// ── The cache ────────────────────────────────────────────────────────────────

export class EvidenceCache<T> {
  private entries = new Map<string, CachedEvidence<T>>();
  private statCounts: CacheStats = { hits: 0, misses: 0, stores: 0, skipped: 0 };

  constructor(
    private readonly maxEntries = 200,
    private readonly ttlMs = DEFAULT_TTL_MS,
    private readonly now: () => number = Date.now,
  ) {}

  get(query: string): { hit: false } | { hit: true; value: T; readAt: number; ageMs: number } {
    const key = cacheKey(query);
    const entry = this.entries.get(key);
    if (!entry) { this.statCounts.misses += 1; return { hit: false }; }
    if (entry.expiresAt <= this.now()) {
      // Expired entries are removed rather than served with a warning — an
      // answer past its own freshness window is not an answer.
      this.entries.delete(key);
      this.statCounts.misses += 1;
      return { hit: false };
    }
    this.statCounts.hits += 1;
    return { hit: true, value: entry.value, readAt: entry.readAt, ageMs: this.now() - entry.readAt };
  }

  /** Store an answer, unless the question is time-sensitive. */
  set(query: string, value: T): { stored: boolean; reason: string } {
    const verdict = isCacheable(query);
    if (!verdict.cacheable) {
      this.statCounts.skipped += 1;
      return { stored: false, reason: verdict.reason };
    }
    if (this.entries.size >= this.maxEntries) {
      // Evict the oldest read. Simple and predictable beats clever here.
      let oldestKey: string | null = null;
      let oldestAt = Infinity;
      for (const [k, v] of this.entries) if (v.readAt < oldestAt) { oldestAt = v.readAt; oldestKey = k; }
      if (oldestKey) this.entries.delete(oldestKey);
    }
    const readAt = this.now();
    this.entries.set(cacheKey(query), { value, readAt, expiresAt: readAt + this.ttlMs, query });
    this.statCounts.stores += 1;
    return { stored: true, reason: verdict.reason };
  }

  stats(): CacheStats { return { ...this.statCounts }; }
  size(): number { return this.entries.size; }
  clear(): void { this.entries.clear(); this.statCounts = { hits: 0, misses: 0, stores: 0, skipped: 0 }; }
  /** Drop a single remembered entry — the operator saying "forget that / that's wrong". */
  forget(query: string): boolean { return this.entries.delete(cacheKey(query)); }
}

/**
 * How to describe a cached answer's age to the operator. Never silent: an answer
 * built from pages read hours ago must say so, because the operator may know
 * something changed since.
 */
export function describeAge(ageMs: number): string {
  const minutes = Math.floor(ageMs / 60_000);
  if (minutes < 1) return 'read moments ago';
  if (minutes < 60) return `read ${minutes} minute${minutes === 1 ? '' : 's'} ago`;
  const hours = Math.floor(minutes / 60);
  return `read ${hours} hour${hours === 1 ? '' : 's'} ago`;
}

// ── Provider politeness ──────────────────────────────────────────────────────
//
// The search engines that answer a keyless server-side fetch do so as a
// courtesy. Hammering them gets Solomon blocked, and a blocked search engine is
// a silently dead answer lane. This paces outbound search and backs off hard
// when a provider signals it has had enough.

export interface PolitenessState {
  lastCallAt: number;
  /** Set when a provider rate-limits us; no calls until this passes. */
  penaltyUntil: number;
  consecutiveRejections: number;
}

export const MIN_SEARCH_INTERVAL_MS = 1_500;
export const BASE_PENALTY_MS = 60_000;

export class ProviderPoliteness {
  private state = new Map<string, PolitenessState>();

  constructor(
    private readonly now: () => number = Date.now,
    private readonly minIntervalMs = MIN_SEARCH_INTERVAL_MS,
  ) {}

  /** How long to wait before calling this provider, in ms. 0 means go now. */
  waitFor(provider: string): number {
    const s = this.state.get(provider);
    if (!s) return 0;
    const now = this.now();
    // A penalty always dominates a routine interval.
    if (s.penaltyUntil > now) return s.penaltyUntil - now;
    return Math.max(0, this.minIntervalMs - (now - s.lastCallAt));
  }

  /** TRUE when the provider is in a penalty box and should be skipped entirely. */
  isBlocked(provider: string): boolean {
    const s = this.state.get(provider);
    return Boolean(s && s.penaltyUntil > this.now());
  }

  recordCall(provider: string): void {
    const s = this.state.get(provider) ?? { lastCallAt: 0, penaltyUntil: 0, consecutiveRejections: 0 };
    s.lastCallAt = this.now();
    this.state.set(provider, s);
  }

  /** A provider refused us. Back off, doubling for repeat offences. */
  recordRejection(provider: string): number {
    const s = this.state.get(provider) ?? { lastCallAt: 0, penaltyUntil: 0, consecutiveRejections: 0 };
    s.consecutiveRejections += 1;
    const penalty = BASE_PENALTY_MS * Math.pow(2, Math.min(s.consecutiveRejections - 1, 4));
    s.penaltyUntil = this.now() + penalty;
    this.state.set(provider, s);
    return penalty;
  }

  /** A provider answered normally — forgive its history. */
  recordSuccess(provider: string): void {
    const s = this.state.get(provider) ?? { lastCallAt: 0, penaltyUntil: 0, consecutiveRejections: 0 };
    s.consecutiveRejections = 0;
    s.penaltyUntil = 0;
    s.lastCallAt = this.now();
    this.state.set(provider, s);
  }

  reset(): void { this.state.clear(); }
}
