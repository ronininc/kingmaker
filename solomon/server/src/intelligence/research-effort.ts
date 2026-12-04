// PROPORTIONAL RESEARCH — the effort a question gets is decided BEFORE anything is fetched.
//
// One spoken "what's going on in the world" on 2026-09-28 (15:47-15:51Z, solomon.log) fanned out into
// 7 news searches, 15 Google News wrapper resolves (every one a TIMEOUT — "the wrapper rides") and 13
// background page captures, with research turns of 32-134 s. Every question got the same breadth: two
// RSS queries + OSIRIS in parallel, six wrapper resolves, six page reads, a second fetch of each
// wrapper that failed to resolve, and a capture of every source. A world update is ONE search and a
// couple of good reads; planning a car is not. So:
//
//   SIMPLE   — a single fact, "what's the latest on X", a world update, a score, a price, who/when/where.
//              ≤1 search, ≤3 reads, and the reading STOPS as soon as one good source grounds the answer
//              (two when the first source's own figures disagree).
//   STANDARD — compare / explain / should-I / a current official figure. ≤2 searches, ≤5 reads.
//   DEEP     — explicit planning, engineering, "research thoroughly", a multi-part design. Unchanged
//              breadth (the pre-budget behaviour).
//
// Every limit is env-overridable (SOLOMON_RESEARCH_<TIER>_MAX_SEARCHES / _MAX_READS / _EARLY_EXIT_SOURCES)
// and SOLOMON_RESEARCH_EFFORT=off restores the old breadth for every question. Each research turn logs
// ONE line (context `research-effort`): tier, searches, reads, captures, ms — so the fan-out is measured.
//
// The budget bounds FAN-OUT. It never lowers an evidence floor: a question the first source does not
// answer still reads the rest of its budget, and a question the budget cannot answer says so.

import { logger } from '../utils/logging.js';
import { isCurrentFigureQuestion } from './answer-freshness.js';
import { parseSuperlativeAsk } from './superlative-question.js';
import { isProductComparison } from './official-source.js';

export type ResearchTier = 'SIMPLE' | 'STANDARD' | 'DEEP';

export interface ResearchBudget {
  /** Logical search queries (a provider fallback for the SAME query is not a second search). */
  maxSearches: number;
  /** Candidate pages read (publisher article fetches), across the primary and counter passes. */
  maxReads: number;
  /** Stop reading once this many sources ground the answer. 0 = read the whole budget. */
  earlyExitSources: number;
}

export const DEFAULT_RESEARCH_BUDGETS: Readonly<Record<ResearchTier, ResearchBudget>> = Object.freeze({
  SIMPLE: { maxSearches: 1, maxReads: 3, earlyExitSources: 1 },
  STANDARD: { maxSearches: 2, maxReads: 5, earlyExitSources: 0 },
  // DEEP keeps the pre-budget breadth: every planned search, maxPages (default 6) primary reads plus
  // the counter-search pages, no early exit.
  DEEP: { maxSearches: Number.POSITIVE_INFINITY, maxReads: Number.POSITIVE_INFINITY, earlyExitSources: 0 },
});

// Explicit asks for depth, planning or design work.
const DEEP_ASK = /\b(?:research\s+(?:this\s+|it\s+|that\s+|the\s+\w+\s+)?(?:thoroughly|in\s+depth|deeply|exhaustively|fully)|thorough(?:ly)?\s+research|deep[-\s](?:dive|research)|in[-\s]depth|comprehensive(?:ly)?|exhaustive(?:ly)?|full\s+(?:report|analysis|breakdown|research)|literature\s+review|white\s?paper|business\s+plan|road\s?map|step[-\s]by[-\s]step\s+plan|from\s+(?:the\s+ground\s+up|scratch)|feasibility\s+study|bill\s+of\s+materials)\b/i;
const DEEP_DESIGN = /(?:^\s*(?:please\s+|can\s+you\s+|could\s+you\s+)?|\b(?:help\s+(?:me|us)\s+(?:to\s+)?|i\s+(?:want|need)\s+to\s+|we\s+(?:want|need)\s+to\s+|let'?s\s+))(?:plan|design|engineer|architect|build|manufacture|prototype)\b/i;
const HOW_WOULD_WE_BUILD = /\bhow\s+(?:would|do|could|can|should)\s+(?:i|we|you)\s+(?:build|design|engineer|manufacture|architect|launch)\b/i;
// Compare / explain / decide — worth a second angle, not a research campaign.
const STANDARD_ASK = /\b(?:compare[ds]?|comparison|versus|vs\.?|difference\s+between|differences\s+between|pros\s+and\s+cons|better\s+than|trade-?offs?|explain|why\s+(?:is|are|does|do|did|was|were|has|have)|how\s+(?:does|do|can|could)\s+(?!you\s+say)|should\s+(?:i|we)|worth\s+it|is\s+it\s+wise|good\s+idea|report\s+on|rundown|breakdown|overview|analysis|outlook|forecasts?|predictions?|bullish|bearish|which\s+(?:stocks|shares|companies|sectors|coins))\b/i;

/** Classify how much research a question deserves, from its wording alone (no network, no model). */
export function classifyResearchEffort(question: string): { tier: ResearchTier; reason: string } {
  const q = String(question ?? '').trim();
  const words = q.split(/\s+/).filter(Boolean).length;
  const parts = (q.match(/\?/g) ?? []).length;
  if (DEEP_ASK.test(q)) return { tier: 'DEEP', reason: 'explicit depth/planning ask' };
  if (DEEP_DESIGN.test(q) || HOW_WOULD_WE_BUILD.test(q)) return { tier: 'DEEP', reason: 'design/engineering ask' };
  if (parts >= 3 || words > 45) return { tier: 'DEEP', reason: 'multi-part ask' };
  if (isProductComparison(q) || STANDARD_ASK.test(q)) return { tier: 'STANDARD', reason: 'compare/explain/decide ask' };
  // These already carry a known-needed SECOND query (the official estimate; the restated superlative)
  // that fixed real wrong answers — they keep it rather than be squeezed to one search.
  if (isCurrentFigureQuestion(q)) return { tier: 'STANDARD', reason: 'current official figure (needs the official-estimate search)' };
  if (parseSuperlativeAsk(q) !== null) return { tier: 'STANDARD', reason: 'superlative (needs the restated search)' };
  if (parts >= 2 || words > 24) return { tier: 'STANDARD', reason: 'longer ask' };
  return { tier: 'SIMPLE', reason: 'single fact / latest / world update' };
}

function envNumber(env: NodeJS.ProcessEnv, key: string): number | null {
  const raw = env[key];
  if (raw === undefined || raw === '') return null;
  if (/^(?:inf|infinity|unlimited)$/i.test(raw.trim())) return Number.POSITIVE_INFINITY;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}

/** The budget for a tier, with env overrides applied. SOLOMON_RESEARCH_EFFORT=off gives every tier DEEP's. */
export function researchBudgetFor(tier: ResearchTier, env: NodeJS.ProcessEnv = process.env): ResearchBudget {
  const off = /^(?:off|0|false|legacy)$/i.test(String(env.SOLOMON_RESEARCH_EFFORT ?? '').trim());
  const base = { ...DEFAULT_RESEARCH_BUDGETS[off ? 'DEEP' : tier] };
  const prefix = `SOLOMON_RESEARCH_${tier}_`;
  const searches = envNumber(env, `${prefix}MAX_SEARCHES`);
  const reads = envNumber(env, `${prefix}MAX_READS`);
  const early = envNumber(env, `${prefix}EARLY_EXIT_SOURCES`);
  if (searches !== null) base.maxSearches = Math.max(1, searches);
  if (reads !== null) base.maxReads = reads;
  if (early !== null) base.earlyExitSources = early;
  return base;
}

/** Counts one research turn's fan-out against its budget. */
export interface ResearchMeter {
  readonly tier: ResearchTier;
  readonly reason: string;
  readonly budget: ResearchBudget;
  readonly startedAt: number;
  searches: number;
  /** Provider requests issued for those searches, including same-query fallbacks. */
  discoveryRequests: number;
  reads: number;
  /** Google News wrapper → publisher resolve attempts (each is a network round trip). */
  resolves: number;
  /** Wrapper resolves skipped because the item carried its publisher URL or the wrapper already failed. */
  resolvesSaved: number;
  earlyExit: boolean;
  searchesLeft(): number;
  readsLeft(): number;
}

export function createResearchMeter(tier: ResearchTier, reason: string, budget: ResearchBudget, now: () => number = Date.now): ResearchMeter {
  const meter: ResearchMeter = {
    tier, reason, budget, startedAt: now(),
    searches: 0, discoveryRequests: 0, reads: 0, resolves: 0, resolvesSaved: 0, earlyExit: false,
    searchesLeft: () => Math.max(0, meter.budget.maxSearches - meter.searches),
    readsLeft: () => Math.max(0, meter.budget.maxReads - meter.reads),
  };
  return meter;
}

// ── One log line per research turn, captures included ─────────────────────────────────────────────
//
// Captures are queued AFTER the answer commits, by the route, so the research turn is parked here until
// the capture site claims it (matched by source URL) — then ONE line carries both. A turn nobody claims
// (no capture site, e.g. the decision engine) is flushed with captures:0 after a short grace period.

export interface ResearchTurnRecord {
  tier: ResearchTier;
  reason: string;
  searches: number;
  discoveryRequests: number;
  reads: number;
  resolves: number;
  resolvesSaved: number;
  earlyExit: boolean;
  ms: number;
  grounded: boolean;
  fromCache: boolean;
  /** Every source URL the answer carries. */
  sourceUrls: string[];
  /** Sources whose page body was actually read and quoted (not a headline/snippet stand-in). */
  citedUrls: string[];
  /** The most captures this turn may queue: never more than the pages it read. */
  captureCap: number;
}

const CLAIM_GRACE_MS = 30_000;
const MAX_PENDING = 24;
const pending: Array<{ tenantId: string; record: ResearchTurnRecord; timer: ReturnType<typeof setTimeout> | null }> = [];

export function normalizeSourceUrl(url: string): string {
  const raw = String(url ?? '').trim();
  try {
    const u = new URL(raw);
    u.hash = '';
    return `${u.protocol}//${u.hostname.replace(/^www\./, '').toLowerCase()}${u.pathname.replace(/\/+$/, '')}${u.search}`;
  } catch {
    return raw;
  }
}

export function logResearchTurn(record: ResearchTurnRecord, captures: number, note?: string): void {
  logger.info('research-effort',
    `research turn ${record.tier}: ${record.searches} search(es), ${record.reads} read(s), ${captures} capture(s), ${record.ms}ms`, {
      tier: record.tier, reason: record.reason, searches: record.searches, discoveryRequests: record.discoveryRequests,
      reads: record.reads, resolves: record.resolves, resolvesSaved: record.resolvesSaved, captures,
      ms: record.ms, earlyExit: record.earlyExit, grounded: record.grounded, fromCache: record.fromCache,
      sources: record.sourceUrls.length, cited: record.citedUrls.length, ...(note ? { note } : {}),
    });
}

/** Park a finished research turn for its capture site; logged when claimed or after the grace period. */
export function settleResearchTurn(tenantId: string, record: ResearchTurnRecord): void {
  if (record.sourceUrls.length === 0) { logResearchTurn(record, 0); return; }
  while (pending.length >= MAX_PENDING) {
    const oldest = pending.shift()!;
    if (oldest.timer) clearTimeout(oldest.timer);
    logResearchTurn(oldest.record, 0, 'no capture site claimed this turn');
  }
  const entry: (typeof pending)[number] = { tenantId, record, timer: null };
  entry.timer = setTimeout(() => {
    const i = pending.indexOf(entry);
    if (i >= 0) { pending.splice(i, 1); logResearchTurn(record, 0, 'no capture site claimed this turn'); }
  }, CLAIM_GRACE_MS);
  entry.timer.unref?.();
  pending.push(entry);
}

/** The capture site claims the newest parked research turn whose sources overlap its own. */
export function claimResearchTurn(tenantId: string, sourceUrls: string[]): ResearchTurnRecord | null {
  const wanted = new Set(sourceUrls.map(normalizeSourceUrl));
  for (let i = pending.length - 1; i >= 0; i -= 1) {
    const entry = pending[i]!;
    if (entry.tenantId !== tenantId && entry.tenantId !== '' && tenantId !== '') continue;
    if (!entry.record.sourceUrls.some((url) => wanted.has(normalizeSourceUrl(url)))) continue;
    pending.splice(i, 1);
    if (entry.timer) clearTimeout(entry.timer);
    return entry.record;
  }
  return null;
}

/** Test seam: drop every parked turn without logging. */
export function __resetPendingResearchTurns(): void {
  for (const entry of pending.splice(0)) if (entry.timer) clearTimeout(entry.timer);
}

/**
 * Which of a turn's sources may be captured: at most `captureCap` (never more than were read), and on a
 * SIMPLE voice turn only the sources the answer actually read and quoted — a headline stand-in is not
 * worth a 30 s Chrome capture the operator will never look at.
 */
export function selectCapturesForResearchTurn<T extends { url?: string }>(
  candidates: T[],
  record: ResearchTurnRecord,
  mode: 'voice' | 'text' | undefined,
): T[] {
  const cited = new Set(record.citedUrls.map(normalizeSourceUrl));
  const pool = record.tier === 'SIMPLE' && mode === 'voice'
    ? candidates.filter((c) => typeof c.url === 'string' && cited.has(normalizeSourceUrl(c.url)))
    : candidates;
  return pool.slice(0, Math.max(0, record.captureCap));
}
