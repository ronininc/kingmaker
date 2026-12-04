// THE COMMS LEDGER — the autopilot's handled log ([[tss-comms-autopilot-vision]]).
// Channel watchers APPEND what arrived and what was done about it; "solomon report" READS the
// unreported tail and stamps it delivered. Append-only truth: nothing is deleted. Two ORTHOGONAL
// axes, deliberately separate: `state` is the ack lifecycle (NEW → ACK_QUEUED → ACK_SENT/ACK_FAILED),
// and `reportedAt` is whether the operator has been shown it. They must not be conflated — a report
// once flipped ACK_QUEUED rows to a REPORTED *state*, which erased the release queue so "send the
// acks" delivered nothing. Reporting now sets reportedAt and leaves the ack state intact.

import { getGovernanceStorage } from '../storage/db.js';
import { generateId } from '../utils/ids.js';
import { normalizeTenantId } from './tenant-context.js';

export type CommsChannel = 'imessage' | 'sms' | 'gmail' | 'whatsapp' | 'clover' | 'instagram' | 'facebook' | 'tiktok' | 'x' | 'linkedin' | 'discord' | 'telegram' | 'google_business' | 'yelp' | 'nextdoor';
export type CommsEventState = 'NEW' | 'ACK_QUEUED' | 'ACK_SENT' | 'ACK_FAILED' | 'REPORTED';

export interface CommsEvent {
  id: string;
  tenantId: string;
  channel: CommsChannel;
  direction: 'IN' | 'OUT';
  contactHandle: string;
  contactLabel: string | null;
  threadKey: string;
  summary: string;
  state: CommsEventState;
  ackDraft: string | null;
  receivedAt: string;
  createdAt: string;
  /** When 'solomon report' delivered this to the operator; NULL = still in the unreported tail. */
  reportedAt: string | null;
}

export function appendCommsEvent(input: {
  tenantId: string; channel: CommsChannel; direction: 'IN' | 'OUT';
  contactHandle: string; contactLabel?: string | null; threadKey: string;
  summary: string; state?: CommsEventState; ackDraft?: string | null; receivedAt?: string;
}): CommsEvent {
  const tenantId = normalizeTenantId(input.tenantId);
  const event: CommsEvent = {
    id: generateId('comms_evt'),
    tenantId,
    channel: input.channel,
    direction: input.direction,
    contactHandle: String(input.contactHandle).slice(0, 160),
    contactLabel: input.contactLabel ? String(input.contactLabel).slice(0, 160) : null,
    threadKey: String(input.threadKey).slice(0, 200),
    summary: String(input.summary).slice(0, 300),
    state: input.state ?? 'NEW',
    ackDraft: input.ackDraft ? String(input.ackDraft).slice(0, 500) : null,
    receivedAt: input.receivedAt ?? new Date().toISOString(),
    createdAt: new Date().toISOString(),
    reportedAt: null,
  };
  getGovernanceStorage().write('commsLedger.append', (db) => {
    db.prepare(`INSERT INTO comms_events (id, tenantId, channel, direction, contactHandle, contactLabel, threadKey, summary, state, ackDraft, receivedAt, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(event.id, event.tenantId, event.channel, event.direction, event.contactHandle, event.contactLabel, event.threadKey, event.summary, event.state, event.ackDraft, event.receivedAt, event.createdAt);
  });
  return event;
}

/** The unreported tail — what "solomon report" has not yet delivered to the operator. */
export function listUnreportedCommsEvents(tenantIdValue: string, limit = 100): CommsEvent[] {
  const tenantId = normalizeTenantId(tenantIdValue);
  return getGovernanceStorage().read('commsLedger.listUnreported', (db) =>
    db.prepare(`SELECT * FROM comms_events WHERE tenantId = ? AND reportedAt IS NULL AND state <> 'REPORTED' ORDER BY receivedAt ASC LIMIT ?`)
      .all(tenantId, Math.max(1, Math.min(limit, 500))) as unknown as CommsEvent[]);
}

/** Recent events regardless of reported state — activity surfaces (the CRM wall feed) read this. */
export function listRecentCommsEvents(tenantIdValue: string, sinceIso: string, limit = 50): CommsEvent[] {
  const tenantId = normalizeTenantId(tenantIdValue);
  return getGovernanceStorage().read('commsLedger.listRecent', (db) =>
    db.prepare(`SELECT * FROM comms_events WHERE tenantId = ? AND receivedAt >= ? ORDER BY receivedAt DESC LIMIT ?`)
      .all(tenantId, sinceIso, Math.max(1, Math.min(limit, 200))) as unknown as CommsEvent[]);
}

/** Totals and the oldest counted event are independent of a bounded activity rail. */
export function getCommsActivityCounts(tenantIdValue: string, sinceIso: string) {
  const tenantId = normalizeTenantId(tenantIdValue);
  return getGovernanceStorage().read('commsLedger.activityCounts', (db) => {
    const row = db.prepare(`SELECT
      COUNT(CASE WHEN receivedAt >= ? THEN 1 END) AS recentCount,
      MIN(CASE WHEN receivedAt >= ? THEN receivedAt END) AS earliestReceivedAt,
      COUNT(CASE WHEN state='ACK_QUEUED' THEN 1 END) AS acksQueued
      FROM comms_events WHERE tenantId=?`).get(sinceIso, sinceIso, tenantId) as unknown as
      { recentCount: number; earliestReceivedAt: string | null; acksQueued: number };
    return { recentCount: Number(row.recentCount), earliestReceivedAt: row.earliestReceivedAt, acksQueued: Number(row.acksQueued) };
  });
}

export type CommsOpenWork = Pick<CommsEvent, 'channel' | 'direction' | 'contactHandle' | 'contactLabel' | 'threadKey' | 'summary' | 'state'>;

/** Visit open work inside the guarded read without materializing the ledger or acknowledgement drafts.
 * A synchronous visitor may return false once it has enough work for every displayed merchant. */
export function visitUnreportedCommsWork(tenantIdValue: string, visit: (event: CommsOpenWork) => boolean | void): void {
  const tenantId = normalizeTenantId(tenantIdValue);
  getGovernanceStorage().read('commsLedger.visitOpenWork', (db) => {
    const rows = db.prepare(`SELECT channel, direction, contactHandle, contactLabel, threadKey, summary, state
      FROM comms_events WHERE tenantId=? AND reportedAt IS NULL
        AND (state IN ('ACK_QUEUED','ACK_FAILED') OR (state='NEW' AND direction='IN'))
      ORDER BY receivedAt ASC, id ASC`).iterate(tenantId);
    for (const row of rows) if (visit(row as unknown as CommsOpenWork) === false) break;
  });
}

/** Events in one state — the release lane lists ACK_QUEUED. */
export function listCommsEventsByState(tenantIdValue: string, state: CommsEventState, limit = 50): CommsEvent[] {
  const tenantId = normalizeTenantId(tenantIdValue);
  return getGovernanceStorage().read('commsLedger.listByState', (db) =>
    db.prepare(`SELECT * FROM comms_events WHERE tenantId = ? AND state = ? ORDER BY receivedAt ASC LIMIT ?`)
      .all(tenantId, state, Math.max(1, Math.min(limit, 200))) as unknown as CommsEvent[]);
}

/** Move one event's state (the release lane's ACK_QUEUED → ACK_SENT/ACK_FAILED transitions). */
export function updateCommsEventState(tenantIdValue: string, eventId: string, state: CommsEventState): boolean {
  const tenantId = normalizeTenantId(tenantIdValue);
  let changed = 0;
  getGovernanceStorage().write('commsLedger.updateState', (db) => {
    changed = Number(db.prepare(`UPDATE comms_events SET state = ? WHERE tenantId = ? AND id = ?`).run(state, tenantId, String(eventId)).changes);
  });
  return changed === 1;
}

/** Stamp a delivered batch reportedAt — the next check-in shows only what is genuinely new. This
 *  NEVER changes an event's ack `state`: an ACK_QUEUED row stays releasable after it is reported, so
 *  the walk-away → report → "send the acks" sequence delivers (the queue is not erased by a report). */
export function markCommsEventsReported(tenantIdValue: string, eventIds: string[]): number {
  if (eventIds.length === 0) return 0;
  const tenantId = normalizeTenantId(tenantIdValue);
  const reportedAt = new Date().toISOString();
  let changed = 0;
  getGovernanceStorage().write('commsLedger.markReported', (db) => {
    const update = db.prepare(`UPDATE comms_events SET reportedAt = ? WHERE tenantId = ? AND id = ? AND reportedAt IS NULL`);
    for (const id of eventIds.slice(0, 500)) changed += Number(update.run(reportedAt, tenantId, String(id)).changes);
  });
  return changed;
}

/** Thread keys that already carry a DRAFTED-or-ATTEMPTED interim ack (ACK_QUEUED/ACK_SENT/ACK_FAILED).
 *  Watchers consult this so a chatty contact is acked ONCE per thread, not once per poll batch. */
export function ackedThreadKeys(tenantIdValue: string): Set<string> {
  const tenantId = normalizeTenantId(tenantIdValue);
  const rows = getGovernanceStorage().read('commsLedger.ackedThreads', (db) =>
    db.prepare(`SELECT DISTINCT threadKey FROM comms_events WHERE tenantId = ? AND state IN ('ACK_QUEUED','ACK_SENT','ACK_FAILED')`)
      .all(tenantId) as unknown as Array<{ threadKey: string }>);
  return new Set(rows.map((r) => r.threadKey));
}

// ── Watch state (per channel arm + watermark) ────────────────────────────────────────────────
export interface CommsWatchState { armed: boolean; watermark: string | null; updatedAt: string | null }

export function getCommsWatchState(tenantIdValue: string, channel: CommsChannel): CommsWatchState {
  const tenantId = normalizeTenantId(tenantIdValue);
  const row = getGovernanceStorage().read('commsLedger.watchState', (db) =>
    db.prepare('SELECT armed, watermark, updatedAt FROM comms_watch_state WHERE tenantId = ? AND channel = ?').get(tenantId, channel) as { armed: number; watermark: string | null; updatedAt: string } | undefined);
  return row ? { armed: row.armed === 1, watermark: row.watermark, updatedAt: row.updatedAt } : { armed: false, watermark: null, updatedAt: null };
}

export function setCommsWatchState(tenantIdValue: string, channel: CommsChannel, patch: { armed?: boolean; watermark?: string | null }): void {
  const tenantId = normalizeTenantId(tenantIdValue);
  const current = getCommsWatchState(tenantId, channel);
  const armed = patch.armed ?? current.armed;
  const watermark = patch.watermark !== undefined ? patch.watermark : current.watermark;
  getGovernanceStorage().write('commsLedger.setWatchState', (db) => {
    db.prepare(`INSERT INTO comms_watch_state (tenantId, channel, armed, watermark, updatedAt) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(tenantId, channel) DO UPDATE SET armed=excluded.armed, watermark=excluded.watermark, updatedAt=excluded.updatedAt`)
      .run(tenantId, channel, armed ? 1 : 0, watermark, new Date().toISOString());
  });
}
