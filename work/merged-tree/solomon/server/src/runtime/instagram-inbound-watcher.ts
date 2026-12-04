// INSTAGRAM INBOUND WATCHER — the autopilot's first SOCIAL channel ([[tss-comms-autopilot-vision]]),
// mirroring the proven WhatsApp watcher. While armed it polls (~45s) the operator's LIVE governed
// Instagram Web session with a READ-ONLY page evaluation (readThroughLivePortalPage — no reload per
// poll, navigation fenced to instagram.com), enumerates UNREAD DM threads, and appends them to the
// SAME comms ledger the report reads. The first message of each NEW thread gets an interim ack
// DRAFTED and queued (ACK_QUEUED) — never auto-sent; release stays behind the operator's explicit
// command per the autonomy gate.
//
// Watermark-from-tip, adapted to the badge-style inbox: the thread list exposes unread state +
// previews, not message ids, so the watermark is a JSON map threadPath → signature of the last SEEN
// unread state. The FIRST poll baselines the currently-unread set WITHOUT ingesting it (the autopilot
// handles what arrives FROM NOW, never history); later polls ingest only threads whose unread
// signature changed. Honest idle: while the Instagram portal session is not LIVE, polls report
// connected:false with the portal's own named reason — no drift spam, no invention.

import { getPortalAdapter } from '../connectors/login-portal-registry.js';
import { listLoginPortalSessions, loginPortalSessionState, readThroughLivePortalPage, type PortalSessionState } from './governed-browser-write-runtime.js';
import { extractThreadRowsFromHtml, parseUnreadThreads, readInstagramThreadListHtml, type InstagramUnreadThread } from './instagram-web-dom.js';
import { appendCommsEvent, getCommsWatchState, setCommsWatchState } from './comms-ledger.js';
import { logger } from '../utils/logging.js';
import { startAdaptiveWatcher, type AdaptiveWatcherHandle } from './inbound-watcher-backoff.js';

const POLL_MS = 45_000;      // gentler than WhatsApp — Instagram's inbox is heavier + rate-sensitive
const SEEN_CAP = 400;

/** The interim acknowledgement drafted (NEVER auto-sent) for a new inbound Instagram DM thread. */
export function instagramInterimAckDraft(isGroup: boolean): string {
  return isGroup
    ? "Solomon here on Robbie's behalf — he's seen this and it's being handled; he'll follow up in this chat shortly."
    : "Got your DM — Robbie's tied up right now. Solomon here: this is logged and being handled; he'll follow up shortly.";
}

/** The one Instagram portal session that matters for this tenant: prefer LIVE, then a pending login,
 *  then whatever exists on disk — falling back to the 'default' account (Instagram has no per-store
 *  domain, so 'default' is the normal key, exactly like WhatsApp). */
export function instagramPortalSessionState(tenantId: string): PortalSessionState {
  const adapter = getPortalAdapter('instagram');
  const sessions = adapter
    ? listLoginPortalSessions(tenantId, [adapter]).filter((session) => session.provider === 'instagram')
    : [];
  return sessions.find((session) => session.status === 'LIVE')
    ?? sessions.find((session) => session.status === 'AWAITING_LOGIN')
    ?? sessions[0]
    ?? loginPortalSessionState('instagram', tenantId, 'default');
}

// ── Watermark planning (pure — fixture-tested without a browser or DB) ─────────────────────
export interface InstagramWatermark { v: 1; seen: Record<string, string> }

/** The stable thread key IS the /direct/t/<id>/ path (never the display name, which can change). */
export function instagramThreadKey(thread: Pick<InstagramUnreadThread, 'threadPath'>): string {
  return thread.threadPath;
}

/** Small stable signature of a thread's current unread state (title|preview). */
export function threadSignature(thread: InstagramUnreadThread): string {
  const raw = `${thread.title}|${thread.preview}`;
  let h = 5381;
  for (let i = 0; i < raw.length; i++) h = ((h * 33) ^ raw.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

export interface PlannedInstagramIngestion {
  baselined: boolean;
  ingest: Array<{ thread: InstagramUnreadThread; threadKey: string; firstOfThread: boolean }>;
  nextWatermark: string;
}

export function planInstagramIngestion(watermarkRaw: string | null, threads: InstagramUnreadThread[]): PlannedInstagramIngestion {
  let seen: Record<string, string> | null = null;
  if (watermarkRaw) {
    try {
      const parsed = JSON.parse(watermarkRaw) as InstagramWatermark;
      if (parsed && parsed.v === 1 && parsed.seen && typeof parsed.seen === 'object') seen = { ...parsed.seen };
    } catch { seen = null; } // unreadable watermark → re-baseline (fail toward NOT ingesting history)
  }
  if (seen === null) {
    const seeded: Record<string, string> = {};
    for (const thread of threads) seeded[instagramThreadKey(thread)] = threadSignature(thread);
    return { baselined: true, ingest: [], nextWatermark: JSON.stringify({ v: 1, seen: seeded }) };
  }
  const next: Record<string, string> = { ...seen };
  const ingest: PlannedInstagramIngestion['ingest'] = [];
  for (const thread of threads) {
    const threadKey = instagramThreadKey(thread);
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
export interface InstagramPollDeps {
  portalState?: (tenantId: string) => Pick<PortalSessionState, 'status' | 'account' | 'reason'>;
  readThreadListHtml?: (tenantId: string, account: string) => Promise<{ ok: boolean; html: string; reason: string }>;
  now?: () => string;
}

async function defaultReadThreadListHtml(tenantId: string, account: string): Promise<{ ok: boolean; html: string; reason: string }> {
  const adapter = getPortalAdapter('instagram');
  if (!adapter) return { ok: false, html: '', reason: 'INSTAGRAM_DOM_DRIFT: the instagram portal adapter is not registered' };
  const read = await readThroughLivePortalPage<string>({
    provider: 'instagram', adapter, domain: '', account, tenantId,
    read: (page) => readInstagramThreadListHtml(page),
  });
  if (!read.ok) return { ok: false, html: '', reason: read.reason };
  if (!read.data) return { ok: false, html: '', reason: 'INSTAGRAM_DOM_DRIFT: inbox thread list returned no HTML — the page may still be loading or the container drifted' };
  return { ok: true, html: read.data, reason: '' };
}

/** One poll: read the inbox, ingest changed unread threads past the watermark. Exported for
 *  direct/probe use; `deps` lets fixtures stand in for the live portal + page. */
export async function pollInstagramOnce(tenantId: string, deps: InstagramPollDeps = {}): Promise<{ ingested: number; connected: boolean; detail?: string }> {
  const portal = (deps.portalState ?? instagramPortalSessionState)(tenantId);
  if (portal.status !== 'LIVE') return { ingested: 0, connected: false, detail: portal.reason };

  const read = await (deps.readThreadListHtml ?? defaultReadThreadListHtml)(tenantId, portal.account);
  if (!read.ok) {
    logger.warn('instagram-watcher', read.reason);
    return { ingested: 0, connected: true, detail: read.reason };
  }
  const { rows, drift: extractDrift } = extractThreadRowsFromHtml(read.html);
  const { threads, drift: parseDrift } = parseUnreadThreads(rows);
  const drift = [...extractDrift, ...parseDrift];
  for (const entry of drift) logger.warn('instagram-watcher', entry);
  if (rows.length === 0 && drift.length > 0) return { ingested: 0, connected: true, detail: drift.join(' | ') };

  const state = getCommsWatchState(tenantId, 'instagram');
  const plan = planInstagramIngestion(state.watermark, threads);
  const nowIso = (deps.now ?? (() => new Date().toISOString()))();
  for (const item of plan.ingest) {
    appendCommsEvent({
      tenantId, channel: 'instagram', direction: 'IN',
      contactHandle: item.thread.threadPath,   // the stable thread path is the handle
      contactLabel: item.thread.title,
      threadKey: item.threadKey,
      summary: item.thread.preview || '[no preview readable]',
      // The FIRST sighting of a NEW thread gets an interim ack DRAFTED (queued, never sent).
      state: item.firstOfThread ? 'ACK_QUEUED' : 'NEW',
      ackDraft: item.firstOfThread ? instagramInterimAckDraft(item.thread.isGroup) : null,
      receivedAt: nowIso,
    });
  }
  setCommsWatchState(tenantId, 'instagram', { watermark: plan.nextWatermark });
  if (plan.baselined) logger.info('instagram-watcher', `baselined ${threads.length} already-unread thread(s) — handling what arrives from now`);
  if (plan.ingest.length > 0) logger.info('instagram-watcher', `ingested ${plan.ingest.length} unread thread update(s)`);
  return { ingested: plan.ingest.length, connected: true, detail: drift.length > 0 ? drift.join(' | ') : undefined };
}

// ── The armed loop (singleton per process, same pattern as the gmail/imessage/whatsapp watchers) ──
// No push API exists for this inbox, so a periodic check stays — but with idle back-off (doubling to
// ~10 min after consecutive empty checks, reset on any ingest or operator activity) and paused while
// the memory-pressure guardrail defers heavy work. See inbound-watcher-backoff.ts.
let running: { tenantId: string; watcher: AdaptiveWatcherHandle } | null = null;

export function startInstagramWatcher(tenantId: string): { stop(): void } {
  stopInstagramWatcher();
  const watcher = startAdaptiveWatcher({
    name: 'instagram-watcher',
    baseMs: POLL_MS,
    check: async () => Number((await pollInstagramOnce(tenantId)).ingested) || 0,
    onError: (error) => logger.warn('instagram-watcher', 'poll failed', { error: error instanceof Error ? error.message : String(error) }),
  });
  running = { tenantId, watcher };
  logger.info('instagram-watcher', `armed for ${tenantId} — checking every ${POLL_MS / 1000}s, backing off to 10 min when idle (idle until the Instagram portal is LIVE)`);
  return { stop: stopInstagramWatcher };
}

export function stopInstagramWatcher(): void {
  if (running) { running.watcher.stop(); logger.info('instagram-watcher', 'disarmed'); running = null; }
}

export function instagramWatcherRunning(): boolean { return running !== null; }
