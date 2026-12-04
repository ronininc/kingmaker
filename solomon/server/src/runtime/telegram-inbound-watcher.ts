// TELEGRAM INBOUND WATCHER — a SOCIAL channel for the autopilot ([[tss-comms-autopilot-vision]]),
// mirroring the proven Instagram/Facebook watchers. While armed it polls (~55s) the operator's LIVE
// governed Telegram Web A session with a READ-ONLY page evaluation (readThroughLivePortalPage — no
// reload per poll, navigation fenced to web.telegram.org), enumerates UNREAD chats, and appends them to
// the SAME comms ledger the report reads. The first message of each NEW chat gets an interim ack
// DRAFTED and queued (ACK_QUEUED) — never auto-sent; release stays behind the operator's explicit
// command per the autonomy gate.
//
// Watermark-from-tip, adapted to the badge-style inbox: the chat list exposes unread state + previews,
// not message ids, so the watermark is a JSON map #<peerId> → signature of the last SEEN unread state.
// The FIRST poll baselines the currently-unread set WITHOUT ingesting it (the autopilot handles what
// arrives FROM NOW, never history); later polls ingest only chats whose unread signature changed.
// Honest idle: while the Telegram portal session is not LIVE, polls report connected:false with the
// portal's own named reason — no drift spam, no invention.

import { getPortalAdapter } from '../connectors/login-portal-registry.js';
import { listLoginPortalSessions, loginPortalSessionState, readThroughLivePortalPage, type PortalSessionState } from './governed-browser-write-runtime.js';
import { extractThreadRowsFromHtml, parseUnreadThreads, readTelegramThreadListHtml, type TelegramUnreadThread } from './telegram-web-dom.js';
import { appendCommsEvent, getCommsWatchState, setCommsWatchState } from './comms-ledger.js';
import { logger } from '../utils/logging.js';
import { startAdaptiveWatcher, type AdaptiveWatcherHandle } from './inbound-watcher-backoff.js';

const POLL_MS = 55_000;      // gentler than WhatsApp — a Telegram inbox is heavy (channels + groups) + rate-sensitive
const SEEN_CAP = 400;

/** The interim acknowledgement drafted (NEVER auto-sent) for a new inbound Telegram chat. */
export function telegramInterimAckDraft(isGroup: boolean): string {
  return isGroup
    ? "Solomon here on Robbie's behalf — he's seen this and it's being handled; he'll follow up in this chat shortly."
    : "Got your message on Telegram — Robbie's tied up right now. Solomon here: this is logged and being handled; he'll follow up shortly.";
}

/** The one Telegram portal session that matters for this tenant: prefer LIVE, then a pending login,
 *  then whatever exists on disk — falling back to the 'default' account (Telegram has no per-store
 *  domain, so 'default' is the normal key, exactly like WhatsApp/Instagram). */
export function telegramPortalSessionState(tenantId: string): PortalSessionState {
  const adapter = getPortalAdapter('telegram');
  const sessions = adapter
    ? listLoginPortalSessions(tenantId, [adapter]).filter((session) => session.provider === 'telegram')
    : [];
  return sessions.find((session) => session.status === 'LIVE')
    ?? sessions.find((session) => session.status === 'AWAITING_LOGIN')
    ?? sessions[0]
    ?? loginPortalSessionState('telegram', tenantId, 'default');
}

// ── Watermark planning (pure — fixture-tested without a browser or DB) ─────────────────────
export interface TelegramWatermark { v: 1; seen: Record<string, string> }

/** The stable chat key IS the #<peerId> hash (never the display name, which can change). */
export function telegramThreadKey(thread: Pick<TelegramUnreadThread, 'threadPath'>): string {
  return thread.threadPath;
}

/** Small stable signature of a chat's current unread state (title|preview). */
export function threadSignature(thread: TelegramUnreadThread): string {
  const raw = `${thread.title}|${thread.preview}`;
  let h = 5381;
  for (let i = 0; i < raw.length; i++) h = ((h * 33) ^ raw.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

export interface PlannedTelegramIngestion {
  baselined: boolean;
  ingest: Array<{ thread: TelegramUnreadThread; threadKey: string; firstOfThread: boolean }>;
  nextWatermark: string;
}

export function planTelegramIngestion(watermarkRaw: string | null, threads: TelegramUnreadThread[]): PlannedTelegramIngestion {
  let seen: Record<string, string> | null = null;
  if (watermarkRaw) {
    try {
      const parsed = JSON.parse(watermarkRaw) as TelegramWatermark;
      if (parsed && parsed.v === 1 && parsed.seen && typeof parsed.seen === 'object') seen = { ...parsed.seen };
    } catch { seen = null; } // unreadable watermark → re-baseline (fail toward NOT ingesting history)
  }
  if (seen === null) {
    const seeded: Record<string, string> = {};
    for (const thread of threads) seeded[telegramThreadKey(thread)] = threadSignature(thread);
    return { baselined: true, ingest: [], nextWatermark: JSON.stringify({ v: 1, seen: seeded }) };
  }
  const next: Record<string, string> = { ...seen };
  const ingest: PlannedTelegramIngestion['ingest'] = [];
  for (const thread of threads) {
    const threadKey = telegramThreadKey(thread);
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
export interface TelegramPollDeps {
  portalState?: (tenantId: string) => Pick<PortalSessionState, 'status' | 'account' | 'reason'>;
  readThreadListHtml?: (tenantId: string, account: string) => Promise<{ ok: boolean; html: string; reason: string }>;
  now?: () => string;
}

async function defaultReadThreadListHtml(tenantId: string, account: string): Promise<{ ok: boolean; html: string; reason: string }> {
  const adapter = getPortalAdapter('telegram');
  if (!adapter) return { ok: false, html: '', reason: 'TELEGRAM_DOM_DRIFT: the telegram portal adapter is not registered' };
  const read = await readThroughLivePortalPage<string>({
    provider: 'telegram', adapter, domain: '', account, tenantId,
    read: (page) => readTelegramThreadListHtml(page),
  });
  if (!read.ok) return { ok: false, html: '', reason: read.reason };
  if (!read.data) return { ok: false, html: '', reason: 'TELEGRAM_DOM_DRIFT: chat list returned no HTML — the page may still be loading or the container drifted' };
  return { ok: true, html: read.data, reason: '' };
}

/** One poll: read the chat list, ingest changed unread chats past the watermark. Exported for
 *  direct/probe use; `deps` lets fixtures stand in for the live portal + page. */
export async function pollTelegramOnce(tenantId: string, deps: TelegramPollDeps = {}): Promise<{ ingested: number; connected: boolean; detail?: string }> {
  const portal = (deps.portalState ?? telegramPortalSessionState)(tenantId);
  if (portal.status !== 'LIVE') return { ingested: 0, connected: false, detail: portal.reason };

  const read = await (deps.readThreadListHtml ?? defaultReadThreadListHtml)(tenantId, portal.account);
  if (!read.ok) {
    logger.warn('telegram-watcher', read.reason);
    return { ingested: 0, connected: true, detail: read.reason };
  }
  const { rows, drift: extractDrift } = extractThreadRowsFromHtml(read.html);
  const { threads, drift: parseDrift } = parseUnreadThreads(rows);
  const drift = [...extractDrift, ...parseDrift];
  for (const entry of drift) logger.warn('telegram-watcher', entry);
  if (rows.length === 0 && drift.length > 0) return { ingested: 0, connected: true, detail: drift.join(' | ') };

  const state = getCommsWatchState(tenantId, 'telegram');
  const plan = planTelegramIngestion(state.watermark, threads);
  const nowIso = (deps.now ?? (() => new Date().toISOString()))();
  for (const item of plan.ingest) {
    appendCommsEvent({
      tenantId, channel: 'telegram', direction: 'IN',
      contactHandle: item.thread.threadPath,   // the stable #<peerId> key is the handle
      contactLabel: item.thread.title,
      threadKey: item.threadKey,
      summary: item.thread.preview || '[no preview readable]',
      // The FIRST sighting of a NEW chat gets an interim ack DRAFTED (queued, never sent).
      state: item.firstOfThread ? 'ACK_QUEUED' : 'NEW',
      ackDraft: item.firstOfThread ? telegramInterimAckDraft(item.thread.isGroup) : null,
      receivedAt: nowIso,
    });
  }
  setCommsWatchState(tenantId, 'telegram', { watermark: plan.nextWatermark });
  if (plan.baselined) logger.info('telegram-watcher', `baselined ${threads.length} already-unread chat(s) — handling what arrives from now`);
  if (plan.ingest.length > 0) logger.info('telegram-watcher', `ingested ${plan.ingest.length} unread chat update(s)`);
  return { ingested: plan.ingest.length, connected: true, detail: drift.length > 0 ? drift.join(' | ') : undefined };
}

// ── The armed loop (singleton per process, same pattern as the gmail/imessage/whatsapp watchers) ──
// No push API exists for this inbox, so a periodic check stays — but with idle back-off (doubling to
// ~10 min after consecutive empty checks, reset on any ingest or operator activity) and paused while
// the memory-pressure guardrail defers heavy work. See inbound-watcher-backoff.ts.
let running: { tenantId: string; watcher: AdaptiveWatcherHandle } | null = null;

export function startTelegramWatcher(tenantId: string): { stop(): void } {
  stopTelegramWatcher();
  const watcher = startAdaptiveWatcher({
    name: 'telegram-watcher',
    baseMs: POLL_MS,
    check: async () => Number((await pollTelegramOnce(tenantId)).ingested) || 0,
    onError: (error) => logger.warn('telegram-watcher', 'poll failed', { error: error instanceof Error ? error.message : String(error) }),
  });
  running = { tenantId, watcher };
  logger.info('telegram-watcher', `armed for ${tenantId} — checking every ${POLL_MS / 1000}s, backing off to 10 min when idle (idle until the Telegram portal is LIVE)`);
  return { stop: stopTelegramWatcher };
}

export function stopTelegramWatcher(): void {
  if (running) { running.watcher.stop(); logger.info('telegram-watcher', 'disarmed'); running = null; }
}

export function telegramWatcherRunning(): boolean { return running !== null; }
