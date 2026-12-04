// CAPABILITY ADVISORIES — the security-advisory gate for a GitHub capability-search candidate.
//
//   GitHub repository security advisories   (binding; channel github-capability-search, maintenance egress)
//   + OSV commit query                      (optional; ONLY when channel osv-advisories is approved)
//   + OpenSSF Scorecard                     (optional; ONLY when channel openssf-scorecard is approved)
//     → every raw response saved with its sha256 BEFORE it is interpreted
//     → a conservative open / not-open decision per advisory → the audit chain
//
// Doctrine:
//   • An OPEN advisory disqualifies the candidate until the owner taps (capability-build-proposal reads
//     `open` as DiscoveredResource.advisories). Advisory text (summary, description) is DATA shown to the
//     owner; it never reaches a classifier, a score or a decision.
//   • "Open" is decided conservatively:
//       – withdrawn (state "withdrawn" or a withdrawn_at stamp) → NOT open;
//       – a draft closed without publication (state "closed")  → NOT open;
//       – no affected package / no patched version listed     → OPEN;
//       – a patched version exists but the candidate cannot be PROVEN to be past it (no candidate version,
//         or a range this module cannot parse)                → OPEN, the owner decides;
//       – proven: the candidate's version is outside EVERY vulnerable range → NOT open;
//       – OSV: a vulnerability OSV reports against the pinned commit is OPEN unless withdrawn.
//   • A binding feed that could not be read is never assumed clean: `open` then carries an UNCHECKED marker,
//     so the candidate stays disqualified until the owner taps or a later check succeeds.
//   • An unapproved optional feed is reported explicitly ("OSV not approved"), never skipped silently.
//   • The GitHub token is read from Solomon's credential vault exactly as capability-scout does (vault →
//     legacy scope → GITHUB_TOKEN → anonymous). It only ever goes into an Authorization header to
//     api.github.com — never to OSV or Scorecard, never logged, never persisted.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendAuditEvent } from '../storage/db.js';
import { logger } from '../utils/logging.js';
import { getDataRoot } from '../utils/runtime-paths.js';
import { resolveReadOnlyGithubToken, type GithubTokenReader } from './github-read-token.js';
import { withOpenSourceMaintenanceEgress } from './internet-governance.js';
import { assertOutboundChannelAllowed, outboundChannelApproved } from './network-policy.js';
import { LOCAL_PRIMARY_TENANT } from './tenant-constants.js';
import {
  CAPABILITY_SEARCH_AUDIT,
  CAPABILITY_SEARCH_ENTITY,
  type AdvisorySeverity,
  type CandidateAdvisory,
  type CandidateScorecard,
} from './github-capability-contracts.js';

const ADVISORY_TOKEN_READER: GithubTokenReader = { actorId: 'capability-advisories', purpose: 'github-capability-search' };

const GITHUB_API = 'https://api.github.com';
const OSV_QUERY_URL = 'https://api.osv.dev/v1/query';
const SCORECARD_API = 'https://api.securityscorecards.dev/projects/github.com';
const GITHUB_PAGE_SIZE = 100;
const MAX_GITHUB_PAGES = 5;
const MAX_OSV_PAGES = 5;
const SUMMARY_MAX = 300;
const FETCH_TIMEOUT_MS = 12_000;
const REPO_FULL_NAME = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/;
const COMMIT_SHA = /^[0-9a-f]{7,64}$/i;

export const UNCHECKED_GITHUB_ADVISORIES = 'UNCHECKED-GITHUB-ADVISORIES';
export const UNCHECKED_OSV_ADVISORIES = 'UNCHECKED-OSV-ADVISORIES';

export interface AdvisoryCheckOptions {
  fetch?: typeof fetch;
  /** A token string, or null for anonymous. Omitted → the vault-sealed GitHub token (then GITHUB_TOKEN). */
  token?: string | null;
  now?: () => Date;
  /** Data root; raw responses land under <dataDir>/capability-search/advisories/<gapKey or repo>/. */
  dataDir?: string;
  env?: NodeJS.ProcessEnv;
  tenantId?: string;
  actorId?: string;
  /** Names the snapshot directory when the check is for a known gap. */
  gapKey?: string;
  /** Commit the candidate is pinned to; required for the OSV commit query. */
  pinnedSha?: string;
  /**
   * The repository's version at the pinned commit (e.g. its release tag). Only used to PROVE an advisory is
   * patched; without it every published, non-withdrawn advisory is open.
   */
  candidateVersion?: string;
}

export type AdvisoryFeedStatus = 'checked' | 'not-approved' | 'skipped' | 'failed';

export interface AdvisorySnapshotRef {
  path: string;
  sha256: string;
}

export interface AdvisoryFeedReport {
  source: 'github' | 'osv';
  status: AdvisoryFeedStatus;
  note: string;
  snapshots: AdvisorySnapshotRef[];
  advisoriesRead: number;
}

export interface AdvisoryDecision {
  id: string;
  source: 'github' | 'osv';
  open: boolean;
  /** Solomon's own reason (never advisory text). */
  why: string;
}

export interface AdvisoryCheckResult {
  fullName: string;
  checkedAt: string;
  pinnedSha: string | null;
  /** Open advisories, plus an UNCHECKED marker for any binding feed that could not be read. */
  open: CandidateAdvisory[];
  decisions: AdvisoryDecision[];
  feeds: AdvisoryFeedReport[];
  /** True only when every attempted feed was read in full. */
  complete: boolean;
  auditEventId: string;
}

// ── Pure interpretation ─────────────────────────────────────────────────────────────────────────────

/** Advisory-feed text is data: one line, bounded, control characters removed. */
function dataText(value: unknown, max = SUMMARY_MAX): string {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function severityOf(value: unknown): AdvisorySeverity {
  const s = String(value ?? '').trim().toLowerCase();
  if (s === 'critical' || s === 'high' || s === 'low') return s;
  if (s === 'medium' || s === 'moderate') return 'moderate';
  return 'unknown';
}

type Version = [number, number, number];

/** A plain numeric version ("v1.2", "1.2.3"). Anything else (pre-release, build metadata) is unprovable → null. */
export function parsePlainVersion(raw: unknown): Version | null {
  const m = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(String(raw ?? '').trim());
  return m ? [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)] : null;
}

function compareVersions(a: Version, b: Version): number {
  for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return 0;
}

/**
 * Whether `version` falls inside a GitHub vulnerable_version_range (comma = AND, e.g. ">= 2.0.0, < 2.3.1").
 * null when the range cannot be parsed — which is never read as "outside".
 */
export function versionInVulnerableRange(version: string, range: unknown): boolean | null {
  const v = parsePlainVersion(version);
  const text = String(range ?? '').trim();
  if (!v || !text || text.includes('||')) return null;
  let inside = true;
  for (const part of text.split(',')) {
    const m = /^(<=|>=|<|>|=)?\s*(v?\d+(?:\.\d+){0,2})$/.exec(part.trim());
    if (!m) return null;
    const bound = parsePlainVersion(m[2]);
    if (!bound) return null;
    const c = compareVersions(v, bound);
    const op = m[1] ?? '=';
    const ok = op === '<' ? c < 0 : op === '<=' ? c <= 0 : op === '>' ? c > 0 : op === '>=' ? c >= 0 : c === 0;
    if (!ok) inside = false;
  }
  return inside;
}

interface Interpreted {
  decision: AdvisoryDecision;
  advisory: CandidateAdvisory;
  aliases: string[];
}

/** One GitHub repository security advisory → a conservative open / not-open decision. */
export function interpretGithubAdvisory(raw: unknown, fullName: string, candidateVersion?: string | null): Interpreted {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const ghsa = dataText(r.ghsa_id, 64);
  const cve = dataText(r.cve_id, 64);
  const id = ghsa || cve || `GHSA-UNIDENTIFIED-${createHash('sha256').update(JSON.stringify(r)).digest('hex').slice(0, 12)}`;
  const advisory: CandidateAdvisory = {
    id,
    severity: severityOf(r.severity),
    summary: dataText(r.summary),
    url: dataText(r.html_url, 500) || dataText(r.url, 500) || `https://github.com/${fullName}/security/advisories`,
    source: 'github',
    ...(typeof r.published_at === 'string' && r.published_at ? { publishedAt: r.published_at } : {}),
  };
  const aliases = [ghsa, cve].filter(Boolean);
  const decide = (open: boolean, why: string): Interpreted => ({ decision: { id, source: 'github', open, why }, advisory, aliases });

  const state = String(r.state ?? '').toLowerCase();
  if (state === 'withdrawn' || (typeof r.withdrawn_at === 'string' && r.withdrawn_at)) return decide(false, 'withdrawn by the publisher');
  if (state === 'closed') return decide(false, 'closed without publication');

  const vulns = Array.isArray(r.vulnerabilities) ? r.vulnerabilities as Array<Record<string, unknown>> : [];
  if (vulns.length === 0) return decide(true, 'no affected package or patched version is listed');
  if (vulns.some((v) => !dataText(v?.patched_versions, 200))) return decide(true, 'no patched version is listed for at least one affected package');
  if (!candidateVersion) return decide(true, 'a patched version exists, but the candidate is not proven to be at it (no candidate version); the owner decides');
  const placements = vulns.map((v) => versionInVulnerableRange(candidateVersion, v?.vulnerable_version_range));
  if (placements.some((p) => p === null)) return decide(true, `a patched version exists, but candidate version ${dataText(candidateVersion, 40)} cannot be placed against a vulnerable range; the owner decides`);
  if (placements.some((p) => p === true)) return decide(true, `candidate version ${dataText(candidateVersion, 40)} is inside a vulnerable range`);
  return decide(false, `candidate version ${dataText(candidateVersion, 40)} is outside every vulnerable range`);
}

/** One OSV vulnerability returned for the pinned commit → open unless withdrawn. */
export function interpretOsvVulnerability(raw: unknown): Interpreted {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const id = dataText(r.id, 64) || `OSV-UNIDENTIFIED-${createHash('sha256').update(JSON.stringify(r)).digest('hex').slice(0, 12)}`;
  const dbSpecific = (r.database_specific && typeof r.database_specific === 'object' ? r.database_specific : {}) as Record<string, unknown>;
  const advisory: CandidateAdvisory = {
    id,
    severity: severityOf(dbSpecific.severity),
    summary: dataText(r.summary) || dataText(r.details),
    url: `https://osv.dev/vulnerability/${encodeURIComponent(id)}`,
    source: 'osv',
    ...(typeof r.published === 'string' && r.published ? { publishedAt: r.published } : {}),
  };
  const aliases = [id, ...(Array.isArray(r.aliases) ? r.aliases.map((a) => dataText(a, 64)).filter(Boolean) : [])];
  if (typeof r.withdrawn === 'string' && r.withdrawn) return { decision: { id, source: 'osv', open: false, why: 'withdrawn by the feed' }, advisory, aliases };
  return { decision: { id, source: 'osv', open: true, why: 'OSV reports it against the pinned commit' }, advisory, aliases };
}

// ── IO helpers ──────────────────────────────────────────────────────────────────────────────────────

function fileStamp(at: Date): string {
  return at.toISOString().replace(/[:.]/g, '-');
}

function snapshotDir(dataDir: string, fullName: string, gapKey?: string): string {
  const fromGap = String(gapKey ?? '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 80);
  const key = fromGap || fullName.replace('/', '__');
  return join(dataDir, 'capability-search', 'advisories', key);
}

/** Save a raw response (as received) with its sha256 BEFORE anything interprets it. Never overwrites. */
function saveRaw(dir: string, stamp: string, label: string, record: { source: string; url: string; status: number; fetchedAt: string; body: string }): AdvisorySnapshotRef {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const sha256 = createHash('sha256').update(record.body).digest('hex');
  let path = join(dir, `${stamp}-${label}.json`);
  for (let n = 2; existsSync(path); n += 1) path = join(dir, `${stamp}-${label}-${n}.json`);
  writeFileSync(path, `${JSON.stringify({ ...record, sha256 }, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  return { path, sha256 };
}

function githubHeaders(token: string | null): Record<string, string> {
  const result: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'Solomon-OS-capability-search',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token) result.Authorization = `Bearer ${token}`;
  return result;
}

function requireFullName(fullName: string): string {
  const name = String(fullName ?? '').trim();
  if (!REPO_FULL_NAME.test(name)) throw new Error(`FAIL_CLOSED: "${dataText(name, 120)}" is not an owner/repo name.`);
  return name;
}

function failureText(error: unknown): string {
  return dataText(error instanceof Error ? error.message : String(error), 300);
}

// ── Feeds ───────────────────────────────────────────────────────────────────────────────────────────

interface FeedRun {
  report: AdvisoryFeedReport;
  items: unknown[];
}

async function readGithubFeed(fullName: string, ctx: { doFetch: typeof fetch; token: string | null; env: NodeJS.ProcessEnv; dir: string; stamp: string; now: () => Date }): Promise<FeedRun> {
  const report: AdvisoryFeedReport = { source: 'github', status: 'checked', note: '', snapshots: [], advisoriesRead: 0 };
  const items: unknown[] = [];
  try {
    for (let page = 1; page <= MAX_GITHUB_PAGES; page += 1) {
      // Explicit sort: a re-check walks the same order, never GitHub's default.
      const url = `${GITHUB_API}/repos/${fullName}/security-advisories?state=published&sort=published&direction=asc&per_page=${GITHUB_PAGE_SIZE}&page=${page}`;
      assertOutboundChannelAllowed('github-capability-search', url, ctx.env);
      const response = await withOpenSourceMaintenanceEgress(() => ctx.doFetch(url, { headers: githubHeaders(ctx.token), signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) }));
      const body = await response.text();
      report.snapshots.push(saveRaw(ctx.dir, ctx.stamp, `github-p${page}`, { source: 'github', url, status: response.status, fetchedAt: ctx.now().toISOString(), body }));
      if (!response.ok) throw new Error(`GitHub ${response.status} for the advisory feed`);
      const parsed: unknown = JSON.parse(body);
      if (!Array.isArray(parsed)) throw new Error('the advisory feed did not return a list');
      items.push(...parsed);
      if (parsed.length < GITHUB_PAGE_SIZE) {
        report.note = `${items.length} published advisor${items.length === 1 ? 'y' : 'ies'} read.`;
        report.advisoriesRead = items.length;
        return { report, items };
      }
    }
    throw new Error(`more than ${MAX_GITHUB_PAGES * GITHUB_PAGE_SIZE} advisories; the feed was not read in full`);
  } catch (error) {
    report.status = /FAIL_CLOSED/.test(String((error as Error)?.message)) ? 'not-approved' : 'failed';
    report.note = `GitHub advisories not read: ${failureText(error)}`;
    report.advisoriesRead = items.length;
    logger.warn('capability-advisories', 'GitHub advisory feed not read', { fullName, status: report.status });
    return { report, items };
  }
}

async function readOsvFeed(pinnedSha: string | null, ctx: { doFetch: typeof fetch; env: NodeJS.ProcessEnv; dir: string; stamp: string; now: () => Date }): Promise<FeedRun> {
  const report: AdvisoryFeedReport = { source: 'osv', status: 'checked', note: '', snapshots: [], advisoriesRead: 0 };
  if (!outboundChannelApproved('osv-advisories', ctx.env)) {
    return { report: { ...report, status: 'not-approved', note: 'OSV not approved: channel osv-advisories is not approved, so only the GitHub advisory feed was read.' }, items: [] };
  }
  if (!pinnedSha) {
    return { report: { ...report, status: 'skipped', note: 'OSV is approved, but its commit query needs a pinned commit and none was given.' }, items: [] };
  }
  const items: unknown[] = [];
  try {
    let pageToken = '';
    for (let page = 1; page <= MAX_OSV_PAGES; page += 1) {
      assertOutboundChannelAllowed('osv-advisories', OSV_QUERY_URL, ctx.env);
      const request = JSON.stringify(pageToken ? { commit: pinnedSha, page_token: pageToken } : { commit: pinnedSha });
      const response = await ctx.doFetch(OSV_QUERY_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'Solomon-OS-capability-search' },
        body: request,
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      const body = await response.text();
      report.snapshots.push(saveRaw(ctx.dir, ctx.stamp, `osv-p${page}`, { source: 'osv', url: OSV_QUERY_URL, status: response.status, fetchedAt: ctx.now().toISOString(), body }));
      if (!response.ok) throw new Error(`OSV ${response.status} for the commit query`);
      const parsed = JSON.parse(body) as { vulns?: unknown; next_page_token?: unknown };
      if (parsed.vulns !== undefined && !Array.isArray(parsed.vulns)) throw new Error('OSV returned a malformed vulnerability list');
      items.push(...((parsed.vulns as unknown[] | undefined) ?? []));
      pageToken = typeof parsed.next_page_token === 'string' ? parsed.next_page_token : '';
      if (!pageToken) {
        report.note = `${items.length} vulnerabilit${items.length === 1 ? 'y' : 'ies'} reported against the pinned commit.`;
        report.advisoriesRead = items.length;
        return { report, items };
      }
    }
    throw new Error(`more than ${MAX_OSV_PAGES} OSV pages; the feed was not read in full`);
  } catch (error) {
    report.status = /FAIL_CLOSED/.test(String((error as Error)?.message)) ? 'not-approved' : 'failed';
    report.note = `OSV not read: ${failureText(error)}`;
    report.advisoriesRead = items.length;
    logger.warn('capability-advisories', 'OSV advisory feed not read', { status: report.status });
    return { report, items };
  }
}

function uncheckedMarker(source: 'github' | 'osv', fullName: string): CandidateAdvisory {
  return source === 'github'
    ? { id: UNCHECKED_GITHUB_ADVISORIES, severity: 'unknown', summary: 'The GitHub advisory feed could not be read; treated as open until the owner taps or a later check succeeds.', url: `https://github.com/${fullName}/security/advisories`, source: 'github' }
    : { id: UNCHECKED_OSV_ADVISORIES, severity: 'unknown', summary: 'The approved OSV feed could not be read; treated as open until the owner taps or a later check succeeds.', url: 'https://osv.dev', source: 'osv' };
}

/**
 * Check a candidate repository's security advisories. GitHub's published repository advisories are the
 * binding feed; OSV (commit query) runs only when its channel is approved and a pinned commit is given.
 * Every raw response is saved with its sha256 before interpretation, and the outcome is audited.
 */
export async function checkRepositoryAdvisories(fullNameInput: string, opts: AdvisoryCheckOptions = {}): Promise<AdvisoryCheckResult> {
  const fullName = requireFullName(fullNameInput);
  const now = opts.now ?? (() => new Date());
  const env = opts.env ?? process.env;
  const tenantId = String(opts.tenantId ?? '').trim() || LOCAL_PRIMARY_TENANT;
  const doFetch = opts.fetch ?? fetch;
  const startedAt = now();
  const stamp = fileStamp(startedAt);
  const dir = snapshotDir(opts.dataDir ?? getDataRoot(), fullName, opts.gapKey);
  const pinnedSha = COMMIT_SHA.test(String(opts.pinnedSha ?? '')) ? String(opts.pinnedSha).toLowerCase() : null;
  const token = opts.token !== undefined ? opts.token : resolveReadOnlyGithubToken(ADVISORY_TOKEN_READER, tenantId);

  const github = await readGithubFeed(fullName, { doFetch, token, env, dir, stamp, now });
  const osv = await readOsvFeed(pinnedSha, { doFetch, env, dir, stamp, now });

  const decisions: AdvisoryDecision[] = [];
  const open: CandidateAdvisory[] = [];
  const openGithubIds = new Set<string>();
  for (const raw of github.items) {
    const { decision, advisory, aliases } = interpretGithubAdvisory(raw, fullName, opts.candidateVersion ?? null);
    decisions.push(decision);
    if (decision.open) { open.push(advisory); for (const alias of aliases) openGithubIds.add(alias.toUpperCase()); }
  }
  for (const raw of osv.items) {
    const { decision, advisory, aliases } = interpretOsvVulnerability(raw);
    const duplicateOf = decision.open ? aliases.find((alias) => openGithubIds.has(alias.toUpperCase())) : undefined;
    if (duplicateOf) {
      decisions.push({ ...decision, why: `duplicate of ${duplicateOf}, already open from GitHub` });
      continue;
    }
    decisions.push(decision);
    if (decision.open) open.push(advisory);
  }
  if (github.report.status !== 'checked') open.push(uncheckedMarker('github', fullName));
  if (osv.report.status === 'failed') open.push(uncheckedMarker('osv', fullName));

  const order = (a: { source: string; id: string }, b: { source: string; id: string }) => a.source.localeCompare(b.source) || a.id.localeCompare(b.id);
  open.sort(order);
  decisions.sort(order);
  const feeds = [github.report, osv.report];
  const complete = github.report.status === 'checked' && osv.report.status !== 'failed';

  const auditEventId = appendAuditEvent({
    tenantId,
    userId: String(opts.actorId ?? '').trim() || 'capability-advisories',
    mutationType: CAPABILITY_SEARCH_AUDIT.advisoryCheck,
    entityType: CAPABILITY_SEARCH_ENTITY,
    entityId: fullName,
    operation: CAPABILITY_SEARCH_AUDIT.advisoryCheck,
    payload: {
      kind: 'advisories',
      fullName,
      gapKey: opts.gapKey ?? null,
      pinnedSha,
      candidateVersion: opts.candidateVersion ? dataText(opts.candidateVersion, 40) : null,
      complete,
      open: open.map((a) => ({ id: a.id, severity: a.severity, source: a.source })),
      decisions: decisions.map((d) => ({ id: d.id, source: d.source, open: d.open, why: d.why })),
      feeds: feeds.map((f) => ({ source: f.source, status: f.status, note: f.note, advisoriesRead: f.advisoriesRead, snapshots: f.snapshots })),
    },
  }).eventId;

  return { fullName, checkedAt: startedAt.toISOString(), pinnedSha, open, decisions, feeds, complete, auditEventId };
}

// ── OpenSSF Scorecard (optional) ────────────────────────────────────────────────────────────────────

export interface ScorecardOptions {
  fetch?: typeof fetch;
  now?: () => Date;
  dataDir?: string;
  env?: NodeJS.ProcessEnv;
  tenantId?: string;
  actorId?: string;
  gapKey?: string;
}

export interface ScorecardResult {
  scorecard: CandidateScorecard | null;
  status: 'checked' | 'not-approved' | 'not-found' | 'failed';
  note: string;
  snapshot: AdvisorySnapshotRef | null;
  auditEventId: string;
}

/** The OpenSSF Scorecard for a repository — ONLY when channel openssf-scorecard is approved. No token is sent. */
export async function fetchScorecard(fullNameInput: string, opts: ScorecardOptions = {}): Promise<ScorecardResult> {
  const fullName = requireFullName(fullNameInput);
  const now = opts.now ?? (() => new Date());
  const env = opts.env ?? process.env;
  const tenantId = String(opts.tenantId ?? '').trim() || LOCAL_PRIMARY_TENANT;
  const doFetch = opts.fetch ?? fetch;
  const dir = snapshotDir(opts.dataDir ?? getDataRoot(), fullName, opts.gapKey);
  const url = `${SCORECARD_API}/${fullName}`;

  let result: Omit<ScorecardResult, 'auditEventId'>;
  if (!outboundChannelApproved('openssf-scorecard', env)) {
    result = { scorecard: null, status: 'not-approved', note: 'OpenSSF Scorecard not approved: channel openssf-scorecard is not approved, so no scorecard was read.', snapshot: null };
  } else {
    let snapshot: AdvisorySnapshotRef | null = null;
    try {
      assertOutboundChannelAllowed('openssf-scorecard', url, env);
      const response = await doFetch(url, { headers: { Accept: 'application/json', 'User-Agent': 'Solomon-OS-capability-search' }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      const body = await response.text();
      snapshot = saveRaw(dir, fileStamp(now()), 'scorecard', { source: 'openssf-scorecard', url, status: response.status, fetchedAt: now().toISOString(), body });
      if (response.status === 404) {
        result = { scorecard: null, status: 'not-found', note: 'No OpenSSF Scorecard exists for this repository.', snapshot };
      } else {
        if (!response.ok) throw new Error(`Scorecard ${response.status}`);
        const parsed = JSON.parse(body) as { score?: unknown; date?: unknown };
        const score = typeof parsed.score === 'number' ? parsed.score : Number.NaN;
        const date = typeof parsed.date === 'string' ? dataText(parsed.date, 40) : '';
        if (!Number.isFinite(score) || score < 0 || score > 10 || !date) throw new Error('Scorecard response has no valid score and date');
        result = { scorecard: { score, date, source: 'api.securityscorecards.dev' }, status: 'checked', note: `Scorecard ${score} of 10 (${date}).`, snapshot };
      }
    } catch (error) {
      const blocked = /FAIL_CLOSED/.test(String((error as Error)?.message));
      result = { scorecard: null, status: blocked ? 'not-approved' : 'failed', note: `OpenSSF Scorecard not read: ${failureText(error)}`, snapshot };
    }
  }

  const auditEventId = appendAuditEvent({
    tenantId,
    userId: String(opts.actorId ?? '').trim() || 'capability-advisories',
    mutationType: CAPABILITY_SEARCH_AUDIT.advisoryCheck,
    entityType: CAPABILITY_SEARCH_ENTITY,
    entityId: fullName,
    operation: CAPABILITY_SEARCH_AUDIT.advisoryCheck,
    payload: { kind: 'scorecard', fullName, gapKey: opts.gapKey ?? null, status: result.status, note: result.note, scorecard: result.scorecard, snapshot: result.snapshot },
  }).eventId;
  return { ...result, auditEventId };
}
