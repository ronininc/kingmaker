// X (Twitter DMs) INBOUND WATCHER — a SOCIAL channel of the autopilot ([[tss-comms-autopilot-vision]]),
// mirroring the proven Instagram watcher. While armed it polls (~45s) the operator's LIVE governed X
// Web session with a READ-ONLY page evaluation (readThroughLivePortalPage — no reload per poll,
// navigation fenced to x.com), enumerates UNREAD DM conversations, and appends them to the SAME comms
// ledger the report reads. The first message of each NEW conversation gets an interim ack DRAFTED and
// queued (ACK_QUEUED) — never auto-sent; release stays behind the operator's explicit command per the
// autonomy gate.
//
// Watermark-from-tip, adapted to the badge-style inbox: the conversation list exposes unread state +
// previews, not message ids, so the watermark is a JSON map threadPath → signature of the last SEEN
// unread state. The FIRST poll baselines the currently-unread set WITHOUT ingesting it (the autopilot
// handles what arrives FROM NOW, never history); later polls ingest only conversations whose unread
// signature changed. Honest idle: while the X portal session is not LIVE, polls report
// connected:false with the portal's own named reason — no drift spam, no invention.

import { getPortalAdapter } from '../connectors/login-portal-registry.js';
import { listLoginPortalSessions, loginPortalSessionState, readThroughLivePortalPage, type PortalSessionState } from './governed-browser-write-runtime.js';
import { extractXThreadRowsFromHtml, parseUnreadThreads, readXThreadListHtml, type XUnreadThread } from './x-web-dom.js';
import { appendCommsEvent, getCommsWatchState, setCommsWatchState } from './comms-ledger.js';
import { logger } from '../utils/logging.js';
import { startAdaptiveWatcher, type AdaptiveWatcherHandle } from './inbound-watcher-backoff.js';

const POLL_MS = 45_000;      // gentle — X's inbox is rate-sensitive and the session is precious
const SEEN_CAP = 400;

/** The interim acknowledgement drafted (NEVER auto-sent) for a new inbound X DM conversation. */
export function xInterimAckDraft(isGroup: boolean): string {
  return isGroup
    ? "Solomon here on Robbie's behalf — he's seen this and it's being handled; he'll follow up in this DM shortly."
    : "Got your DM — Robbie's tied up right now. Solomon here: this is logged and being handled; he'll follow up shortly.";
}

/** The one X portal session that matters for this tenant: prefer LIVE, then a pending login, then
 *  whatever exists on disk — falling back to the 'default' account (X has no per-store domain, so
 *  'default' is the normal key, exactly like Instagram/WhatsApp). Honest when no adapter is registered
 *  yet: loginPortalSessionState returns a NONE state with a named reason, so polls read connected:false. */
export function xPortalSessionState(tenantId: string): PortalSessionState {
  const adapter = getPortalAdapter('x');
  const sessions = adapter
    ? listLoginPortalSessions(tenantId, [adapter]).filter((session) => session.provider === 'x')
    : [];
  return sessions.find((session) => session.status === 'LIVE')
    ?? sessions.find((session) => session.status === 'AWAITING_LOGIN')
    ?? sessions[0]
    ?? loginPortalSessionState('x', tenantId, 'default');
}

// ── Watermark planning (pure — fixture-tested without a browser or DB) ─────────────────────
export interface XWatermark { v: 1; seen: Record<string, string> }

/** The stable thread key IS the /messages/<id> path (never the display name, which can change). */
export function xThreadKey(thread: Pick<XUnreadThread, 'threadPath'>): string {
  return thread.threadPath;
}

/** Small stable signature of a conversation's current unread state (title|preview). */
export function xThreadSignature(thread: XUnreadThread): string {
  const raw = `${thread.title}|${thread.preview}`;
  let h = 5381;
  for (let i = 0; i < raw.length; i++) h = ((h * 33) ^ raw.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

export interface PlannedXIngestion {
  baselined: boolean;
  ingest: Array<{ thread: XUnreadThread; threadKey: string; firstOfThread: boolean }>;
  nextWatermark: string;
}

export function planXIngestion(watermarkRaw: string | null, threads: XUnreadThread[]): PlannedXIngestion {
  let seen: Record<string, string> | null = null;
  if (watermarkRaw) {
    try {
      const parsed = JSON.parse(watermarkRaw) as XWatermark;
      if (parsed && parsed.v === 1 && parsed.seen && typeof parsed.seen === 'object') seen = { ...parsed.seen };
    } catch { seen = null; } // unreadable watermark → re-baseline (fail toward NOT ingesting history)
  }
  if (seen === null) {
    const seeded: Record<string, string> = {};
    for (const thread of threads) seeded[xThreadKey(thread)] = xThreadSignature(thread);
    return { baselined: true, ingest: [], nextWatermark: JSON.stringify({ v: 1, seen: seeded }) };
  }
  const next: Record<string, string> = { ...seen };
  const ingest: PlannedXIngestion['ingest'] = [];
  for (const thread of threads) {
    const threadKey = xThreadKey(thread);
    const signature = xThreadSignature(thread);
    if (seen[threadKey] === signature) continue; // same unread state we already ingested/baselined
    ingest.push({ thread, threadKey, firstOfThread: !(threadKey in seen) });
    next[threadKey] = signature;
  }
  const keys = Object.keys(next);
  if (keys.length > SEEN_CAP) for (const key of keys.slice(0, keys.length - SEEN_CAP)) delete next[key];
  return { baselined: false, ingest, nextWatermark: JSON.stringify({ v: 1, seen: next }) };
}

// ── The poll ────────────────────────────────────────────────────────────────────────────────
export interface XPollDeps {
  portalState?: (tenantId: string) => Pick<PortalSessionState, 'status' | 'account' | 'reason'>;
  readThreadListHtml?: (tenantId: string, account: string) => Promise<{ ok: boolean; html: string; reason: string }>;
  now?: () => string;
}

async function defaultReadThreadListHtml(tenantId: string, account: string): Promise<{ ok: boolean; html: string; reason: string }> {
  const adapter = getPortalAdapter('x');
  if (!adapter) return { ok: false, html: '', reason: 'X_DOM_DRIFT: the x portal adapter is not registered' };
  const read = await readThroughLivePortalPage<string>({
    provider: 'x', adapter, domain: '', account, tenantId,
    read: (page) => readXThreadListHtml(page),
  });
  if (!read.ok) return { ok: false, html: '', reason: read.reason };
  if (!read.data) return { ok: false, html: '', reason: 'X_DOM_DRIFT: messages conversation list returned no HTML — the page may still be loading or the container drifted' };
  return { ok: true, html: read.data, reason: '' };
}

/** One poll: read the inbox, ingest changed unread conversations past the watermark. Exported for
 *  direct/probe use; `deps` lets fixtures stand in for the live portal + page. */
export async function pollXOnce(tenantId: string, deps: XPollDeps = {}): Promise<{ ingested: number; connected: boolean; detail?: string }> {
  const portal = (deps.portalState ?? xPortalSessionState)(tenantId);
  if (portal.status !== 'LIVE') return { ingested: 0, connected: false, detail: portal.reason };

  const read = await (deps.readThreadListHtml ?? defaultReadThreadListHtml)(tenantId, portal.account);
  if (!read.ok) {
    logger.warn('x-watcher', read.reason);
    return { ingested: 0, connected: true, detail: read.reason };
  }
  const { rows, drift: extractDrift } = extractXThreadRowsFromHtml(read.html);
  const { threads, drift: parseDrift } = parseUnreadThreads(rows);
  const drift = [...extractDrift, ...parseDrift];
  for (const entry of drift) logger.warn('x-watcher', entry);
  if (rows.length === 0 && drift.length > 0) return { ingested: 0, connected: true, detail: drift.join(' | ') };

  const state = getCommsWatchState(tenantId, 'x');
  const plan = planXIngestion(state.watermark, threads);
  const nowIso = (deps.now ?? (() => new Date().toISOString()))();
  for (const item of plan.ingest) {
    appendCommsEvent({
      tenantId, channel: 'x', direction: 'IN',
      contactHandle: item.thread.threadPath,   // the stable conversation path is the handle
      contactLabel: item.thread.title,
      threadKey: item.threadKey,
      summary: item.thread.preview || '[no preview readable]',
      // The FIRST sighting of a NEW conversation gets an interim ack DRAFTED (queued, never sent).
      state: item.firstOfThread ? 'ACK_QUEUED' : 'NEW',
      ackDraft: item.firstOfThread ? xInterimAckDraft(item.thread.isGroup) : null,
      receivedAt: nowIso,
    });
  }
  setCommsWatchState(tenantId, 'x', { watermark: plan.nextWatermark });
  if (plan.baselined) logger.info('x-watcher', `baselined ${threads.length} already-unread conversation(s) — handling what arrives from now`);
  if (plan.ingest.length > 0) logger.info('x-watcher', `ingested ${plan.ingest.length} unread conversation update(s)`);
  return { ingested: plan.ingest.length, connected: true, detail: drift.length > 0 ? drift.join(' | ') : undefined };
}

// ── The armed loop (singleton per process, same pattern as the gmail/imessage/instagram watchers) ──
// No push API exists for this inbox, so a periodic check stays — but with idle back-off (doubling to
// ~10 min after consecutive empty checks, reset on any ingest or operator activity) and paused while
// the memory-pressure guardrail defers heavy work. See inbound-watcher-backoff.ts.
let running: { tenantId: string; watcher: AdaptiveWatcherHandle } | null = null;

export function startXWatcher(tenantId: string): { stop(): void } {
  stopXWatcher();
  const watcher = startAdaptiveWatcher({
    name: 'x-watcher',
    baseMs: POLL_MS,
    check: async () => Number((await pollXOnce(tenantId)).ingested) || 0,
    onError: (error) => logger.warn('x-watcher', 'poll failed', { error: error instanceof Error ? error.message : String(error) }),
  });
  running = { tenantId, watcher };
  logger.info('x-watcher', `armed for ${tenantId} — checking every ${POLL_MS / 1000}s, backing off to 10 min when idle (idle until the X portal is LIVE)`);
  return { stop: stopXWatcher };
}

export function stopXWatcher(): void {
  if (running) { running.watcher.stop(); logger.info('x-watcher', 'disarmed'); running = null; }
}

export function xWatcherRunning(): boolean { return running !== null; }
