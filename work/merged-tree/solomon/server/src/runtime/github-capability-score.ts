// GITHUB CAPABILITY SCORE — the fixed, pure ranking formula for saved GitHub search snapshots.
//
//   saved raw search response (bytes + sha256) + the snapshot's own fetchedAt → CandidateRecord[]
//
// PURE by rule: no I/O, no clock, no randomness. The only notion of "now" is ctx.asOf, which callers take
// from the snapshot's fetchedAt — so the same saved snapshot always produces the same ranking, byte for
// byte, today or in a year. Every number is rounded to fixed decimals before it is stored.
//
// Untrusted-content doctrine: a GitHub response is DATA. This module reads a closed whitelist of
// structured fields (full_name, default_branch, license.spdx_id, stargazers_count, forks_count,
// pushed_at, archived, size, language, topics) through one projection, projectRepoItem. It never reads
// `description` (or any README/issue text), so nothing a repository writes about itself can move its score
// or its licence class. Topics are self-applied labels — text the repository writes about itself — so
// they are projected for display only and never reach a score term, the licence class or any owner gate.
//
// THE FORMULA (one ScoreReason per term, in this order; ranked score = sum of points, max 100):
//   licence    permissive 30 · weak-copyleft 10 · unknown 5 · copyleft 0     (candidateLicenceClass)
//   activity   inactive 0 · pushed ≤30d 20 · ≤90d 15 · ≤180d 10 · ≤365d 6 · older (still active) 3
//              inactive = last push before pushCutoffDate(asOf, gap.maxMonthsSincePush); a missing
//              push date is inactive (activity is never assumed)
//   advisories checked & none open +20 · not checked 0 (its own reason, never read as "none") ·
//              any open advisory −40 (an open advisory disqualifies until the owner taps)
//   scorecard  OpenSSF aggregate 0–10 as points (2 decimals) · not available 0 (explicit reason)
//   platform   fits 15 · partial 8 · unknown 3 · no 0   (GitHub's computed primary language; platform
//              support is unverified at search time — research and the trial establish it)
//   size       sizeKb against the gap tier: within the tier's comfortable size 5 · within its ceiling 2 ·
//              over 0
//
// Archived repositories are REJECTED, not ranked: they are kept out of `ranked` and returned in
// `rejected` with score 0 and a single REJECTED reason, so the owner can still see them and tap them
// through (the brief: archived repos need the owner's tap before they even enter the sandbox).
//
// Order is total and explicit: score desc, then fullName ascending by code point (never locale order).

import { createHash } from 'node:crypto';
import {
  candidateLicenceClass,
  type AdvisorySeverity,
  type CandidateAdvisory,
  type CandidateLicenceClass,
  type CandidateRecord,
  type CandidateScorecard,
  type GapSpec,
  type GapTier,
  type OwnerTapReason,
  type PlatformFit,
  type ScoreReason,
} from './github-capability-contracts.js';

// ── Formula constants (documented above; changing one changes every ranking — version it) ──────────

export const SCORE_FORMULA_VERSION = 'github-capability-score/v1';

export const LICENCE_POINTS: Readonly<Record<CandidateLicenceClass, number>> = {
  permissive: 30,
  'weak-copyleft': 10,
  unknown: 5,
  copyleft: 0,
};

/** [maxDaysSincePush, points] in ascending order; anything older but still active earns ACTIVITY_FLOOR. */
export const ACTIVITY_BANDS: ReadonlyArray<readonly [number, number]> = [
  [30, 20],
  [90, 15],
  [180, 10],
  [365, 6],
];
export const ACTIVITY_FLOOR_POINTS = 3;

export const ADVISORY_POINTS = { checkedNoneOpen: 20, notChecked: 0, openAdvisory: -40 } as const;

export const PLATFORM_POINTS: Readonly<Record<PlatformFit, number>> = { fits: 15, partial: 8, unknown: 3, no: 0 };

/** Repository size (GitHub `size`, KB) the tier holds comfortably, and the ceiling past which it scores 0. */
export const SIZE_BANDS_KB: Readonly<Record<GapTier, { comfortable: number; ceiling: number }>> = {
  '8gb-mac': { comfortable: 50_000, ceiling: 200_000 },
  '16gb': { comfortable: 200_000, ceiling: 500_000 },
  server: { comfortable: 1_000_000, ceiling: 5_000_000 },
};
export const SIZE_POINTS = { comfortable: 5, withinCeiling: 2, over: 0 } as const;

/** The fixed platform vocabulary: spellings that name the same platform, used to normalise gap.platforms. */
export const PLATFORM_TOPIC_ALIASES: Readonly<Record<string, string>> = {
  macos: 'macos', mac: 'macos', osx: 'macos', macosx: 'macos', darwin: 'macos', 'apple-silicon': 'macos',
  linux: 'linux',
  windows: 'windows', win32: 'windows',
  ios: 'ios',
  android: 'android',
  web: 'web', browser: 'web', wasm: 'web', webassembly: 'web',
  node: 'node', nodejs: 'node', 'node-js': 'node',
};

/** Language spellings that name the same GitHub language. Both sides of a comparison go through this. */
export const LANGUAGE_ALIASES: Readonly<Record<string, string>> = {
  cpp: 'c++', 'c++': 'c++',
  csharp: 'c#', 'c#': 'c#',
  js: 'javascript', javascript: 'javascript',
  ts: 'typescript', typescript: 'typescript',
  golang: 'go', go: 'go',
  py: 'python', python: 'python',
  objc: 'objective-c', 'objective-c': 'objective-c',
};

const SEVERITY_RANK: Readonly<Record<AdvisorySeverity, number>> = { critical: 4, high: 3, moderate: 2, low: 1, unknown: 0 };
const DAY_MS = 86_400_000;
const GITHUB_PER_PAGE_CEILING = 100;

// ── Shared pure helpers ─────────────────────────────────────────────────────────────────────────────

export function sha256Hex(text: string): string {
  return createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
}

function round2(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function pad(value: number, width: number): string {
  return String(value).padStart(width, '0');
}

function parseInstant(value: string | Date, label: string): Date {
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(String(value ?? ''));
  if (Number.isNaN(date.getTime())) throw new Error(`FAIL_CLOSED: ${label} is not a valid timestamp.`);
  return date;
}

/**
 * The oldest push date (UTC, YYYY-MM-DD) that still counts as active: asOf minus `months` calendar months,
 * the day clamped to the target month's length (31 Mar − 1 month → 28/29 Feb). Shared by the query builder
 * (`pushed:>=`) and the activity term, so the search filter and the score agree on the same day.
 */
export function pushCutoffDate(asOf: string | Date, months: number): string {
  if (!Number.isInteger(months) || months < 0) throw new Error('FAIL_CLOSED: months must be a non-negative integer.');
  const at = parseInstant(asOf, 'asOf');
  const total = at.getUTCFullYear() * 12 + at.getUTCMonth() - months;
  const year = Math.floor(total / 12);
  const month = total - year * 12;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return `${pad(year, 4)}-${pad(month + 1, 2)}-${pad(Math.min(at.getUTCDate(), lastDay), 2)}`;
}

/** Whole calendar months between a push and asOf (never negative); null when the push date is unusable. */
export function monthsSincePush(pushedAt: string, asOf: string | Date): number | null {
  if (!STRICT_ISO.test(String(pushedAt ?? ''))) return null;
  const pushed = new Date(pushedAt);
  const at = parseInstant(asOf, 'asOf');
  let months = (at.getUTCFullYear() - pushed.getUTCFullYear()) * 12 + (at.getUTCMonth() - pushed.getUTCMonth());
  if (at.getUTCDate() < pushed.getUTCDate()) months -= 1;
  return Math.max(0, months);
}

/** Own-property lookup only: a topic or language named "constructor" must never reach Object.prototype. */
function own<T>(table: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined;
}

export function normaliseLanguage(value: string): string {
  const lower = String(value ?? '').trim().toLowerCase();
  return own(LANGUAGE_ALIASES, lower) ?? lower;
}

export function canonicalPlatform(value: string): string {
  const lower = String(value ?? '').trim().toLowerCase();
  return own(PLATFORM_TOPIC_ALIASES, lower) ?? lower;
}

/** Explicit, locale-free total order: score desc, then fullName by code point. */
export function compareCandidates(a: Pick<CandidateRecord, 'score' | 'fullName'>, b: Pick<CandidateRecord, 'score' | 'fullName'>): number {
  if (a.score !== b.score) return b.score - a.score;
  if (a.fullName < b.fullName) return -1;
  if (a.fullName > b.fullName) return 1;
  return 0;
}

/** Why a candidate cannot move without the owner's tap — structured fields only, fixed order. */
export function candidateOwnerTapReasons(candidate: Pick<CandidateRecord, 'licenceClass' | 'openAdvisories' | 'archived' | 'inactive'>): OwnerTapReason[] {
  const reasons: OwnerTapReason[] = [];
  if (candidate.licenceClass === 'copyleft') reasons.push('LICENCE_COPYLEFT');
  if (candidate.licenceClass === 'weak-copyleft') reasons.push('LICENCE_WEAK_COPYLEFT');
  if (candidate.licenceClass === 'unknown') reasons.push('LICENCE_UNKNOWN');
  if (candidate.openAdvisories.length > 0) reasons.push('OPEN_ADVISORY');
  if (candidate.archived) reasons.push('ARCHIVED');
  if (candidate.inactive) reasons.push('INACTIVE');
  return reasons;
}

// ── Projection: the ONLY place a raw search item is read ───────────────────────────────────────────

const STRICT_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
const FULL_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
const BRANCH = /^[A-Za-z0-9._/-]{1,200}$/;
const SPDX_ID = /^[A-Za-z0-9.+-]{1,64}$/;
const LANGUAGE = /^[A-Za-z0-9+#. -]{1,64}$/;
const TOPIC = /^[a-z0-9][a-z0-9-]{0,49}$/;

/** owner/repo as GitHub spells it (owner ≤ 39 chars, no "..") — the only identity a candidate may carry. */
export function isGithubFullName(value: string): boolean {
  return FULL_NAME.test(String(value ?? '')) && !String(value).includes('..');
}

/** A branch name safe to put in a commits/{ref} path: plain characters, no "..". */
export function isSafeBranchName(value: string): boolean {
  return BRANCH.test(String(value ?? '')) && !String(value).includes('..');
}

/** The structured fields scoring is allowed to see. `description` is deliberately absent. */
export interface ProjectedRepo {
  fullName: string;
  defaultBranch: string;
  spdx: string | null;
  stars: number;
  forks: number;
  pushedAt: string;
  archived: boolean;
  sizeKb: number;
  primaryLanguage: string | null;
  topics: string[];
}

function nonNegativeInt(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}

/** Project one raw search item onto the whitelist, or null when its identity is malformed. */
export function projectRepoItem(item: unknown): ProjectedRepo | null {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
  const raw = item as Record<string, unknown>;
  const fullName = typeof raw.full_name === 'string' ? raw.full_name : '';
  if (!isGithubFullName(fullName)) return null;
  const branch = typeof raw.default_branch === 'string' ? raw.default_branch : '';
  const licence = raw.license && typeof raw.license === 'object' ? (raw.license as Record<string, unknown>).spdx_id : null;
  const language = typeof raw.language === 'string' && LANGUAGE.test(raw.language) ? raw.language : null;
  const topics = Array.isArray(raw.topics)
    ? [...new Set(raw.topics.filter((t): t is string => typeof t === 'string' && TOPIC.test(t)))].sort()
    : [];
  return {
    fullName,
    defaultBranch: isSafeBranchName(branch) ? branch : '',
    spdx: typeof licence === 'string' && SPDX_ID.test(licence) ? licence : null,
    stars: nonNegativeInt(raw.stargazers_count),
    forks: nonNegativeInt(raw.forks_count),
    pushedAt: typeof raw.pushed_at === 'string' && STRICT_ISO.test(raw.pushed_at) ? raw.pushed_at : '',
    archived: raw.archived === true,
    sizeKb: nonNegativeInt(raw.size),
    primaryLanguage: language,
    topics,
  };
}

// ── Snapshot envelope ───────────────────────────────────────────────────────────────────────────────

export interface SearchEnvelope {
  totalCount: number;
  incompleteResults: boolean;
  items: unknown[];
}

/** Parse a raw search response body. Anything that is not a search envelope fails closed. */
export function parseSearchEnvelope(snapshotText: string): SearchEnvelope {
  let parsed: unknown;
  try {
    parsed = JSON.parse(snapshotText);
  } catch {
    throw new Error('FAIL_CLOSED: the search snapshot is not valid JSON.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('FAIL_CLOSED: the search snapshot is not a search response object.');
  const body = parsed as Record<string, unknown>;
  if (!Array.isArray(body.items)) throw new Error('FAIL_CLOSED: the search snapshot has no items array.');
  if (body.items.length > GITHUB_PER_PAGE_CEILING) throw new Error('FAIL_CLOSED: the search snapshot holds more items than one GitHub page can.');
  return { totalCount: nonNegativeInt(body.total_count), incompleteResults: body.incomplete_results === true, items: body.items };
}

// ── Context lookups ─────────────────────────────────────────────────────────────────────────────────

/** Keyed by fullName. A Map or a plain record; exact key first, then case-insensitive. */
export type FullNameLookup<T> = ReadonlyMap<string, T> | Readonly<Record<string, T>>;

function lookup<T>(source: FullNameLookup<T> | undefined, fullName: string): { found: boolean; value?: T } {
  if (!source) return { found: false };
  const entries: Array<[string, T]> = source instanceof Map ? [...source.entries()] : Object.entries(source as Record<string, T>);
  const exact = entries.find(([key]) => key === fullName);
  if (exact) return { found: true, value: exact[1] };
  const lower = fullName.toLowerCase();
  const loose = entries.filter(([key]) => key.toLowerCase() === lower).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))[0];
  return loose ? { found: true, value: loose[1] } : { found: false };
}

export interface ScoreLookups {
  /** OPEN advisories per repo. Present (even []) = checked; absent = not checked. */
  advisories?: FullNameLookup<CandidateAdvisory[]>;
  /** Scorecard per repo; null or absent = not available. */
  scorecards?: FullNameLookup<CandidateScorecard | null>;
  /** Already-resolved pinned commits to carry onto rebuilt records (40-hex only; anything else is dropped). */
  pins?: FullNameLookup<string>;
}

export interface ScoreContext extends ScoreLookups {
  /** The snapshot's fetchedAt — never the wall clock. */
  asOf: string;
}

const SEVERITIES = new Set<AdvisorySeverity>(['low', 'moderate', 'high', 'critical', 'unknown']);

function cleanAdvisories(list: unknown): CandidateAdvisory[] {
  if (!Array.isArray(list)) return [];
  return list
    .filter((a): a is CandidateAdvisory => Boolean(a) && typeof a === 'object' && typeof (a as CandidateAdvisory).id === 'string' && (a as CandidateAdvisory).id.length > 0)
    .map((a) => {
      const advisory: CandidateAdvisory = {
        id: a.id,
        severity: SEVERITIES.has(a.severity) ? a.severity : 'unknown',
        summary: typeof a.summary === 'string' ? a.summary : '',
        url: typeof a.url === 'string' ? a.url : '',
        source: a.source === 'osv' ? 'osv' : 'github',
      };
      if (typeof a.publishedAt === 'string') advisory.publishedAt = a.publishedAt;
      return advisory;
    })
    .sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : x.source < y.source ? -1 : x.source > y.source ? 1 : 0));
}

function cleanScorecard(value: unknown): CandidateScorecard | null {
  if (!value || typeof value !== 'object') return null;
  const card = value as CandidateScorecard;
  if (typeof card.score !== 'number' || !Number.isFinite(card.score) || card.score < 0 || card.score > 10) return null;
  return { score: round2(card.score), date: typeof card.date === 'string' ? card.date : '', source: 'api.securityscorecards.dev' };
}

// ── Terms ───────────────────────────────────────────────────────────────────────────────────────────

function licenceReason(spdx: string | null, cls: CandidateLicenceClass): ScoreReason {
  const label = spdx ?? 'no licence detected';
  const why: Record<CandidateLicenceClass, string> = {
    permissive: `${label} is permissive; it may proceed.`,
    'weak-copyleft': `${label} is weak copyleft; never into the core without the owner's review.`,
    copyleft: `${label} is copyleft; never into the core without the owner's review.`,
    unknown: `${label} is not a licence that has been read; ask the owner before importing.`,
  };
  return { term: 'licence', points: LICENCE_POINTS[cls], why: why[cls] };
}

function activityReason(pushedAt: string, asOf: Date, maxMonths: number): { inactive: boolean; reason: ScoreReason } {
  const cutoff = pushCutoffDate(asOf, maxMonths);
  if (!pushedAt) {
    return { inactive: true, reason: { term: 'activity', points: 0, why: 'Push date missing; activity is not assumed, so the repository counts as inactive.' } };
  }
  const pushedDay = pushedAt.slice(0, 10);
  if (pushedDay < cutoff) {
    return { inactive: true, reason: { term: 'activity', points: 0, why: `Last push ${pushedDay} is before the ${maxMonths}-month cutoff ${cutoff}; inactive.` } };
  }
  const days = Math.max(0, Math.floor((asOf.getTime() - new Date(pushedAt).getTime()) / DAY_MS));
  const band = ACTIVITY_BANDS.find(([maxDays]) => days <= maxDays);
  const points = band ? band[1] : ACTIVITY_FLOOR_POINTS;
  return { inactive: false, reason: { term: 'activity', points, why: `Last push ${pushedDay}, ${days} day(s) before the snapshot.` } };
}

function advisoryReason(checked: boolean, open: CandidateAdvisory[]): ScoreReason {
  if (!checked) return { term: 'advisories', points: ADVISORY_POINTS.notChecked, why: 'Advisories not checked yet; this is not the same as none.' };
  if (open.length === 0) return { term: 'advisories', points: ADVISORY_POINTS.checkedNoneOpen, why: 'Advisories checked; none open.' };
  const worst = open.reduce<AdvisorySeverity>((acc, a) => (SEVERITY_RANK[a.severity] > SEVERITY_RANK[acc] ? a.severity : acc), 'unknown');
  return {
    term: 'advisories',
    points: ADVISORY_POINTS.openAdvisory,
    why: `${open.length} open advisor${open.length === 1 ? 'y' : 'ies'} (worst: ${worst}); disqualified until the owner taps.`,
  };
}

function scorecardReason(card: CandidateScorecard | null): ScoreReason {
  if (!card) return { term: 'scorecard', points: 0, why: 'OpenSSF Scorecard not available.' };
  return { term: 'scorecard', points: round2(card.score), why: `OpenSSF Scorecard ${card.score}/10${card.date ? ` (${card.date})` : ''}.` };
}

/**
 * Platform fit from structured fields only.
 *   language: the repo's primary language against gap.languages → match | mismatch | unknown | n/a
 *   platform: unknown whenever the gap names platforms, n/a otherwise. A repository's topics are its own
 *             claims about itself, so they never count as platform evidence; research facts and the
 *             sandbox trial are where platform support gets established.
 *   no      = the language mismatches
 *   fits    = the language matches and the gap names no platforms
 *   partial = the language matches, platform support still to be established
 *   unknown = everything else (no language constraint, or no language to compare)
 */
export function platformFitFor(gap: Pick<GapSpec, 'languages' | 'platforms'>, repo: Pick<ProjectedRepo, 'primaryLanguage'>): { fit: PlatformFit; why: string } {
  const wantLanguages = [...new Set((gap.languages ?? []).map(normaliseLanguage).filter(Boolean))];
  const wantPlatforms = [...new Set((gap.platforms ?? []).map(canonicalPlatform).filter(Boolean))];
  let language: 'match' | 'mismatch' | 'unknown' | 'n/a' = 'n/a';
  if (wantLanguages.length > 0) {
    if (!repo.primaryLanguage) language = 'unknown';
    else language = wantLanguages.includes(normaliseLanguage(repo.primaryLanguage)) ? 'match' : 'mismatch';
  }
  const platform: 'unknown' | 'n/a' = wantPlatforms.length > 0 ? 'unknown' : 'n/a';
  let fit: PlatformFit;
  if (language === 'mismatch') fit = 'no';
  else if (language === 'match') fit = platform === 'n/a' ? 'fits' : 'partial';
  else fit = 'unknown';
  return { fit, why: `Platform fit ${fit}: language ${language}, platform ${platform}.` };
}

function sizeReason(sizeKb: number, tier: GapTier): ScoreReason {
  const band = own(SIZE_BANDS_KB, tier) ?? SIZE_BANDS_KB['8gb-mac'];
  if (sizeKb <= band.comfortable) return { term: 'size', points: SIZE_POINTS.comfortable, why: `${sizeKb} KB fits the ${tier} tier comfortably (≤ ${band.comfortable} KB).` };
  if (sizeKb <= band.ceiling) return { term: 'size', points: SIZE_POINTS.withinCeiling, why: `${sizeKb} KB is within the ${tier} ceiling (≤ ${band.ceiling} KB).` };
  return { term: 'size', points: SIZE_POINTS.over, why: `${sizeKb} KB is over the ${tier} ceiling (${band.ceiling} KB).` };
}

// ── Scoring ─────────────────────────────────────────────────────────────────────────────────────────

export interface SnapshotRanking {
  /** Non-archived candidates in the explicit total order. */
  ranked: CandidateRecord[];
  /** Archived candidates: score 0, one REJECTED reason, owner tap only. Ordered by fullName. */
  rejected: CandidateRecord[];
  /** Items whose identity (full_name) was malformed and could not become a candidate. */
  malformed: number;
  /** Raw items read across the snapshot(s), duplicates included. */
  itemCount: number;
  incompleteResults: boolean;
}

export interface SnapshotInput {
  text: string;
  sha256: string;
  /** The snapshot's fetchedAt. */
  asOf: string;
}

function verifySnapshot(text: string, sha: string): void {
  if (!/^[0-9a-f]{64}$/.test(String(sha ?? ''))) throw new Error('FAIL_CLOSED: snapshot sha256 must be 64 lowercase hex characters.');
  if (sha256Hex(String(text ?? '')) !== sha) throw new Error('FAIL_CLOSED: snapshot text does not match its sha256; it will not be scored.');
}

function buildRecord(gap: GapSpec, repo: ProjectedRepo, snapshotSha256: string, asOf: Date, lookups: ScoreLookups): CandidateRecord {
  const licenceClass = candidateLicenceClass(repo.spdx);
  const activity = activityReason(repo.pushedAt, asOf, gap.maxMonthsSincePush);
  const advisoryHit = lookup(lookups.advisories, repo.fullName);
  const openAdvisories = advisoryHit.found ? cleanAdvisories(advisoryHit.value) : [];
  const scorecard = cleanScorecard(lookup(lookups.scorecards, repo.fullName).value);
  const platform = platformFitFor(gap, repo);
  const pin = lookup(lookups.pins, repo.fullName).value;
  const reasons: ScoreReason[] = [
    licenceReason(repo.spdx, licenceClass),
    activity.reason,
    advisoryReason(advisoryHit.found, openAdvisories),
    scorecardReason(scorecard),
    { term: 'platform', points: PLATFORM_POINTS[platform.fit], why: platform.why },
    sizeReason(repo.sizeKb, gap.tier),
  ];
  const archivedReasons: ScoreReason[] = [{ term: 'archived', points: 0, why: 'REJECTED: the repository is archived; it needs the owner\'s tap before it can go further.' }];
  return {
    gapKey: gap.key,
    fullName: repo.fullName,
    url: `https://github.com/${repo.fullName}`,
    defaultBranch: repo.defaultBranch,
    pinnedSha: typeof pin === 'string' && /^[0-9a-f]{40}$/.test(pin) ? pin : '',
    spdx: repo.spdx,
    licenceClass,
    stars: repo.stars,
    forks: repo.forks,
    pushedAt: repo.pushedAt,
    archived: repo.archived,
    inactive: activity.inactive,
    sizeKb: repo.sizeKb,
    primaryLanguage: repo.primaryLanguage,
    openAdvisories,
    scorecard,
    platformFit: platform.fit,
    score: repo.archived ? 0 : round2(reasons.reduce((sum, r) => sum + r.points, 0)),
    scoreReasons: repo.archived ? archivedReasons : reasons,
    snapshotSha256,
  };
}

function assertGapScorable(gap: GapSpec): void {
  if (!gap || typeof gap.key !== 'string' || !gap.key.trim()) throw new Error('FAIL_CLOSED: the gap has no key.');
  if (!Number.isInteger(gap.maxMonthsSincePush) || gap.maxMonthsSincePush < 1) throw new Error('FAIL_CLOSED: gap.maxMonthsSincePush must be a positive integer.');
}

/**
 * Score several snapshots of one run together. Snapshots are read in the order given (plan order); a repo
 * seen in more than one keeps the record from the FIRST snapshot it appears in. Each snapshot is scored
 * against its own fetchedAt.
 */
export function rankSearchSnapshots(gap: GapSpec, snapshots: ReadonlyArray<SnapshotInput>, lookups: ScoreLookups = {}): SnapshotRanking {
  assertGapScorable(gap);
  const seen = new Set<string>();
  const ranked: CandidateRecord[] = [];
  const rejected: CandidateRecord[] = [];
  let malformed = 0;
  let itemCount = 0;
  let incompleteResults = false;
  for (const snapshot of snapshots) {
    verifySnapshot(snapshot.text, snapshot.sha256);
    const asOf = parseInstant(snapshot.asOf, 'snapshot fetchedAt');
    const envelope = parseSearchEnvelope(snapshot.text);
    incompleteResults = incompleteResults || envelope.incompleteResults;
    for (const item of envelope.items) {
      itemCount += 1;
      const repo = projectRepoItem(item);
      if (!repo) {
        malformed += 1;
        continue;
      }
      const identity = repo.fullName.toLowerCase();
      if (seen.has(identity)) continue;
      seen.add(identity);
      const record = buildRecord(gap, repo, snapshot.sha256, asOf, lookups);
      (record.archived ? rejected : ranked).push(record);
    }
  }
  ranked.sort(compareCandidates);
  rejected.sort(compareCandidates);
  return { ranked, rejected, malformed, itemCount, incompleteResults };
}

/** Rank one saved snapshot (ranked + rejected + counts). */
export function rankSearchSnapshot(gap: GapSpec, snapshotText: string, snapshotSha256: string, ctx: ScoreContext): SnapshotRanking {
  const { asOf, ...lookups } = ctx;
  return rankSearchSnapshots(gap, [{ text: snapshotText, sha256: snapshotSha256, asOf }], lookups);
}

/** The ranked candidates of one saved snapshot (archived repos excluded — see rankSearchSnapshot). */
export function scoreSearchSnapshot(gap: GapSpec, snapshotText: string, snapshotSha256: string, ctx: ScoreContext): CandidateRecord[] {
  return rankSearchSnapshot(gap, snapshotText, snapshotSha256, ctx).ranked;
}
