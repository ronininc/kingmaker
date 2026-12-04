// CAPABILITY GAP DISCOVERY — a turn Solomon could not serve → a GitHub search → ONE shortlist ask to the owner.
//
//   gap signal carrying a need key (capability-gap-needs.ts; recorded by capability-gap-trigger.ts)
//     → under the owner's standing permission for the search step
//     → ONE GitHub repository search for the need's code-owned terms, through the governed lane
//        (github-capability-search.ts: the github-capability-search channel, the open-source egress
//        allowance, raw response saved with its sha256, bounded rate-limit waits, one audit row per run)
//     → the ranked candidates, filtered to licences that allow use AND sale (MIT, Apache-2.0, BSD, ISC, Zlib,
//        Unlicense, CC0) and to active, non-archived repositories, ordered by the search score plus popularity
//     → ONE ask on the feature-watch card (feature-watch.ts raiseCapabilityGapAsk): what you asked for, what
//        Solomon has today, the top three with their GitHub links, how many were held back and why — and one
//        spoken line, claimed once by one window. Event-driven: the card hears it on /api/feature-watch/events.
//
// What it never does: download, research, trial, build, install or activate anything. The owner's "Propose it"
// on the card only enters a governed proposal into the Kingmaker lifecycle, where the candidate is still
// unresearched, untrialled and its advisories unchecked — so it waits on a scope brief (or founder review when
// the need touches messages, money, logins or customer data). Every later step still waits on his word.
//
// Authentication: anonymous GitHub search (ten requests a minute) unless the owner sealed a read-only GitHub
// token in the vault — resolveReadOnlyGithubToken decides, exactly as for every other GitHub read. A discovery
// costs one search request: the plan is one query (no licence qualifier — licences are classified after the
// search, so the owner also sees how many were held back) and nothing is pinned.
//
// Once per need: an ask that exists in any state (pending, later, declined, approved) is never raised again,
// and its search is never re-run. A failed search (rate limit, network, channel off) is audited and may be
// retried by the next gap signal after DISCOVERY_RETRY_AFTER_MS.

import { appendAuditEvent, getGovernanceStorage } from '../storage/db.js';
import { logger } from '../utils/logging.js';
import { capabilityNeedForKey, needAskKey, needSearchKey, type CapabilityNeed } from './capability-gap-needs.js';
import { autonomousCapabilitySearchAllowed, type StandingPermissionStep } from './capability-search-permission.js';
import {
  GithubCapabilitySearchError,
  SEARCH_CHANNEL,
  latestSearchRun,
  planGapSearchQueries,
  rankStoredSnapshots,
  runGithubCapabilitySearch,
  type GithubCapabilitySearchDeps,
  type StoredSnapshotMeta,
} from './github-capability-search.js';
import type { CandidateLicenceClass, CandidateRecord, GapSpec, ScoreReason } from './github-capability-contracts.js';
import { outboundChannelApproved } from './network-policy.js';
import { getFeatureWatchAskByGapKey, raiseCapabilityGapAsk, type FeatureWatchAsk } from './feature-watch.js';

export const DISCOVERY_AUDIT = 'capability_gap.discovery';
export const DISCOVERY_ACTOR_ID = 'capability-gap-discovery';
export const DISCOVERY_SHORTLIST_SIZE = 3;
/** A failed search may be retried by a later gap signal after this long. */
export const DISCOVERY_RETRY_AFTER_MS = 30 * 60_000;
/** A saved discovery run younger than this is re-ranked from disk instead of searched again. */
export const DISCOVERY_SAVED_RUN_MAX_AGE_MS = 7 * 24 * 60 * 60_000;
/** Bounded retries on a rate limit: anonymous search resets every minute, and the wait is bounded too. */
export const DISCOVERY_MAX_RETRIES = 2;

/** Popularity on top of the search score (github-capability-score v1 has no stars term). */
export const POPULARITY_BANDS: ReadonlyArray<readonly [number, number]> = [[10_000, 15], [1_000, 10], [100, 5]];

/** The licence classes that allow use and sale without opening Solomon's own code (the owner's bar). */
const USE_AND_SALE: ReadonlySet<CandidateLicenceClass> = new Set<CandidateLicenceClass>(['permissive']);

// ── The discovery spec ──────────────────────────────────────────────────────────────────────────────

/**
 * The GapSpec the search module runs for a need. Discovery never trials, so its acceptance "test" is a
 * statement, not a command: this spec is not reachable through gapSpecForKey and the pipeline never sees it.
 */
export function needDiscoverySpec(need: CapabilityNeed): GapSpec {
  return {
    key: needSearchKey(need.key),
    capability: need.capability,
    searchTerms: [...need.search.terms],
    topics: need.search.topics.slice(0, 1),
    languages: [],
    minStars: need.search.minStars,
    maxMonthsSincePush: need.search.maxMonthsSincePush,
    tier: need.tier,
    memoryBudgetMb: need.memoryBudgetMb,
    platforms: [...need.platforms],
    acceptanceTest: { description: `${need.acceptance} (Proven later, in the contained trial, only after the owner says so.)`, command: [], timeoutMs: 0 },
    source: 'gap-signal',
  };
}

/** The same search on github.com, for the owner to click — the evidence behind the shortlist. */
export function githubWebSearchUrl(query: string): string {
  const params = new URLSearchParams({ q: query, type: 'repositories', s: 'stars', o: 'desc' });
  return `https://github.com/search?${params.toString()}`;
}

// ── The shortlist (pure) ────────────────────────────────────────────────────────────────────────────

export interface ShortlistEntry {
  fullName: string;
  url: string;
  spdx: string | null;
  licenceClass: CandidateLicenceClass;
  stars: number;
  pushedAt: string;
  primaryLanguage: string | null;
  /** Search score (v1) + popularity. */
  score: number;
  reasons: ScoreReason[];
  snapshotSha256: string;
}

export interface HeldBack {
  /** Licence does not allow use and sale (copyleft, weak copyleft, unknown or none). */
  licence: number;
  /** No push inside the need's activity window. */
  inactive: number;
  archived: number;
  /** An open advisory on the record. */
  advisories: number;
}

export interface NeedShortlist {
  needKey: string;
  query: string;
  searchUrl: string;
  authenticated: boolean;
  fetchedAt: string;
  runId: string;
  /** Repositories GitHub returned for the query. */
  itemCount: number;
  candidates: ShortlistEntry[];
  /** Eligible beyond the top three (not shown). */
  moreEligible: number;
  heldBack: HeldBack;
  /** Up to three held-back repositories with the reason, so the owner can see what was left out. */
  heldBackExamples: Array<{ fullName: string; url: string; why: string }>;
  /** True when the shortlist was re-ranked from a saved run instead of a new search. */
  fromSavedRun: boolean;
}

export function popularityPoints(stars: number): { points: number; why: string } {
  const count = Number.isFinite(stars) && stars > 0 ? Math.floor(stars) : 0;
  for (const [floor, points] of POPULARITY_BANDS) {
    if (count >= floor) return { points, why: `${count.toLocaleString('en-US')} stars on GitHub (≥ ${floor.toLocaleString('en-US')})` };
  }
  return { points: 0, why: `${count.toLocaleString('en-US')} stars on GitHub` };
}

function heldBackWhy(candidate: CandidateRecord): string | null {
  if (!USE_AND_SALE.has(candidate.licenceClass)) {
    return `licence ${candidate.spdx ?? 'not stated'} does not allow use and sale without opening our code`;
  }
  if (candidate.inactive) return 'no recent activity';
  if (candidate.openAdvisories.length > 0) return 'open security advisory';
  return null;
}

/** Filter to licences that allow use and sale, then order by search score + popularity. Deterministic. */
export function buildNeedShortlist(input: {
  needKey: string;
  query: string;
  authenticated: boolean;
  fetchedAt: string;
  runId: string;
  itemCount: number;
  ranked: readonly CandidateRecord[];
  rejected: readonly CandidateRecord[];
  fromSavedRun: boolean;
  size?: number;
}): NeedShortlist {
  const size = Math.max(1, Math.min(10, Math.floor(input.size ?? DISCOVERY_SHORTLIST_SIZE)));
  const heldBack: HeldBack = { licence: 0, inactive: 0, archived: input.rejected.length, advisories: 0 };
  const heldBackExamples: NeedShortlist['heldBackExamples'] = [];
  const eligible: ShortlistEntry[] = [];
  for (const candidate of input.ranked) {
    const why = heldBackWhy(candidate);
    if (why) {
      if (!USE_AND_SALE.has(candidate.licenceClass)) heldBack.licence += 1;
      else if (candidate.inactive) heldBack.inactive += 1;
      else heldBack.advisories += 1;
      if (heldBackExamples.length < 3) heldBackExamples.push({ fullName: candidate.fullName, url: candidate.url, why });
      continue;
    }
    const popularity = popularityPoints(candidate.stars);
    eligible.push({
      fullName: candidate.fullName,
      url: candidate.url,
      spdx: candidate.spdx,
      licenceClass: candidate.licenceClass,
      stars: candidate.stars,
      pushedAt: candidate.pushedAt,
      primaryLanguage: candidate.primaryLanguage,
      score: Math.round((candidate.score + popularity.points) * 100) / 100,
      reasons: [...candidate.scoreReasons, { term: 'popularity', points: popularity.points, why: popularity.why }],
      snapshotSha256: candidate.snapshotSha256,
    });
  }
  eligible.sort((a, b) => b.score - a.score || b.stars - a.stars || (a.fullName < b.fullName ? -1 : a.fullName > b.fullName ? 1 : 0));
  return {
    needKey: input.needKey,
    query: input.query,
    searchUrl: githubWebSearchUrl(input.query),
    authenticated: input.authenticated,
    fetchedAt: input.fetchedAt,
    runId: input.runId,
    itemCount: input.itemCount,
    candidates: eligible.slice(0, size),
    moreEligible: Math.max(0, eligible.length - size),
    heldBack,
    heldBackExamples,
    fromSavedRun: input.fromSavedRun,
  };
}

// ── The run ─────────────────────────────────────────────────────────────────────────────────────────

export type NeedDiscoveryStatus =
  | 'ASKED'
  | 'ALREADY_ASKED'
  | 'UNKNOWN_NEED'
  | 'NOT_PERMITTED'
  | 'CHANNEL_OFF'
  | 'COOLING_DOWN'
  | 'SEARCH_FAILED';

export interface NeedDiscoveryResult {
  needKey: string;
  status: NeedDiscoveryStatus;
  why: string;
  ask: FeatureWatchAsk | null;
  shortlist: NeedShortlist | null;
  /** Always false: discovery never installs, trials or activates anything. */
  installed: false;
}

export interface NeedDiscoveryDeps {
  /** The governed GitHub search (tests inject a stubbed fetch through `github`). */
  search?: typeof runGithubCapabilitySearch;
  github?: GithubCapabilitySearchDeps;
  isAllowed?: (tenantId: string, step: StandingPermissionStep) => boolean;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
}

let defaultDepsForTest: NeedDiscoveryDeps | null = null;
/** Test seam: the deps an autonomous run (which passes none) uses, e.g. a stubbed GitHub. */
export function __setCapabilityDiscoveryDepsForTest(deps: NeedDiscoveryDeps | null): void {
  defaultDepsForTest = deps;
}

interface DiscoveryAuditRow { timestamp: string; payload: Record<string, unknown> }

function lastDiscoveryRow(tenantId: string, needKey: string): DiscoveryAuditRow | null {
  try {
    const row = getGovernanceStorage().read('capabilityGapDiscoveryLast', (db) => db.prepare(`
      SELECT timestamp, payloadJson FROM governed_mutation_events
      WHERE tenantId = ? AND mutationType = ? AND entityId = ?
      ORDER BY sequence DESC LIMIT 1
    `).get(tenantId, DISCOVERY_AUDIT, needAskKey(needKey)) as { timestamp: string; payloadJson: string } | undefined);
    if (!row) return null;
    let payload: Record<string, unknown> = {};
    try { payload = JSON.parse(row.payloadJson) as Record<string, unknown>; } catch { /* shown as empty */ }
    return { timestamp: row.timestamp, payload };
  } catch {
    return null;
  }
}

function auditDiscovery(tenantId: string, needKey: string, payload: Record<string, unknown>): void {
  try {
    appendAuditEvent({
      tenantId,
      userId: DISCOVERY_ACTOR_ID,
      mutationType: DISCOVERY_AUDIT,
      entityType: 'capability_gap',
      entityId: needAskKey(needKey),
      operation: DISCOVERY_AUDIT,
      payload: { needKey, installed: false, acquisitionStarted: false, ...payload },
    });
  } catch (error) {
    logger.warn('capability-gap-discovery', 'A discovery outcome could not be audited', { needKey, error: error instanceof Error ? error.message : String(error) });
  }
}

function result(needKey: string, status: NeedDiscoveryStatus, why: string, extra: Partial<Pick<NeedDiscoveryResult, 'ask' | 'shortlist'>> = {}): NeedDiscoveryResult {
  return { needKey, status, why, ask: extra.ask ?? null, shortlist: extra.shortlist ?? null, installed: false };
}

function freshSavedRun(spec: GapSpec, nowMs: number, dataDir?: string): StoredSnapshotMeta[] {
  try {
    const run = latestSearchRun(spec.key, { dataDir });
    if (!run.length) return [];
    const age = nowMs - Date.parse(run[0]!.fetchedAt);
    return Number.isFinite(age) && age >= 0 && age <= DISCOVERY_SAVED_RUN_MAX_AGE_MS ? run : [];
  } catch {
    return [];
  }
}

/**
 * Search GitHub for one need and raise its shortlist ask. Never throws for a search failure: the outcome is
 * returned and audited. `operatorRequested` is true only when the owner explicitly asked for this run.
 */
export async function runCapabilityNeedDiscovery(
  input: { tenantId: string; needKey: string; operatorRequested?: boolean },
  givenDeps: NeedDiscoveryDeps = {},
): Promise<NeedDiscoveryResult> {
  const deps: NeedDiscoveryDeps = { ...(defaultDepsForTest ?? {}), ...givenDeps };
  const tenantId = String(input.tenantId ?? '').trim();
  if (!tenantId) throw new Error('FAIL_CLOSED: tenantId is required for a capability discovery.');
  const need = capabilityNeedForKey(input.needKey);
  const needKey = need?.key ?? String(input.needKey ?? '').slice(0, 80);
  if (!need) return result(needKey, 'UNKNOWN_NEED', 'No capability need has that key.');

  const existing = getFeatureWatchAskByGapKey(needAskKey(need.key));
  if (existing) return result(need.key, 'ALREADY_ASKED', `Already asked (${existing.state.toLowerCase()}); a need is asked once.`, { ask: existing });

  const isAllowed = deps.isAllowed ?? autonomousCapabilitySearchAllowed;
  if (input.operatorRequested !== true && !isAllowed(tenantId, 'search')) {
    return result(need.key, 'NOT_PERMITTED', 'The owner\'s standing permission does not cover the search step; the gap is recorded and nothing was searched.');
  }
  const env = deps.env ?? deps.github?.env ?? process.env;
  if (!outboundChannelApproved(SEARCH_CHANNEL, env)) {
    auditDiscovery(tenantId, need.key, { outcome: 'CHANNEL_OFF' });
    return result(need.key, 'CHANNEL_OFF', `The ${SEARCH_CHANNEL} channel is not approved; nothing was searched.`);
  }

  const now = deps.now ?? (() => new Date());
  const nowMs = now().getTime();
  const last = lastDiscoveryRow(tenantId, need.key);
  if (last && last.payload.outcome === 'SEARCH_FAILED') {
    // The run's own clock (recorded in the row) — the audit timestamp is the store's.
    const failedAt = typeof last.payload.at === 'string' && Number.isFinite(Date.parse(last.payload.at)) ? Date.parse(last.payload.at) : Date.parse(last.timestamp);
    const since = nowMs - failedAt;
    if (Number.isFinite(since) && since >= 0 && since < DISCOVERY_RETRY_AFTER_MS) {
      return result(need.key, 'COOLING_DOWN', `The last search failed ${Math.round(since / 60_000)} min ago; the next gap signal after ${DISCOVERY_RETRY_AFTER_MS / 60_000} min retries it.`);
    }
  }

  const spec = needDiscoverySpec(need);
  const query = planGapSearchQueries(spec, now(), { includeNonPermissive: true })[0]!.query;
  let shortlist: NeedShortlist;
  const saved = freshSavedRun(spec, nowMs, deps.github?.dataDir);
  try {
    if (saved.length) {
      const ranking = rankStoredSnapshots(spec, saved, {}, { dataDir: deps.github?.dataDir });
      shortlist = buildNeedShortlist({
        needKey: need.key, query: saved[0]!.query, authenticated: last?.payload.authenticated === true, fetchedAt: saved[0]!.fetchedAt,
        runId: saved[0]!.runId, itemCount: ranking.itemCount, ranked: ranking.ranked, rejected: ranking.rejected, fromSavedRun: true,
      });
    } else {
      const search = deps.search ?? runGithubCapabilitySearch;
      const run = await search(spec, {
        maxRetries: DISCOVERY_MAX_RETRIES,
        ...deps.github,
        now,
        env,
        tenantId,
        actorId: DISCOVERY_ACTOR_ID,
        includeNonPermissive: true,
        topN: 0,
        maxPages: 1,
      });
      shortlist = buildNeedShortlist({
        needKey: need.key, query: run.plan[0]?.query ?? query, authenticated: run.authenticated, fetchedAt: run.snapshots[0]?.fetchedAt ?? now().toISOString(),
        runId: run.snapshots[0]?.runId ?? now().toISOString(), itemCount: run.itemCount, ranked: run.candidates, rejected: run.rejected, fromSavedRun: false,
      });
    }
  } catch (error) {
    const code = error instanceof GithubCapabilitySearchError ? error.code : 'ERROR';
    const why = (error instanceof Error ? error.message : String(error)).slice(0, 300);
    auditDiscovery(tenantId, need.key, { outcome: 'SEARCH_FAILED', code, error: why, query, at: now().toISOString() });
    logger.warn('capability-gap-discovery', 'Capability discovery search failed', { needKey: need.key, code });
    return result(need.key, 'SEARCH_FAILED', `The GitHub search did not finish (${code}): ${why}`);
  }

  const ask = raiseCapabilityGapAsk({ tenantId, need, shortlist, now: now() });
  auditDiscovery(tenantId, need.key, {
    outcome: 'ASKED',
    at: now().toISOString(),
    askId: ask.askId,
    query: shortlist.query,
    authenticated: shortlist.authenticated,
    fromSavedRun: shortlist.fromSavedRun,
    runId: shortlist.runId,
    itemCount: shortlist.itemCount,
    shortlisted: shortlist.candidates.map((c) => ({ fullName: c.fullName, spdx: c.spdx, stars: c.stars, score: c.score, snapshotSha256: c.snapshotSha256 })),
    heldBack: shortlist.heldBack,
  });
  logger.info('capability-gap-discovery', 'Capability gap shortlist raised', { needKey: need.key, askId: ask.askId, shortlisted: shortlist.candidates.length, heldBack: shortlist.heldBack });
  return result(need.key, 'ASKED', shortlist.candidates.length
    ? `Found ${shortlist.candidates.length} open-source option${shortlist.candidates.length === 1 ? '' : 's'} that allow use and sale; asked the owner once.`
    : 'No candidate passed the licence and activity bar; asked the owner about a clean-room build instead.', { ask, shortlist });
}
