// iMESSAGE INBOUND WATCHER — the autopilot's first sensory channel ([[tss-comms-autopilot-vision]]).
// Reads NEW incoming messages from the operator's own Messages database (chat.db) using the exact
// read pattern the send actuator already proved (mode=ro URI so the live WAL is honored,
// hex(attributedBody) because `text` is NULL on Ventura+). READ-ONLY end to end: this watcher
// never sends — for each new thread it DRAFTS an interim acknowledgement and queues it
// (ACK_QUEUED); sending remains behind the operator's explicit release per the autonomy gate.
//
// Honest access states: macOS TCC guards chat.db — a process without Full Disk Access gets
// "authorization denied". That is reported as AUTH_DENIED with the exact fix, never buried.

import { homedir } from 'node:os';
import { join } from 'node:path';
import { execFileRunner, type ExecRunner } from './mac-device-actuator.js';
import { appendCommsEvent, getCommsWatchState, setCommsWatchState, ackedThreadKeys } from './comms-ledger.js';
import { styleAwareAckDraft } from './style-aware-draft.js';
import { logger } from '../utils/logging.js';
import { startAdaptiveWatcher, type AdaptiveWatcherHandle } from './inbound-watcher-backoff.js';

export type MessagesAccessState = 'READABLE' | 'AUTH_DENIED' | 'UNAVAILABLE';

const CHAT_DB = join(homedir(), 'Library', 'Messages', 'chat.db');
const DB_URI = `file:${CHAT_DB}?mode=ro`;
const POLL_MS = 20_000;
const FIELD_SEP = '␟'; // unit-separator stand-in — never appears in message text

/** The interim acknowledgement drafted (NEVER auto-sent) for a new inbound thread. */
export function interimAckDraft(): string {
  return "Got your message — Robbie's tied up right now. Solomon here: this is logged and being handled; he'll follow up shortly.";
}

export async function probeMessagesAccess(runner: ExecRunner = execFileRunner): Promise<{ state: MessagesAccessState; detail: string }> {
  try {
    const r = await runner.run('sqlite3', ['-readonly', DB_URI, 'SELECT COUNT(*) FROM message;'], { timeoutMs: 8_000 });
    if (r.code === 0) return { state: 'READABLE', detail: `${r.stdout.trim()} messages on record` };
    if (/denied|authoriz|not permitted/i.test(r.stderr)) {
      return { state: 'AUTH_DENIED', detail: 'macOS blocks Messages access — grant Full Disk Access to the app running Solomon (System Settings → Privacy & Security → Full Disk Access), then re-arm.' };
    }
    return { state: 'UNAVAILABLE', detail: r.stderr.trim().slice(0, 200) || `sqlite3 exit ${r.code}` };
  } catch (error) {
    return { state: 'UNAVAILABLE', detail: error instanceof Error ? error.message.slice(0, 200) : 'sqlite3 not runnable' };
  }
}

/** Best-effort text from a typedstream attributedBody blob: the longest printable run in the
 *  decoded bytes. Honest fallback when nothing readable survives. */
export function decodeAttributedBodyHex(hex: string): string {
  try {
    const bytes = Buffer.from(hex, 'hex').toString('utf8');
    const runs = bytes.match(/[\x20-\x7E -￿]{4,}/g) ?? [];
    const candidates = runs.filter((run) => !/^(NSString|NSAttributedString|NSDictionary|NSNumber|NSObject|streamtyped|__k|iI)/.test(run));
    const best = candidates.sort((left, right) => right.length - left.length)[0] ?? '';
    return best.trim();
  } catch { return ''; }
}

// Messages stores dates as ns (modern) or s (ancient) since 2001-01-01.
const APPLE_EPOCH_MS = Date.UTC(2001, 0, 1);
export function appleMessageDateToIso(raw: number): string {
  const ms = raw > 1e12 ? raw / 1e6 : raw * 1000;
  return new Date(APPLE_EPOCH_MS + ms).toISOString();
}

interface WatcherHandle { stop(): void }
// No push API exists for this inbox, so a periodic check stays — but with idle back-off (doubling to
// ~10 min after consecutive empty checks, reset on any ingest or operator activity) and paused while
// the memory-pressure guardrail defers heavy work. See inbound-watcher-backoff.ts.
let running: { tenantId: string; watcher: AdaptiveWatcherHandle } | null = null;

/** One poll: ingest rows past the watermark. Exported for direct/testing use. */
export async function pollOnce(tenantId: string, runner: ExecRunner = execFileRunner): Promise<{ ingested: number; error?: string }> {
  const state = getCommsWatchState(tenantId, 'imessage');
  // First poll after arming: baseline to the tip — the autopilot handles what arrives FROM NOW,
  // it does not ingest the operator's message history.
  if (state.watermark === null) {
    const tip = await runner.run('sqlite3', ['-readonly', DB_URI, 'SELECT COALESCE(MAX(ROWID), 0) FROM message;'], { timeoutMs: 8_000 });
    if (tip.code !== 0) return { ingested: 0, error: tip.stderr.trim().slice(0, 200) };
    setCommsWatchState(tenantId, 'imessage', { watermark: tip.stdout.trim() || '0' });
    return { ingested: 0 };
  }
  const query =
    `SELECT m.ROWID || '${FIELD_SEP}' || m.is_from_me || '${FIELD_SEP}' || COALESCE(h.id, 'unknown') || '${FIELD_SEP}' || ` +
    `COALESCE(c.chat_identifier, COALESCE(h.id, 'unknown')) || '${FIELD_SEP}' || m.date || '${FIELD_SEP}' || ` +
    `COALESCE(m.text, '') || '${FIELD_SEP}' || COALESCE(hex(m.attributedBody), '') ` +
    `FROM message m ` +
    `LEFT JOIN handle h ON m.handle_id = h.ROWID ` +
    `LEFT JOIN chat_message_join cmj ON cmj.message_id = m.ROWID ` +
    `LEFT JOIN chat c ON c.ROWID = cmj.chat_id ` +
    `WHERE m.ROWID > ${Number(state.watermark) || 0} AND m.is_from_me = 0 ` +
    `ORDER BY m.ROWID ASC LIMIT 50;`;
  const r = await runner.run('sqlite3', ['-readonly', DB_URI, query], { timeoutMs: 10_000 });
  if (r.code !== 0) return { ingested: 0, error: r.stderr.trim().slice(0, 200) };
  const lines = r.stdout.split('\n').map((line) => line.trim()).filter(Boolean);
  let ingested = 0;
  let maxRowId = Number(state.watermark) || 0;
  // Threads that ALREADY carry a drafted/attempted ack in the ledger — from a PRIOR poll, not just
  // this batch. Without this, a chatty contact whose messages arrive across polls gets a fresh
  // "Solomon here" ack every poll (the seenThreads set only dedups within one batch). One ack per
  // thread, ever, until it is released or the operator handles it.
  const seenThreads = new Set<string>(ackedThreadKeys(tenantId));
  for (const line of lines) {
    const [rowId, , handle, thread, rawDate, textCol, bodyHex] = line.split(FIELD_SEP);
    const rowNum = Number(rowId);
    if (!Number.isFinite(rowNum)) continue;
    maxRowId = Math.max(maxRowId, rowNum);
    const body = (textCol ?? '').trim() || decodeAttributedBodyHex(bodyHex ?? '') || '[message body unreadable]';
    const threadKey = thread ?? handle ?? 'unknown';
    const firstOfThread = !seenThreads.has(threadKey) && !seenThreads.has(thread ?? '');
    seenThreads.add(threadKey);
    seenThreads.add(thread ?? '');
    // Style-aware first: the ack in the operator's own register with THIS contact (deterministic,
    // from their outbound-history profile); the fixed template is the honest fallback.
    const styledAck = firstOfThread ? styleAwareAckDraft(tenantId, handle ?? 'unknown') : null;
    appendCommsEvent({
      tenantId, channel: 'imessage', direction: 'IN',
      contactHandle: handle ?? 'unknown', threadKey,
      summary: body.slice(0, 280),
      // The FIRST new message of a thread gets an interim ack DRAFTED (queued, never sent).
      state: firstOfThread ? 'ACK_QUEUED' : 'NEW',
      ackDraft: firstOfThread ? (styledAck?.text ?? interimAckDraft()) : null,
      receivedAt: appleMessageDateToIso(Number(rawDate) || 0),
    });
    ingested += 1;
  }
  if (maxRowId > (Number(state.watermark) || 0)) setCommsWatchState(tenantId, 'imessage', { watermark: String(maxRowId) });
  if (ingested > 0) logger.info('imessage-watcher', `ingested ${ingested} inbound message(s)`, { threads: seenThreads.size });
  return { ingested };
}

/** Start the armed watcher loop (singleton per process). */
export function startImessageWatcher(tenantId: string): WatcherHandle {
  stopImessageWatcher();
  const watcher = startAdaptiveWatcher({
    name: 'imessage-watcher',
    baseMs: POLL_MS,
    check: async () => Number((await pollOnce(tenantId)).ingested) || 0,
    onError: (error) => logger.warn('imessage-watcher', 'poll failed', { error: error instanceof Error ? error.message : String(error) }),
  });
  running = { tenantId, watcher };
  logger.info('imessage-watcher', `armed for ${tenantId} — checking every ${POLL_MS / 1000}s, backing off to 10 min when idle`);
  return { stop: stopImessageWatcher };
}

export function stopImessageWatcher(): void {
  if (running) { running.watcher.stop(); logger.info('imessage-watcher', 'disarmed'); running = null; }
}

export function imessageWatcherRunning(): boolean { return running !== null; }
