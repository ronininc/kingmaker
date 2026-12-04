// FEATURE WATCH — the loop that closes the gap between Solomon and the major players, one permission at a time.
//
//   watch     public release channels of the major AI companies (feature-watch-sources.ts) + the capability
//             scout's open-source discoveries, on launch and on a schedule (server timer; the UI never polls)
//   gap check each launch → the Solomon capability it names → has / partial / lacks (feature-watch-gap-map.ts);
//             the standing no-go list first; only gaps worth having continue
//   ask       ONE permission request per gap, deduped forever by gap key. At most MAX_PENDING are on screen at
//             once; the rest wait QUEUED and step up as you decide. Each ask says what the company launched (with
//             the source link), what Solomon would build (clean-room, open-source, local-first), rough effort and
//             hardware, licence and egress — and carries ONE short spoken line, said once
//   decide    Approve → a governed build proposal (capability-build-proposal.ts) entered into the Kingmaker
//             lifecycle under its structured risk floor: RED parks at founder review, YELLOW waits on a scope
//             brief, GREEN joins the build queue. Approval never builds, installs or activates anything.
//             Decline / Later → remembered by gap key: never asked again (Later stays listed so it is not lost)
//
// CAPABILITY GAPS share the same ask: when a turn hit a capability Solomon has no engine for, the capability-gap
// discovery (capability-gap-discovery.ts) searches GitHub and raises ONE ask here (origin 'capability-gap') with
// its shortlist and their links. It is raised at once — it answers the owner's own request, so it does not wait
// behind vendor launches — and sorts first. Approving it is the same kind of yes: a governed proposal, never a
// download, trial or install.
// DURABLE: items, asks, sources and run metadata live in the governance SQLite store; every raise and decision
// is appended to the governed audit chain. An approve interrupted by a crash (APPROVING with no lifecycle) is
// put back to PENDING on the next read — never left half-approved, never double-entered.
// EVENTS: every change notifies onFeatureWatchChanged listeners; /api/feature-watch/events streams snapshots.
import { appendAuditEvent, getGovernanceStorage } from '../storage/db.js';
import { logger } from '../utils/logging.js';
import { generateId } from '../utils/ids.js';
import { getDataRoot } from '../utils/runtime-paths.js';
import { LOCAL_PRIMARY_TENANT } from './tenant-constants.js';
import { displaySurfaceAttached } from './turn-feed.js';
import { noteAskOffered } from './feature-watch-voice.js';
import { getCapabilityScoutState, type CapabilityObservation } from './capability-scout.js';
import { buildGovernedProposal, structuredCapabilityRequest, type DiscoveredResource, type GovernedBuildProposal } from './capability-build-proposal.js';
import { enterKingmakerLifecycle } from './kingmaker-lifecycle-join.js';
import { UNCHECKED_GITHUB_ADVISORIES } from './capability-advisories.js';
import type { NeedShortlist } from './capability-gap-discovery.js';
import { capabilityNeedForKey, needAskKey, type CapabilityNeed } from './capability-gap-needs.js';
import { monthsSincePush } from './github-capability-score.js';
import type { SensitiveWiring } from './github-capability-contracts.js';
import type { CapabilityComplexity } from './kingmaker-estimate.js';
import {
  governedFeatureWatchFetch,
  itemIdFor,
  resolveFeatureWatchSources,
  safeHttpUrl,
  type FeatureWatchFetchDeps,
  type FeatureWatchSource,
  type FeatureWatchVendor,
  type WatchedItem,
} from './feature-watch-sources.js';
import {
  assessCoverage,
  featureCapability,
  looksLikeAi,
  looksLikeLaunch,
  mapLaunch,
  matchNoGo,
  STRONG_MAPPING_SCORE,
  type BuildCandidate,
  type Coverage,
  type CoverageSignals,
  type FeatureCapability,
  type LaunchMapping,
  type ScoutCandidate,
} from './feature-watch-gap-map.js';

export const FEATURE_WATCH_AUDIT = {
  asked: 'feature_watch.asked',
  approved: 'feature_watch.approved',
  approveFailed: 'feature_watch.approve_failed',
  declined: 'feature_watch.declined',
  later: 'feature_watch.later',
  reopened: 'feature_watch.reopened',
} as const;
const AUDIT_ENTITY = 'feature_watch_ask';
const SYSTEM_ACTOR = 'system-feature-watch';
export const MAX_PENDING = 3;
const ITEM_RETENTION = 3000;
const ALSO_SEEN_MAX = 5;

export type AskState = 'QUEUED' | 'PENDING' | 'APPROVING' | 'APPROVED' | 'DECLINED' | 'LATER';
export type ItemDisposition = 'ASKED' | 'COVERED' | 'NOT_WORTH' | 'NO_GO' | 'REMEMBERED' | 'IGNORED' | 'UNMAPPED';
export type FeatureWatchDecision = 'approve' | 'decline' | 'later' | 'reopen';
/** Where an ask came from: a company's launch (the watch) or a turn Solomon could not serve (a capability gap). */
export type AskOrigin = 'feature-watch' | 'capability-gap';

/** A capability-gap ask's evidence: the GitHub search and the candidates that passed the licence bar. */
export interface CapabilityGapShortlist {
  needKey: string;
  /** What the owner asked for, in Solomon's words ("driving directions and drive times"). */
  askedFor: string;
  query: string;
  /** The same search on github.com — clickable evidence. */
  searchUrl: string;
  authenticated: boolean;
  fetchedAt: string;
  itemCount: number;
  candidates: Array<{ fullName: string; url: string; spdx: string | null; licenceClass: string; stars: number; pushedAt: string; primaryLanguage: string | null; score: number }>;
  moreEligible: number;
  heldBack: { licence: number; inactive: number; archived: number; advisories: number };
  heldBackExamples: Array<{ fullName: string; url: string; why: string }>;
}

export interface FeatureWatchAsk {
  askId: string;
  gapKey: string;
  entryKey: string;
  title: string;
  state: AskState;
  priority: number;
  /** Solomon's words: "<Vendor> launched <capability>". */
  headline: string;
  /** One short spoken line, Solomon's words only. */
  spokenLine: string;
  /** What the company launched — DATA from its feed, shown with the source link. */
  launch: { vendor: FeatureWatchVendor; vendorName: string; title: string; link: string; publishedAt: string | null; summary: string; sourceId: string };
  alsoSeen: Array<{ vendorName: string; title: string; link: string }>;
  evidenceCount: number;
  coverage: Exclude<Coverage, 'HAS'>;
  haveToday: string;
  missing: string;
  why: string[];
  degraded: string | null;
  build: {
    plan: string;
    candidates: BuildCandidate[];
    scoutCandidates: ScoutCandidate[];
    effort: { size: string; plain: string };
    hardware: string;
    licence: string;
    egress: string;
    wiring: string[];
    acceptance: string;
  };
  createdAt: string;
  raisedAt: string | null;
  announced: boolean;
  /** Absent on asks stored before capability-gap asks existed: those are feature-watch asks. */
  origin?: AskOrigin;
  /** Present only on capability-gap asks. */
  shortlist?: CapabilityGapShortlist | null;
  decision: null | {
    state: AskState;
    by: string;
    at: string;
    lifecycle: null | { lifecycleId: string; riskClass: string; stage: string; nextGate: string };
  };
}

export interface FeatureWatchSourceStatus { sourceId: string; vendorName: string; status: 'OK' | 'HELD' | 'FAILED'; reason: string; itemsSeen: number; checkedAt: string }

export interface FeatureWatchSnapshot {
  schema: 'feature-watch-v1';
  enabled: boolean;
  disabledReason: string | null;
  running: boolean;
  lastRunAt: string | null;
  nextRunAt: string | null;
  voiceLine: boolean;
  pending: FeatureWatchAsk[];
  queued: number;
  later: FeatureWatchAsk[];
  recent: FeatureWatchAsk[];
  sources: FeatureWatchSourceStatus[];
  lastRun: FeatureWatchRunSummary | null;
}

export interface FeatureWatchRunSummary {
  trigger: string;
  startedAt: string;
  finishedAt: string;
  sources: { ok: number; held: number; failed: number };
  items: { fetched: number; fresh: number; tooOld: number; ignored: number; unmapped: number; covered: number; notWorth: number; noGo: number; remembered: number; asked: number };
  newAsks: string[];
  raised: string[];
}

// ── Configuration ────────────────────────────────────────────────────────────────────────────────────

/** Off when the owner turned the capability scout off (=0) or the watch itself off. */
export function featureWatchDisabledReason(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.SOLOMON_CAPABILITY_SCOUT_ENABLED === '0') return 'SOLOMON_CAPABILITY_SCOUT_ENABLED=0';
  if (env.SOLOMON_FEATURE_WATCH_ENABLED === '0') return 'SOLOMON_FEATURE_WATCH_ENABLED=0';
  return null;
}

function intervalMs(env: NodeJS.ProcessEnv = process.env): number {
  const hours = Number(env.SOLOMON_FEATURE_WATCH_INTERVAL_HOURS);
  return Math.max(1, Number.isFinite(hours) && hours > 0 ? hours : 12) * 3_600_000;
}
function lookbackMs(env: NodeJS.ProcessEnv = process.env): number {
  const days = Number(env.SOLOMON_FEATURE_WATCH_LOOKBACK_DAYS);
  return Math.max(1, Number.isFinite(days) && days > 0 ? days : 30) * 86_400_000;
}
function voiceLineEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.SOLOMON_FEATURE_WATCH_VOICE !== '0';
}

// ── Events ───────────────────────────────────────────────────────────────────────────────────────────

const listeners = new Set<() => void>();
export function onFeatureWatchChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function emitChanged(): void {
  for (const listener of [...listeners]) {
    try { listener(); } catch (error) { logger.warn('feature-watch', 'A change listener threw', { error: error instanceof Error ? error.message : String(error) }); }
  }
}

// ── The ask, ready to speak (one event per raised ask) ─────────────────────────────────────────────────
// A window speaks an ask through POST /announced. A launcher with no window (Sol Ghost) hears each raised ask as one
// `feature-watch-ask` event on GET /events, with a line ready to speak: headless, "It's on screen" becomes how to
// answer by voice, and the owner's next words are decided in the governed turn (feature-watch-voice.ts).

export interface FeatureWatchAskEvent {
  schema: 'feature-watch-ask-v1';
  askId: string;
  origin: AskOrigin;
  title: string;
  headline: string;
  /** Ready to speak, Solomon's words only (the launch and the repositories are never in it). */
  spokenLine: string;
  raisedAt: string | null;
  /** The words that answer it on the next turn (any of the vocabulary in feature-watch-voice.ts works). */
  answers: { approve: string; later: string; decline: string };
  /** POST here with {askIds:[askId]} once spoken, so no other speaker (or a reconnect) repeats it. */
  announce: { method: 'POST'; path: '/api/feature-watch/announced' };
}

export const HEADLESS_ASK_ANSWER_HINT = 'Say yes to propose it, or not now.';

/** The ask's spoken line for whoever will speak it: unchanged with a window; headless, how to answer by voice. */
export function askVoiceLine(ask: Pick<FeatureWatchAsk, 'spokenLine'>, display: boolean = displaySurfaceAttached()): string {
  const line = String(ask.spokenLine ?? '').trim();
  if (display) return line;
  return `${line.replace(/\s*(?:It's|It is|They're|They are) on screen\.?$/i, '').trim()} ${HEADLESS_ASK_ANSWER_HINT}`.trim();
}

export function featureWatchAskEvent(ask: FeatureWatchAsk, display: boolean = displaySurfaceAttached()): FeatureWatchAskEvent {
  return {
    schema: 'feature-watch-ask-v1',
    askId: ask.askId,
    origin: ask.origin ?? 'feature-watch',
    title: ask.title,
    headline: ask.headline,
    spokenLine: askVoiceLine(ask, display),
    raisedAt: ask.raisedAt,
    answers: { approve: 'yes, propose it', later: 'not now', decline: 'skip it' },
    announce: { method: 'POST', path: '/api/feature-watch/announced' },
  };
}

const askListeners = new Set<(event: FeatureWatchAskEvent) => void>();
/** Every ask as it is raised (PENDING), ready to speak. Off with the voice line (SOLOMON_FEATURE_WATCH_VOICE=0). */
export function onFeatureWatchAskRaised(listener: (event: FeatureWatchAskEvent) => void): () => void {
  askListeners.add(listener);
  return () => { askListeners.delete(listener); };
}
function emitAskRaised(ask: FeatureWatchAsk): void {
  if (!voiceLineEnabled() || askListeners.size === 0) return;
  const event = featureWatchAskEvent(ask);
  let delivered = false;
  for (const listener of [...askListeners]) {
    try { listener(event); delivered = true; } catch (error) { logger.warn('feature-watch', 'An ask listener threw', { error: error instanceof Error ? error.message : String(error) }); }
  }
  // Someone heard it: the owner's very next words may answer it with a plain "yes" or "not now".
  if (delivered) noteAskOffered(ask.askId);
}

/** Raised asks no speaker has announced yet: replayed to a launcher that connects after they were raised. */
export function unannouncedAskEvents(display: boolean = displaySurfaceAttached()): FeatureWatchAskEvent[] {
  if (!voiceLineEnabled()) return [];
  return listFeatureWatchAsks(['PENDING']).filter((ask) => !ask.announced).map((ask) => featureWatchAskEvent(ask, display));
}

// ── Store ────────────────────────────────────────────────────────────────────────────────────────────

type Row = Record<string, unknown>;
let schemaReady = false;

export function ensureFeatureWatchSchema(): void {
  if (schemaReady) return;
  getGovernanceStorage().write('ensureFeatureWatchSchema', (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS solomon_feature_watch_items (
        itemId TEXT PRIMARY KEY,
        sourceId TEXT NOT NULL,
        vendor TEXT NOT NULL,
        vendorName TEXT NOT NULL,
        title TEXT NOT NULL,
        link TEXT NOT NULL,
        publishedAt TEXT,
        summary TEXT NOT NULL DEFAULT '',
        firstSeenAt TEXT NOT NULL,
        disposition TEXT NOT NULL,
        gapKey TEXT NOT NULL DEFAULT '',
        coverage TEXT NOT NULL DEFAULT '',
        reason TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_feature_watch_items_gap ON solomon_feature_watch_items (gapKey);
      CREATE INDEX IF NOT EXISTS idx_feature_watch_items_seen ON solomon_feature_watch_items (firstSeenAt);
      CREATE TABLE IF NOT EXISTS solomon_feature_watch_asks (
        askId TEXT PRIMARY KEY,
        gapKey TEXT NOT NULL UNIQUE,
        entryKey TEXT NOT NULL,
        state TEXT NOT NULL,
        priority INTEGER NOT NULL,
        primaryItemId TEXT NOT NULL,
        evidenceCount INTEGER NOT NULL DEFAULT 1,
        payloadJson TEXT NOT NULL,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        raisedAt TEXT NOT NULL DEFAULT '',
        announcedAt TEXT NOT NULL DEFAULT '',
        decidedAt TEXT NOT NULL DEFAULT '',
        decidedBy TEXT NOT NULL DEFAULT '',
        decisionTenantId TEXT NOT NULL DEFAULT '',
        previousState TEXT NOT NULL DEFAULT '',
        lifecycleId TEXT NOT NULL DEFAULT '',
        riskClass TEXT NOT NULL DEFAULT '',
        lifecycleStage TEXT NOT NULL DEFAULT '',
        proposalJson TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_feature_watch_asks_state ON solomon_feature_watch_asks (state);
      CREATE TABLE IF NOT EXISTS solomon_feature_watch_sources (
        sourceId TEXT PRIMARY KEY,
        vendorName TEXT NOT NULL,
        status TEXT NOT NULL,
        reason TEXT NOT NULL DEFAULT '',
        itemsSeen INTEGER NOT NULL DEFAULT 0,
        checkedAt TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS solomon_feature_watch_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
  });
  schemaReady = true;
}

function readMeta(key: string): string | null {
  const row = getGovernanceStorage().read('featureWatchMeta', (db) => db.prepare('SELECT value FROM solomon_feature_watch_meta WHERE key = ?').get(key) as Row | undefined);
  return row ? String(row.value) : null;
}
function writeMeta(key: string, value: string): void {
  getGovernanceStorage().write('featureWatchMetaWrite', (db) => {
    db.prepare('INSERT INTO solomon_feature_watch_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  });
}

function parseJson<T>(raw: unknown, fallback: T): T {
  try { return typeof raw === 'string' && raw ? (JSON.parse(raw) as T) : fallback; } catch { return fallback; }
}

function nextGateFor(riskClass: string, stage: string): string {
  if (riskClass === 'RED') return 'Founder review pending: nothing is built until it is decided.';
  if (riskClass === 'YELLOW') return 'A scope brief waits for your approval before anything is built.';
  if (riskClass === 'GREEN') return 'Queued to build; validation and the Vault still gate it.';
  return stage || 'Recorded.';
}

function mapAsk(row: Row): FeatureWatchAsk {
  const payload = parseJson<Omit<FeatureWatchAsk, 'state' | 'raisedAt' | 'announced' | 'decision' | 'evidenceCount' | 'alsoSeen'> & { alsoSeen?: FeatureWatchAsk['alsoSeen'] }>(row.payloadJson, {} as never);
  const state = String(row.state) as AskState;
  const decided = ['APPROVED', 'DECLINED', 'LATER'].includes(state) && row.decidedAt;
  const lifecycleId = String(row.lifecycleId ?? '');
  return {
    ...payload,
    alsoSeen: payload.alsoSeen ?? [],
    askId: String(row.askId),
    gapKey: String(row.gapKey),
    entryKey: String(row.entryKey),
    state,
    priority: Number(row.priority),
    evidenceCount: Number(row.evidenceCount ?? 1),
    createdAt: String(row.createdAt),
    raisedAt: row.raisedAt ? String(row.raisedAt) : null,
    announced: Boolean(row.announcedAt),
    decision: decided ? {
      state,
      by: String(row.decidedBy ?? ''),
      at: String(row.decidedAt),
      lifecycle: lifecycleId ? {
        lifecycleId,
        riskClass: String(row.riskClass ?? ''),
        stage: String(row.lifecycleStage ?? ''),
        nextGate: nextGateFor(String(row.riskClass ?? ''), String(row.lifecycleStage ?? '')),
      } : null,
    } : null,
  };
}

function askRowByGap(gapKey: string): Row | undefined {
  return getGovernanceStorage().read('featureWatchAskByGap', (db) => db.prepare('SELECT * FROM solomon_feature_watch_asks WHERE gapKey = ?').get(gapKey) as Row | undefined);
}
function askRow(askId: string): Row | undefined {
  return getGovernanceStorage().read('featureWatchAsk', (db) => db.prepare('SELECT * FROM solomon_feature_watch_asks WHERE askId = ?').get(askId) as Row | undefined);
}

export function getFeatureWatchAsk(askId: string): FeatureWatchAsk | null {
  ensureFeatureWatchSchema();
  const row = askRow(String(askId ?? ''));
  return row ? mapAsk(row) : null;
}

export function listFeatureWatchAsks(states?: AskState[]): FeatureWatchAsk[] {
  ensureFeatureWatchSchema();
  const rows = getGovernanceStorage().read('featureWatchAsks', (db) => db.prepare('SELECT * FROM solomon_feature_watch_asks ORDER BY priority ASC, evidenceCount DESC, createdAt ASC').all() as Row[]);
  const wanted = states ? new Set(states) : null;
  return rows.map(mapAsk).filter((ask) => !wanted || wanted.has(ask.state));
}

/** The ask for a gap key, in any state, or null. */
export function getFeatureWatchAskByGapKey(gapKey: string): FeatureWatchAsk | null {
  ensureFeatureWatchSchema();
  const row = askRowByGap(String(gapKey ?? ''));
  return row ? mapAsk(row) : null;
}

/** An approve the process died in the middle of goes back to where it was — never half-approved. */
function recoverInterruptedApprovals(): number {
  return getGovernanceStorage().write('featureWatchRecover', (db) => {
    const result = db.prepare(`
      UPDATE solomon_feature_watch_asks
      SET state = CASE WHEN previousState IN ('PENDING','LATER','DECLINED','QUEUED') THEN previousState ELSE 'PENDING' END, updatedAt = ?
      WHERE state = 'APPROVING' AND lifecycleId = ''
    `).run(new Date().toISOString());
    return Number(result.changes ?? 0);
  });
}

// ── Building an ask (Solomon's words; the launch is data) ────────────────────────────────────────────

function vendorSubject(item: WatchedItem): string {
  return item.vendor === 'open-source' ? 'An open-source project' : item.vendorName;
}

function askTitle(mapping: LaunchMapping): string {
  if (mapping.family) return `Open weights · ${mapping.family.name}${mapping.family.generation ? ` ${mapping.family.generation}` : ''}`;
  return mapping.entry.title;
}
function askLabel(mapping: LaunchMapping): string {
  if (mapping.family) return `open weights for ${mapping.family.name}${mapping.family.generation ? ` ${mapping.family.generation}` : ''}`;
  return mapping.entry.label;
}

export function spokenLineFor(subject: string, label: string, coverage: Exclude<Coverage, 'HAS'>): string {
  return coverage === 'PARTIAL'
    ? `${subject} just shipped ${label}. I have part of that — want me to build the rest? It's on screen.`
    : `${subject} just shipped ${label}. I'd like to build my own, local and open-source — want me to? It's on screen.`;
}

function buildAskPayload(item: WatchedItem, mapping: LaunchMapping, assessment: ReturnType<typeof assessCoverage>, now: string) {
  const entry = mapping.entry;
  const build = entry.build!;
  const coverage = assessment.coverage as Exclude<Coverage, 'HAS'>;
  const label = askLabel(mapping);
  return {
    askId: generateId('fwa'),
    gapKey: mapping.gapKey,
    entryKey: entry.key,
    title: askTitle(mapping),
    priority: entry.priority,
    headline: `${vendorSubject(item)} launched ${label}`,
    spokenLine: spokenLineFor(vendorSubject(item), label, coverage),
    launch: { vendor: item.vendor, vendorName: item.vendorName, title: item.title, link: item.link, publishedAt: item.publishedAt, summary: item.summary, sourceId: item.sourceId },
    alsoSeen: [] as FeatureWatchAsk['alsoSeen'],
    coverage,
    haveToday: entry.solomon.today,
    missing: entry.solomon.missing ?? '',
    why: assessment.why,
    degraded: assessment.degraded,
    build: {
      plan: build.plan,
      candidates: build.candidates,
      scoutCandidates: assessment.scoutCandidates,
      effort: build.effort,
      hardware: build.hardware,
      licence: build.licence,
      egress: build.egress,
      wiring: [...build.wiring],
      acceptance: build.acceptance,
    },
    createdAt: now,
  };
}

// ── Capability-gap asks (raised by capability-gap-discovery.ts; Solomon's words, the repos are data) ────────

export function capabilityGapSpokenLine(need: Pick<CapabilityNeed, 'label'>, options: number): string {
  return options > 0
    ? `You asked for ${need.label}, and I don't have that yet. I found ${options === 1 ? 'an open-source option' : `${options} open-source options`} on GitHub with licences we can use and sell with — want me to propose one? It's on screen.`
    : `You asked for ${need.label}, and I don't have that yet. Nothing on GitHub passed the licence bar, so I'd build it myself — want me to propose that? It's on screen.`;
}

export function heldBackLine(held: CapabilityGapShortlist['heldBack']): string {
  const parts: string[] = [];
  if (held.licence) parts.push(`${held.licence} for their licence`);
  if (held.inactive) parts.push(`${held.inactive} inactive`);
  if (held.archived) parts.push(`${held.archived} archived`);
  if (held.advisories) parts.push(`${held.advisories} with an open advisory`);
  return parts.length ? `Held back: ${parts.join(', ')}.` : 'Nothing held back.';
}

const GITHUB_REPO_URL = /^https:\/\/github\.com\/[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/;

/** Only structured, bounded fields are kept: a repository's own text never reaches the ask. */
function storedShortlist(need: CapabilityNeed, shortlist: NeedShortlist): CapabilityGapShortlist {
  const repo = (url: string) => (GITHUB_REPO_URL.test(url) ? url : '');
  return {
    needKey: need.key,
    askedFor: need.label,
    query: String(shortlist.query ?? '').slice(0, 300),
    searchUrl: safeHttpUrl(shortlist.searchUrl) ?? '',
    authenticated: shortlist.authenticated === true,
    fetchedAt: String(shortlist.fetchedAt ?? '').slice(0, 40),
    itemCount: Math.max(0, Math.floor(Number(shortlist.itemCount) || 0)),
    candidates: shortlist.candidates.slice(0, 5).map((c) => ({
      fullName: String(c.fullName).slice(0, 140),
      url: repo(String(c.url)),
      spdx: c.spdx ? String(c.spdx).slice(0, 40) : null,
      licenceClass: String(c.licenceClass).slice(0, 20),
      stars: Math.max(0, Math.floor(Number(c.stars) || 0)),
      pushedAt: String(c.pushedAt ?? '').slice(0, 40),
      primaryLanguage: c.primaryLanguage ? String(c.primaryLanguage).slice(0, 40) : null,
      score: Number.isFinite(c.score) ? c.score : 0,
    })),
    moreEligible: Math.max(0, Math.floor(Number(shortlist.moreEligible) || 0)),
    heldBack: { ...shortlist.heldBack },
    heldBackExamples: shortlist.heldBackExamples.slice(0, 3).map((e) => ({ fullName: String(e.fullName).slice(0, 140), url: repo(String(e.url)), why: String(e.why).slice(0, 160) })),
  };
}

/**
 * Raise the ONE ask for a capability gap's shortlist. Idempotent per need: an ask that exists in any state is
 * returned unchanged, never raised twice. Raised at once (PENDING, priority 0): it answers the owner's own
 * request. Audited, and the card hears it on the event stream.
 */
export function raiseCapabilityGapAsk(input: { tenantId: string; need: CapabilityNeed; shortlist: NeedShortlist; now?: Date }): FeatureWatchAsk {
  ensureFeatureWatchSchema();
  const need = input.need;
  const gapKey = needAskKey(need.key);
  const existing = askRowByGap(gapKey);
  if (existing) return mapAsk(existing);
  const at = (input.now ?? new Date()).toISOString();
  const shortlist = storedShortlist(need, input.shortlist);
  const options = shortlist.candidates.length;
  const top = shortlist.candidates[0] ?? null;
  const payload = {
    askId: generateId('fwa'),
    gapKey,
    entryKey: gapKey,
    title: need.title,
    priority: 0,
    origin: 'capability-gap' as AskOrigin,
    headline: options
      ? `You asked for ${need.label} — ${options === 1 ? 'one open-source option' : `${options} open-source options`} found`
      : `You asked for ${need.label} — nothing on GitHub passed the licence bar`,
    spokenLine: capabilityGapSpokenLine(need, options),
    launch: {
      vendor: 'open-source' as FeatureWatchVendor,
      vendorName: 'GitHub search',
      title: `Searched GitHub: ${shortlist.query}`.slice(0, 240),
      link: shortlist.searchUrl,
      publishedAt: shortlist.fetchedAt || null,
      summary: `${shortlist.itemCount} repositories matched. ${heldBackLine(shortlist.heldBack)}`,
      sourceId: 'capability-gap-search',
    },
    alsoSeen: [] as FeatureWatchAsk['alsoSeen'],
    coverage: 'LACKS' as const,
    haveToday: need.today,
    missing: need.missing,
    why: ['A turn asked for this and no engine could serve it.'],
    degraded: null,
    build: {
      plan: top
        ? `Start from ${top.fullName}${top.spdx ? ` (${top.spdx})` : ''}, fitted to the governed lane. It is researched and run in the contained trial before anything is wired in.`
        : `Build it natively — clean-room, local-first — since nothing found passed the licence bar.`,
      candidates: shortlist.candidates.map((c) => ({ name: c.fullName, repository: c.fullName, license: c.spdx })),
      scoutCandidates: [] as ScoutCandidate[],
      effort: { size: 'M', plain: 'estimated after research' },
      hardware: `${need.tier === '8gb-mac' ? 'This Mac' : need.tier} · ${need.memoryBudgetMb} MB trial budget`,
      licence: 'Shortlist: only licences that allow use and sale (MIT, Apache-2.0, BSD, ISC, Zlib, Unlicense, CC0).',
      egress: `${shortlist.authenticated ? 'Searched GitHub with your read-only token' : 'Searched GitHub anonymously'}; only the search words above left this Mac, never your request.`,
      wiring: [...need.wiring],
      acceptance: need.acceptance,
    },
    shortlist,
    createdAt: at,
  };
  const inserted = getGovernanceStorage().write('featureWatchCapabilityGapAsk', (db) => Number(db.prepare(`INSERT OR IGNORE INTO solomon_feature_watch_asks (askId, gapKey, entryKey, state, priority, primaryItemId, evidenceCount, payloadJson, createdAt, updatedAt, raisedAt)
    VALUES (?, ?, ?, 'PENDING', 0, ?, 1, ?, ?, ?, ?)`)
    .run(payload.askId, gapKey, gapKey, `${gapKey}:${shortlist.fetchedAt}`, JSON.stringify(payload), at, at, at).changes ?? 0));
  const row = askRowByGap(gapKey)!;
  const ask = mapAsk(row);
  if (inserted) {
    appendAuditEvent({
      tenantId: input.tenantId, userId: SYSTEM_ACTOR, mutationType: FEATURE_WATCH_AUDIT.asked, entityType: AUDIT_ENTITY, entityId: gapKey, operation: FEATURE_WATCH_AUDIT.asked,
      payload: {
        askId: ask.askId, gapKey, origin: 'capability-gap', needKey: need.key, link: shortlist.searchUrl,
        shortlisted: shortlist.candidates.map((c) => c.fullName), heldBack: shortlist.heldBack, wiring: [...need.wiring], acquisitionStarted: false,
      },
    });
    emitChanged();
    emitAskRaised(ask);
  }
  return ask;
}

// ── The run ──────────────────────────────────────────────────────────────────────────────────────────

export interface FeatureWatchRunDeps extends FeatureWatchFetchDeps {
  sources(): FeatureWatchSource[];
  /** The capability scout's state (observations + discoveries). */
  scoutObservations(): { observations: CapabilityObservation[]; discoveries: CapabilityObservation[] };
  coverageSignals(scout: CapabilityObservation[]): Promise<CoverageSignals>;
  now(): Date;
}

/** Engine registry, known gaps and the live self-assessment — imported lazily so launch stays light. */
async function defaultCoverageSignals(scout: CapabilityObservation[]): Promise<CoverageSignals> {
  const [{ ENGINE_FAMILIES }, { listCuratedGapKeys }] = await Promise.all([
    import('./operator-engine-selection.js'),
    import('./capability-gap-specs.js'),
  ]);
  let weaknesses: CoverageSignals['weaknesses'] = [];
  try {
    const { buildSelfAssessment } = await import('./self-assessment-engine.js');
    weaknesses = (await buildSelfAssessment()).weaknesses.map((w) => ({ id: w.id, layer: w.layer, severity: w.severity }));
  } catch (error) {
    logger.debug('feature-watch', 'Self-assessment unavailable; coverage uses the baseline and registry only', { error: error instanceof Error ? error.message : String(error) });
  }
  return { engineFamilies: ENGINE_FAMILIES, curatedGapKeys: new Set(listCuratedGapKeys()), weaknesses, scout };
}

export function defaultFeatureWatchDeps(): FeatureWatchRunDeps {
  return {
    ...governedFeatureWatchFetch,
    sources: () => resolveFeatureWatchSources(getDataRoot()),
    scoutObservations: () => {
      const state = getCapabilityScoutState();
      return { observations: state.observations, discoveries: state.discoveries };
    },
    coverageSignals: defaultCoverageSignals,
    now: () => new Date(),
  };
}

/** The scout's open-source discoveries, as launches from the open-source world. */
export function scoutItems(discoveries: CapabilityObservation[]): WatchedItem[] {
  const items: WatchedItem[] = [];
  for (const d of discoveries) {
    if (d.status !== 'DISCOVERED') continue;
    const link = safeHttpUrl(`https://github.com/${d.repository}`);
    if (!link) continue;
    items.push({
      itemId: itemIdFor('open-source-scout', d.repository.toLowerCase()),
      sourceId: 'open-source-scout',
      vendor: 'open-source',
      vendorName: 'Open source',
      sourceKind: 'github-new-repos',
      title: d.repository.slice(0, 200),
      link,
      publishedAt: Number.isFinite(Date.parse(d.discoveredAt)) ? new Date(d.discoveredAt).toISOString() : null,
      summary: String(d.reason ?? '').replace(/\s+/g, ' ').trim().slice(0, 400),
    });
  }
  return items;
}

let active: Promise<FeatureWatchRunSummary> | null = null;
let running = false;
export function isFeatureWatchRunning(): boolean { return running; }

export function runFeatureWatch(input: { trigger: 'launch' | 'schedule' | 'operator' | 'test'; deps?: FeatureWatchRunDeps }): Promise<FeatureWatchRunSummary> {
  if (active) return active;
  const deps = input.deps ?? defaultFeatureWatchDeps();
  running = true;
  active = (async () => {
    ensureFeatureWatchSchema();
    recoverInterruptedApprovals();
    emitChanged(); // running: true
    const startedAt = deps.now().toISOString();
    const summary: FeatureWatchRunSummary = {
      trigger: input.trigger, startedAt, finishedAt: startedAt,
      sources: { ok: 0, held: 0, failed: 0 },
      items: { fetched: 0, fresh: 0, tooOld: 0, ignored: 0, unmapped: 0, covered: 0, notWorth: 0, noGo: 0, remembered: 0, asked: 0 },
      newAsks: [], raised: [],
    };
    const collected: Array<{ item: WatchedItem; source: FeatureWatchSource | null }> = [];
    // Serial and light: a conversation always wins the 8 GB host.
    for (const source of deps.sources()) {
      const outcome = await deps.fetchSource(source);
      const checkedAt = deps.now().toISOString();
      const status: FeatureWatchSourceStatus = outcome.ok
        ? { sourceId: source.id, vendorName: source.vendorName, status: 'OK', reason: '', itemsSeen: outcome.items.length, checkedAt }
        : { sourceId: source.id, vendorName: source.vendorName, status: outcome.held ? 'HELD' : 'FAILED', reason: outcome.reason, itemsSeen: 0, checkedAt };
      if (status.status === 'OK') summary.sources.ok += 1; else if (status.status === 'HELD') summary.sources.held += 1; else summary.sources.failed += 1;
      getGovernanceStorage().write('featureWatchSource', (db) => {
        db.prepare(`INSERT INTO solomon_feature_watch_sources (sourceId, vendorName, status, reason, itemsSeen, checkedAt) VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(sourceId) DO UPDATE SET vendorName = excluded.vendorName, status = excluded.status, reason = excluded.reason, itemsSeen = excluded.itemsSeen, checkedAt = excluded.checkedAt`)
          .run(status.sourceId, status.vendorName, status.status, status.reason, status.itemsSeen, status.checkedAt);
      });
      if (outcome.ok) for (const item of outcome.items) collected.push({ item, source });
    }
    const scout = deps.scoutObservations();
    for (const item of scoutItems(scout.discoveries)) collected.push({ item, source: null });
    summary.items.fetched = collected.length;

    const signals = await deps.coverageSignals([...scout.observations, ...scout.discoveries]);
    const cutoff = deps.now().getTime() - lookbackMs();
    const seen = new Set<string>();
    for (const { item, source } of collected) {
      if (seen.has(item.itemId)) continue;
      seen.add(item.itemId);
      if (itemKnown(item.itemId)) continue;
      const published = item.publishedAt ? Date.parse(item.publishedAt) : deps.now().getTime();
      if (published < cutoff) { summary.items.tooOld += 1; continue; }
      summary.items.fresh += 1;
      const text = `${item.title} ${item.summary}`;
      const now = deps.now().toISOString();

      const noGo = matchNoGo(text);
      if (noGo) { storeItem(item, now, 'NO_GO', '', '', noGo.reason); summary.items.noGo += 1; continue; }
      // Stored too (not just counted), so a repeat run never re-reads what it already decided.
      if (source?.aiOnly && !looksLikeAi(text)) { storeItem(item, now, 'IGNORED', '', '', 'not about AI'); summary.items.ignored += 1; continue; }
      const mapping = mapLaunch(item);
      if (source?.kind === 'feed' && !looksLikeLaunch(item.title) && (mapping?.score ?? 0) < STRONG_MAPPING_SCORE) {
        storeItem(item, now, 'IGNORED', '', '', 'not a launch'); summary.items.ignored += 1; continue;
      }
      if (!mapping) { storeItem(item, now, 'UNMAPPED', '', '', 'names no capability on the map'); summary.items.unmapped += 1; continue; }
      const entry = mapping.entry;
      if (!entry.worth) {
        storeItem(item, now, 'NOT_WORTH', mapping.gapKey, '', entry.worthReason ?? 'Not a gap worth closing.');
        summary.items.notWorth += 1;
        continue;
      }
      const assessment = assessCoverage(entry, signals);
      if (assessment.coverage === 'HAS' || !entry.build) {
        // A capability Solomon has, even when a live signal stepped it down, is a repair — never a new build ask.
        const repair = assessment.coverage === 'HAS' ? '' : ' · stepped down by a live signal: a repair, not a new build';
        storeItem(item, now, 'COVERED', mapping.gapKey, assessment.coverage, `${assessment.why.join(' · ')}${repair}`);
        summary.items.covered += 1;
        continue;
      }
      const existing = askRowByGap(mapping.gapKey);
      if (existing) {
        const state = String(existing.state) as AskState;
        addEvidence(existing, item, now);
        if (state === 'PENDING' || state === 'QUEUED') {
          storeItem(item, now, 'ASKED', mapping.gapKey, assessment.coverage, `joins the open ask ${String(existing.askId)}`);
          summary.items.asked += 1;
        } else {
          storeItem(item, now, 'REMEMBERED', mapping.gapKey, assessment.coverage, `already ${state.toLowerCase()} — not asked again`);
          summary.items.remembered += 1;
        }
        continue;
      }
      const payload = buildAskPayload(item, mapping, assessment, now);
      getGovernanceStorage().write('featureWatchCreateAsk', (db) => {
        db.prepare(`INSERT INTO solomon_feature_watch_asks (askId, gapKey, entryKey, state, priority, primaryItemId, evidenceCount, payloadJson, createdAt, updatedAt)
          VALUES (?, ?, ?, 'QUEUED', ?, ?, 1, ?, ?, ?)`)
          .run(payload.askId, payload.gapKey, payload.entryKey, payload.priority, item.itemId, JSON.stringify(payload), now, now);
      });
      storeItem(item, now, 'ASKED', mapping.gapKey, assessment.coverage, `new ask ${payload.askId}`);
      summary.items.asked += 1;
      summary.newAsks.push(payload.gapKey);
    }

    summary.raised = promoteQueued(deps.now());
    pruneItems();
    summary.finishedAt = deps.now().toISOString();
    writeMeta('lastRunAt', summary.finishedAt);
    writeMeta('lastRun', JSON.stringify(summary));
    logger.info('feature-watch', 'Feature watch run complete', {
      trigger: summary.trigger, sources: summary.sources, fresh: summary.items.fresh, newAsks: summary.newAsks.length, raised: summary.raised.length,
    });
    return summary;
  })().finally(() => {
    active = null;
    running = false;
    emitChanged();
  });
  return active;
}

function itemKnown(itemId: string): boolean {
  return Boolean(getGovernanceStorage().read('featureWatchItemKnown', (db) => db.prepare('SELECT 1 FROM solomon_feature_watch_items WHERE itemId = ?').get(itemId)));
}

function storeItem(item: WatchedItem, now: string, disposition: ItemDisposition, gapKey: string, coverage: string, reason: string): void {
  getGovernanceStorage().write('featureWatchItem', (db) => {
    db.prepare(`INSERT OR IGNORE INTO solomon_feature_watch_items (itemId, sourceId, vendor, vendorName, title, link, publishedAt, summary, firstSeenAt, disposition, gapKey, coverage, reason)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(item.itemId, item.sourceId, item.vendor, item.vendorName, item.title, item.link, item.publishedAt, item.summary, now, disposition, gapKey, coverage, reason.slice(0, 600));
  });
}

/** Another launch of the same gap: counted and listed on the ask, never a second ask. */
function addEvidence(row: Row, item: WatchedItem, now: string): void {
  const payload = parseJson<Record<string, unknown>>(row.payloadJson, {});
  const alsoSeen = Array.isArray(payload.alsoSeen) ? payload.alsoSeen as FeatureWatchAsk['alsoSeen'] : [];
  const next = [{ vendorName: item.vendorName, title: item.title, link: item.link }, ...alsoSeen].slice(0, ALSO_SEEN_MAX);
  getGovernanceStorage().write('featureWatchEvidence', (db) => {
    db.prepare('UPDATE solomon_feature_watch_asks SET evidenceCount = evidenceCount + 1, payloadJson = ?, updatedAt = ? WHERE askId = ?')
      .run(JSON.stringify({ ...payload, alsoSeen: next }), now, String(row.askId));
  });
}

/** Keep at most MAX_PENDING on screen: the best QUEUED ask steps up as each one is decided. */
function promoteQueued(now: Date): string[] {
  const raised: string[] = [];
  for (;;) {
    const pending = Number(getGovernanceStorage().read('featureWatchPendingCount', (db) => (db.prepare("SELECT COUNT(*) AS n FROM solomon_feature_watch_asks WHERE state = 'PENDING'").get() as Row).n));
    if (pending >= MAX_PENDING) break;
    const next = getGovernanceStorage().read('featureWatchNextQueued', (db) => db.prepare(
      "SELECT * FROM solomon_feature_watch_asks WHERE state = 'QUEUED' ORDER BY priority ASC, evidenceCount DESC, createdAt ASC LIMIT 1",
    ).get() as Row | undefined);
    if (!next) break;
    const at = now.toISOString();
    const changed = getGovernanceStorage().write('featureWatchRaise', (db) => Number(db.prepare(
      "UPDATE solomon_feature_watch_asks SET state = 'PENDING', raisedAt = ?, updatedAt = ? WHERE askId = ? AND state = 'QUEUED'",
    ).run(at, at, String(next.askId)).changes ?? 0));
    if (!changed) continue;
    const ask = mapAsk({ ...next, state: 'PENDING', raisedAt: at });
    appendAuditEvent({
      tenantId: LOCAL_PRIMARY_TENANT, userId: SYSTEM_ACTOR, mutationType: FEATURE_WATCH_AUDIT.asked, entityType: AUDIT_ENTITY, entityId: ask.gapKey, operation: FEATURE_WATCH_AUDIT.asked,
      payload: { askId: ask.askId, gapKey: ask.gapKey, coverage: ask.coverage, vendor: ask.launch.vendor, sourceId: ask.launch.sourceId, link: ask.launch.link, wiring: ask.build.wiring, acquisitionStarted: false },
    });
    raised.push(ask.gapKey);
    emitAskRaised(ask);
  }
  return raised;
}

function pruneItems(): void {
  getGovernanceStorage().write('featureWatchPrune', (db) => {
    db.prepare(`DELETE FROM solomon_feature_watch_items WHERE itemId IN (
      SELECT itemId FROM solomon_feature_watch_items
      WHERE itemId NOT IN (SELECT primaryItemId FROM solomon_feature_watch_asks)
      ORDER BY firstSeenAt DESC LIMIT -1 OFFSET ?)`).run(ITEM_RETENTION);
  });
}

// ── Decisions ────────────────────────────────────────────────────────────────────────────────────────

export class FeatureWatchDecisionError extends Error {
  constructor(public readonly code: 'NOT_FOUND' | 'INVALID_DECISION' | 'STATE_CONFLICT' | 'PROPOSAL_FAILED', message: string) {
    super(message);
  }
}

export interface FeatureWatchDecisionResult {
  ask: FeatureWatchAsk;
  /** True when the ask was already in the asked-for state (an idempotent repeat). */
  alreadyDecided: boolean;
  proposal?: Pick<GovernedBuildProposal, 'summary' | 'licenceClass' | 'ownerTapReasons' | 'runsLocal' | 'externalDependencies' | 'blockedReason'>;
  /** One sentence for the card: what happens next. */
  plain: string;
}

const COMPLEXITY_FOR_EFFORT: Record<string, CapabilityComplexity> = { S: 'LOW', M: 'MEDIUM', L: 'HIGH', XL: 'HIGH' };

/** The neutral resource handed to the proposal engine: every field is Solomon-owned (entry + fixed family token). */
export function featureWatchResource(ask: FeatureWatchAsk, entry: FeatureCapability): DiscoveredResource {
  const capability = ask.title.startsWith('Open weights · ')
    ? `${ask.title.slice('Open weights · '.length)} open-weights model on the local model ladder`
    : entry.title;
  return {
    id: `feature-watch:${ask.gapKey}`,
    name: ask.title,
    kind: entry.kind,
    capabilities: [capability],
    license: entry.build?.candidates[0]?.license ?? null,
    auth: 'none',
    hardware: { requiresCuda: entry.build?.requiresCuda === true },
    description: entry.build?.plan ?? entry.label,
    acceptanceProof: entry.build?.acceptance,
    heavyweight: entry.build?.heavyweight === true,
  };
}

function audit(tenantId: string, actorId: string, type: string, ask: FeatureWatchAsk, extra: Record<string, unknown> = {}): void {
  appendAuditEvent({
    tenantId, userId: actorId, mutationType: type, entityType: AUDIT_ENTITY, entityId: ask.gapKey, operation: type,
    payload: { askId: ask.askId, gapKey: ask.gapKey, from: ask.state, acquisitionStarted: false, ...extra },
  });
}

function transition(askId: string, from: AskState[], to: AskState, actorId: string, tenantId: string, at: string): boolean {
  return getGovernanceStorage().write('featureWatchTransition', (db) => Number(db.prepare(
    `UPDATE solomon_feature_watch_asks SET state = ?, previousState = state, decidedAt = ?, decidedBy = ?, decisionTenantId = ?, updatedAt = ?
     WHERE askId = ? AND state IN (${from.map(() => '?').join(',')})`,
  ).run(to, at, actorId, tenantId, at, askId, ...from).changes ?? 0) === 1);
}

export function decideFeatureWatchAsk(input: { askId: string; decision: FeatureWatchDecision; actorId: string; tenantId: string; now?: Date }): FeatureWatchDecisionResult {
  ensureFeatureWatchSchema();
  recoverInterruptedApprovals();
  const askId = String(input.askId ?? '').trim();
  const actorId = String(input.actorId ?? '').trim();
  const tenantId = String(input.tenantId ?? '').trim();
  if (!actorId || !tenantId) throw new FeatureWatchDecisionError('INVALID_DECISION', 'An accountable actor and tenant are required.');
  const row = askRow(askId);
  if (!row) throw new FeatureWatchDecisionError('NOT_FOUND', 'No such feature-watch ask.');
  const ask = mapAsk(row);
  const at = (input.now ?? new Date()).toISOString();

  let result: FeatureWatchDecisionResult;
  switch (input.decision) {
    case 'approve': result = approve(ask, actorId, tenantId, at); break;
    case 'decline':
      if (ask.state === 'DECLINED') { result = { ask, alreadyDecided: true, plain: 'Already declined. It will not be asked again.' }; break; }
      if (!transition(askId, ['PENDING', 'QUEUED', 'LATER'], 'DECLINED', actorId, tenantId, at)) throw conflict(ask, 'decline');
      audit(tenantId, actorId, FEATURE_WATCH_AUDIT.declined, ask);
      result = { ask: getFeatureWatchAsk(askId)!, alreadyDecided: false, plain: 'Declined. Solomon will not ask about this again.' };
      break;
    case 'later':
      if (ask.state === 'LATER') { result = { ask, alreadyDecided: true, plain: 'Already saved for later.' }; break; }
      if (!transition(askId, ['PENDING', 'QUEUED'], 'LATER', actorId, tenantId, at)) throw conflict(ask, 'save for later');
      audit(tenantId, actorId, FEATURE_WATCH_AUDIT.later, ask);
      result = { ask: getFeatureWatchAsk(askId)!, alreadyDecided: false, plain: 'Saved for later. It stays on your list and will not be asked again on its own.' };
      break;
    case 'reopen':
      if (ask.state === 'PENDING') { result = { ask, alreadyDecided: true, plain: 'It is already open.' }; break; }
      if (!getGovernanceStorage().write('featureWatchReopen', (db) => Number(db.prepare(
        "UPDATE solomon_feature_watch_asks SET state = 'PENDING', previousState = state, raisedAt = ?, decidedAt = '', decidedBy = '', updatedAt = ? WHERE askId = ? AND state IN ('LATER','DECLINED')",
      ).run(at, at, askId).changes ?? 0) === 1)) throw conflict(ask, 'reopen');
      audit(tenantId, actorId, FEATURE_WATCH_AUDIT.reopened, ask);
      result = { ask: getFeatureWatchAsk(askId)!, alreadyDecided: false, plain: 'Back on screen.' };
      break;
    default:
      throw new FeatureWatchDecisionError('INVALID_DECISION', 'decision must be approve | decline | later | reopen.');
  }
  if (!result.alreadyDecided) {
    promoteQueued(input.now ?? new Date());
    emitChanged();
  }
  return result;
}

function conflict(ask: FeatureWatchAsk, verb: string): FeatureWatchDecisionError {
  return new FeatureWatchDecisionError('STATE_CONFLICT', `Cannot ${verb} an ask that is ${ask.state.toLowerCase()}.`);
}

/**
 * The neutral resource for a capability-gap ask: Solomon-owned labels from the need, structured fields from the
 * shortlist's top candidate. The candidate is unresearched and untrialled, and discovery checked no advisories,
 * so they are marked unchecked — treated as open — and the proposal waits on the owner (YELLOW at least; RED
 * when the need's wiring touches messages, money, logins or customer data). Nothing found → a native build.
 */
export function capabilityGapResource(ask: Pick<FeatureWatchAsk, 'shortlist'>, need: CapabilityNeed, now: Date): DiscoveredResource {
  const top = ask.shortlist?.candidates[0] ?? null;
  const base = { name: need.title, kind: 'tool' as const, capabilities: [need.capability], auth: 'none' as const, acceptanceProof: need.acceptance };
  if (!top) return { ...base, id: `capability-gap:${need.key}`, license: null, description: `Native clean-room build: ${need.capability}` };
  return {
    ...base,
    id: `capability-gap:${need.key}:${top.fullName}`,
    license: top.spdx,
    description: `${need.capability}, starting from an open-source candidate found by a GitHub search (not yet researched or trialled)`,
    activity: { pushedAt: top.pushedAt, archived: false, monthsSincePush: monthsSincePush(top.pushedAt, now) ?? 0, inactive: false },
    advisories: [{
      id: UNCHECKED_GITHUB_ADVISORIES,
      severity: 'unknown',
      summary: 'Advisories were not checked at discovery; treated as open until research checks them or the owner taps.',
      url: `https://github.com/${top.fullName}/security/advisories`,
      source: 'github',
    }],
  };
}

interface ApprovalPlan { resource: DiscoveredResource; wiring: SensitiveWiring[]; title: string; complexity: CapabilityComplexity }

function approvalPlanFor(ask: FeatureWatchAsk, now: Date): ApprovalPlan {
  if (ask.origin === 'capability-gap') {
    const need = capabilityNeedForKey(ask.shortlist?.needKey ?? ask.gapKey.replace(/^capability-gap:/, ''));
    if (!need) throw new FeatureWatchDecisionError('PROPOSAL_FAILED', `No capability need is registered for ${ask.gapKey}.`);
    return { resource: capabilityGapResource(ask, need, now), wiring: [...need.wiring], title: `Capability gap: ${need.title}`, complexity: 'MEDIUM' };
  }
  const entry = featureCapability(ask.entryKey);
  if (!entry || !entry.build) throw new FeatureWatchDecisionError('PROPOSAL_FAILED', `No build plan is registered for ${ask.entryKey}.`);
  return {
    resource: featureWatchResource(ask, entry),
    wiring: [...entry.build.wiring],
    title: `Feature watch: ${ask.title}`,
    complexity: COMPLEXITY_FOR_EFFORT[entry.build.effort.size] ?? 'MEDIUM',
  };
}

function approve(ask: FeatureWatchAsk, actorId: string, tenantId: string, at: string): FeatureWatchDecisionResult {
  if (ask.state === 'APPROVED') {
    return { ask, alreadyDecided: true, plain: ask.decision?.lifecycle?.nextGate ?? 'Already approved.' };
  }
  const plan = approvalPlanFor(ask, new Date(at));
  if (!transition(ask.askId, ['PENDING', 'LATER', 'DECLINED', 'QUEUED'], 'APPROVING', actorId, tenantId, at)) throw conflict(ask, 'approve');
  try {
    const resource = plan.resource;
    const proposal = buildGovernedProposal(resource, { registeredSkillIds: [], hasCuda: false });
    const structured = structuredCapabilityRequest(resource, proposal, { wiring: plan.wiring });
    const lifecycle = enterKingmakerLifecycle({
      tenantId,
      title: plan.title,
      requestPlain: structured.requestPlain,
      requesterUserId: SYSTEM_ACTOR, // Solomon raised it; the owner stays the distinct approver for every later gate
      dependenciesRemaining: proposal.externalDependencies.length,
      complexity: plan.complexity,
      structuredRiskFloor: structured.structuredRiskFloor,
    });
    getGovernanceStorage().write('featureWatchApproved', (db) => {
      db.prepare(`UPDATE solomon_feature_watch_asks SET state = 'APPROVED', lifecycleId = ?, riskClass = ?, lifecycleStage = ?, proposalJson = ?, updatedAt = ? WHERE askId = ? AND state = 'APPROVING'`)
        .run(lifecycle.lifecycle.lifecycleId, lifecycle.riskClass, lifecycle.lifecycle.stage, JSON.stringify(proposal), at, ask.askId);
    });
    audit(tenantId, actorId, FEATURE_WATCH_AUDIT.approved, ask, {
      lifecycleId: lifecycle.lifecycle.lifecycleId, riskClass: lifecycle.riskClass, stage: lifecycle.lifecycle.stage,
      riskFloor: structured.structuredRiskFloor, ownerTapReasons: proposal.ownerTapReasons, wiring: plan.wiring, origin: ask.origin ?? 'feature-watch',
    });
    const next = getFeatureWatchAsk(ask.askId)!;
    return {
      ask: next,
      alreadyDecided: false,
      proposal: {
        summary: proposal.summary, licenceClass: proposal.licenceClass, ownerTapReasons: proposal.ownerTapReasons,
        runsLocal: proposal.runsLocal, externalDependencies: proposal.externalDependencies, blockedReason: proposal.blockedReason,
      },
      plain: next.decision?.lifecycle?.nextGate ?? 'Proposed.',
    };
  } catch (error) {
    getGovernanceStorage().write('featureWatchApproveRevert', (db) => {
      db.prepare("UPDATE solomon_feature_watch_asks SET state = previousState, decidedAt = '', decidedBy = '', updatedAt = ? WHERE askId = ? AND state = 'APPROVING'").run(at, ask.askId);
    });
    const message = error instanceof Error ? error.message : String(error);
    audit(tenantId, actorId, FEATURE_WATCH_AUDIT.approveFailed, ask, { error: message.slice(0, 300) });
    throw new FeatureWatchDecisionError('PROPOSAL_FAILED', message);
  }
}

// ── The spoken line: said once, by one window ────────────────────────────────────────────────────────

/** Marks raised asks as announced; returns only the ones THIS call claimed, so exactly one window speaks. */
export function claimFeatureWatchAnnouncements(askIds: string[], now: Date = new Date()): FeatureWatchAsk[] {
  ensureFeatureWatchSchema();
  const claimed: FeatureWatchAsk[] = [];
  for (const id of [...new Set(askIds.map((v) => String(v ?? '').trim()).filter(Boolean))].slice(0, MAX_PENDING * 2)) {
    const changed = getGovernanceStorage().write('featureWatchAnnounce', (db) => Number(db.prepare(
      "UPDATE solomon_feature_watch_asks SET announcedAt = ? WHERE askId = ? AND state = 'PENDING' AND announcedAt = ''",
    ).run(now.toISOString(), id).changes ?? 0));
    if (changed) { claimed.push(getFeatureWatchAsk(id)!); noteAskOffered(id, now.getTime()); }
  }
  if (claimed.length) emitChanged();
  return claimed;
}

/** One line for whatever was just claimed: the ask's own line, or a count when several land together. */
export function announcementLine(claimed: FeatureWatchAsk[], display: boolean = displaySurfaceAttached()): string | null {
  if (!claimed.length) return null;
  // With no window (Sol Ghost) nothing is "on screen": the line asks for the spoken answer instead (askVoiceLine).
  if (claimed.length === 1) return askVoiceLine(claimed[0]!, display);
  if (claimed.every((a) => a.origin === 'capability-gap')) {
    return display
      ? `I looked on GitHub for ${claimed.length} things you asked for that I can't do yet. What I found is on screen.`
      : `I looked on GitHub for ${claimed.length} things you asked for that I can't do yet: ${claimed.slice(0, 3).map((a) => a.title).join('; ')}. Say yes to propose them, or not now.`;
  }
  return `${claimed.length} new things I'd like to build, from ${[...new Set(claimed.map((a) => a.origin === 'capability-gap' ? 'your own requests' : a.launch.vendor === 'open-source' ? 'open source' : a.launch.vendorName))].join(' and ')}.${display ? " They're on screen." : ` ${claimed.slice(0, 3).map((a) => a.title).join('; ')}. Say yes to propose them, or not now.`}`;
}

// ── Snapshot ─────────────────────────────────────────────────────────────────────────────────────────

export function getFeatureWatchSnapshot(): FeatureWatchSnapshot {
  ensureFeatureWatchSchema();
  const asks = listFeatureWatchAsks();
  const lastRunAt = readMeta('lastRunAt');
  const disabledReason = featureWatchDisabledReason();
  const sources = getGovernanceStorage().read('featureWatchSources', (db) => db.prepare('SELECT * FROM solomon_feature_watch_sources ORDER BY sourceId').all() as Row[])
    .map((r) => ({ sourceId: String(r.sourceId), vendorName: String(r.vendorName), status: String(r.status) as FeatureWatchSourceStatus['status'], reason: String(r.reason ?? ''), itemsSeen: Number(r.itemsSeen ?? 0), checkedAt: String(r.checkedAt) }));
  const byDecided = (a: FeatureWatchAsk, b: FeatureWatchAsk) => String(b.decision?.at ?? '').localeCompare(String(a.decision?.at ?? ''));
  return {
    schema: 'feature-watch-v1',
    enabled: disabledReason === null,
    disabledReason,
    running: isFeatureWatchRunning(),
    lastRunAt,
    nextRunAt: scheduledFor,
    voiceLine: voiceLineEnabled(),
    pending: asks.filter((a) => a.state === 'PENDING' || a.state === 'APPROVING'),
    queued: asks.filter((a) => a.state === 'QUEUED').length,
    later: asks.filter((a) => a.state === 'LATER').sort(byDecided),
    recent: asks.filter((a) => a.state === 'APPROVED' || a.state === 'DECLINED').sort(byDecided).slice(0, 5),
    sources,
    lastRun: parseJson<FeatureWatchRunSummary | null>(readMeta('lastRun'), null),
  };
}

// ── Scheduler (server-side timer; persisted lastRunAt survives restarts) ─────────────────────────────

let timer: ReturnType<typeof setTimeout> | null = null;
let scheduledFor: string | null = null;

export function startFeatureWatchScheduler(options: { launchDelayMs?: number; env?: NodeJS.ProcessEnv } = {}): { started: boolean; reason: string | null } {
  const env = options.env ?? process.env;
  const disabled = featureWatchDisabledReason(env);
  if (disabled) {
    logger.info('feature-watch', 'Feature watch is off', { reason: disabled });
    return { started: false, reason: disabled };
  }
  stopFeatureWatchScheduler();
  const launchDelay = Math.max(0, options.launchDelayMs ?? (Number(env.SOLOMON_FEATURE_WATCH_LAUNCH_DELAY_MS) || 180_000));
  const every = intervalMs(env);
  let lastRunAt: number | null = null;
  try {
    ensureFeatureWatchSchema();
    const raw = readMeta('lastRunAt');
    lastRunAt = raw ? Date.parse(raw) : null;
  } catch { /* storage not ready: run after the launch delay */ }
  const due = lastRunAt && Number.isFinite(lastRunAt) ? lastRunAt + every : 0;
  const schedule = (delay: number, trigger: 'launch' | 'schedule') => {
    scheduledFor = new Date(Date.now() + delay).toISOString();
    timer = setTimeout(() => {
      timer = null;
      void runFeatureWatch({ trigger }).catch((error) => {
        logger.warn('feature-watch', 'Feature watch run failed', { error: error instanceof Error ? error.message : String(error) });
      }).finally(() => { if (!featureWatchDisabledReason(env)) schedule(every, 'schedule'); });
    }, delay);
    timer.unref?.();
  };
  // Launch: never before the launch delay (voice and the first conversation win), never before it is due.
  schedule(Math.max(launchDelay, due - Date.now()), due && due > Date.now() ? 'schedule' : 'launch');
  return { started: true, reason: null };
}

export function stopFeatureWatchScheduler(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  scheduledFor = null;
}

/** Test seam: forget the cached schema flag (a fresh database in the same process). */
export function __resetFeatureWatchForTests(): void {
  schemaReady = false;
  stopFeatureWatchScheduler();
  listeners.clear();
  askListeners.clear();
}
