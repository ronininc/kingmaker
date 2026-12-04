// YELP INBOUND WATCHER — a business-lead SOCIAL channel for the autopilot ([[tss-comms-autopilot-vision]]),
// mirroring the proven Instagram watcher. While armed it polls (~60s) the operator's LIVE governed
// Yelp for Business session with a READ-ONLY page evaluation (readThroughLivePortalPage — no reload
// per poll, navigation fenced to biz.yelp.com), enumerates UNREAD messaging/lead threads, and appends
// them to the SAME comms ledger the report reads. The first message of each NEW thread gets an interim
// ack DRAFTED and queued (ACK_QUEUED) — never auto-sent; release stays behind the operator's explicit
// command per the autonomy gate.
//
// Watermark-from-tip, adapted to the badge-style inbox: the thread list exposes unread state +
// previews, not message ids, so the watermark is a JSON map threadPath → signature of the last SEEN
// unread state. The FIRST poll baselines the currently-unread set WITHOUT ingesting it (the autopilot
// handles what arrives FROM NOW, never history); later polls ingest only threads whose unread
// signature changed. Honest idle: while the Yelp portal session is not LIVE, polls report
// connected:false with the portal's own named reason — no drift spam, no invention.

import { getPortalAdapter } from '../connectors/login-portal-registry.js';
import { listLoginPortalSessions, loginPortalSessionState, readThroughLivePortalPage, type PortalSessionState } from './governed-browser-write-runtime.js';
import { extractThreadRowsFromHtml, parseUnreadThreads, readYelpThreadListHtml, type YelpUnreadThread } from './yelp-web-dom.js';
import { appendCommsEvent, getCommsWatchState, setCommsWatchState } from './comms-ledger.js';
import { logger } from '../utils/logging.js';
import { startAdaptiveWatcher, type AdaptiveWatcherHandle } from './inbound-watcher-backoff.js';

const POLL_MS = 60_000;      // gentlest of the social watchers — Yelp for Business is a rate-sensitive portal
const SEEN_CAP = 400;

/** The interim acknowledgement drafted (NEVER auto-sent) for a new inbound Yelp lead/message thread. */
export function yelpInterimAckDraft(isGroup: boolean): string {
  return isGroup
    ? "Thanks for reaching out on Yelp — we've received this and someone from the team will follow up with you here shortly."
    : "Thanks for your message on Yelp — we've got it, and someone will follow up with you right here shortly.";
}

/** The one Yelp portal session that matters for this tenant: prefer LIVE, then a pending login, then
 *  whatever exists on disk — falling back to the 'default' account (Yelp for Business is one business
 *  account with no per-store domain, so 'default' is the normal key, exactly like Instagram). */
export function yelpPortalSessionState(tenantId: string): PortalSessionState {
  const adapter = getPortalAdapter('yelp');
  const sessions = adapter
    ? listLoginPortalSessions(tenantId, [adapter]).filter((session) => session.provider === 'yelp')
    : [];
  return sessions.find((session) => session.status === 'LIVE')
    ?? sessions.find((session) => session.status === 'AWAITING_LOGIN')
    ?? sessions[0]
    ?? loginPortalSessionState('yelp', tenantId, 'default');
}

// ── Watermark planning (pure — fixture-tested without a browser or DB) ─────────────────────
export interface YelpWatermark { v: 1; seen: Record<string, string> }

/** The stable thread key IS the /messaging/<id> or /leads/<id> path (never the display name). */
export function yelpThreadKey(thread: Pick<YelpUnreadThread, 'threadPath'>): string {
  return thread.threadPath;
}

/** Small stable signature of a thread's current unread state (title|preview). */
export function threadSignature(thread: YelpUnreadThread): string {
  const raw = `${thread.title}|${thread.preview}`;
  let h = 5381;
  for (let i = 0; i < raw.length; i++) h = ((h * 33) ^ raw.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

export interface PlannedYelpIngestion {
  baselined: boolean;
  ingest: Array<{ thread: YelpUnreadThread; threadKey: string; firstOfThread: boolean }>;
  nextWatermark: string;
}

export function planYelpIngestion(watermarkRaw: string | null, threads: YelpUnreadThread[]): PlannedYelpIngestion {
  let seen: Record<string, string> | null = null;
  if (watermarkRaw) {
    try {
      const parsed = JSON.parse(watermarkRaw) as YelpWatermark;
      if (parsed && parsed.v === 1 && parsed.seen && typeof parsed.seen === 'object') seen = { ...parsed.seen };
    } catch { seen = null; } // unreadable watermark → re-baseline (fail toward NOT ingesting history)
  }
  if (seen === null) {
    const seeded: Record<string, string> = {};
    for (const thread of threads) seeded[yelpThreadKey(thread)] = threadSignature(thread);
    return { baselined: true, ingest: [], nextWatermark: JSON.stringify({ v: 1, seen: seeded }) };
  }
  const next: Record<string, string> = { ...seen };
  const ingest: PlannedYelpIngestion['ingest'] = [];
  for (const thread of threads) {
    const threadKey = yelpThreadKey(thread);
    const signature = threadSignature(thread);
    if (seen[threadKey] === signature) continue; // same unread state we already ingested/baselined
    ingest.push({ thread, threadKey, firstOfThread: !(threadKey in seen) });
    next[threadKey] = signature;
  }
  const keys = Object.keys(next);
  if (keys.length > SEEN_CAP) for (const key of keys.slice(0, keys.length - SEEN_CAP)) delete next[key];
  return { baselined: false, ingest, nextWatermark: JSON.stringify({ v: 1, seen: next }) };
}

// ── The poll ────────────────────────────────────────────────────────────────────────────────
export interface YelpPollDeps {
  portalState?: (tenantId: string) => Pick<PortalSessionState, 'status' | 'account' | 'reason'>;
  readThreadListHtml?: (tenantId: string, account: string) => Promise<{ ok: boolean; html: string; reason: string }>;
  now?: () => string;
}

async function defaultReadThreadListHtml(tenantId: string, account: string): Promise<{ ok: boolean; html: string; reason: string }> {
  const adapter = getPortalAdapter('yelp');
  if (!adapter) return { ok: false, html: '', reason: 'YELP_DOM_DRIFT: the yelp portal adapter is not registered' };
  const read = await readThroughLivePortalPage<string>({
    provider: 'yelp', adapter, domain: '', account, tenantId,
    read: (page) => readYelpThreadListHtml(page),
  });
  if (!read.ok) return { ok: false, html: '', reason: read.reason };
  if (!read.data) return { ok: false, html: '', reason: 'YELP_DOM_DRIFT: inbox thread list returned no HTML — the page may still be loading or the container drifted' };
  return { ok: true, html: read.data, reason: '' };
}

/** One poll: read the inbox, ingest changed unread threads past the watermark. Exported for
 *  direct/probe use; `deps` lets fixtures stand in for the live portal + page. */
export async function pollYelpOnce(tenantId: string, deps: YelpPollDeps = {}): Promise<{ ingested: number; connected: boolean; detail?: string }> {
  const portal = (deps.portalState ?? yelpPortalSessionState)(tenantId);
  if (portal.status !== 'LIVE') return { ingested: 0, connected: false, detail: portal.reason };

  const read = await (deps.readThreadListHtml ?? defaultReadThreadListHtml)(tenantId, portal.account);
  if (!read.ok) {
    logger.warn('yelp-watcher', read.reason);
    return { ingested: 0, connected: true, detail: read.reason };
  }
  const { rows, drift: extractDrift } = extractThreadRowsFromHtml(read.html);
  const { threads, drift: parseDrift } = parseUnreadThreads(rows);
  const drift = [...extractDrift, ...parseDrift];
  for (const entry of drift) logger.warn('yelp-watcher', entry);
  if (rows.length === 0 && drift.length > 0) return { ingested: 0, connected: true, detail: drift.join(' | ') };

  const state = getCommsWatchState(tenantId, 'yelp');
  const plan = planYelpIngestion(state.watermark, threads);
  const nowIso = (deps.now ?? (() => new Date().toISOString()))();
  for (const item of plan.ingest) {
    appendCommsEvent({
      tenantId, channel: 'yelp', direction: 'IN',
      contactHandle: item.thread.threadPath,   // the stable conversation path is the handle
      contactLabel: item.thread.title,
      threadKey: item.threadKey,
      summary: item.thread.preview || '[no preview readable]',
      // The FIRST sighting of a NEW thread gets an interim ack DRAFTED (queued, never sent).
      state: item.firstOfThread ? 'ACK_QUEUED' : 'NEW',
      ackDraft: item.firstOfThread ? yelpInterimAckDraft(item.thread.isGroup) : null,
      receivedAt: nowIso,
    });
  }
  setCommsWatchState(tenantId, 'yelp', { watermark: plan.nextWatermark });
  if (plan.baselined) logger.info('yelp-watcher', `baselined ${threads.length} already-unread thread(s) — handling what arrives from now`);
  if (plan.ingest.length > 0) logger.info('yelp-watcher', `ingested ${plan.ingest.length} unread thread update(s)`);
  return { ingested: plan.ingest.length, connected: true, detail: drift.length > 0 ? drift.join(' | ') : undefined };
}

// ── The armed loop (singleton per process, same pattern as the gmail/imessage/instagram watchers) ──
// No push API exists for this inbox, so a periodic check stays — but with idle back-off (doubling to
// ~10 min after consecutive empty checks, reset on any ingest or operator activity) and paused while
// the memory-pressure guardrail defers heavy work. See inbound-watcher-backoff.ts.
let running: { tenantId: string; watcher: AdaptiveWatcherHandle } | null = null;

export function startYelpWatcher(tenantId: string): { stop(): void } {
  stopYelpWatcher();
  const watcher = startAdaptiveWatcher({
    name: 'yelp-watcher',
    baseMs: POLL_MS,
    check: async () => Number((await pollYelpOnce(tenantId)).ingested) || 0,
    onError: (error) => logger.warn('yelp-watcher', 'poll failed', { error: error instanceof Error ? error.message : String(error) }),
  });
  running = { tenantId, watcher };
  logger.info('yelp-watcher', `armed for ${tenantId} — checking every ${POLL_MS / 1000}s, backing off to 10 min when idle (idle until the Yelp portal is LIVE)`);
  return { stop: stopYelpWatcher };
}

export function stopYelpWatcher(): void {
  if (running) { running.watcher.stop(); logger.info('yelp-watcher', 'disarmed'); running = null; }
}

export function yelpWatcherRunning(): boolean { return running !== null; }
