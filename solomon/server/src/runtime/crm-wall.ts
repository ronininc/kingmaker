// THE CRM COMMAND WALL — the idle/sleep surface's data spine ([[tss-solomon-state-machine-ux]]).
// A Palantir-style ops map of the operator's REAL merchants, each pin carrying Cooper's color
// code derived DETERMINISTICALLY from stored signals — never a model claim, never fabricated:
//   white  = quiet (ACTIVE, nothing flagged)
//   yellow = attention (ONBOARDING, or connector roles still SETUP_REQUIRED)
//   orange = degraded (a DEGRADED binding, or a waitlist guest stuck WAITING too long)
//   red    = failure (account or any binding SUSPENDED)
// Every non-white pin names its reasons, so the wall never asks to be trusted — only read.
// The wall is SILENT by doctrine: this module only composes data; narration is never triggered
// by its presence on screen.

import { getGovernanceStorage } from '../storage/db.js';
import { listRecentCommsEvents, getCommsActivityCounts, visitUnreportedCommsWork } from './comms-ledger.js';
import { listMerchantWallAccounts, listApplicableMerchantBindings, recordMerchantConnectorProof, setMerchantConnectorBindingObservedStatus } from './merchant-portfolio.js';
import { countCrmCustomers, getCrmCoreSnapshot } from './crm-core.js';
import { listLoginPortalSessions, type PortalSessionState } from './governed-browser-write-runtime.js';
import { LOGIN_PORTAL_ADAPTERS } from '../connectors/login-portal-registry.js';
import { getGoogleWorkspaceVaultStatus } from './google-workspace-readonly-auth.js';
import { normalizeTenantId } from './tenant-context.js';
import { logger } from '../utils/logging.js';

export type CooperState = 'white' | 'yellow' | 'orange' | 'red';

export interface CrmWallMerchant {
  merchantId: string;
  name: string;
  status: string;            // ONBOARDING | ACTIVE | SUSPENDED | ARCHIVED
  city: string | null;
  latitude: number | null;
  longitude: number | null;
  cooper: CooperState;
  reasons: string[];         // why this pin is not white — real signals, named
  bindings: Array<{ connectorId: string; role: string; status: string }>;
  lastActivityAt: string | null;
  /** LAST-KNOWN TODOS — derived ONLY from real stores (unreported/queued comms-ledger events
   *  and CRM active-queue entries) whose contact/thread NAME-ties to this merchant. Where no
   *  linkage exists this is empty and the card says "no todos on record" — never fabricated. */
  todos: string[];
  /** ACTIVE JOB = work in flight, honestly derived: this merchant has named reasons or
   *  tied todos. Not a job "type" — the wall does not invent taxonomy the data lacks. */
  activeJob: boolean;
}

export interface CrmWallFeedItem {
  at: string;
  kind: 'crm' | 'queue' | 'message' | 'store' | 'comms';
  line: string;
}

export interface CrmWallSnapshot {
  generatedAt: string;
  /** Next recorded time boundary that changes this view; no safety refresh. */
  nextChangeAt: number | null;
  merchants: CrmWallMerchant[];
  counts: Record<CooperState, number>;
  feed: CrmWallFeedItem[];
  /** LIVE RESULTANTS — recomputed from the real stores on every composition, never cached
   *  constants: the wall is dictated by the data, and these move the moment the data does. */
  resultants: {
    crmCustomers: number;
    queueWaiting: number;
    commsEventsToday: number;
    acksQueued: number;
    portalSessionsLive: number;
  };
  /** Honest emptiness: when the registry holds no merchants the wall says so instead of inventing pins. */
  empty: boolean;
}

// Phoenix-metro city registry — fixed, deterministic, city-level only.
export const METRO_CITIES: Record<string, { latitude: number; longitude: number }> = {
  Phoenix: { latitude: 33.4484, longitude: -112.074 },
  Mesa: { latitude: 33.4152, longitude: -111.8315 },
  Gilbert: { latitude: 33.3528, longitude: -111.789 },
  Goodyear: { latitude: 33.4353, longitude: -112.3576 },
  Scottsdale: { latitude: 33.4942, longitude: -111.9261 },
  Tempe: { latitude: 33.4255, longitude: -111.94 },
  Chandler: { latitude: 33.3062, longitude: -111.8413 },
  Glendale: { latitude: 33.5387, longitude: -112.186 },
  Peoria: { latitude: 33.5806, longitude: -112.2374 },
};

/** Deterministic per-merchant spread inside a city so co-located pins never stack, derived from
 *  the merchant id — stable across renders, labeled city-level. Ring placement (angle + radius
 *  from the id hash) reads as a constellation around the city instead of a smear. */
function citySpread(merchantId: string): { dLat: number; dLon: number } {
  let hash = 0;
  for (const ch of merchantId) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  const angle = ((hash % 360) * Math.PI) / 180;
  const radius = 0.03 + ((hash >>> 9) % 20) * 0.0022; // 0.03°–0.074° from the anchor
  return { dLat: Math.sin(angle) * radius, dLon: Math.cos(angle) * radius * 1.25 };
}

/** Place (or move) a merchant's pin — city-level, from the fixed metro registry only. */
export function setMerchantWallPin(tenantIdValue: string, merchantId: string, city: string): void {
  const tenantId = normalizeTenantId(tenantIdValue);
  const base = METRO_CITIES[city];
  if (!base) throw new Error(`CRM_WALL_UNKNOWN_CITY:${city}`);
  const { dLat, dLon } = citySpread(merchantId);
  const timestamp = new Date().toISOString();
  getGovernanceStorage().write('crmWall.setPin', (db) => {
    db.prepare(`INSERT INTO crm_wall_pins (tenantId, merchantId, city, latitude, longitude, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(tenantId, merchantId) DO UPDATE SET city=excluded.city, latitude=excluded.latitude, longitude=excluded.longitude, updatedAt=excluded.updatedAt`)
      .run(tenantId, merchantId, city, base.latitude + dLat, base.longitude + dLon, timestamp, timestamp);
  });
}

const QUEUE_STUCK_MINUTES = 30;

const WALL_SYNC_ACTOR = 'crm-wall-health-sync';
const PORTAL_CONNECTORS = new Set(Object.keys(LOGIN_PORTAL_ADAPTERS));
const GOOGLE_CONNECTORS = new Set(['gmail', 'google_calendar', 'google_contacts', 'google_drive', 'google_docs', 'google_sheets', 'google_chat']);

/** CONNECTOR HEALTH → BINDING STATUS (the previously-dead seam, now alive). Derives each
 *  binding's observed status from LIVE signals — portal sessions for the login-portal
 *  providers, the OAuth vault for the Google family — and writes it through the governed
 *  portfolio writers ONLY when it changed (the audit ledger records changes, not polling).
 *  A LIVE portal session IS the live-resource proof (the operator signed in and the watcher
 *  verified authentication on the real site) → PROVEN via the proof recorder. A previously
 *  proven binding whose session died → DEGRADED. Google tokens vaulted+validated → TOKEN_READY
 *  (the readiness doctrine: token issuance is never PROVEN). Fail-open per binding. */
function syncBindingHealth(
  tenantId: string,
  binding: { bindingId?: string; id?: string; connectorId: string; connectionId: string; status: string },
  portalByKey: Map<string, PortalSessionState>,
  googleTokenReady: boolean | null,
): string {
  const bindingId = String(binding.bindingId ?? binding.id ?? '');
  if (!bindingId || binding.status === 'SUSPENDED') return binding.status;
  try {
    if (PORTAL_CONNECTORS.has(binding.connectorId)) {
      const session = portalByKey.get(`${binding.connectorId}:${binding.connectionId}`);
      if (session?.status === 'LIVE' && binding.status !== 'PROVEN') {
        recordMerchantConnectorProof({
          tenantId, bindingId, actorId: WALL_SYNC_ACTOR,
          proofReference: `login-portal-session:${binding.connectorId}:${binding.connectionId}:${session.authenticatedAt ?? 'live'}`,
          liveResourceConnectionVerified: true,
        });
        return 'PROVEN';
      }
      if (binding.status === 'PROVEN' && session?.status !== 'LIVE') {
        setMerchantConnectorBindingObservedStatus({
          tenantId, bindingId, actorId: WALL_SYNC_ACTOR, status: 'DEGRADED',
          reason: `portal session ${session?.status ?? 'GONE'} — sign in again to restore`,
        });
        return 'DEGRADED';
      }
      return binding.status;
    }
    if (GOOGLE_CONNECTORS.has(binding.connectorId) && googleTokenReady !== null) {
      if (googleTokenReady && binding.status === 'SETUP_REQUIRED') {
        setMerchantConnectorBindingObservedStatus({ tenantId, bindingId, actorId: WALL_SYNC_ACTOR, status: 'TOKEN_READY', reason: 'Google OAuth token vaulted and validated' });
        return 'TOKEN_READY';
      }
      if (!googleTokenReady && (binding.status === 'TOKEN_READY' || binding.status === 'PROVEN')) {
        setMerchantConnectorBindingObservedStatus({ tenantId, bindingId, actorId: WALL_SYNC_ACTOR, status: 'DEGRADED', reason: 'Google OAuth token missing or invalid — reconnect' });
        return 'DEGRADED';
      }
    }
  } catch (error) {
    logger.warn('crm-wall', `binding health sync failed for ${bindingId}`, { error: error instanceof Error ? error.message : String(error) });
  }
  return binding.status;
}

// ── Todo linkage ────────────────────────────────────────────────────────────────────────
/** Normalize for name-tying: lowercase alphanumerics only, so "Long Wong's 28th" ties to
 *  "long wongs 28th street". Conservative on purpose — a short (<4 char) token never ties. */
function normalizeForTie(value: string | null | undefined): string {
  return (value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** True when any candidate string name-ties to the merchant (containment either way). This
 *  is the ONLY linkage the stores support today (comms events carry no merchantId), and it
 *  is stated as such — no tie means NO todo, never a guessed one. */
function tiesToMerchant(merchantName: string, candidates: Array<string | null | undefined>): boolean {
  const merchant = normalizeForTie(merchantName);
  if (merchant.length < 4) return false;
  for (const candidate of candidates) {
    const normalized = normalizeForTie(candidate);
    if (normalized.length < 4) continue;
    if (normalized.includes(merchant) || merchant.includes(normalized)) return true;
  }
  return false;
}

const MAX_TODOS_PER_MERCHANT = 6;

/** Compose the last-known todos for one merchant from REAL open work only:
 *  comms-ledger events not yet REPORTED (queued acks, unanswered inbound, failed acks) and
 *  CRM active-queue guests still WAITING/READY — each name-tied to this merchant. */
function todosForMerchant(
  merchantName: string,
  commsTodos: string[],
  activeQueue: Array<{ customerName: string; status: string; elapsedMinutes: number }>,
): string[] {
  const todos = [...commsTodos];
  for (const entry of activeQueue) {
    if (todos.length >= MAX_TODOS_PER_MERCHANT) break;
    if (entry.status !== 'WAITING' && entry.status !== 'READY') continue;
    if (!tiesToMerchant(merchantName, [entry.customerName])) continue;
    todos.push(`queue: ${entry.customerName || 'a guest'} ${entry.status} ${entry.elapsedMinutes}m`);
  }
  return todos.slice(0, MAX_TODOS_PER_MERCHANT);
}

function cooperFor(
  status: string,
  bindings: Array<{ connectorId: string; role: string; status: string }>,
  stuckQueueLines: string[],
): { cooper: CooperState; reasons: string[] } {
  const reasons: string[] = [];
  if (status === 'SUSPENDED') reasons.push('account SUSPENDED');
  for (const binding of bindings) {
    if (binding.status === 'SUSPENDED') reasons.push(`${binding.connectorId} (${binding.role}) SUSPENDED`);
  }
  if (reasons.length > 0) return { cooper: 'red', reasons };

  for (const binding of bindings) {
    if (binding.status === 'DEGRADED') reasons.push(`${binding.connectorId} (${binding.role}) degraded`);
  }
  reasons.push(...stuckQueueLines);
  if (reasons.length > 0) return { cooper: 'orange', reasons };

  if (status === 'ONBOARDING') reasons.push('onboarding — not live yet');
  for (const binding of bindings) {
    if (binding.status === 'SETUP_REQUIRED') reasons.push(`${binding.connectorId} (${binding.role}) setup required`);
  }
  if (reasons.length > 0) return { cooper: 'yellow', reasons };

  return { cooper: 'white', reasons: [] };
}

export function composeCrmWall(tenantIdValue: string): CrmWallSnapshot {
  const tenantId = normalizeTenantId(tenantIdValue);
  const now = Date.now();
  const generatedAt = new Date(now).toISOString();
  let nextChangeAt: number | null = null;
  const boundary = (time: number) => {
    if (Number.isFinite(time) && time > now) nextChangeAt = nextChangeAt === null ? time : Math.min(nextChangeAt, time);
  };

  const accounts = listMerchantWallAccounts(tenantId);
  const pins = getGovernanceStorage().read('crmWall.listPins', (db) =>
    db.prepare('SELECT merchantId, city, latitude, longitude FROM crm_wall_pins WHERE tenantId = ?').all(tenantId) as Array<{ merchantId: string; city: string; latitude: number; longitude: number }>);
  const pinByMerchant = new Map(pins.map((pin) => [pin.merchantId, pin]));

  // CRM signals ride the wall: stuck waitlist guests raise ORANGE, recent history feeds the rail.
  // The CRM store is tenant-level (not yet per-merchant), so queue alarms attach to the wall's
  // feed and to EVERY merchant only when they can be tied by location — today: feed-level only.
  let crmFeed: CrmWallFeedItem[] = [];
  const stuckQueueLines: string[] = [];
  let crmCustomers = 0;
  let queueWaiting = 0;
  let queueForTies: Array<{ customerName: string; status: string; elapsedMinutes: number }> = [];
  try {
    const snapshot = getCrmCoreSnapshot(tenantId);
    crmCustomers = countCrmCustomers(tenantId);
    queueWaiting = snapshot.activeQueue.filter((entry) => entry.status === 'WAITING').length;
    queueForTies = snapshot.activeQueue.map((entry) => ({
      customerName: entry.customerName,
      status: entry.status,
      elapsedMinutes: entry.elapsedMinutes,
    }));
    for (const entry of snapshot.activeQueue) {
      const joined = Date.parse(entry.joinedAt);
      // Queue labels advance at their own elapsed-minute boundary, not a periodic read.
      if (entry.status === 'WAITING' || entry.status === 'READY') boundary(joined + (Math.floor((now - joined) / 60_000 + 0.5) + 0.5) * 60_000);
      if (entry.status === 'WAITING') boundary(joined + QUEUE_STUCK_MINUTES * 60_000 + 1);
      if (entry.status === 'WAITING' && now - Date.parse(entry.joinedAt) > QUEUE_STUCK_MINUTES * 60_000) {
        stuckQueueLines.push(`${entry.customerName || 'a guest'} waiting ${Math.round((now - Date.parse(entry.joinedAt)) / 60_000)}m`);
      }
    }
    crmFeed = [
      ...snapshot.history.slice(0, 10).map((event) => ({ at: event.createdAt, kind: 'crm' as const, line: event.summary })),
      ...snapshot.recentMessages.slice(0, 6).map((message) => ({ at: message.createdAt, kind: 'message' as const, line: `${message.templateType} sent (${message.channel})` })),
    ];
  } catch (error) {
    logger.warn('crm-wall', 'CRM snapshot unavailable for the wall feed', { error: error instanceof Error ? error.message : String(error) });
  }

  // Live connector signals, read ONCE per wall composition (cheap enumerations, no browser work).
  let portalSessions: PortalSessionState[] = [];
  try {
    portalSessions = listLoginPortalSessions(tenantId, Object.values(LOGIN_PORTAL_ADAPTERS));
  } catch (error) {
    logger.warn('crm-wall', 'portal sessions unreadable for health sync', { error: error instanceof Error ? error.message : String(error) });
  }
  for (const session of portalSessions) if (session.expiresAt) boundary(Date.parse(session.expiresAt));
  const portalByKey = new Map(portalSessions.map((session) => [`${session.provider}:${session.account}`, session]));
  let googleTokenReady: boolean | null = null;
  try {
    googleTokenReady = getGoogleWorkspaceVaultStatus(tenantId).configured;
  } catch { googleTokenReady = null; }

  // Keep only six tasks per pin while visiting the complete tenant's open work.
  const commsTodos = new Map(accounts.map(account => [account.merchantId, [] as string[]]));
  try {
    if (accounts.length) visitUnreportedCommsWork(tenantId, (event) => {
      for (const account of accounts) {
        const todos = commsTodos.get(account.merchantId)!;
        if (todos.length >= MAX_TODOS_PER_MERCHANT || !tiesToMerchant(account.displayName, [event.contactLabel, event.contactHandle, event.threadKey])) continue;
        const who = event.contactLabel ?? event.contactHandle;
        if (event.state === 'ACK_QUEUED') todos.push(`send queued ${event.channel} ack to ${who}`);
        else if (event.state === 'ACK_FAILED') todos.push(`${event.channel} ack to ${who} FAILED — retry or send by hand`);
        else if (event.state === 'NEW' && event.direction === 'IN') todos.push(`unanswered ${event.channel} from ${who}: ${event.summary.slice(0, 70)}`);
      }
      return accounts.some(account => commsTodos.get(account.merchantId)!.length < MAX_TODOS_PER_MERCHANT);
    });
  } catch (error) {
    logger.warn('crm-wall', 'comms ledger unreadable for merchant todos', { error: error instanceof Error ? error.message : String(error) });
  }

  const merchants: CrmWallMerchant[] = accounts.map((account) => {
    let bindings: Array<{ connectorId: string; role: string; status: string }> = [];
    let rawBindings: Array<{ updatedAt?: string }> = [];
    try {
      const applicable = listApplicableMerchantBindings(tenantId, account.merchantId);
      rawBindings = applicable as Array<{ updatedAt?: string }>;
      bindings = applicable.map((binding) => ({
        connectorId: binding.connectorId,
        role: binding.role,
        status: syncBindingHealth(tenantId, binding as unknown as { bindingId?: string; id?: string; connectorId: string; connectionId: string; status: string }, portalByKey, googleTokenReady),
      }));
    } catch (error) {
      logger.warn('crm-wall', `bindings unreadable for ${account.merchantId}`, { error: error instanceof Error ? error.message : String(error) });
    }
    const pin = pinByMerchant.get(account.merchantId) ?? null;
    // Queue alarms are tenant-level today (see above) — they color the FEED, not every pin.
    const { cooper, reasons } = cooperFor(account.status, bindings, []);
    // LAST ACTIVITY IS A RESULTANT — the newest timestamp across every store that touches this
    // merchant (account writes, binding health transitions), never a frozen seed time.
    const lastActivityAt = [account.updatedAt, ...rawBindings.map((b) => b.updatedAt)]
      .filter((value): value is string => typeof value === 'string')
      .sort()
      .at(-1) ?? null;
    // DORMANCY IS DATA-DICTATED ATTENTION: an ACTIVE merchant with no recorded activity for 30+
    // days earns yellow — Cooper's "attention" from the data itself, not a stuck label.
    let effectiveCooper = cooper;
    const effectiveReasons = [...reasons];
    if (cooper === 'white' && lastActivityAt) {
      const activity = Date.parse(lastActivityAt);
      const dormantDays = Math.floor((now - activity) / 86_400_000);
      boundary(activity + Math.max(30, dormantDays + 1) * 86_400_000);
      if (dormantDays >= 30) {
        effectiveCooper = 'yellow';
        effectiveReasons.push(`dormant — no recorded activity in ${dormantDays}d`);
      }
    }
    const todos = todosForMerchant(account.displayName, commsTodos.get(account.merchantId)!, queueForTies);
    return {
      merchantId: account.merchantId,
      name: account.displayName,
      status: account.status,
      city: pin?.city ?? null,
      latitude: pin?.latitude ?? null,
      longitude: pin?.longitude ?? null,
      cooper: effectiveCooper,
      reasons: effectiveReasons,
      bindings,
      lastActivityAt,
      todos,
      activeJob: effectiveReasons.length > 0 || todos.length > 0,
    };
  });

  // Portal-session states ride the FEED too (already enumerated above for the health sync).
  const storeFeed: CrmWallFeedItem[] = portalSessions
    .filter((session) => session.status !== 'NONE')
    .map((session) => ({
      at: session.authenticatedAt ?? session.openedAt ?? generatedAt,
      kind: 'store' as const,
      line: `${session.provider} portal (${session.account}): ${session.status}${session.reason ? ` — ${session.reason}` : ''}`,
    }));

  const counts: Record<CooperState, number> = { white: 0, yellow: 0, orange: 0, red: 0 };
  for (const merchant of merchants) counts[merchant.cooper] += 1;
  if (stuckQueueLines.length > 0) {
    crmFeed.unshift(...stuckQueueLines.map((line) => ({ at: generatedAt, kind: 'queue' as const, line: `queue: ${line}` })));
  }

  // The autopilot's ledger rides the wall feed too — the wall reflects EVERYTHING the data holds.
  const dayAgo = new Date(now - 86_400_000).toISOString();
  let commsFeed: CrmWallFeedItem[] = [];
  let commsEventsToday = 0;
  let acksQueued = 0;
  try {
    const activity = getCommsActivityCounts(tenantId, dayAgo);
    if (activity.earliestReceivedAt) boundary(Date.parse(activity.earliestReceivedAt) + 86_400_000 + 1);
    commsEventsToday = activity.recentCount;
    acksQueued = activity.acksQueued;
    commsFeed = listRecentCommsEvents(tenantId, dayAgo, 10).map((event) => ({
      at: event.receivedAt,
      kind: 'comms' as const,
      line: `${event.channel} ${event.direction === 'IN' ? 'from' : 'to'} ${event.contactLabel ?? event.contactHandle}: ${event.summary.slice(0, 80)}`,
    }));
  } catch (error) {
    logger.warn('crm-wall', 'comms ledger unreadable for the wall feed', { error: error instanceof Error ? error.message : String(error) });
  }

  const feed = [...crmFeed, ...storeFeed, ...commsFeed]
    .sort((left, right) => right.at.localeCompare(left.at))
    .slice(0, 24);

  return {
    generatedAt,
    nextChangeAt,
    merchants,
    counts,
    feed,
    resultants: {
      crmCustomers,
      queueWaiting,
      commsEventsToday,
      acksQueued,
      portalSessionsLive: portalSessions.filter((session) => session.status === 'LIVE').length,
    },
    empty: merchants.length === 0,
  };
}
