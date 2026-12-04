// CAPABILITY SEARCH LANE — the spoken answer to "what are you missing" and "find an open-source component
// for X", and the read model the capability-search board shares with it.
//
//   transcript → parseCapabilitySearchAsk (governed-voice-workflow: regex, never a model)
//     → "missing": the curated gap list (capability-gap-specs.listCapabilityGaps) — the gaps that can be
//        searched, and the ones still waiting for an acceptance test from the owner
//     → "find X": matchGapSpec(X) → the gap's LATEST SAVED search run, re-ranked from its sha-verified
//        snapshots (github-capability-search.rankStoredSnapshots) with the advisory, scorecard and pin facts
//        already on the audit chain → the top three with licence class, score, owner-tap reasons and the
//        GitHub URL as the source
//     → an X that matches no curated gap is said plainly: it needs an acceptance test from the owner first.
//
// Doctrine:
//   • Read-only on the voice turn. The lane never waits on a live search. It STARTS one only when the
//     owner's standing permission is on, the search channel is approved and the gap has no saved run —
//     fire-and-forget, single-flight per gap — and the board hears about it from the turn feed when it
//     lands (events, never poll).
//   • Narration is deterministic text built from structured fields only: the same saved snapshot and the
//     same audit rows always give the same words. Repo-authored text (description, README, topics) never
//     reaches it; a repo is named by its owner/name and its GitHub URL.
//   • A gap without an acceptance test is never searched; the lane says what is missing instead.
//   • Nothing here installs or switches anything on. Activation is the owner's tap, proposed through the
//     control-surface broker by routes/capability-search.ts.

import { createHash } from 'node:crypto';
import { getGovernanceStorage } from '../storage/db.js';
import { logger } from '../utils/logging.js';
import { isGithubConfigured } from '../connectors/live-capability-probes.js';
import { listCapabilityGaps, gapSpecForKey, matchGapSpec } from './capability-gap-specs.js';
import { getStandingCapabilitySearchPermission } from './capability-search-permission.js';
import { latestSearchRun, rankStoredSnapshots, runGithubCapabilitySearch, SEARCH_CHANNEL, type StoredSnapshotMeta } from './github-capability-search.js';
import { candidateOwnerTapReasons, type ScoreLookups } from './github-capability-score.js';
import { parseCapabilitySearchAsk } from './governed-voice-workflow.js';
import { outboundChannelApproved } from './network-policy.js';
import { currentTurnId, publishTurnEvent, type TurnFeedPhase } from './turn-feed.js';
import {
  CAPABILITY_SEARCH_AUDIT,
  CAPABILITY_SEARCH_ENTITY,
  type CandidateAdvisory,
  type CandidateLicenceClass,
  type CandidateRecord,
  type CandidateScorecard,
  type GapNeedingOwnerTest,
  type GapSpec,
  type OwnerTapReason,
  type PlatformFit,
  type ScoreReason,
} from './github-capability-contracts.js';

// ── Turn-feed vocabulary (the board's takeover keys off these; app/src/machine/capabilitySearchView.ts) ──

/** The engine id every capability-search turn-feed line carries. */
export const CAPABILITY_SEARCH_ENGINE = 'capability-search';
/** Line text for a gap-scoped answer: the gap key follows. */
export const CAPABILITY_SEARCH_GAP_LINE = 'Capability search · gap ';
/** Line text for the "what are you missing" overview. */
export const CAPABILITY_SEARCH_OVERVIEW_LINE = 'Capability search · gaps';
/** How many audit rows a read pulls (newest first, then re-sorted ascending). Bounded on purpose. */
export const CAPABILITY_SEARCH_AUDIT_LIMIT = 1000;
/** Candidates the spoken shortlist names. */
export const SPOKEN_SHORTLIST_SIZE = 3;

// ── Audit chain reads ───────────────────────────────────────────────────────────────────────────────

export interface CapabilitySearchAuditRow {
  sequence: number;
  eventId: string;
  userId: string;
  mutationType: string;
  entityId: string;
  timestamp: string;
  payloadHash: string;
  prevHash: string;
  newHash: string;
  /** Parsed payloadJson; {} when it was not an object. DATA — read field by field, never trusted whole. */
  payload: Record<string, unknown>;
}

const AUDIT_TYPES: readonly string[] = Object.values(CAPABILITY_SEARCH_AUDIT);

function parsePayload(text: unknown): Record<string, unknown> {
  try {
    const parsed = JSON.parse(String(text ?? '{}')) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

/** The tenant's capability-search audit rows, oldest first (the newest CAPABILITY_SEARCH_AUDIT_LIMIT of them). */
export function readCapabilitySearchAudit(tenantId: string, limit = CAPABILITY_SEARCH_AUDIT_LIMIT): CapabilitySearchAuditRow[] {
  const tenant = String(tenantId ?? '').trim();
  if (!tenant) throw new Error('FAIL_CLOSED: tenantId is required to read the capability-search audit trail.');
  const bounded = Math.max(1, Math.min(CAPABILITY_SEARCH_AUDIT_LIMIT, Math.floor(limit)));
  const placeholders = AUDIT_TYPES.map(() => '?').join(', ');
  const rows = getGovernanceStorage().read('readCapabilitySearchAudit', (db) => db.prepare(`
    SELECT sequence, eventId, userId, mutationType, entityId, timestamp, deterministicPayloadHash, payloadJson, prevHash, newHash
    FROM governed_mutation_events
    WHERE tenantId = ? AND entityType = ? AND mutationType IN (${placeholders})
    ORDER BY sequence DESC
    LIMIT ?
  `).all(tenant, CAPABILITY_SEARCH_ENTITY, ...AUDIT_TYPES, bounded) as Array<Record<string, unknown>>);
  return rows.reverse().map((row) => ({
    sequence: Number(row.sequence),
    eventId: String(row.eventId ?? ''),
    userId: String(row.userId ?? ''),
    mutationType: String(row.mutationType ?? ''),
    entityId: String(row.entityId ?? ''),
    timestamp: String(row.timestamp ?? ''),
    payloadHash: String(row.deterministicPayloadHash ?? ''),
    prevHash: String(row.prevHash ?? ''),
    newHash: String(row.newHash ?? ''),
    payload: parsePayload(row.payloadJson),
  }));
}

const str = (value: unknown): string => (typeof value === 'string' ? value : '');
const arr = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const obj = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {});
const SHA40 = /^[0-9a-f]{40}$/;

/** Which gap an audit row belongs to: payload.gapKey, or the entity of a search-run row. */
export function auditGapKey(row: Pick<CapabilitySearchAuditRow, 'mutationType' | 'entityId' | 'payload'>): string | null {
  const key = str(row.payload.gapKey);
  if (key) return key;
  if (row.mutationType === CAPABILITY_SEARCH_AUDIT.run && row.entityId) return row.entityId;
  return null;
}

/**
 * Score lookups already on the audit chain for one gap: open advisories and scorecards per repo (latest row
 * wins; an advisory row with no gap key still counts — it is about the repo, not the gap) and the commit pins
 * of the gap's given run. Advisory TEXT is not carried: only the id, severity and source the gate wrote.
 */
export interface AuditScoreLookups extends ScoreLookups {
  advisories: Map<string, CandidateAdvisory[]>;
  scorecards: Map<string, CandidateScorecard | null>;
  pins: Map<string, string>;
}

export function scoreLookupsFromAudit(rows: readonly CapabilitySearchAuditRow[], gapKey: string, runId: string | null): AuditScoreLookups {
  const advisories = new Map<string, CandidateAdvisory[]>();
  const scorecards = new Map<string, CandidateScorecard | null>();
  const pins = new Map<string, string>();
  for (const row of rows) {
    const p = row.payload;
    if (row.mutationType === CAPABILITY_SEARCH_AUDIT.advisoryCheck) {
      const rowGap = p.gapKey;
      if (rowGap !== undefined && rowGap !== null && rowGap !== gapKey) continue;
      const fullName = str(p.fullName);
      if (!fullName) continue;
      if (p.kind === 'advisories') {
        advisories.set(fullName, arr(p.open).map((raw) => {
          const a = obj(raw);
          return { id: str(a.id), severity: str(a.severity) as CandidateAdvisory['severity'], summary: '', url: '', source: a.source === 'osv' ? 'osv' : 'github' } as CandidateAdvisory;
        }).filter((a) => a.id));
      } else if (p.kind === 'scorecard') {
        const card = obj(p.scorecard);
        scorecards.set(fullName, typeof card.score === 'number' ? card as unknown as CandidateScorecard : null);
      }
    } else if (row.mutationType === CAPABILITY_SEARCH_AUDIT.run && auditGapKey(row) === gapKey && p.outcome === 'COMPLETED' && runId !== null && str(p.runId) === runId) {
      for (const raw of arr(p.top)) {
        const top = obj(raw);
        if (str(top.fullName) && SHA40.test(str(top.pinnedSha))) pins.set(str(top.fullName), str(top.pinnedSha));
      }
    }
  }
  return { advisories, scorecards, pins };
}

// ── The saved shortlist ─────────────────────────────────────────────────────────────────────────────

export interface ShortlistCandidate {
  rank: number;
  fullName: string;
  url: string;
  score: number;
  licenceClass: CandidateLicenceClass;
  spdx: string | null;
  stars: number;
  pushedAt: string;
  pinnedSha: string;
  archived: boolean;
  inactive: boolean;
  platformFit: PlatformFit;
  ownerTapReasons: OwnerTapReason[];
  scoreReasons: ScoreReason[];
  openAdvisories: number;
  /** An advisory check for this repo is on the audit chain (an UNCHECKED marker still counts as open). */
  advisoriesChecked: boolean;
  snapshotSha256: string;
}

export interface GapShortlist {
  gapKey: string;
  runId: string;
  fetchedAt: string;
  snapshots: Array<{ path: string; sha256: string; query: string; page: number }>;
  ranked: ShortlistCandidate[];
  rejected: ShortlistCandidate[];
  itemCount: number;
  malformed: number;
  incompleteResults: boolean;
}

function toShortlistCandidate(record: CandidateRecord, rank: number, checked: ReadonlySet<string>): ShortlistCandidate {
  return {
    rank,
    fullName: record.fullName,
    url: record.url,
    score: record.score,
    licenceClass: record.licenceClass,
    spdx: record.spdx,
    stars: record.stars,
    pushedAt: record.pushedAt,
    pinnedSha: record.pinnedSha,
    archived: record.archived,
    inactive: record.inactive,
    platformFit: record.platformFit,
    ownerTapReasons: candidateOwnerTapReasons(record),
    scoreReasons: record.scoreReasons.map((r) => ({ term: r.term, points: r.points, why: r.why })),
    openAdvisories: record.openAdvisories.length,
    advisoriesChecked: checked.has(record.fullName),
    snapshotSha256: record.snapshotSha256,
  };
}

/**
 * The gap's latest saved run, re-ranked from the bytes on disk (each verified against its sha256) with the
 * audit chain's advisory/scorecard/pin facts. null when the gap has never been searched. A snapshot that no
 * longer matches its sha256 throws (FAIL_CLOSED) — it is never ranked.
 */
export function loadGapShortlist(gap: GapSpec, input: { auditRows: readonly CapabilitySearchAuditRow[]; dataDir?: string }): GapShortlist | null {
  const run: StoredSnapshotMeta[] = latestSearchRun(gap.key, { dataDir: input.dataDir });
  if (run.length === 0) return null;
  const runId = run[0]!.runId;
  const lookups = scoreLookupsFromAudit(input.auditRows, gap.key, runId);
  const ranking = rankStoredSnapshots(gap, run, lookups, { dataDir: input.dataDir });
  const checked = new Set<string>(lookups.advisories.keys());
  return {
    gapKey: gap.key,
    runId,
    fetchedAt: run[run.length - 1]!.fetchedAt,
    snapshots: run.map((s) => ({ path: s.path, sha256: s.sha256, query: s.query, page: s.page })),
    ranked: ranking.ranked.map((c, i) => toShortlistCandidate(c, i + 1, checked)),
    rejected: ranking.rejected.map((c, i) => toShortlistCandidate(c, i + 1, checked)),
    itemCount: ranking.itemCount,
    malformed: ranking.malformed,
    incompleteResults: ranking.incompleteResults,
  };
}

// ── Deterministic narration ─────────────────────────────────────────────────────────────────────────

export const LICENCE_WORDS: Readonly<Record<CandidateLicenceClass, string>> = {
  permissive: 'permissive',
  'weak-copyleft': 'weak copyleft',
  copyleft: 'copyleft',
  unknown: 'unknown licence',
};

export const OWNER_TAP_WORDS: Readonly<Record<OwnerTapReason, string>> = {
  LICENCE_COPYLEFT: 'copyleft licence',
  LICENCE_WEAK_COPYLEFT: 'weak-copyleft licence',
  LICENCE_UNKNOWN: 'unread licence',
  OPEN_ADVISORY: 'open security advisory',
  ARCHIVED: 'archived',
  INACTIVE: 'inactive',
  SENSITIVE_WIRING: 'touches money, comms, credentials or customer data',
};

const ACQUIRE_TEST = 'what passing looks like, the device tier and the memory budget';

function capitalise(text: string): string {
  const t = String(text ?? '').trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : t;
}

/** "a", "a and b", "a, b and c", "a, b, c and 4 more". */
export function listWords(items: readonly string[], max = 3): string {
  const shown = items.slice(0, Math.max(1, max));
  const more = items.length - shown.length;
  if (more > 0) return `${shown.join(', ')} and ${more} more`;
  if (shown.length <= 1) return shown.join('');
  return `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
}

export function narrateCapabilityGaps(input: {
  searchable: ReadonlyArray<Pick<GapSpec, 'key' | 'capability'>>;
  needsOwnerTest: ReadonlyArray<Pick<GapNeedingOwnerTest, 'key' | 'capability'>>;
  standingPermission: boolean;
}): string {
  const searchable = input.searchable.map((g) => g.capability || g.key);
  const needsTest = input.needsOwnerTest.map((g) => g.capability || g.key);
  if (searchable.length === 0 && needsTest.length === 0) return 'I have no capability gaps on record.';
  const parts: string[] = [];
  parts.push(searchable.length > 0
    ? `I know of ${searchable.length} gap${searchable.length === 1 ? '' : 's'} I can search for: ${listWords(searchable)}.`
    : 'None of my known gaps can be searched yet.');
  if (needsTest.length > 0) {
    parts.push(`${needsTest.length} more need${needsTest.length === 1 ? 's' : ''} an acceptance test from you before I search: ${listWords(needsTest)}.`);
  }
  parts.push(input.standingPermission
    ? 'Standing permission is on: I search, research and trial on my own; activation stays your tap.'
    : 'Searching on my own is off until you give standing permission.');
  return parts.join(' ');
}

function isoDate(iso: string): string {
  return /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : 'an unknown date';
}

/** The latest contained-trial outcome per repository, as the trial's own audit row recorded it. */
export interface ShortlistTrialOutcome {
  pinnedSha: string;
  executed: boolean;
  passed: boolean;
  withinBudget: boolean;
  networkDenied: boolean;
  reasons: string[];
}

/** Newest trial row per repository for one gap. Payloads are DATA: each field is read by name and bounded. */
export function latestTrialOutcomes(rows: readonly CapabilitySearchAuditRow[], gapKey: string): Map<string, ShortlistTrialOutcome> {
  const out = new Map<string, ShortlistTrialOutcome>();
  for (const row of rows) {
    if (row.mutationType !== CAPABILITY_SEARCH_AUDIT.trial) continue;
    const p = row.payload;
    if (p.gapKey !== gapKey || typeof p.fullName !== 'string') continue;
    out.set(p.fullName, {
      pinnedSha: typeof p.pinnedSha === 'string' ? p.pinnedSha : '',
      executed: p.executed === true,
      passed: p.passed === true,
      withinBudget: p.withinBudget === true,
      networkDenied: p.networkDenied === true,
      reasons: Array.isArray(p.reasons) ? p.reasons.filter((r): r is string => typeof r === 'string').map((r) => r.slice(0, 160)).slice(0, 3) : [],
    });
  }
  return out;
}

function trialWords(trial: ShortlistTrialOutcome | undefined, pinnedSha: string): string {
  if (!trial || (pinnedSha && trial.pinnedSha !== pinnedSha)) return '';
  const sha = trial.pinnedSha.slice(0, 7);
  if (trial.executed && trial.passed && trial.withinBudget && trial.networkDenied) return ` Its contained trial on ${sha} passed, within its memory budget.`;
  const why = trial.reasons.length ? `: ${trial.reasons.join('; ')}` : '';
  return trial.executed ? ` Its contained trial on ${sha} did not pass${why}.` : ` It was not trialled${why}.`;
}

export function narrateCapabilityShortlist(input: { gap: Pick<GapSpec, 'key' | 'capability'>; shortlist: GapShortlist; top?: number; trials?: Map<string, ShortlistTrialOutcome> }): string {
  const label = capitalise(input.gap.capability || input.gap.key);
  const { ranked, rejected } = input.shortlist;
  const date = isoDate(input.shortlist.runId);
  if (ranked.length === 0) {
    const archived = rejected.length > 0 ? ` ${rejected.length} archived repo${rejected.length === 1 ? '' : 's'} need${rejected.length === 1 ? 's' : ''} your tap to be considered.` : '';
    return `${label}: my last saved search, ${date}, found no candidate that fits.${archived}`;
  }
  const top = ranked.slice(0, Math.max(1, input.top ?? SPOKEN_SHORTLIST_SIZE));
  const parts: string[] = [`${label}: my last saved search, ${date}, ranked ${ranked.length} candidate${ranked.length === 1 ? '' : 's'}.`];
  for (const c of top) {
    const taps = c.ownerTapReasons.map((r) => OWNER_TAP_WORDS[r]);
    parts.push(`${c.rank}. ${c.fullName}, ${LICENCE_WORDS[c.licenceClass]}, ${Math.round(c.score)} of 100${taps.length ? `, needs your tap: ${taps.join(', ')}` : ''}.${trialWords(input.trials?.get(c.fullName), c.pinnedSha)}`);
  }
  const unchecked = top.filter((c) => !c.advisoriesChecked).length;
  if (unchecked > 0) {
    parts.push(`Advisories not checked yet for ${unchecked === top.length ? (top.length === 1 ? 'it' : 'any of them') : `${unchecked} of them`}.`);
  }
  parts.push('Nothing is installed or switched on; activation is your tap.');
  parts.push(`Sources: ${top.map((c) => c.url).join(', ')}.`);
  return parts.join(' ');
}

export function narrateNoSavedSearch(input: {
  gap: Pick<GapSpec, 'key' | 'capability'>;
  channelApproved: boolean;
  githubConfigured: boolean;
  standingPermission: boolean;
  /** 'started' = this turn started a background run; 'running' = one was already in flight. */
  search: 'started' | 'running' | 'not-started';
}): string {
  const label = capitalise(input.gap.capability || input.gap.key);
  if (input.search === 'started') return `${label}: no saved search yet. I started one in the background under your standing permission; the board updates when it lands.`;
  if (input.search === 'running') return `${label}: a search is already running in the background; the board updates when it lands.`;
  const needs: string[] = [];
  if (!input.channelApproved) needs.push(`the ${SEARCH_CHANNEL} channel approved`);
  if (!input.githubConfigured) needs.push('a read-only GitHub token in my vault (an anonymous search is rate-limited)');
  if (!input.standingPermission) needs.push('your standing permission or your go-ahead to run it');
  const lead = `${label} is a known gap with an acceptance test, but I have no saved search for it yet.`;
  return needs.length > 0 ? `${lead} To search I need ${listWords(needs, 3)}.` : lead;
}

export function narrateNeedsOwnerTest(input: { subject: string; known?: Pick<GapNeedingOwnerTest, 'key' | 'capability'> | null }): string {
  if (input.known) {
    return `${capitalise(input.known.capability || input.known.key)} is a known gap, but it has no acceptance test yet, so I won't search for it. Give me one: ${ACQUIRE_TEST}.`;
  }
  const named = input.subject.trim() ? `"${input.subject.trim()}"` : 'That';
  return `${named} is not one of my curated gaps, so I won't search for it. It needs an acceptance test from you first: ${ACQUIRE_TEST}.`;
}

// ── Dependencies (real by default; a hermetic proof swaps them) ─────────────────────────────────────

type PublishFn = (conversationId: string, phase: TurnFeedPhase, detail: string, options: { engine?: string | null; meta?: Record<string, unknown>; tenantId?: string; turnId?: string | null }) => unknown;

export interface CapabilitySearchLaneDeps {
  listGaps?: (input: { tenantId: string }) => { searchable: GapSpec[]; needsOwnerTest: GapNeedingOwnerTest[] };
  matchGap?: (text: string) => GapSpec | null;
  gapForKey?: (key: string) => GapSpec | null;
  /** Truthy when the owner has given the standing search permission. */
  standingPermission?: (tenantId: string) => unknown;
  channelApproved?: () => boolean;
  githubConfigured?: (tenantId: string) => boolean;
  auditRows?: (tenantId: string) => CapabilitySearchAuditRow[];
  /** The snapshot store root (default SOLOMON_DATA_DIR, as the search core). */
  dataDir?: string;
  /** The live search. Only ever started fire-and-forget, never awaited by a turn. */
  startSearch?: (gap: GapSpec, ctx: { tenantId: string }) => Promise<unknown>;
  publish?: PublishFn;
}

export type ResolvedCapabilitySearchDeps = Required<Omit<CapabilitySearchLaneDeps, 'dataDir'>> & { dataDir?: string };

let depsOverride: CapabilitySearchLaneDeps | null = null;

/** TEST SEAM: replace any dependency for every caller (the route-dispatch lane included). null restores. */
export function __setCapabilitySearchLaneDepsForTest(deps: CapabilitySearchLaneDeps | null): void {
  depsOverride = deps;
}

export function resolveCapabilitySearchDeps(deps: CapabilitySearchLaneDeps = {}): ResolvedCapabilitySearchDeps {
  const d = { ...(depsOverride ?? {}), ...deps };
  return {
    listGaps: d.listGaps ?? ((input) => listCapabilityGaps({ tenantId: input.tenantId })),
    matchGap: d.matchGap ?? ((text) => matchGapSpec(text)),
    gapForKey: d.gapForKey ?? ((key) => gapSpecForKey(key)),
    standingPermission: d.standingPermission ?? ((tenantId) => getStandingCapabilitySearchPermission(tenantId)),
    channelApproved: d.channelApproved ?? (() => outboundChannelApproved(SEARCH_CHANNEL)),
    githubConfigured: d.githubConfigured ?? ((tenantId) => { try { return isGithubConfigured(tenantId); } catch { return false; } }),
    auditRows: d.auditRows ?? ((tenantId) => readCapabilitySearchAudit(tenantId)),
    dataDir: d.dataDir,
    startSearch: d.startSearch ?? ((gap, ctx) => runGithubCapabilitySearch(gap, { tenantId: ctx.tenantId, actorId: 'capability-search-lane' })),
    publish: d.publish ?? ((conversationId, phase, detail, options) => publishTurnEvent(conversationId, phase, detail, options)),
  };
}

// ── The lane ────────────────────────────────────────────────────────────────────────────────────────

export interface CapabilitySearchSource {
  title: string;
  url: string;
  domain: string;
  relevantPassage: string;
  proofId: string;
  /** Saved, sha-verified snapshots on this machine: proven by origin, not a fresh fetch. */
  origin: 'local';
}

export interface CapabilitySearchAnswer {
  kind: 'gaps' | 'shortlist' | 'no-saved-search' | 'needs-owner-test' | 'unavailable';
  spoken: string;
  gapKey: string | null;
  runId: string | null;
  evidence: { label: string; value: string; detail?: string } | null;
  sources: CapabilitySearchSource[];
  /** True only when THIS call started a background search (it is never awaited). */
  searchStarted: boolean;
  /** Set when the lane could not read its own records; the spoken line says so. */
  failed?: string;
}

const inFlight = new Set<string>();
const flightKey = (tenantId: string, gapKey: string) => `${tenantId}␟${gapKey}`;

function shortError(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ').slice(0, 200);
}

/** Lowercased word tokens (3+ letters) — the deterministic overlap used to name a needs-test gap. */
function tokens(text: string): Set<string> {
  return new Set(String(text ?? '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3));
}

function knownNeedsTest(subject: string, list: readonly GapNeedingOwnerTest[]): GapNeedingOwnerTest | null {
  const asked = tokens(subject);
  if (asked.size === 0) return null;
  for (const gap of list) {
    const label = tokens(`${gap.capability} ${gap.key}`);
    if (label.size > 0 && [...label].every((w) => asked.has(w))) return gap;
  }
  return null;
}

function shortlistSources(gap: GapSpec, shortlist: GapShortlist): CapabilitySearchSource[] {
  return shortlist.ranked.slice(0, SPOKEN_SHORTLIST_SIZE).map((c) => ({
    title: `${c.rank}. ${c.fullName} · ${LICENCE_WORDS[c.licenceClass]} · ${Math.round(c.score)}/100`,
    url: c.url,
    domain: 'github.com',
    relevantPassage: `${gap.capability || gap.key}: ${c.scoreReasons.map((r) => `${r.term} ${r.points}`).join(', ')}; saved snapshot sha256 ${c.snapshotSha256.slice(0, 12)}.`,
    proofId: `capability-search:${gap.key}:${c.snapshotSha256.slice(0, 16)}:${c.fullName}`,
    origin: 'local' as const,
  }));
}

/**
 * The gap listing's own source: Solomon's curated gap registry, read on this machine. Without it the evidence
 * box labels a deterministic registry read as "model reasoning".
 */
function gapRegistrySources(gaps: { searchable: GapSpec[]; needsOwnerTest: Array<{ key: string }> }): CapabilitySearchSource[] {
  const keys = [...gaps.searchable.map((g) => g.key), ...gaps.needsOwnerTest.map((g) => `${g.key}?`)];
  const digest = createHash('sha256').update(keys.join('\n')).digest('hex').slice(0, 16);
  return [{
    title: 'Capability gap registry (curated gap specs with acceptance tests)',
    url: 'solomon://capability-search/gaps',
    domain: 'solomon (local)',
    relevantPassage: `Searchable: ${gaps.searchable.map((g) => g.key).join(', ') || 'none'}. Waiting for an owner acceptance test: ${gaps.needsOwnerTest.map((g) => g.key).join(', ') || 'none'}.`,
    proofId: `capability-gaps:${digest}`,
    origin: 'local' as const,
  }];
}

/**
 * Answer a capability-search ask. Synchronous and read-only for the turn: the only thing that can outlive it
 * is a background search started under the owner's standing permission. Publishes one turn-feed line
 * (engine 'capability-search') so the board takeover opens on this turn.
 */
export function answerCapabilitySearch(
  input: { tenantId: string; conversationId?: string | null; transcript: string },
  deps: CapabilitySearchLaneDeps = {},
): CapabilitySearchAnswer {
  const d = resolveCapabilitySearchDeps(deps);
  const tenantId = String(input.tenantId ?? '').trim();
  const conversationId = String(input.conversationId ?? '').trim();
  const emit = (phase: TurnFeedPhase, detail: string, meta: Record<string, unknown>, turnId?: string | null) => {
    if (!conversationId) return;
    try { d.publish(conversationId, phase, detail, { engine: CAPABILITY_SEARCH_ENGINE, tenantId, meta: { capabilitySearch: meta }, ...(turnId ? { turnId } : {}) }); } catch { /* observation never breaks the answer */ }
  };
  const done = (answer: CapabilitySearchAnswer): CapabilitySearchAnswer => {
    emit(answer.kind === 'unavailable' ? 'failed' : 'executed', answer.gapKey ? `${CAPABILITY_SEARCH_GAP_LINE}${answer.gapKey}` : CAPABILITY_SEARCH_OVERVIEW_LINE, { kind: answer.kind, gapKey: answer.gapKey, runId: answer.runId, searchStarted: answer.searchStarted });
    return answer;
  };
  const base: Pick<CapabilitySearchAnswer, 'gapKey' | 'runId' | 'evidence' | 'sources' | 'searchStarted'> = { gapKey: null, runId: null, evidence: null, sources: [], searchStarted: false };

  try {
    if (!tenantId) throw new Error('FAIL_CLOSED: tenantId is required for a capability-search answer.');
    const ask = parseCapabilitySearchAsk(input.transcript) ?? { kind: 'missing' as const, subject: '' };
    const standing = Boolean(d.standingPermission(tenantId));
    const gaps = d.listGaps({ tenantId });

    if (ask.kind === 'missing' || !ask.subject) {
      const spoken = narrateCapabilityGaps({ searchable: gaps.searchable, needsOwnerTest: gaps.needsOwnerTest, standingPermission: standing });
      return done({
        ...base,
        kind: 'gaps',
        spoken: ask.kind === 'find' ? `Which capability? ${spoken}` : spoken,
        evidence: { label: 'capability gaps', value: `${gaps.searchable.length} searchable · ${gaps.needsOwnerTest.length} need an acceptance test` },
        sources: gapRegistrySources(gaps),
      });
    }

    const gap = d.matchGap(ask.subject);
    if (!gap) {
      const known = knownNeedsTest(ask.subject, gaps.needsOwnerTest);
      return done({
        ...base,
        kind: 'needs-owner-test',
        gapKey: known?.key ?? null,
        spoken: narrateNeedsOwnerTest({ subject: ask.subject, known }),
        evidence: { label: 'capability gaps', value: known ? `${known.key} · NEEDS_OWNER_TEST` : 'no curated gap matched' },
      });
    }

    const rows = d.auditRows(tenantId);
    const shortlist = loadGapShortlist(gap, { auditRows: rows, dataDir: d.dataDir });
    if (shortlist) {
      return done({
        ...base,
        kind: 'shortlist',
        gapKey: gap.key,
        runId: shortlist.runId,
        spoken: narrateCapabilityShortlist({ gap, shortlist, trials: latestTrialOutcomes(rows, gap.key) }),
        evidence: {
          label: 'capability search',
          value: `${gap.key} · ${shortlist.ranked.length} ranked`,
          detail: `saved run ${shortlist.runId}; ${shortlist.snapshots.length} snapshot${shortlist.snapshots.length === 1 ? '' : 's'}, sha256-verified`,
        },
        sources: shortlistSources(gap, shortlist),
      });
    }

    // No saved run. Start one only under the standing permission with the channel approved — never awaited.
    const channel = d.channelApproved();
    const key = flightKey(tenantId, gap.key);
    let search: 'started' | 'running' | 'not-started' = 'not-started';
    if (standing && channel) {
      if (inFlight.has(key)) {
        search = 'running';
      } else {
        inFlight.add(key);
        search = 'started';
        const turnId = currentTurnId();
        void Promise.resolve()
          .then(() => d.startSearch(gap, { tenantId }))
          .then(
            () => emit('executed', `${CAPABILITY_SEARCH_GAP_LINE}${gap.key}`, { kind: 'search-landed', gapKey: gap.key }, turnId),
            (error: unknown) => {
              logger.warn('capability-search-lane', 'Background capability search did not complete', { gapKey: gap.key, error: shortError(error) });
              emit('failed', `Capability search for ${gap.key} did not complete: ${shortError(error)}`, { kind: 'search-failed', gapKey: gap.key }, turnId);
            },
          )
          .finally(() => { inFlight.delete(key); });
      }
    }
    return done({
      ...base,
      kind: 'no-saved-search',
      gapKey: gap.key,
      searchStarted: search === 'started',
      spoken: narrateNoSavedSearch({ gap, channelApproved: channel, githubConfigured: d.githubConfigured(tenantId), standingPermission: standing, search }),
      evidence: { label: 'capability search', value: `${gap.key} · no saved run`, detail: search === 'not-started' ? 'nothing was searched' : 'background search under standing permission' },
    });
  } catch (error) {
    const reason = shortError(error);
    return done({
      ...base,
      kind: 'unavailable',
      spoken: `I could not read my capability-search records: ${reason}`,
      failed: reason,
    });
  }
}

/** For proofs only: forget in-flight background searches. */
export function __resetCapabilitySearchLaneForTest(): void {
  inFlight.clear();
  depsOverride = null;
}
