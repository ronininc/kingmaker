// ── CRM WORKFORCE PRODUCTIVITY ────────────────────────────────────────────────
//
// An admin of ANY CRM we build gets a real-time dataset of employee productivity: who is working and
// who is not, right now. It is grounded ONLY in real WORK OUTPUT that already flows through the CRM —
// a lead added, a note-report filed, a message sent, a deal moved — weighted and rolled up per
// employee. It is NOT keystroke/screen surveillance (against the privacy doctrine, and gameable);
// "activity" always means a real unit of CRM work, and every weight/threshold is tunable.
//
// Split: `computeWorkforceProductivity` is PURE over a list of events (the valuable, hermetically
// testable logic); `recordActivity` / `getWorkforceProductivity` are the thin durable I/O around it.
// The engine is agnostic — no client, no industry, no fixed roster is hardcoded.

import { getGovernanceStorage } from '../storage/db.js';
import { generateId } from '../utils/ids.js';

/** A real unit of CRM work. Extend freely; unknown kinds fall back to weight 1. */
export type ActivityKind =
  | 'lead_added'      // accepted a target / created a lead
  | 'note_filed'      // filed a note-report (a command)
  | 'note_dispatched' // a note-report was run through the pipeline
  | 'message_sent'    // sent a customer message
  | 'deal_updated'    // moved a deal / queue status
  | 'queue_action'    // waitlist / queue change
  | 'login'           // signed in (a weak presence signal)
  | 'custom';

/** Default weights: filing/dispatching a command and moving a deal are worth more than a login. */
export const DEFAULT_ACTIVITY_WEIGHTS: Record<ActivityKind, number> = {
  lead_added: 2,
  note_filed: 3,
  note_dispatched: 3,
  message_sent: 2,
  deal_updated: 4,
  queue_action: 1,
  login: 0.5,
  custom: 1,
};

/** Live-status recency thresholds (minutes since the last work event). Tunable per client. */
export interface PresenceThresholds { activeMinutes: number; idleMinutes: number; }
export const DEFAULT_PRESENCE_THRESHOLDS: PresenceThresholds = { activeMinutes: 15, idleMinutes: 120 };

export interface ActivityEvent {
  employeeId: string;
  employeeName: string;
  kind: string;
  /** If omitted, resolved from the weight table (unknown kind → 1). */
  weight?: number;
  occurredAt: string; // ISO
}

export type PresenceStatus = 'active' | 'idle' | 'offline';

export interface EmployeeProductivity {
  employeeId: string;
  employeeName: string;
  status: PresenceStatus;
  lastActiveAt: string | null;
  minutesSinceActive: number | null;
  eventsToday: number;
  weightedToday: number;
  weightedWindow: number;
  /** Weighted work per distinct ACTIVE hour in the window (intensity while working, not clock time). */
  ratePerActiveHour: number;
  /** Count per activity kind over the window. */
  byKind: Record<string, number>;
  /** Today vs the window's prior-day average. */
  trend: 'up' | 'flat' | 'down';
}

export interface WorkforceDataset {
  generatedAt: string;
  windowDays: number;
  team: {
    totalEmployees: number;
    activeNow: number;
    idle: number;
    offline: number;
    eventsToday: number;
    weightedToday: number;
    weightedWindow: number;
  };
  /** Sorted: working first (active → idle → offline), then most productive today first. */
  employees: EmployeeProductivity[];
}

export interface WorkforceOptions {
  now?: Date;
  windowDays?: number;
  weights?: Partial<Record<string, number>>;
  thresholds?: PresenceThresholds;
  /** The full roster — so an employee who did NOTHING still shows (offline, 0): the "who's not
   *  working" signal. Merged with everyone seen in the events. */
  roster?: Array<{ employeeId: string; employeeName: string }>;
}

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const STATUS_RANK: Record<PresenceStatus, number> = { active: 0, idle: 1, offline: 2 };

function resolveWeight(kind: string, evWeight: number | undefined, weights: Partial<Record<string, number>>): number {
  if (typeof evWeight === 'number' && Number.isFinite(evWeight)) return evWeight;
  const w = weights[kind];
  if (typeof w === 'number' && Number.isFinite(w)) return w;
  const d = (DEFAULT_ACTIVITY_WEIGHTS as Record<string, number>)[kind];
  return typeof d === 'number' ? d : 1;
}

/** PURE: turn a flat activity-event list into the per-employee + team productivity dataset. */
export function computeWorkforceProductivity(events: ActivityEvent[], options: WorkforceOptions = {}): WorkforceDataset {
  const now = options.now ?? new Date();
  const nowMs = now.getTime();
  const windowDays = Math.max(1, Math.floor(options.windowDays ?? 7));
  const weights = options.weights ?? {};
  const thresholds = options.thresholds ?? DEFAULT_PRESENCE_THRESHOLDS;
  const windowStartMs = nowMs - windowDays * DAY_MS;
  const todayStartMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());

  interface Acc {
    employeeId: string; employeeName: string;
    lastMs: number | null;
    eventsToday: number; weightedToday: number; weightedWindow: number;
    byKind: Record<string, number>;
    activeHourBuckets: Set<number>;
  }
  const byEmp = new Map<string, Acc>();
  const ensure = (id: string, name: string): Acc => {
    let a = byEmp.get(id);
    if (!a) { a = { employeeId: id, employeeName: name, lastMs: null, eventsToday: 0, weightedToday: 0, weightedWindow: 0, byKind: {}, activeHourBuckets: new Set() }; byEmp.set(id, a); }
    else if (name && a.employeeName !== name) a.employeeName = name; // freshest name wins
    return a;
  };

  // Seed the roster so a zero-activity employee still surfaces (offline, 0).
  for (const r of options.roster ?? []) ensure(r.employeeId, r.employeeName);

  for (const ev of events) {
    const t = Date.parse(ev.occurredAt);
    if (!Number.isFinite(t) || t < windowStartMs || t > nowMs) continue; // window-scoped, no future
    const a = ensure(ev.employeeId, ev.employeeName);
    const w = resolveWeight(ev.kind, ev.weight, weights);
    a.weightedWindow += w;
    a.byKind[ev.kind] = (a.byKind[ev.kind] ?? 0) + 1;
    a.activeHourBuckets.add(Math.floor(t / HOUR_MS));
    if (a.lastMs === null || t > a.lastMs) a.lastMs = t;
    if (t >= todayStartMs) { a.eventsToday += 1; a.weightedToday += w; }
  }

  const employees: EmployeeProductivity[] = [...byEmp.values()].map((a) => {
    const minutesSinceActive = a.lastMs === null ? null : Math.max(0, Math.round((nowMs - a.lastMs) / 60_000));
    const status: PresenceStatus = minutesSinceActive === null ? 'offline'
      : minutesSinceActive <= thresholds.activeMinutes ? 'active'
      : minutesSinceActive <= thresholds.idleMinutes ? 'idle'
      : 'offline';
    const activeHours = a.activeHourBuckets.size;
    const ratePerActiveHour = activeHours > 0 ? Math.round((a.weightedWindow / activeHours) * 100) / 100 : 0;
    // Trend: today vs the average of the prior (windowDays-1) days.
    const priorDays = Math.max(1, windowDays - 1);
    const priorAvg = (a.weightedWindow - a.weightedToday) / priorDays;
    const trend: 'up' | 'flat' | 'down' = priorAvg <= 0
      ? (a.weightedToday > 0 ? 'up' : 'flat')
      : a.weightedToday > priorAvg * 1.15 ? 'up'
      : a.weightedToday < priorAvg * 0.85 ? 'down'
      : 'flat';
    return {
      employeeId: a.employeeId,
      employeeName: a.employeeName,
      status,
      lastActiveAt: a.lastMs === null ? null : new Date(a.lastMs).toISOString(),
      minutesSinceActive,
      eventsToday: a.eventsToday,
      weightedToday: Math.round(a.weightedToday * 100) / 100,
      weightedWindow: Math.round(a.weightedWindow * 100) / 100,
      ratePerActiveHour,
      byKind: a.byKind,
      trend,
    };
  });

  // Working first, then most productive today (a clear "who's on it / who's not" ordering).
  employees.sort((x, y) =>
    STATUS_RANK[x.status] - STATUS_RANK[y.status]
    || y.weightedToday - x.weightedToday
    || y.weightedWindow - x.weightedWindow
    || x.employeeName.localeCompare(y.employeeName),
  );

  const team = {
    totalEmployees: employees.length,
    activeNow: employees.filter((e) => e.status === 'active').length,
    idle: employees.filter((e) => e.status === 'idle').length,
    offline: employees.filter((e) => e.status === 'offline').length,
    eventsToday: employees.reduce((s, e) => s + e.eventsToday, 0),
    weightedToday: Math.round(employees.reduce((s, e) => s + e.weightedToday, 0) * 100) / 100,
    weightedWindow: Math.round(employees.reduce((s, e) => s + e.weightedWindow, 0) * 100) / 100,
  };

  return { generatedAt: now.toISOString(), windowDays, team, employees };
}

// ── Durable I/O ───────────────────────────────────────────────────────────────

export interface RecordActivityInput {
  tenantId: string;
  employeeId: string;
  employeeName: string;
  kind: ActivityKind | string;
  weight?: number;
  occurredAt?: string;
  meta?: Record<string, unknown>;
}

/** Append one work event. Append-only; best-effort at the call site (never fail the real action). */
export function recordActivity(input: RecordActivityInput): void {
  const tenantId = String(input.tenantId ?? '').trim();
  const employeeId = String(input.employeeId ?? '').trim();
  if (!tenantId || !employeeId) return; // no attribution → nothing to record
  const kind = String(input.kind ?? 'custom');
  const weight = typeof input.weight === 'number' && Number.isFinite(input.weight)
    ? input.weight
    : resolveWeight(kind, undefined, {});
  const occurredAt = input.occurredAt ?? new Date().toISOString();
  getGovernanceStorage().transaction('crmRecordActivity', (db) => {
    db.prepare(`
      INSERT INTO crm_activity_events (id, tenantId, employeeId, employeeName, kind, weight, occurredAt, metaJson)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(generateId('crmact'), tenantId, employeeId, String(input.employeeName ?? employeeId), kind, weight, occurredAt, JSON.stringify(input.meta ?? {}));
  });
}

/** Read the tenant's window of activity and compute the live workforce dataset. */
export function getWorkforceProductivity(tenantId: string, options: WorkforceOptions = {}): WorkforceDataset {
  const t = String(tenantId ?? '').trim();
  if (!t) return computeWorkforceProductivity([], options);
  const now = options.now ?? new Date();
  const windowDays = Math.max(1, Math.floor(options.windowDays ?? 7));
  const windowStart = new Date(now.getTime() - windowDays * DAY_MS).toISOString();
  const rows = getGovernanceStorage().transaction('crmReadActivity', (db) =>
    db.prepare(`
      SELECT employeeId, employeeName, kind, weight, occurredAt FROM crm_activity_events
      WHERE tenantId = ? AND occurredAt >= ?
      ORDER BY occurredAt ASC
    `).all(t, windowStart) as Array<{ employeeId: string; employeeName: string; kind: string; weight: number; occurredAt: string }>,
  );
  return computeWorkforceProductivity(rows, { ...options, now, windowDays });
}
