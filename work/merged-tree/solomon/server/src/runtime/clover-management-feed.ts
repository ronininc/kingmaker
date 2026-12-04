// CLOVER MANAGEMENT FEED — the business joins the comms report ([[tss-comms-autopilot-vision]]).
// While the comms autopilot is armed AND a governed Clover portal session is LIVE, a slow poll
// (10 min — NEVER on the report's read path) reads a small honest set of business signals from
// the Clover dashboard through readThroughGovernedSession (read-only, domain-fenced) and appends
// ledger 'clover' events ONLY when a value CHANGED since the watermark (the watermark is the JSON
// of the last-seen values per account). No live session → the feed idles and says exactly that;
// nothing is ever fabricated, no history is back-ingested.

import { readThroughGovernedSession, listLoginPortalSessions, type PortalSessionState } from './governed-browser-write-runtime.js';
import { getPortalAdapter } from '../connectors/login-portal-registry.js';
import { appendCommsEvent, getCommsWatchState, setCommsWatchState } from './comms-ledger.js';
import { logger } from '../utils/logging.js';

const POLL_MS = 10 * 60_000; // slow business poll — a governed browser read is heavy on 8GB
let running: { tenantId: string; timer: NodeJS.Timeout } | null = null;
let lastPoll: { at: string; detail: string } | null = null;

export interface CloverDashboardSignals { netSales: string | null; orders: number | null }

/** Pure text parser for the dashboard signals — deterministic, fixture-testable. Extracts only
 *  what is actually present; anything unfound is null (never guessed). */
export function parseCloverDashboardSignals(text: string): CloverDashboardSignals {
  const t = String(text ?? '');
  let netSales: string | null = null;
  const salesMatch = /net\s+sales[^$€£\d-]{0,60}(-?[$€£]\s?[\d,]+(?:\.\d{2})?)/i.exec(t)
    ?? /(-?[$€£]\s?[\d,]+(?:\.\d{2})?)\s*(?:in\s+)?net\s+sales/i.exec(t);
  if (salesMatch) netSales = salesMatch[1]!.replace(/\s+/g, '');
  let orders: number | null = null;
  const ordersMatch = /(\d[\d,]*)\s*(?:orders?|payments?)\b/i.exec(t)
    ?? /\borders?\s*[:\n]\s*(\d[\d,]*)/i.exec(t);
  if (ordersMatch) {
    const n = Number(ordersMatch[1]!.replace(/,/g, ''));
    if (Number.isFinite(n)) orders = n;
  }
  return { netSales, orders };
}

type FeedWatermark = Record<string, CloverDashboardSignals>;

function parseWatermark(raw: string | null): FeedWatermark {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' ? v as FeedWatermark : {};
  } catch { return {}; }
}

function liveCloverSessions(tenantId: string): PortalSessionState[] {
  const adapter = getPortalAdapter('clover');
  if (!adapter) return [];
  return listLoginPortalSessions(tenantId, [adapter]).filter((s) => s.provider === 'clover');
}

function describeSignals(s: CloverDashboardSignals): string {
  const parts: string[] = [];
  if (s.orders !== null) parts.push(`${s.orders} order${s.orders === 1 ? '' : 's'}`);
  if (s.netSales !== null) parts.push(`${s.netSales} net sales`);
  return parts.join(', ');
}

/** One poll: for each LIVE clover session, governed-read the dashboard, parse the signals, and
 *  append a 'clover' ledger event only when a value CHANGED since the watermark. Exported for
 *  direct/testing use. */
export async function pollCloverOnce(tenantId: string): Promise<{ polled: number; appended: number; sessionLive: boolean; detail: string }> {
  const adapter = getPortalAdapter('clover');
  if (!adapter) return { polled: 0, appended: 0, sessionLive: false, detail: 'Clover portal adapter is not registered.' };
  const sessions = liveCloverSessions(tenantId);
  const live = sessions.filter((s) => s.status === 'LIVE');
  if (live.length === 0) {
    const detail = sessions[0]?.reason ?? 'No governed Clover login session. Open the Clover portal and sign in once.';
    lastPoll = { at: new Date().toISOString(), detail: `idle — ${detail}` };
    return { polled: 0, appended: 0, sessionLive: false, detail };
  }

  const state = getCommsWatchState(tenantId, 'clover');
  const watermark = parseWatermark(state.watermark);
  let polled = 0;
  let appended = 0;
  const details: string[] = [];

  for (const session of live) {
    const read = await readThroughGovernedSession<string>({
      provider: 'clover', adapter, tenantId, account: session.account, domain: '',
      read: async (page: any) => String(await page.evaluate('(globalThis.document && globalThis.document.body) ? globalThis.document.body.innerText : ""').catch(() => '')),
    });
    polled += 1;
    if (!read.ok || read.data === null) {
      details.push(`${session.account}: ${read.reason}`);
      continue;
    }
    const signals = parseCloverDashboardSignals(read.data);
    if (signals.netSales === null && signals.orders === null) {
      // Honest: the dashboard rendered but carried no recognizable signals (layout drift or a
      // non-dashboard landing page). Nothing is appended, nothing is invented.
      details.push(`${session.account}: dashboard read landed (${read.landedUrl ?? 'unknown url'}) but no net-sales/order signals were recognizable — layout may have drifted`);
      continue;
    }
    const previous = watermark[session.account];
    const changed = !previous || previous.netSales !== signals.netSales || previous.orders !== signals.orders;
    if (changed && previous) {
      appendCommsEvent({
        tenantId, channel: 'clover', direction: 'IN',
        contactHandle: session.account, contactLabel: `Clover ${session.account}`,
        threadKey: `clover:${session.account}`,
        summary: `today: ${describeSignals(signals)} (was ${describeSignals(previous) || 'unreadable'})`.slice(0, 280),
        state: 'NEW',
      });
      appended += 1;
    }
    // First read of an account baselines the watermark silently — the feed reports CHANGES
    // from now, mirroring the watermark-from-tip watcher doctrine (never ingest history).
    watermark[session.account] = signals;
    details.push(`${session.account}: ${describeSignals(signals) || 'no signals'}${changed ? (previous ? ' (changed)' : ' (baselined)') : ' (unchanged)'}`);
  }

  setCommsWatchState(tenantId, 'clover', { watermark: JSON.stringify(watermark) });
  const detail = details.join('; ') || 'no live sessions read';
  lastPoll = { at: new Date().toISOString(), detail };
  if (appended > 0) logger.info('clover-feed', `appended ${appended} business event(s)`);
  return { polled, appended, sessionLive: true, detail };
}

/** Start the armed feed loop (singleton per process, unref'd — mirrors the gmail watcher). */
export function startCloverManagementFeed(tenantId: string): { stop(): void } {
  stopCloverManagementFeed();
  const timer = setInterval(() => {
    void pollCloverOnce(tenantId).catch((error) => {
      logger.warn('clover-feed', 'poll failed', { error: error instanceof Error ? error.message : String(error) });
    });
  }, POLL_MS);
  timer.unref?.();
  running = { tenantId, timer };
  void pollCloverOnce(tenantId).catch(() => undefined);
  logger.info('clover-feed', `armed for ${tenantId} — polling every ${POLL_MS / 60000} min (idle until a Clover portal session is live)`);
  return { stop: stopCloverManagementFeed };
}

export function stopCloverManagementFeed(): void {
  if (running) { clearInterval(running.timer); logger.info('clover-feed', 'disarmed'); running = null; }
}

export function cloverFeedRunning(): boolean { return running !== null; }

/** Honest channel status for the report/status surfaces. CHEAP: session-state only — this never
 *  performs a governed read (the report's read path stays browser-free). */
export function cloverFeedStatus(tenantId: string): { sessionLive: boolean; detail: string; watching: boolean } {
  const sessions = liveCloverSessions(tenantId);
  const live = sessions.filter((s) => s.status === 'LIVE');
  if (live.length > 0) {
    const base = `Governed Clover session live for ${live.map((s) => s.account).join(', ')}.`;
    return { sessionLive: true, watching: cloverFeedRunning(), detail: lastPoll ? `${base} Last poll ${lastPoll.at}: ${lastPoll.detail}`.slice(0, 400) : base };
  }
  const reason = sessions[0]?.reason ?? 'No governed Clover login session. Open the Clover portal and sign in once — the business feed arms itself while the autopilot is on.';
  return { sessionLive: false, watching: cloverFeedRunning(), detail: `Feed idle — ${reason}`.slice(0, 400) };
}
