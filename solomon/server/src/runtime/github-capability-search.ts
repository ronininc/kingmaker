// GITHUB CAPABILITY SEARCH — the deterministic, read-only, audited search step of capability acquisition.
//
//   GapSpec → a fixed, ordered plan of GitHub repository searches (built by code, never by a model)
//     → every raw response saved with its sha256 BEFORE anything reads it
//     → github-capability-score ranks the saved bytes (pure; asOf = the snapshot's fetchedAt)
//     → the top N candidates pinned to a commit sha
//     → one hash-chained audit row per run (capabilitySearch.run)
//
// Doctrine:
//   • Determinism. Queries come from the gap's fields only. Every search names its order explicitly
//     (sort=stars&order=desc) — GitHub's "best match" is never used. Ranking reads only saved snapshots,
//     so the same snapshot always ranks the same.
//   • One value per field per query. GitHub's handling of a REPEATED qualifier (two `language:` or two
//     `license:`) is not something this runtime has verified, so no query ever carries two values of the
//     same field. A gap with several topics, languages or permissive licences expands into an ordered
//     plan — topic × language × licence, in the gap's own order and the fixed licence order below — and a
//     run executes the whole plan. Free-text words are joined with spaces (GitHub's implicit AND).
//   • Egress. Every request — retries included — passes assertOutboundChannelAllowed
//     ('github-capability-search', url) (OFF until the owner names the channel) and runs inside
//     withOpenSourceMaintenanceEgress. The channel is checked before the token is even read.
//   • The token is the operator's sealed GitHub credential, resolved exactly like the capability scout
//     (credentials vault → legacy secrets scope → GITHUB_TOKEN → anonymous). It only ever goes into an
//     Authorization header: never logged, never in an error, never in an audit row or a snapshot.
//   • Rate limits. 403/429 with retry-after, or x-ratelimit-remaining:0 + x-ratelimit-reset, is waited out
//     (injectable sleep); otherwise a secondary limit backs off 60 s × 2^attempt. Retries are bounded and
//     any single wait longer than MAX_SINGLE_WAIT_MS fails closed rather than parking the runtime. A plain
//     403 is a permission answer and fails closed at once.
//   • Everything GitHub returns is DATA. This module never parses a repository's own text; the scorer
//     reads a closed whitelist of structured fields.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { appendAuditEvent, type GovernedMutationProof } from '../storage/db.js';
import { logger } from '../utils/logging.js';
import { resolveReadOnlyGithubToken, type GithubTokenReader } from './github-read-token.js';
import { withOpenSourceMaintenanceEgress } from './internet-governance.js';
import { assertOutboundChannelAllowed } from './network-policy.js';
import { LOCAL_PRIMARY_TENANT } from './tenant-constants.js';
import {
  CAPABILITY_SEARCH_AUDIT,
  CAPABILITY_SEARCH_ENTITY,
  type CandidateRecord,
  type GapSpec,
  type GapTier,
  type SearchSnapshotRef,
} from './github-capability-contracts.js';
import {
  isGithubFullName,
  isSafeBranchName,
  parseSearchEnvelope,
  pushCutoffDate,
  rankSearchSnapshots,
  type ScoreLookups,
  type SearchEnvelope,
  type SnapshotRanking,
} from './github-capability-score.js';

const SEARCH_TOKEN_READER: GithubTokenReader = { actorId: 'github-capability-search', purpose: 'github-capability-search' };

// ── Fixed parameters ────────────────────────────────────────────────────────────────────────────────

export const SEARCH_CHANNEL = 'github-capability-search' as const;
export const GITHUB_API_ORIGIN = 'https://api.github.com';
export const SEARCH_SORT = 'stars' as const;
export const SEARCH_ORDER = 'desc' as const;
export const SEARCH_PER_PAGE = 100;
export const DEFAULT_MAX_PAGES = 1;
/** 10 × 100 = GitHub's 1,000-result search ceiling. */
export const MAX_PAGES = 10;
export const DEFAULT_TOP_N = 5;
export const MAX_TOP_N = 20;
/** A plan larger than this fails closed: narrow the gap's topics or languages instead. */
export const MAX_PLAN_QUERIES = 48;
/** plan × pages may not exceed this (≈ 4 minutes of authenticated search budget). */
export const MAX_REQUESTS_PER_RUN = 120;
export const DEFAULT_MAX_RETRIES = 3;
export const MAX_RETRIES_CAP = 5;
/** GitHub's guidance for a secondary limit without headers: wait at least a minute, then back off. */
export const SECONDARY_LIMIT_BASE_WAIT_MS = 60_000;
export const RESET_SLACK_MS = 1_000;
export const MAX_SINGLE_WAIT_MS = 300_000;
/** Free text after sanitising. GitHub caps the non-qualifier part of a query at 256 characters. */
export const MAX_SEARCH_TEXT_CHARS = 128;
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 20_000;
const API_VERSION = '2022-11-28';
const USER_AGENT = 'Solomon-OS-github-capability-search';
const SNAPSHOT_DIR = ['capability-search', 'snapshots'] as const;
const GAP_TIERS = new Set<GapTier>(['8gb-mac', '16gb', 'server']);

/**
 * The permissive set as GitHub licence keywords (the `license:` qualifier), in the fixed plan order, with
 * the SPDX id GitHub reports back. Every SPDX id here classifies as permissive through
 * candidateLicenceClass — the search filter and the licence truth never disagree.
 */
export const PERMISSIVE_LICENCE_SEARCH_KEYS: ReadonlyArray<{ readonly key: string; readonly spdx: string }> = [
  { key: 'mit', spdx: 'MIT' },
  { key: 'apache-2.0', spdx: 'Apache-2.0' },
  { key: 'bsd-2-clause', spdx: 'BSD-2-Clause' },
  { key: 'bsd-3-clause', spdx: 'BSD-3-Clause' },
  { key: 'isc', spdx: 'ISC' },
  { key: 'zlib', spdx: 'Zlib' },
  { key: 'unlicense', spdx: 'Unlicense' },
  { key: 'cc0-1.0', spdx: 'CC0-1.0' },
];

// ── Errors ──────────────────────────────────────────────────────────────────────────────────────────

export type GithubCapabilitySearchErrorCode =
  | 'INVALID_GAP'
  | 'INVALID_OPTION'
  | 'CHANNEL_BLOCKED'
  | 'RATE_LIMITED'
  | 'HTTP_ERROR'
  | 'BAD_RESPONSE'
  | 'SNAPSHOT_INVALID';

export class GithubCapabilitySearchError extends Error {
  readonly code: GithubCapabilitySearchErrorCode;

  constructor(code: GithubCapabilitySearchErrorCode, message: string) {
    super(message.startsWith('FAIL_CLOSED:') ? message : `FAIL_CLOSED: ${message}`);
    this.name = 'GithubCapabilitySearchError';
    this.code = code;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ── Query building (pure) ───────────────────────────────────────────────────────────────────────────

const QUOTE_CHARS = /["'`\u00AB\u00BB\u2018-\u201F\u2032-\u2037\u275B-\u275E\uFF02\uFF07]/g;
const INVISIBLE_CHARS = /[\u0000-\u001F\u007F-\u009F\u00AD\u200B-\u200F\u2028-\u202E\u2060-\u206F\uFEFF]/g;
const BOOLEAN_OPERATORS = /^(?:and|or|not)$/i;
const TOPIC_PATTERN = /^[a-z0-9][a-z0-9-]{0,49}$/;
const LANGUAGE_PATTERN = /^[a-z0-9][a-z0-9+#.-]{0,39}$/;
const GAP_KEY_PATTERN = /^[a-z0-9](?:[a-z0-9._-]{0,98}[a-z0-9])?$/;

/**
 * Neutralise one search term so it can only ever be free text:
 *   NFKC first (a full-width colon becomes ":" and is then caught) → invisible/control characters and every
 *   kind of quote become spaces → any token containing ":" is dropped WHOLE (user:x, repo:x, in:readme,
 *   stars:>0 … can never become a qualifier) → characters outside letters/digits/._+#- become spaces →
 *   leading "-"/"+" (negation) stripped → AND/OR/NOT dropped → lowercased. No ":" survives, ever.
 */
export function sanitizeSearchTerm(raw: string): string {
  const text = String(raw ?? '').normalize('NFKC').replace(INVISIBLE_CHARS, ' ').replace(QUOTE_CHARS, ' ');
  const words = text
    .split(/\s+/)
    .filter((token) => token.length > 0 && !token.includes(':'))
    .flatMap((token) => token.replace(/[^\p{L}\p{N}._+#-]/gu, ' ').split(/\s+/))
    .map((word) => word.replace(/^[-+]+/, '').toLowerCase())
    .filter((word) => word.length > 0 && !BOOLEAN_OPERATORS.test(word));
  return words.join(' ');
}

function assertGapKey(value: unknown): string {
  const key = typeof value === 'string' ? value : '';
  if (!GAP_KEY_PATTERN.test(key) || key.includes('..')) {
    throw new GithubCapabilitySearchError('INVALID_GAP', 'the gap key must be lowercase letters, digits, ".", "_" or "-" (it names a directory).');
  }
  return key;
}

function stringList(value: unknown, field: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
    throw new GithubCapabilitySearchError('INVALID_GAP', `gap.${field} must be a list of strings.`);
  }
  return value as string[];
}

function dedupe(values: string[]): string[] {
  const out: string[] = [];
  for (const value of values) if (value && !out.includes(value)) out.push(value);
  return out;
}

interface NormalisedGapQuery {
  key: string;
  text: string;
  topics: string[];
  languages: string[];
  minStars: number;
  maxMonthsSincePush: number;
}

function normaliseGapForQuery(gap: GapSpec): NormalisedGapQuery {
  if (!gap || typeof gap !== 'object') throw new GithubCapabilitySearchError('INVALID_GAP', 'no gap was given.');
  const key = assertGapKey(gap.key);
  const words = dedupe(stringList(gap.searchTerms, 'searchTerms').flatMap((term) => sanitizeSearchTerm(term).split(' ')));
  const text = words.join(' ');
  if (text.length > MAX_SEARCH_TEXT_CHARS) {
    throw new GithubCapabilitySearchError('INVALID_GAP', `the gap's search terms come to ${text.length} characters; the limit is ${MAX_SEARCH_TEXT_CHARS}.`);
  }
  const topics = dedupe(stringList(gap.topics, 'topics').map((topic) => topic.trim().toLowerCase()));
  const badTopic = topics.find((topic) => !TOPIC_PATTERN.test(topic));
  if (badTopic !== undefined) throw new GithubCapabilitySearchError('INVALID_GAP', 'a gap topic is not a GitHub topic (lowercase letters, digits and "-", at most 50).');
  const languages = dedupe(stringList(gap.languages, 'languages').map((language) => language.trim().toLowerCase()));
  const badLanguage = languages.find((language) => !LANGUAGE_PATTERN.test(language));
  if (badLanguage !== undefined) throw new GithubCapabilitySearchError('INVALID_GAP', 'a gap language must be one plain GitHub language keyword (letters, digits, "+", "#", ".", "-").');
  if (!text && topics.length === 0) {
    throw new GithubCapabilitySearchError('INVALID_GAP', 'the gap has no usable search terms or topics; a qualifier-only search would rank all of GitHub.');
  }
  if (!Number.isInteger(gap.minStars) || gap.minStars < 0 || gap.minStars > 10_000_000) {
    throw new GithubCapabilitySearchError('INVALID_GAP', 'gap.minStars must be a whole number from 0.');
  }
  if (!Number.isInteger(gap.maxMonthsSincePush) || gap.maxMonthsSincePush < 1 || gap.maxMonthsSincePush > 240) {
    throw new GithubCapabilitySearchError('INVALID_GAP', 'gap.maxMonthsSincePush must be a whole number of months from 1 to 240.');
  }
  return { key, text, topics, languages, minStars: gap.minStars, maxMonthsSincePush: gap.maxMonthsSincePush };
}

export interface GapQueryOptions {
  /** Drop the licence qualifier. Results are still classified by candidateLicenceClass — never accepted silently. */
  includeNonPermissive?: boolean;
}

/** One entry of a gap's search plan: at most one value of each multi-valued field. */
export interface GapSearchQuery {
  slot: number;
  query: string;
  topic: string | null;
  language: string | null;
  /** GitHub licence keyword, or null when includeNonPermissive dropped the qualifier. */
  licence: string | null;
}

/**
 * Qualifier order is fixed: free text, topic:, language:, license:, archived:false, pushed:>=, stars:>=.
 * `pushed:>=` is the cutoff day from pushCutoffDate (the same day the activity term uses); `stars:>=` is
 * minStars (inclusive — it is a minimum), omitted when minStars is 0.
 */
function composeQuery(gap: NormalisedGapQuery, cutoff: string, topic: string | null, language: string | null, licence: string | null): string {
  const parts: string[] = [];
  if (gap.text) parts.push(gap.text);
  if (topic) parts.push(`topic:${topic}`);
  if (language) parts.push(`language:${language}`);
  if (licence) parts.push(`license:${licence}`);
  parts.push('archived:false');
  parts.push(`pushed:>=${cutoff}`);
  if (gap.minStars > 0) parts.push(`stars:>=${gap.minStars}`);
  return parts.join(' ');
}

/** The ordered search plan for a gap: topic (gap order) × language (gap order) × licence (fixed order). */
export function planGapSearchQueries(gap: GapSpec, now: Date, options: GapQueryOptions = {}): GapSearchQuery[] {
  const normalised = normaliseGapForQuery(gap);
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw new GithubCapabilitySearchError('INVALID_OPTION', 'now must be a valid Date.');
  const cutoff = pushCutoffDate(now, normalised.maxMonthsSincePush);
  const topics: Array<string | null> = normalised.topics.length > 0 ? normalised.topics : [null];
  const languages: Array<string | null> = normalised.languages.length > 0 ? normalised.languages : [null];
  const licences: Array<string | null> = options.includeNonPermissive === true ? [null] : PERMISSIVE_LICENCE_SEARCH_KEYS.map((entry) => entry.key);
  const total = topics.length * languages.length * licences.length;
  if (total > MAX_PLAN_QUERIES) {
    throw new GithubCapabilitySearchError('INVALID_GAP', `the gap expands to ${total} searches (topics × languages × licences); the cap is ${MAX_PLAN_QUERIES}. Narrow its topics or languages.`);
  }
  const plan: GapSearchQuery[] = [];
  for (const topic of topics) {
    for (const language of languages) {
      for (const licence of licences) {
        plan.push({ slot: plan.length, query: composeQuery(normalised, cutoff, topic, language, licence), topic, language, licence });
      }
    }
  }
  return plan;
}

/**
 * One search query for a gap — slot `options.slot` (default 0) of planGapSearchQueries. A gap with more than
 * one topic, language or permissive licence has more than one slot; runGithubCapabilitySearch always runs
 * every slot.
 */
export function buildGapSearchQuery(gap: GapSpec, now: Date, options: GapQueryOptions & { slot?: number } = {}): string {
  const plan = planGapSearchQueries(gap, now, options);
  const slot = options.slot ?? 0;
  if (!Number.isInteger(slot) || slot < 0 || slot >= plan.length) {
    throw new GithubCapabilitySearchError('INVALID_OPTION', `slot must be a whole number from 0 to ${plan.length - 1}.`);
  }
  return plan[slot]!.query;
}

/** The exact search URL for a query and page. Parameter order is fixed; sort and order are always explicit. */
export function githubSearchUrl(query: string, page: number): string {
  const params = new URLSearchParams();
  params.set('q', query);
  params.set('sort', SEARCH_SORT);
  params.set('order', SEARCH_ORDER);
  params.set('per_page', String(SEARCH_PER_PAGE));
  params.set('page', String(page));
  return `${GITHUB_API_ORIGIN}/search/repositories?${params.toString()}`;
}

// ── GitHub client: channel + egress + bounded rate-limit handling ──────────────────────────────────

export interface GithubRequestDeps {
  fetch?: typeof fetch;
  /** undefined → resolve from the credentials vault; null → anonymous. */
  token?: string | null;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  env?: NodeJS.ProcessEnv;
  tenantId?: string;
  maxRetries?: number;
}

interface GithubClient {
  fetchImpl: typeof fetch;
  token: string | null;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
  env: NodeJS.ProcessEnv;
  maxRetries: number;
  pauseUntilMs: number;
}

const defaultSleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

function boundedInt(value: number | undefined, fallback: number, min: number, max: number, label: string): number {
  const resolved = value ?? fallback;
  if (!Number.isInteger(resolved) || resolved < min || resolved > max) {
    throw new GithubCapabilitySearchError('INVALID_OPTION', `${label} must be a whole number from ${min} to ${max}.`);
  }
  return resolved;
}

function assertChannel(url: string, env: NodeJS.ProcessEnv): void {
  try {
    assertOutboundChannelAllowed(SEARCH_CHANNEL, url, env);
  } catch (error) {
    throw new GithubCapabilitySearchError('CHANNEL_BLOCKED', errorMessage(error));
  }
}

/** Channel first, token second: a run the owner has not approved never even reads the vault. */
function openClient(firstUrl: string, deps: GithubRequestDeps): GithubClient {
  const env = deps.env ?? process.env;
  assertChannel(firstUrl, env);
  const maxRetries = boundedInt(deps.maxRetries, DEFAULT_MAX_RETRIES, 0, MAX_RETRIES_CAP, 'maxRetries');
  return {
    fetchImpl: deps.fetch ?? globalThis.fetch,
    token: deps.token !== undefined ? (deps.token?.trim() || null) : resolveReadOnlyGithubToken(SEARCH_TOKEN_READER, deps.tenantId ?? LOCAL_PRIMARY_TENANT),
    now: deps.now ?? (() => new Date()),
    sleep: deps.sleep ?? defaultSleep,
    env,
    maxRetries,
    pauseUntilMs: 0,
  };
}

function requestHeaders(token: string | null, accept: string): Record<string, string> {
  const headers: Record<string, string> = { Accept: accept, 'User-Agent': USER_AGENT, 'X-GitHub-Api-Version': API_VERSION };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

function headerInt(headers: Headers, name: string): number | null {
  const raw = headers.get(name);
  return raw !== null && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : null;
}

/** How long a rate-limited answer asks us to wait, or null when the answer is not a rate limit. */
export function rateLimitWaitMs(status: number, headers: Headers, attempt: number, nowMs: number): number | null {
  if (status !== 403 && status !== 429) return null;
  const retryAfter = headerInt(headers, 'retry-after');
  if (retryAfter !== null) return retryAfter * 1000;
  const remaining = headerInt(headers, 'x-ratelimit-remaining');
  const reset = headerInt(headers, 'x-ratelimit-reset');
  if (remaining === 0 && reset !== null) return Math.max(0, reset * 1000 - nowMs) + RESET_SLACK_MS;
  if (status === 429 || remaining === 0) return SECONDARY_LIMIT_BASE_WAIT_MS * 2 ** attempt;
  return null;
}

async function waitOut(client: GithubClient, ms: number, why: string): Promise<void> {
  if (ms > MAX_SINGLE_WAIT_MS) {
    throw new GithubCapabilitySearchError('RATE_LIMITED', `GitHub ${why} asks for a ${Math.ceil(ms / 1000)} s wait, longer than the ${MAX_SINGLE_WAIT_MS / 1000} s a run will hold; try again later.`);
  }
  if (ms > 0) await client.sleep(ms);
}

async function readBounded(response: Response): Promise<Buffer> {
  const declared = Number(response.headers.get('content-length') ?? 0);
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
    throw new GithubCapabilitySearchError('BAD_RESPONSE', 'GitHub response is larger than the search budget allows.');
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > MAX_RESPONSE_BYTES) throw new GithubCapabilitySearchError('BAD_RESPONSE', 'GitHub response is larger than the search budget allows.');
  return bytes;
}

/** One governed GET. Returns the exact response bytes of a 2xx answer. */
async function githubGet(client: GithubClient, url: string, accept: string): Promise<Buffer> {
  for (let attempt = 0; ; attempt += 1) {
    if (client.pauseUntilMs > 0) {
      const pause = client.pauseUntilMs - client.now().getTime();
      client.pauseUntilMs = 0;
      await waitOut(client, pause, 'rate-limit reset');
    }
    assertChannel(url, client.env);
    let outcome: { status: number; headers: Headers; bytes: Buffer };
    try {
      outcome = await withOpenSourceMaintenanceEgress(async () => {
        const response = await client.fetchImpl(url, {
          method: 'GET',
          headers: requestHeaders(client.token, accept),
          redirect: 'error',
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined);
          return { status: response.status, headers: response.headers, bytes: Buffer.alloc(0) };
        }
        return { status: response.status, headers: response.headers, bytes: await readBounded(response) };
      });
    } catch (error) {
      if (error instanceof GithubCapabilitySearchError) throw error;
      throw new GithubCapabilitySearchError('HTTP_ERROR', `GitHub request failed in transport (${error instanceof Error ? error.name : 'error'}).`);
    }
    const nowMs = client.now().getTime();
    if (outcome.status >= 200 && outcome.status < 300) {
      // Spent the window on a success: hold the NEXT request until the reset instead of tripping a 403.
      const reset = headerInt(outcome.headers, 'x-ratelimit-reset');
      if (headerInt(outcome.headers, 'x-ratelimit-remaining') === 0 && reset !== null) client.pauseUntilMs = reset * 1000 + RESET_SLACK_MS;
      return outcome.bytes;
    }
    const wait = rateLimitWaitMs(outcome.status, outcome.headers, attempt, nowMs);
    if (wait === null) throw new GithubCapabilitySearchError('HTTP_ERROR', `GitHub answered ${outcome.status} for ${url}.`);
    if (attempt >= client.maxRetries) {
      throw new GithubCapabilitySearchError('RATE_LIMITED', `GitHub is still rate limiting after ${attempt} ${attempt === 1 ? 'retry' : 'retries'}; giving up on ${url}.`);
    }
    await waitOut(client, wait, `rate limit (${outcome.status})`);
  }
}

// ── Snapshot store ──────────────────────────────────────────────────────────────────────────────────

/** A saved snapshot's metadata sidecar (<name>.meta.json). Assignable to SearchSnapshotRef. */
export interface StoredSnapshotMeta extends SearchSnapshotRef {
  schemaVersion: 1;
  /** fetchedAt stamp of the run's start; every snapshot of one run shares it. */
  runId: string;
  /** Request order within the run (plan order, then page). */
  seq: number;
  bytes: number;
}

export interface SnapshotStoreDeps {
  /** Default SOLOMON_DATA_DIR, else ./data. */
  dataDir?: string;
}

let tmpCounter = 0;

function resolveDataDir(dataDir?: string): string {
  return resolve(dataDir ?? process.env.SOLOMON_DATA_DIR ?? join(process.cwd(), 'data'));
}

function snapshotRoot(dataDir: string): string {
  return join(dataDir, ...SNAPSHOT_DIR);
}

function stampOf(iso: string): string {
  return iso.replace(/:/g, '-');
}

function metaPathFor(snapshotPath: string): string {
  return snapshotPath.replace(/\.json$/, '.meta.json');
}

function sha256Bytes(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function writeAtomic(path: string, data: Buffer | string): void {
  tmpCounter += 1;
  const tmp = `${path}.tmp-${process.pid}-${tmpCounter}`;
  writeFileSync(tmp, data, { mode: 0o600, flag: 'wx' });
  try {
    renameSync(tmp, path);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

function saveSnapshot(dataDir: string, input: { gapKey: string; query: string; page: number; fetchedAt: string; runId: string; seq: number; bytes: Buffer }): StoredSnapshotMeta {
  const dir = join(snapshotRoot(dataDir), input.gapKey);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stamp = stampOf(input.fetchedAt);
  let name = `${stamp}.json`;
  for (let n = 1; existsSync(join(dir, name)) || existsSync(metaPathFor(join(dir, name))); n += 1) name = `${stamp}-${n}.json`;
  const absolute = join(dir, name);
  const meta: StoredSnapshotMeta = {
    gapKey: input.gapKey,
    query: input.query,
    sort: SEARCH_SORT,
    order: SEARCH_ORDER,
    page: input.page,
    fetchedAt: input.fetchedAt,
    sha256: sha256Bytes(input.bytes),
    path: [...SNAPSHOT_DIR, input.gapKey, name].join('/'),
    schemaVersion: 1,
    runId: input.runId,
    seq: input.seq,
    bytes: input.bytes.length,
  };
  // The raw bytes exactly as received, then the sidecar that vouches for them.
  writeAtomic(absolute, input.bytes);
  writeAtomic(metaPathFor(absolute), `${JSON.stringify(meta, null, 2)}\n`);
  return meta;
}

function envelopeOf(bytes: Buffer, savedAt: string): SearchEnvelope {
  try {
    return parseSearchEnvelope(bytes.toString('utf8'));
  } catch (error) {
    throw new GithubCapabilitySearchError('BAD_RESPONSE', `${errorMessage(error)} (saved at ${savedAt})`);
  }
}

function parseMeta(text: string, where: string): StoredSnapshotMeta {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new GithubCapabilitySearchError('SNAPSHOT_INVALID', `snapshot metadata at ${where} is not valid JSON.`);
  }
  const meta = parsed as StoredSnapshotMeta;
  const ok = Boolean(meta) && typeof meta === 'object'
    && meta.schemaVersion === 1
    && typeof meta.gapKey === 'string'
    && typeof meta.query === 'string'
    && meta.sort === SEARCH_SORT && meta.order === SEARCH_ORDER
    && Number.isInteger(meta.page) && meta.page >= 1
    && typeof meta.fetchedAt === 'string' && !Number.isNaN(new Date(meta.fetchedAt).getTime())
    && typeof meta.sha256 === 'string' && /^[0-9a-f]{64}$/.test(meta.sha256)
    && typeof meta.path === 'string'
    && typeof meta.runId === 'string'
    && Number.isInteger(meta.seq) && meta.seq >= 0
    && Number.isInteger(meta.bytes) && meta.bytes >= 0;
  if (!ok) throw new GithubCapabilitySearchError('SNAPSHOT_INVALID', `snapshot metadata at ${where} is not a stored snapshot record.`);
  return meta;
}

export interface LoadedSearchSnapshot {
  /** The snapshot bytes decoded as UTF-8. */
  text: string;
  /** Recomputed from the bytes on disk (and equal to the stored sha256, or this would have failed). */
  sha256: string;
  ref: StoredSnapshotMeta;
  absolutePath: string;
}

/**
 * Load a saved snapshot by its path (relative to the data dir, as SearchSnapshotRef.path, or absolute inside
 * the snapshot store). The sha256 is recomputed from the bytes and must equal the stored one; a changed,
 * orphaned or out-of-store snapshot fails closed and is never scored.
 */
export function loadSearchSnapshot(path: string, deps: SnapshotStoreDeps = {}): LoadedSearchSnapshot {
  const dataDir = resolveDataDir(deps.dataDir);
  const root = snapshotRoot(dataDir);
  const absolute = isAbsolute(path) ? resolve(path) : resolve(dataDir, path);
  const inside = relative(root, absolute);
  const segments = inside.split(sep);
  if (!inside || isAbsolute(inside) || segments[0] === '..' || segments.length !== 2) {
    throw new GithubCapabilitySearchError('SNAPSHOT_INVALID', 'that path is not a snapshot inside the capability-search snapshot store.');
  }
  if (!absolute.endsWith('.json') || absolute.endsWith('.meta.json')) {
    throw new GithubCapabilitySearchError('SNAPSHOT_INVALID', 'that path is not a snapshot file.');
  }
  if (!existsSync(absolute)) throw new GithubCapabilitySearchError('SNAPSHOT_INVALID', `no snapshot at ${inside}.`);
  const metaPath = metaPathFor(absolute);
  if (!existsSync(metaPath)) throw new GithubCapabilitySearchError('SNAPSHOT_INVALID', `snapshot ${inside} has no stored metadata; it cannot be verified.`);
  const bytes = readFileSync(absolute);
  const sha256 = sha256Bytes(bytes);
  const ref = parseMeta(readFileSync(metaPath, 'utf8'), inside);
  if (ref.gapKey !== segments[0]) throw new GithubCapabilitySearchError('SNAPSHOT_INVALID', `snapshot ${inside} is filed under the wrong gap.`);
  if (ref.sha256 !== sha256 || ref.bytes !== bytes.length) {
    throw new GithubCapabilitySearchError('SNAPSHOT_INVALID', `snapshot ${inside} no longer matches its stored sha256; it will not be scored.`);
  }
  return { text: bytes.toString('utf8'), sha256, ref, absolutePath: absolute };
}

function compareMeta(a: StoredSnapshotMeta, b: StoredSnapshotMeta): number {
  const keys: Array<[string | number, string | number]> = [[a.runId, b.runId], [a.seq, b.seq], [a.fetchedAt, b.fetchedAt], [a.path, b.path]];
  for (const [x, y] of keys) {
    if (x < y) return -1;
    if (x > y) return 1;
  }
  return 0;
}

/** Every stored snapshot of a gap, oldest run first, then request order. */
export function listSearchSnapshots(gapKey: string, deps: SnapshotStoreDeps = {}): StoredSnapshotMeta[] {
  const key = assertGapKey(gapKey);
  const dir = join(snapshotRoot(resolveDataDir(deps.dataDir)), key);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith('.meta.json') && !name.includes('.tmp-'))
    .map((name) => parseMeta(readFileSync(join(dir, name), 'utf8'), `${key}/${name}`))
    .filter((meta) => meta.gapKey === key)
    .sort(compareMeta);
}

/** The most recent stored snapshot of a gap (last request of the latest run), or null. */
export function latestSearchSnapshot(gapKey: string, deps: SnapshotStoreDeps = {}): StoredSnapshotMeta | null {
  const all = listSearchSnapshots(gapKey, deps);
  return all.length > 0 ? all[all.length - 1]! : null;
}

/** Every snapshot of the gap's latest run, in request order — what a re-rank needs. */
export function latestSearchRun(gapKey: string, deps: SnapshotStoreDeps = {}): StoredSnapshotMeta[] {
  const latest = latestSearchSnapshot(gapKey, deps);
  if (!latest) return [];
  return listSearchSnapshots(gapKey, deps).filter((meta) => meta.runId === latest.runId);
}

/** Re-rank stored snapshots from disk (each verified against its sha256) — e.g. once advisories are in. */
export function rankStoredSnapshots(gap: GapSpec, refs: ReadonlyArray<Pick<SearchSnapshotRef, 'path'>>, lookups: ScoreLookups = {}, deps: SnapshotStoreDeps = {}): SnapshotRanking {
  const loaded = refs.map((ref) => loadSearchSnapshot(ref.path, deps));
  return rankSearchSnapshots(gap, loaded.map((snapshot) => ({ text: snapshot.text, sha256: snapshot.sha256, asOf: snapshot.ref.fetchedAt })), lookups);
}

// ── Pinning ─────────────────────────────────────────────────────────────────────────────────────────

const COMMIT_SHA = /^[0-9a-f]{40}$/;

function commitUrl(candidate: Pick<CandidateRecord, 'fullName' | 'defaultBranch'>): string {
  if (!isGithubFullName(candidate.fullName)) throw new GithubCapabilitySearchError('BAD_RESPONSE', 'the candidate has no valid owner/repo name.');
  if (!isSafeBranchName(candidate.defaultBranch)) throw new GithubCapabilitySearchError('BAD_RESPONSE', `${candidate.fullName} has no usable default branch to pin.`);
  const [owner, repo] = candidate.fullName.split('/') as [string, string];
  return `${GITHUB_API_ORIGIN}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${encodeURIComponent(candidate.defaultBranch)}`;
}

async function resolvePinnedSha(client: GithubClient, candidate: CandidateRecord): Promise<string> {
  const bytes = await githubGet(client, commitUrl(candidate), 'application/vnd.github.sha');
  const sha = bytes.toString('utf8').trim();
  if (!COMMIT_SHA.test(sha)) throw new GithubCapabilitySearchError('BAD_RESPONSE', `GitHub did not answer with a 40-hex commit sha for ${candidate.fullName}.`);
  return sha;
}

/** Resolve the candidate's default-branch head to a commit sha; returns a new record with pinnedSha set. */
export async function pinCandidateSha(candidate: CandidateRecord, deps: GithubRequestDeps = {}): Promise<CandidateRecord> {
  const client = openClient(commitUrl(candidate), deps);
  const pinnedSha = await resolvePinnedSha(client, candidate);
  return { ...candidate, pinnedSha };
}

// ── The run ─────────────────────────────────────────────────────────────────────────────────────────

export interface GithubCapabilitySearchDeps extends GithubRequestDeps, SnapshotStoreDeps {
  /** Pages per query: default 1, at most 10 (GitHub's 1,000-result ceiling). */
  maxPages?: number;
  /** How many of the ranked candidates to pin: default 5, at most 20. */
  topN?: number;
  includeNonPermissive?: boolean;
  /** Audit actor; default "github-capability-search". */
  actorId?: string;
  advisories?: ScoreLookups['advisories'];
  scorecards?: ScoreLookups['scorecards'];
}

export interface GithubCapabilitySearchResult {
  gapKey: string;
  plan: GapSearchQuery[];
  sort: typeof SEARCH_SORT;
  order: typeof SEARCH_ORDER;
  snapshots: StoredSnapshotMeta[];
  /** Ranked, non-archived candidates; the first topN carry a pinnedSha unless listed in pinFailures. */
  candidates: CandidateRecord[];
  /** Archived candidates — owner tap only. */
  rejected: CandidateRecord[];
  pinFailures: Array<{ fullName: string; reason: string }>;
  itemCount: number;
  malformed: number;
  incompleteResults: boolean;
  authenticated: boolean;
  auditEventId: string;
}

function assertGapRunnable(gap: GapSpec): void {
  if (!GAP_TIERS.has(gap.tier)) throw new GithubCapabilitySearchError('INVALID_GAP', 'gap.tier must be 8gb-mac, 16gb or server.');
  stringList(gap.platforms, 'platforms');
}

/**
 * Run the gap's whole search plan, save every raw response, rank the saved bytes, pin the top N and audit
 * the run. Fails closed (and audits the failure) on a blocked channel, an exhausted rate limit, a non-2xx
 * answer or a response that is not a search envelope.
 */
export async function runGithubCapabilitySearch(gap: GapSpec, deps: GithubCapabilitySearchDeps = {}): Promise<GithubCapabilitySearchResult> {
  const now = deps.now ?? (() => new Date());
  const startedAt = now();
  const plan = planGapSearchQueries(gap, startedAt, { includeNonPermissive: deps.includeNonPermissive === true });
  assertGapRunnable(gap);
  const maxPages = boundedInt(deps.maxPages, DEFAULT_MAX_PAGES, 1, MAX_PAGES, 'maxPages');
  const topN = boundedInt(deps.topN, DEFAULT_TOP_N, 0, MAX_TOP_N, 'topN');
  if (plan.length * maxPages > MAX_REQUESTS_PER_RUN) {
    throw new GithubCapabilitySearchError('INVALID_OPTION', `${plan.length} searches × ${maxPages} pages exceeds the ${MAX_REQUESTS_PER_RUN}-request run budget.`);
  }
  const dataDir = resolveDataDir(deps.dataDir);
  const tenantId = deps.tenantId ?? LOCAL_PRIMARY_TENANT;
  const actorId = deps.actorId ?? 'github-capability-search';
  const runId = startedAt.toISOString();
  const snapshots: StoredSnapshotMeta[] = [];
  const audit = (payload: Record<string, unknown>): GovernedMutationProof => appendAuditEvent({
    tenantId,
    userId: actorId,
    mutationType: CAPABILITY_SEARCH_AUDIT.run,
    entityType: CAPABILITY_SEARCH_ENTITY,
    entityId: gap.key,
    operation: CAPABILITY_SEARCH_AUDIT.run,
    payload,
  });
  const basePayload = () => ({
    gapKey: gap.key,
    capability: typeof gap.capability === 'string' ? gap.capability : '',
    runId,
    sort: SEARCH_SORT,
    order: SEARCH_ORDER,
    perPage: SEARCH_PER_PAGE,
    maxPages,
    includeNonPermissive: deps.includeNonPermissive === true,
    queries: plan.map((entry) => entry.query),
    snapshots: snapshots.map((s) => ({ path: s.path, sha256: s.sha256, query: s.query, page: s.page, fetchedAt: s.fetchedAt })),
  });

  // A failed run is audited too. Best effort: if the audit write itself fails, the caller still gets the
  // run's own failure, not the audit's.
  const auditFailure = (error: unknown, authenticated: boolean | null): void => {
    try {
      audit({
        ...basePayload(),
        outcome: 'FAILED',
        authenticated,
        code: error instanceof GithubCapabilitySearchError ? error.code : 'ERROR',
        error: errorMessage(error),
      });
    } catch {
      logger.warn('github-capability-search', 'A failed capability search run could not be audited', { gapKey: gap.key });
    }
  };

  let client: GithubClient;
  try {
    client = openClient(githubSearchUrl(plan[0]!.query, 1), { ...deps, now });
  } catch (error) {
    auditFailure(error, null);
    throw error;
  }

  try {
    for (const entry of plan) {
      for (let page = 1; page <= maxPages; page += 1) {
        const bytes = await githubGet(client, githubSearchUrl(entry.query, page), 'application/vnd.github+json');
        const fetchedAt = now().toISOString();
        // Saved before anything reads it — including the pagination check below.
        const saved = saveSnapshot(dataDir, { gapKey: gap.key, query: entry.query, page, fetchedAt, runId, seq: snapshots.length, bytes });
        snapshots.push(saved);
        const envelope = envelopeOf(bytes, saved.path);
        const reachable = Math.min(envelope.totalCount, MAX_PAGES * SEARCH_PER_PAGE);
        if (envelope.items.length < SEARCH_PER_PAGE || page * SEARCH_PER_PAGE >= reachable) break;
      }
    }

    const ranking = rankSearchSnapshots(
      gap,
      snapshots.map((s) => {
        const loaded = loadSearchSnapshot(s.path, { dataDir });
        return { text: loaded.text, sha256: loaded.sha256, asOf: s.fetchedAt };
      }),
      { advisories: deps.advisories, scorecards: deps.scorecards },
    );

    const pins = new Map<string, string>();
    const pinFailures: Array<{ fullName: string; reason: string }> = [];
    for (const candidate of ranking.ranked.slice(0, topN)) {
      try {
        pins.set(candidate.fullName, await resolvePinnedSha(client, candidate));
      } catch (error) {
        if (error instanceof GithubCapabilitySearchError && (error.code === 'RATE_LIMITED' || error.code === 'CHANNEL_BLOCKED')) throw error;
        pinFailures.push({ fullName: candidate.fullName, reason: errorMessage(error) });
      }
    }
    const candidates = ranking.ranked.map((candidate) => {
      const pinnedSha = pins.get(candidate.fullName);
      return pinnedSha ? { ...candidate, pinnedSha } : candidate;
    });

    const proof = audit({
      ...basePayload(),
      outcome: 'COMPLETED',
      authenticated: client.token !== null,
      resultCount: ranking.itemCount,
      rankedCount: candidates.length,
      malformed: ranking.malformed,
      incompleteResults: ranking.incompleteResults,
      top: candidates.slice(0, topN).map((c) => ({ fullName: c.fullName, score: c.score, licenceClass: c.licenceClass, pinnedSha: c.pinnedSha })),
      rejected: ranking.rejected.map((c) => ({ fullName: c.fullName, reason: 'ARCHIVED' })),
      pinFailures,
    });
    logger.info('github-capability-search', 'Capability search run complete', {
      gapKey: gap.key, searches: plan.length, snapshots: snapshots.length, ranked: candidates.length, rejected: ranking.rejected.length,
    });
    return {
      gapKey: gap.key,
      plan,
      sort: SEARCH_SORT,
      order: SEARCH_ORDER,
      snapshots,
      candidates,
      rejected: ranking.rejected,
      pinFailures,
      itemCount: ranking.itemCount,
      malformed: ranking.malformed,
      incompleteResults: ranking.incompleteResults,
      authenticated: client.token !== null,
      auditEventId: proof.eventId,
    };
  } catch (error) {
    auditFailure(error, client.token !== null);
    throw error;
  }
}
