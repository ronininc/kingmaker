// WHATSAPP INBOUND WATCHER — the autopilot's group-capable channel ([[tss-comms-autopilot-vision]]).
// While armed it polls (~30s) the operator's LIVE governed WhatsApp Web session with a READ-ONLY
// page evaluation (readThroughLivePortalPage — no reload per poll, navigation fenced to
// web.whatsapp.com), enumerates chats with unread badges, and appends them to the SAME comms
// ledger the report reads. GROUP threads are marked distinguishably (threadKey 'group:<title>').
// The first message of each NEW thread gets an interim ack DRAFTED and queued (ACK_QUEUED) —
// never auto-sent; release stays behind the operator's explicit command per the autonomy gate.
//
// Watermark-from-tip, adapted to a badge-based surface: the chat list exposes unread badges +
// previews, not message ids, so the watermark is a JSON map threadKey → signature of the last
// SEEN unread state. The FIRST poll baselines the currently-unread set WITHOUT ingesting it
// (the autopilot handles what arrives FROM NOW, never history); later polls ingest only chats
// whose unread signature changed. Honest idle: while the WhatsApp portal session is not LIVE,
// polls report connected:false with the portal's own named reason — no drift spam, no invention.

import { getPortalAdapter } from '../connectors/login-portal-registry.js';
import { listLoginPortalSessions, loginPortalSessionState, readThroughLivePortalPage, type PortalSessionState } from './governed-browser-write-runtime.js';
import { extractChatRowsFromHtml, parseUnreadChatRows, readWhatsappChatListHtml, type WhatsappUnreadChat } from './whatsapp-web-dom.js';
import { appendCommsEvent, getCommsWatchState, setCommsWatchState } from './comms-ledger.js';
import { logger } from '../utils/logging.js';
import { startAdaptiveWatcher, type AdaptiveWatcherHandle } from './inbound-watcher-backoff.js';

const POLL_MS = 30_000;
const SEEN_CAP = 400; // bound the watermark map — oldest thread signatures fall off first

/** The interim acknowledgement drafted (NEVER auto-sent) for a new inbound WhatsApp thread.
 *  First person as Solomon on Robbie's behalf; the group variant reads right in a room. */
export function whatsappInterimAckDraft(isGroup: boolean): string {
  return isGroup
    ? "Solomon here on Robbie's behalf — he's seen this and it's being handled; he'll follow up in this group shortly."
    : "Got your message — Robbie's tied up right now. Solomon here: this is logged and being handled; he'll follow up shortly.";
}

/** The one WhatsApp portal session that matters for this tenant: prefer LIVE, then a pending
 *  login, then whatever exists on disk — falling back to the 'default' account (the open route
 *  keys by domain/account; WhatsApp has no domain, so 'default' is the normal key). */
export function whatsappPortalSessionState(tenantId: string): PortalSessionState {
  const adapter = getPortalAdapter('whatsapp');
  const sessions = adapter
    ? listLoginPortalSessions(tenantId, [adapter]).filter((session) => session.provider === 'whatsapp')
    : [];
  return sessions.find((session) => session.status === 'LIVE')
    ?? sessions.find((session) => session.status === 'AWAITING_LOGIN')
    ?? sessions[0]
    ?? loginPortalSessionState('whatsapp', tenantId, 'default');
}

// ── Watermark planning (pure — fixture-tested without a browser or DB) ─────────────────────
export interface WhatsappWatermark { v: 1; seen: Record<string, string> }

export function whatsappThreadKey(chat: Pick<WhatsappUnreadChat, 'title' | 'isGroup'>): string {
  return (chat.isGroup ? 'group:' : '') + chat.title;
}

/** Small stable signature of a chat's current unread state (sender|preview|count). */
export function chatSignature(chat: WhatsappUnreadChat): string {
  const raw = `${chat.sender ?? ''}|${chat.preview}|${chat.unreadCount}`;
  let h = 5381;
  for (let i = 0; i < raw.length; i++) h = ((h * 33) ^ raw.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

export interface PlannedWhatsappIngestion {
  baselined: boolean; // first poll — seeded the seen-map, ingested nothing (never ingest history)
  ingest: Array<{ chat: WhatsappUnreadChat; threadKey: string; firstOfThread: boolean }>;
  nextWatermark: string;
}

export function planWhatsappIngestion(watermarkRaw: string | null, chats: WhatsappUnreadChat[]): PlannedWhatsappIngestion {
  let seen: Record<string, string> | null = null;
  if (watermarkRaw) {
    try {
      const parsed = JSON.parse(watermarkRaw) as WhatsappWatermark;
      if (parsed && parsed.v === 1 && parsed.seen && typeof parsed.seen === 'object') seen = { ...parsed.seen };
    } catch { seen = null; } // unreadable watermark → re-baseline (fail toward NOT ingesting history)
  }
  if (seen === null) {
    const seeded: Record<string, string> = {};
    for (const chat of chats) seeded[whatsappThreadKey(chat)] = chatSignature(chat);
    return { baselined: true, ingest: [], nextWatermark: JSON.stringify({ v: 1, seen: seeded }) };
  }
  const next: Record<string, string> = { ...seen };
  const ingest: PlannedWhatsappIngestion['ingest'] = [];
  for (const chat of chats) {
    const threadKey = whatsappThreadKey(chat);
    const signature = chatSignature(chat);
    if (seen[threadKey] === signature) continue; // same unread state we already ingested/baselined
    ingest.push({ chat, threadKey, firstOfThread: !(threadKey in seen) });
    next[threadKey] = signature;
  }
  const keys = Object.keys(next);
  if (keys.length > SEEN_CAP) for (const key of keys.slice(0, keys.length - SEEN_CAP)) delete next[key];
  return { baselined: false, ingest, nextWatermark: JSON.stringify({ v: 1, seen: next }) };
}

// ── The poll ────────────────────────────────────────────────────────────────────────────────
export interface WhatsappPollDeps {
  portalState?: (tenantId: string) => Pick<PortalSessionState, 'status' | 'account' | 'reason'>;
  readChatListHtml?: (tenantId: string, account: string) => Promise<{ ok: boolean; html: string; reason: string }>;
  now?: () => string;
}

async function defaultReadChatListHtml(tenantId: string, account: string): Promise<{ ok: boolean; html: string; reason: string }> {
  const adapter = getPortalAdapter('whatsapp');
  if (!adapter) return { ok: false, html: '', reason: 'WHATSAPP_DOM_DRIFT: the whatsapp portal adapter is not registered' };
  const read = await readThroughLivePortalPage<string>({
    provider: 'whatsapp', adapter, domain: '', account, tenantId,
    read: (page) => readWhatsappChatListHtml(page),
  });
  if (!read.ok) return { ok: false, html: '', reason: read.reason };
  if (!read.data) return { ok: false, html: '', reason: 'WHATSAPP_DOM_DRIFT: chat-list pane (#pane-side) returned no HTML — the page may still be loading or the pane id drifted' };
  return { ok: true, html: read.data, reason: '' };
}

/** One poll: read the chat list, ingest changed unread chats past the watermark. Exported for
 *  direct/probe use; `deps` lets fixtures stand in for the live portal + page. */
export async function pollWhatsappOnce(tenantId: string, deps: WhatsappPollDeps = {}): Promise<{ ingested: number; connected: boolean; detail?: string }> {
  const portal = (deps.portalState ?? whatsappPortalSessionState)(tenantId);
  if (portal.status !== 'LIVE') return { ingested: 0, connected: false, detail: portal.reason };

  const read = await (deps.readChatListHtml ?? defaultReadChatListHtml)(tenantId, portal.account);
  if (!read.ok) {
    logger.warn('whatsapp-watcher', read.reason);
    return { ingested: 0, connected: true, detail: read.reason };
  }
  const { rows, drift: extractDrift } = extractChatRowsFromHtml(read.html);
  const { chats, drift: parseDrift } = parseUnreadChatRows(rows);
  const drift = [...extractDrift, ...parseDrift];
  for (const entry of drift) logger.warn('whatsapp-watcher', entry);
  if (rows.length === 0 && drift.length > 0) return { ingested: 0, connected: true, detail: drift.join(' | ') };

  const state = getCommsWatchState(tenantId, 'whatsapp');
  const plan = planWhatsappIngestion(state.watermark, chats);
  const nowIso = (deps.now ?? (() => new Date().toISOString()))();
  for (const item of plan.ingest) {
    appendCommsEvent({
      tenantId, channel: 'whatsapp', direction: 'IN',
      contactHandle: item.chat.sender ?? item.chat.title,
      contactLabel: item.chat.title,
      threadKey: item.threadKey, // 'group:' prefix marks group threads distinguishably
      summary: item.chat.preview || '[no preview readable]',
      // The FIRST sighting of a NEW thread gets an interim ack DRAFTED (queued, never sent).
      state: item.firstOfThread ? 'ACK_QUEUED' : 'NEW',
      ackDraft: item.firstOfThread ? whatsappInterimAckDraft(item.chat.isGroup) : null,
      // The chat list shows only relative times — poll time is the honest arrival bound.
      receivedAt: nowIso,
    });
  }
  setCommsWatchState(tenantId, 'whatsapp', { watermark: plan.nextWatermark });
  if (plan.baselined) logger.info('whatsapp-watcher', `baselined ${chats.length} already-unread chat(s) — handling what arrives from now`);
  if (plan.ingest.length > 0) logger.info('whatsapp-watcher', `ingested ${plan.ingest.length} unread chat update(s)`);
  return { ingested: plan.ingest.length, connected: true, detail: drift.length > 0 ? drift.join(' | ') : undefined };
}

// ── The armed loop (singleton per process, same pattern as the gmail/imessage watchers) ─────
// No push API exists for this inbox, so a periodic check stays — but with idle back-off (doubling to
// ~10 min after consecutive empty checks, reset on any ingest or operator activity) and paused while
// the memory-pressure guardrail defers heavy work. See inbound-watcher-backoff.ts.
let running: { tenantId: string; watcher: AdaptiveWatcherHandle } | null = null;

export function startWhatsappWatcher(tenantId: string): { stop(): void } {
  stopWhatsappWatcher();
  const watcher = startAdaptiveWatcher({
    name: 'whatsapp-watcher',
    baseMs: POLL_MS,
    check: async () => Number((await pollWhatsappOnce(tenantId)).ingested) || 0,
    onError: (error) => logger.warn('whatsapp-watcher', 'poll failed', { error: error instanceof Error ? error.message : String(error) }),
  });
  running = { tenantId, watcher };
  logger.info('whatsapp-watcher', `armed for ${tenantId} — checking every ${POLL_MS / 1000}s, backing off to 10 min when idle (idle until the WhatsApp portal is LIVE)`);
  return { stop: stopWhatsappWatcher };
}

export function stopWhatsappWatcher(): void {
  if (running) { running.watcher.stop(); logger.info('whatsapp-watcher', 'disarmed'); running = null; }
}

export function whatsappWatcherRunning(): boolean { return running !== null; }
