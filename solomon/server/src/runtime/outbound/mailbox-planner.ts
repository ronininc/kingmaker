// MAILBOX PLANNER — when each approved item may go out, and from which mailbox. Pure: no storage, no
// clock, no randomness. The same input always gives the same plan.
//
//   cap      = min(dailyCap, 50)            per mailbox per mailbox-local day, history included
//   spacing  = max(minSpacingSec, 60)       between consecutive sends from one mailbox
//   window   = [startMinute, endMinute)     mailbox-local minutes; the end is exclusive
//   today only, no carry-over               "nothing sends over cap": what does not fit is deferred
//
// Each item goes to the mailbox whose next slot is earliest; ties go to the mailbox listed first. A slot
// is never before `now`, never outside the window and never closer than `spacing` to that mailbox's last
// send. A mailbox's day and window are in its own IANA zone (`timezone`), else the tenant's zone passed as
// `timeZone`; both DST-correct (local-time.ts). A mailbox with no readable zone is never used.
import { isValidTimeZone, localDateOf, localWallTimeMs, startOfLocalDay } from './local-time.js';

export interface MailboxConfig {
  mailboxId: string;
  address: string;
  dailyCap: number;
  minSpacingSec: number;
  window: { startMinute: number; endMinute: number };
  /** IANA zone of the mailbox's day and window. Absent → the tenant's zone. */
  timezone?: string;
}

export const DEFAULT_MAILBOX_LIMITS = { dailyCap: 25, minSpacingSec: 180 } as const;
export const HARD_MAX_DAILY_PER_MAILBOX = 50;
export const HARD_MIN_SPACING_SEC = 60;

export interface SendPlan {
  slots: Array<{ itemId: string; mailboxId: string; plannedAt: string }>;
  deferred: Array<{ itemId: string; reason: 'CAP_REACHED' | 'OUTSIDE_WINDOW' | 'NO_MAILBOX' }>;
  perMailbox: Record<string, { cap: number; alreadySent: number; planned: number }>;
}

interface MailboxState {
  id: string;
  cap: number;
  spacingMs: number;
  windowStartMs: number;
  windowEndMs: number;
  alreadySent: number;
  planned: number;
  lastSendMs: number | null;
}

function effectiveCap(dailyCap: number): number {
  // An unreadable cap is 0: fail closed, nothing is planned from that mailbox.
  return Number.isFinite(dailyCap) ? Math.max(0, Math.min(Math.floor(dailyCap), HARD_MAX_DAILY_PER_MAILBOX)) : 0;
}

function effectiveSpacingSec(minSpacingSec: number): number {
  // An unreadable spacing falls back to the default, never below the hard minimum.
  return Number.isFinite(minSpacingSec) ? Math.max(Math.ceil(minSpacingSec), HARD_MIN_SPACING_SEC) : DEFAULT_MAILBOX_LIMITS.minSpacingSec;
}

function nextSlotMs(m: MailboxState, nowMs: number): number {
  let slot = Math.max(nowMs, m.windowStartMs);
  if (m.lastSendMs !== null) slot = Math.max(slot, m.lastSendMs + m.spacingMs);
  return slot;
}

/** `timeZone` is the tenant's zone, used for every mailbox that does not name its own. */
export function planSendSchedule(i: { items: Array<{ itemId: string }>; mailboxes: MailboxConfig[]; sentHistory: Array<{ mailboxId: string; sentAt: string }>; now: string; timeZone?: string }): SendPlan {
  const nowMs = Date.parse(i.now);
  if (!Number.isFinite(nowMs)) throw new Error('INVALID_NOW');
  const now = new Date(nowMs).toISOString();

  const states: MailboxState[] = [];
  const seen = new Set<string>();
  for (const cfg of i.mailboxes ?? []) {
    const id = String(cfg?.mailboxId ?? '').trim();
    if (!id || seen.has(id)) continue;
    const zone = cfg.timezone ?? i.timeZone;
    // Fail closed: a mailbox whose day cannot be placed in a real zone plans nothing.
    if (!isValidTimeZone(zone)) continue;
    seen.add(id);
    const today = localDateOf(now, zone);
    const midnight = Date.parse(startOfLocalDay(today, zone));
    const start = Number(cfg.window?.startMinute);
    const end = Number(cfg.window?.endMinute);
    const validWindow = Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end <= 1440 && start < end;
    const dayEnd = localWallTimeMs(today, 1440, zone);
    let alreadySent = 0;
    let lastSendMs: number | null = null;
    for (const h of i.sentHistory ?? []) {
      if (h.mailboxId !== id) continue;
      const t = Date.parse(h.sentAt);
      if (!Number.isFinite(t)) continue;
      if (t >= midnight && t < dayEnd) alreadySent += 1;
      if (lastSendMs === null || t > lastSendMs) lastSendMs = t;
    }
    states.push({
      id,
      cap: effectiveCap(cfg.dailyCap),
      spacingMs: effectiveSpacingSec(cfg.minSpacingSec) * 1000,
      // An invalid window is empty: every slot falls outside it.
      windowStartMs: validWindow ? localWallTimeMs(today, start, zone) : midnight,
      windowEndMs: validWindow ? localWallTimeMs(today, end, zone) : midnight,
      alreadySent,
      planned: 0,
      lastSendMs,
    });
  }

  const plan: SendPlan = { slots: [], deferred: [], perMailbox: {} };
  for (const item of i.items ?? []) {
    if (!states.length) { plan.deferred.push({ itemId: item.itemId, reason: 'NO_MAILBOX' }); continue; }
    let best: { m: MailboxState; slot: number } | null = null;
    let anyCapLeft = false;
    for (const m of states) {
      if (m.alreadySent + m.planned >= m.cap) continue;
      anyCapLeft = true;
      const slot = nextSlotMs(m, nowMs);
      if (slot >= m.windowEndMs) continue;
      if (!best || slot < best.slot) best = { m, slot };
    }
    if (!best) { plan.deferred.push({ itemId: item.itemId, reason: anyCapLeft ? 'OUTSIDE_WINDOW' : 'CAP_REACHED' }); continue; }
    best.m.planned += 1;
    best.m.lastSendMs = best.slot;
    plan.slots.push({ itemId: item.itemId, mailboxId: best.m.id, plannedAt: new Date(best.slot).toISOString() });
  }
  for (const m of states) plan.perMailbox[m.id] = { cap: m.cap, alreadySent: m.alreadySent, planned: m.planned };
  return plan;
}
