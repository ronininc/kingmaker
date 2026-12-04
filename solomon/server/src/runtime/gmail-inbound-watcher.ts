// GMAIL INBOUND WATCHER — the autopilot's email channel ([[tss-comms-autopilot-vision]]).
// Rides the existing INBOUND-ONLY Gmail adapter (createGmailInboxProvider): while armed it polls
// the operator's inbox, appends new unread items to the SAME comms ledger the report reads, and
// stays honestly idle while Gmail is unconnected (the provider fails closed to connected:false).
// No acks are drafted for email yet — replies belong to the governed orchestration send lane.

import { defaultCommsProviders } from './comms-turn.js';
import { appendCommsEvent, getCommsWatchState, setCommsWatchState } from './comms-ledger.js';
import { logger } from '../utils/logging.js';
import { startAdaptiveWatcher, type AdaptiveWatcherHandle } from './inbound-watcher-backoff.js';

const POLL_MS = 60_000;
// No push API exists for this inbox, so a periodic check stays — but with idle back-off (doubling to
// ~10 min after consecutive empty checks, reset on any ingest or operator activity) and paused while
// the memory-pressure guardrail defers heavy work. See inbound-watcher-backoff.ts.
let running: { tenantId: string; watcher: AdaptiveWatcherHandle } | null = null;

export async function pollGmailOnce(tenantId: string): Promise<{ ingested: number; connected: boolean }> {
  const { inboxProvider } = defaultCommsProviders();
  const inbox = await inboxProvider(tenantId).catch(() => ({ connected: false, items: [] }));
  if (!inbox.connected) return { ingested: 0, connected: false };
  const state = getCommsWatchState(tenantId, 'gmail');
  // First connected poll: baseline to now — the autopilot handles what arrives FROM NOW.
  if (state.watermark === null) {
    setCommsWatchState(tenantId, 'gmail', { watermark: new Date().toISOString() });
    return { ingested: 0, connected: true };
  }
  const fresh = inbox.items.filter((item) => item.unread !== false
    && typeof item.receivedAt === 'string' && item.receivedAt > state.watermark!);
  let newest = state.watermark;
  let ingested = 0;
  for (const item of fresh.slice(0, 25)) {
    appendCommsEvent({
      tenantId, channel: 'gmail', direction: 'IN',
      contactHandle: item.from, contactLabel: item.fromName ?? null,
      threadKey: item.threadId ?? item.from,
      summary: [item.subject, item.snippet].filter(Boolean).join(' — ').slice(0, 280) || '[no subject]',
      state: 'NEW',
      receivedAt: item.receivedAt!,
    });
    if (item.receivedAt! > newest!) newest = item.receivedAt!;
    ingested += 1;
  }
  if (newest !== state.watermark) setCommsWatchState(tenantId, 'gmail', { watermark: newest });
  if (ingested > 0) logger.info('gmail-watcher', `ingested ${ingested} inbound email(s)`);
  return { ingested, connected: true };
}

export function startGmailWatcher(tenantId: string): { stop(): void } {
  stopGmailWatcher();
  const watcher = startAdaptiveWatcher({
    name: 'gmail-watcher',
    baseMs: POLL_MS,
    check: async () => Number((await pollGmailOnce(tenantId)).ingested) || 0,
    onError: (error) => logger.warn('gmail-watcher', 'poll failed', { error: error instanceof Error ? error.message : String(error) }),
  });
  running = { tenantId, watcher };
  logger.info('gmail-watcher', `armed for ${tenantId} — checking every ${POLL_MS / 1000}s, backing off to 10 min when idle (idle until Gmail connects)`);
  return { stop: stopGmailWatcher };
}

export function stopGmailWatcher(): void {
  if (running) { running.watcher.stop(); logger.info('gmail-watcher', 'disarmed'); running = null; }
}

export function gmailWatcherRunning(): boolean { return running !== null; }
