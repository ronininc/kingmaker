// WP5 — the user's goal model: goals, goal events and reminders.
//
// Tables (created lazily with getDb().exec, architecture A4), every row keyed by tenant AND user:
//   cs_goals        goal_id, title, detail, horizon, due_at, metric, priority 1-5,
//                   status active|paused|done|dropped, parent_goal_id, keywords, source {utteranceId, mode}
//   cs_goal_events  an append-only history per goal (created / updated / outcome …)
//   cs_reminders    text, due_at, status pending|fired|cancelled, optional goal link
//
// EVERY mutation runs inside one governed storage transaction together with its ledger row
// (goal.* / reminder.*): if the ledger append fails, the mutation rolls back — there is no
// un-audited change. Ledger rows carry a sha256 of the title/text and a masked preview of at most
// 80 characters, never the raw words (A4).
import { randomBytes } from 'node:crypto';
import { getDb, getGovernanceStorage } from '../../storage/db.js';
import { appendLedger } from '../../storage/ledger.js';
import { CS_KEYS, getControlService, sha256Hex, type ControlEventBus, type GoalStatus, type GoalSummary } from '../control-surface/contracts.js';

export type ReminderStatus = 'pending' | 'fired' | 'cancelled';

export interface GoalSource { utteranceId?: string | null; mode?: 'voice' | 'text' | 'ui' | null }

export interface GoalRecord extends GoalSummary {
  tenantId: string;
  userId: string;
  detail: string | null;
  metric: string | null;
  parentGoalId: string | null;
  source: GoalSource;
  createdAt: string;
  updatedAt: string;
}

export interface GoalEventRecord {
  eventId: string;
  tenantId: string;
  userId: string;
  goalId: string;
  kind: string;
  runId: string | null;
  outcome: 'advanced' | 'failed' | 'neutral' | null;
  note: string | null;
  createdAt: string;
}

export interface ReminderRecord {
  reminderId: string;
  tenantId: string;
  userId: string;
  text: string;
  dueAt: string;
  status: ReminderStatus;
  goalId: string | null;
  source: GoalSource;
  createdAt: string;
  firedAt: string | null;
}

/** Who made the change — goes on the ledger row, never the transcript. */
export interface GoalActor { principalKind: string; principalReason?: string | null; decisionId?: string | null }

export const GOAL_STATUSES: readonly GoalStatus[] = ['active', 'paused', 'done', 'dropped'];
const TITLE_MAX = 200;
const DETAIL_MAX = 2000;

let clock: () => Date = () => new Date();
/** Test seam: pin the store's clock. */
export function __setGoalStoreClock(fn: (() => Date) | null): void { clock = fn ?? (() => new Date()); }

let ensuredFor: unknown = null;
export function ensureGoalTables(): void {
  const db = getDb();
  if (ensuredFor === db) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS cs_goals (
      tenant_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      goal_id TEXT NOT NULL,
      title TEXT NOT NULL,
      detail TEXT,
      horizon TEXT,
      due_at TEXT,
      metric TEXT,
      priority INTEGER NOT NULL DEFAULT 3,
      status TEXT NOT NULL DEFAULT 'active',
      parent_goal_id TEXT,
      keywords_json TEXT NOT NULL DEFAULT '[]',
      source_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (tenant_id, goal_id)
    );
    CREATE INDEX IF NOT EXISTS idx_cs_goals_owner ON cs_goals (tenant_id, user_id, status);
    CREATE TABLE IF NOT EXISTS cs_goal_events (
      event_id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      goal_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      run_id TEXT,
      outcome TEXT,
      note TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_cs_goal_events_goal ON cs_goal_events (tenant_id, user_id, goal_id, created_at);
    CREATE TABLE IF NOT EXISTS cs_reminders (
      tenant_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      reminder_id TEXT NOT NULL,
      text TEXT NOT NULL,
      due_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      goal_id TEXT,
      source_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      fired_at TEXT,
      PRIMARY KEY (tenant_id, reminder_id)
    );
    CREATE INDEX IF NOT EXISTS idx_cs_reminders_due ON cs_reminders (status, due_at);
    CREATE INDEX IF NOT EXISTS idx_cs_reminders_owner ON cs_reminders (tenant_id, user_id, status);
  `);
  ensuredFor = db;
}

// ── helpers ──────────────────────────────────────────────────────────────────────────────────────
function newId(prefix: string): string { return `${prefix}_${randomBytes(8).toString('hex')}`; }
function nowIso(): string { return clock().toISOString(); }

function clean(value: unknown, max: number): string {
  return String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
}

/** At most 80 chars; digits and e-mail addresses masked. */
export function maskedPreview(text: string): string {
  const masked = clean(text, 400).replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]').replace(/\d/g, '#');
  return masked.length > 80 ? `${masked.slice(0, 79)}…` : masked;
}

const STOP = new Set([
  'a', 'an', 'and', 'the', 'to', 'of', 'for', 'in', 'on', 'at', 'by', 'my', 'our', 'is', 'are', 'be', 'it', 'this', 'that', 'with',
  'from', 'into', 'goal', 'goals', 'get', 'got', 'do', 'make', 'i', 'me', 'we', 'us', 'your', 'you', 'so', 'as', 'or', 'up', 'out',
  'about', 'will', 'want', 'need', 'have', 'has', 'more', 'some', 'all', 'am', 'was', 'were', 'than', 'then', 'there', 'their',
]);
export function contentTokens(text: string): string[] {
  return (String(text ?? '').toLowerCase().normalize('NFKC').match(/[\p{L}\p{N}]+/gu) ?? [])
    .map((token) => token.replace(/'s$/, ''))
    .filter((token) => token.length > 1 && !STOP.has(token));
}
export function deriveKeywords(title: string, detail?: string | null): string[] {
  return [...new Set(contentTokens(`${title} ${detail ?? ''}`))].slice(0, 12);
}

function parseJson<T>(raw: unknown, fallback: T): T {
  try { return JSON.parse(String(raw ?? '')) as T; } catch { return fallback; }
}

type Row = Record<string, unknown>;
function toGoal(row: Row): GoalRecord {
  return {
    tenantId: String(row.tenant_id), userId: String(row.user_id), goalId: String(row.goal_id),
    title: String(row.title), detail: row.detail == null ? null : String(row.detail),
    horizon: row.horizon == null ? null : String(row.horizon), dueAt: row.due_at == null ? null : String(row.due_at),
    metric: row.metric == null ? null : String(row.metric), priority: Number(row.priority),
    status: String(row.status) as GoalStatus, parentGoalId: row.parent_goal_id == null ? null : String(row.parent_goal_id),
    keywords: parseJson<string[]>(row.keywords_json, []), source: parseJson<GoalSource>(row.source_json, {}),
    createdAt: String(row.created_at), updatedAt: String(row.updated_at),
  };
}
function toEvent(row: Row): GoalEventRecord {
  return {
    eventId: String(row.event_id), tenantId: String(row.tenant_id), userId: String(row.user_id), goalId: String(row.goal_id),
    kind: String(row.kind), runId: row.run_id == null ? null : String(row.run_id),
    outcome: row.outcome == null ? null : String(row.outcome) as GoalEventRecord['outcome'],
    note: row.note == null ? null : String(row.note), createdAt: String(row.created_at),
  };
}
function toReminder(row: Row): ReminderRecord {
  return {
    reminderId: String(row.reminder_id), tenantId: String(row.tenant_id), userId: String(row.user_id), text: String(row.text),
    dueAt: String(row.due_at), status: String(row.status) as ReminderStatus, goalId: row.goal_id == null ? null : String(row.goal_id),
    source: parseJson<GoalSource>(row.source_json, {}), createdAt: String(row.created_at), firedAt: row.fired_at == null ? null : String(row.fired_at),
  };
}

function requireOwner(tenantId: string, userId: string): void {
  if (!String(tenantId ?? '').trim()) throw new Error('FAIL_CLOSED: goals need a tenant.');
  if (!String(userId ?? '').trim()) throw new Error('FAIL_CLOSED: goals need a user.');
}

function ledger(input: { tenantId: string; userId: string; kind: string; actor: GoalActor; subjectId: string; text?: string | null; detail?: Record<string, unknown>; status?: string }): void {
  appendLedger({
    tenantId: input.tenantId,
    userId: input.userId,
    recordType: 'ACTION',
    requestPayload: {
      kind: input.kind,
      subjectId: input.subjectId,
      principalKind: input.actor.principalKind,
      principalReason: input.actor.principalReason ?? null,
      decisionId: input.actor.decisionId ?? null,
      textSha256: input.text ? sha256Hex(clean(input.text, 4000)) : null,
      preview: input.text ? maskedPreview(input.text) : null,
      ...(input.detail ?? {}),
    },
    responsePayload: { status: input.status ?? 'OK' },
  });
}

/** One governed transaction: the row change and its ledger row commit together or not at all. */
function mutate<T>(operation: string, fn: () => T): T {
  ensureGoalTables();
  return getGovernanceStorage().transaction(operation, () => fn());
}

/** After a committed change: tell the owner's surfaces (goal.changed on the control event bus). Best-effort. */
function notifyChanged(tenantId: string, data: Record<string, unknown>): void {
  try {
    const bus = getControlService<ControlEventBus>(CS_KEYS.events);
    bus?.publish({ type: 'goal.changed', tenantId, at: nowIso(), data });
  } catch { /* observation only */ }
}

function insertEvent(tenantId: string, userId: string, goalId: string, kind: string, extra: { runId?: string | null; outcome?: GoalEventRecord['outcome']; note?: string | null } = {}): GoalEventRecord {
  const event: GoalEventRecord = {
    eventId: newId('gevt'), tenantId, userId, goalId, kind,
    runId: extra.runId ?? null, outcome: extra.outcome ?? null, note: extra.note ? clean(extra.note, 500) : null, createdAt: nowIso(),
  };
  getDb().prepare(`INSERT INTO cs_goal_events (event_id, tenant_id, user_id, goal_id, kind, run_id, outcome, note, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(event.eventId, tenantId, userId, goalId, kind, event.runId, event.outcome, event.note, event.createdAt);
  return event;
}

function normalizePriority(value: unknown, fallback = 3): number {
  if (value === null || value === undefined || value === '') return fallback;
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.max(1, Math.min(5, n)) : fallback;
}
function normalizeDueAt(value: unknown): string | null {
  if (value == null || value === '') return null;
  const d = new Date(String(value));
  if (Number.isNaN(d.getTime())) throw new Error('INVALID_DUE_AT: dueAt must be an ISO date/time.');
  return d.toISOString();
}

// ── goals ────────────────────────────────────────────────────────────────────────────────────────
export function captureGoal(input: {
  tenantId: string; userId: string; title: string; detail?: string | null; horizon?: string | null; dueAt?: string | null;
  metric?: string | null; priority?: number | null; parentGoalId?: string | null; source?: GoalSource; actor: GoalActor;
}): GoalRecord {
  requireOwner(input.tenantId, input.userId);
  const title = clean(input.title, TITLE_MAX);
  if (!title) throw new Error('GOAL_TITLE_REQUIRED');
  const detail = input.detail ? clean(input.detail, DETAIL_MAX) : null;
  const dueAt = normalizeDueAt(input.dueAt);
  const parentGoalId = input.parentGoalId ? clean(input.parentGoalId, 80) : null;
  const captured = mutate('goal.capture', () => {
    if (parentGoalId && !getGoal(input.tenantId, input.userId, parentGoalId)) throw new Error('PARENT_GOAL_NOT_FOUND');
    const at = nowIso();
    const goal: GoalRecord = {
      tenantId: input.tenantId, userId: input.userId, goalId: newId('goal'), title, detail,
      horizon: input.horizon ? clean(input.horizon, 80) : null, dueAt, metric: input.metric ? clean(input.metric, 200) : null,
      priority: normalizePriority(input.priority), status: 'active', parentGoalId,
      keywords: deriveKeywords(title, detail), source: { utteranceId: input.source?.utteranceId ?? null, mode: input.source?.mode ?? null },
      createdAt: at, updatedAt: at,
    };
    getDb().prepare(`INSERT INTO cs_goals (tenant_id, user_id, goal_id, title, detail, horizon, due_at, metric, priority, status, parent_goal_id, keywords_json, source_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      goal.tenantId, goal.userId, goal.goalId, goal.title, goal.detail, goal.horizon, goal.dueAt, goal.metric, goal.priority,
      goal.status, goal.parentGoalId, JSON.stringify(goal.keywords), JSON.stringify(goal.source), goal.createdAt, goal.updatedAt);
    insertEvent(goal.tenantId, goal.userId, goal.goalId, 'created');
    ledger({ tenantId: goal.tenantId, userId: goal.userId, kind: 'goal.captured', actor: input.actor, subjectId: goal.goalId, text: goal.title, detail: { priority: goal.priority, dueAt: goal.dueAt, horizon: goal.horizon } });
    return goal;
  });
  notifyChanged(input.tenantId, { change: 'captured', goalId: captured.goalId, userId: input.userId });
  return captured;
}

export function getGoal(tenantId: string, userId: string, goalId: string): GoalRecord | null {
  ensureGoalTables();
  const row = getDb().prepare('SELECT * FROM cs_goals WHERE tenant_id = ? AND user_id = ? AND goal_id = ?').get(tenantId, userId, goalId) as Row | undefined;
  return row ? toGoal(row) : null;
}

export function listGoals(tenantId: string, userId: string, options: { status?: GoalStatus | 'all'; limit?: number } = {}): GoalRecord[] {
  ensureGoalTables();
  const limit = Math.max(1, Math.min(500, Math.floor(options.limit ?? 200)));
  const status = options.status ?? 'all';
  const rows = (status === 'all'
    ? getDb().prepare('SELECT * FROM cs_goals WHERE tenant_id = ? AND user_id = ? ORDER BY updated_at DESC LIMIT ?').all(tenantId, userId, limit)
    : getDb().prepare('SELECT * FROM cs_goals WHERE tenant_id = ? AND user_id = ? AND status = ? ORDER BY updated_at DESC LIMIT ?').all(tenantId, userId, status, limit)) as Row[];
  return rows.map(toGoal);
}

/** Active goals, most important first: priority desc, then the nearest due date, then the most recently touched. */
export function listActiveGoalsOrdered(tenantId: string, userId: string, limit = 5): GoalRecord[] {
  const goals = listGoals(tenantId, userId, { status: 'active', limit: 500 });
  goals.sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority;
    const ad = a.dueAt ? Date.parse(a.dueAt) : Number.POSITIVE_INFINITY;
    const bd = b.dueAt ? Date.parse(b.dueAt) : Number.POSITIVE_INFINITY;
    if (ad !== bd) return ad - bd;
    return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
  });
  return goals.slice(0, Math.max(1, Math.min(50, Math.floor(limit))));
}

export interface GoalPatch {
  title?: string; detail?: string | null; horizon?: string | null; dueAt?: string | null; metric?: string | null;
  priority?: number; status?: GoalStatus; parentGoalId?: string | null;
}

export function updateGoal(input: { tenantId: string; userId: string; goalId: string; patch: GoalPatch; actor: GoalActor }): GoalRecord | null {
  requireOwner(input.tenantId, input.userId);
  const patch = input.patch ?? {};
  if (patch.status !== undefined && !GOAL_STATUSES.includes(patch.status)) throw new Error('INVALID_GOAL_STATUS');
  const updated = mutate('goal.update', () => {
    const current = getGoal(input.tenantId, input.userId, input.goalId);
    if (!current) return null;
    const next: GoalRecord = { ...current };
    const changed: string[] = [];
    if (patch.title !== undefined) { const t = clean(patch.title, TITLE_MAX); if (!t) throw new Error('GOAL_TITLE_REQUIRED'); if (t !== next.title) { next.title = t; changed.push('title'); } }
    if (patch.detail !== undefined) { next.detail = patch.detail ? clean(patch.detail, DETAIL_MAX) : null; changed.push('detail'); }
    if (patch.horizon !== undefined) { next.horizon = patch.horizon ? clean(patch.horizon, 80) : null; changed.push('horizon'); }
    if (patch.dueAt !== undefined) { next.dueAt = normalizeDueAt(patch.dueAt); changed.push('dueAt'); }
    if (patch.metric !== undefined) { next.metric = patch.metric ? clean(patch.metric, 200) : null; changed.push('metric'); }
    if (patch.priority !== undefined) { next.priority = normalizePriority(patch.priority, next.priority); changed.push('priority'); }
    if (patch.status !== undefined && patch.status !== next.status) { next.status = patch.status; changed.push('status'); }
    if (patch.parentGoalId !== undefined) {
      const parent = patch.parentGoalId ? clean(patch.parentGoalId, 80) : null;
      if (parent && (parent === next.goalId || !getGoal(input.tenantId, input.userId, parent))) throw new Error('PARENT_GOAL_NOT_FOUND');
      next.parentGoalId = parent; changed.push('parentGoalId');
    }
    if (!changed.length) return current;
    next.keywords = deriveKeywords(next.title, next.detail);
    next.updatedAt = nowIso();
    getDb().prepare(`UPDATE cs_goals SET title = ?, detail = ?, horizon = ?, due_at = ?, metric = ?, priority = ?, status = ?, parent_goal_id = ?, keywords_json = ?, updated_at = ?
      WHERE tenant_id = ? AND user_id = ? AND goal_id = ?`).run(
      next.title, next.detail, next.horizon, next.dueAt, next.metric, next.priority, next.status, next.parentGoalId,
      JSON.stringify(next.keywords), next.updatedAt, input.tenantId, input.userId, input.goalId);
    insertEvent(input.tenantId, input.userId, input.goalId, changed.includes('status') ? `status:${next.status}` : 'updated', { note: changed.join(',') });
    ledger({ tenantId: input.tenantId, userId: input.userId, kind: 'goal.updated', actor: input.actor, subjectId: input.goalId, text: next.title, detail: { changed, status: next.status, priority: next.priority } });
    return next;
  });
  if (updated) notifyChanged(input.tenantId, { change: 'updated', goalId: input.goalId, userId: input.userId });
  return updated;
}

export function deleteGoal(input: { tenantId: string; userId: string; goalId: string; actor: GoalActor }): boolean {
  requireOwner(input.tenantId, input.userId);
  const deleted = mutate('goal.delete', () => {
    const current = getGoal(input.tenantId, input.userId, input.goalId);
    if (!current) return false;
    getDb().prepare('DELETE FROM cs_goals WHERE tenant_id = ? AND user_id = ? AND goal_id = ?').run(input.tenantId, input.userId, input.goalId);
    // Children keep existing; they simply lose their parent link.
    getDb().prepare('UPDATE cs_goals SET parent_goal_id = NULL WHERE tenant_id = ? AND user_id = ? AND parent_goal_id = ?').run(input.tenantId, input.userId, input.goalId);
    insertEvent(input.tenantId, input.userId, input.goalId, 'deleted');
    ledger({ tenantId: input.tenantId, userId: input.userId, kind: 'goal.deleted', actor: input.actor, subjectId: input.goalId, text: current.title });
    return true;
  });
  if (deleted) notifyChanged(input.tenantId, { change: 'deleted', goalId: input.goalId, userId: input.userId });
  return deleted;
}

export function recordGoalOutcome(input: {
  tenantId: string; userId: string; goalId: string; runId: string; outcome: 'advanced' | 'failed' | 'neutral'; note: string; actor: GoalActor;
}): GoalEventRecord {
  requireOwner(input.tenantId, input.userId);
  if (!['advanced', 'failed', 'neutral'].includes(input.outcome)) throw new Error('INVALID_GOAL_OUTCOME');
  const recorded = mutate('goal.outcome', () => {
    const goal = getGoal(input.tenantId, input.userId, input.goalId);
    if (!goal) throw new Error('GOAL_NOT_FOUND');
    const event = insertEvent(input.tenantId, input.userId, input.goalId, 'outcome', { runId: input.runId, outcome: input.outcome, note: input.note });
    getDb().prepare('UPDATE cs_goals SET updated_at = ? WHERE tenant_id = ? AND user_id = ? AND goal_id = ?').run(event.createdAt, input.tenantId, input.userId, input.goalId);
    ledger({ tenantId: input.tenantId, userId: input.userId, kind: 'goal.outcome', actor: input.actor, subjectId: input.goalId, text: input.note, detail: { runId: input.runId, outcome: input.outcome, eventId: event.eventId } });
    return event;
  });
  notifyChanged(input.tenantId, { change: 'outcome', goalId: input.goalId, userId: input.userId, outcome: input.outcome });
  return recorded;
}

export function listGoalEvents(tenantId: string, userId: string, goalId: string, limit = 200): GoalEventRecord[] {
  ensureGoalTables();
  const rows = getDb().prepare('SELECT * FROM cs_goal_events WHERE tenant_id = ? AND user_id = ? AND goal_id = ? ORDER BY created_at ASC, rowid ASC LIMIT ?')
    .all(tenantId, userId, goalId, Math.max(1, Math.min(1000, Math.floor(limit)))) as Row[];
  return rows.map(toEvent);
}

// ── references ("the beta goal") ────────────────────────────────────────────────────────────────
export interface RefResolution<T> { match: T | null; candidates: T[]; score: number }

/** Resolve a spoken reference by token overlap: share of the reference's content words found in
 *  the goal's title + keywords, >= 0.5. Several goals tied at the best score → ambiguous (candidates). */
export function resolveGoalRef(tenantId: string, userId: string, ref: string, options: { includeClosed?: boolean } = {}): RefResolution<GoalRecord> {
  const refTokens = [...new Set(contentTokens(ref))];
  if (!refTokens.length) return { match: null, candidates: [], score: 0 };
  const pool = listGoals(tenantId, userId, { status: 'all', limit: 500 }).filter((g) => options.includeClosed || g.status === 'active' || g.status === 'paused');
  const scored = pool.map((goal) => {
    const tokens = new Set([...contentTokens(goal.title), ...goal.keywords]);
    return { goal, score: refTokens.filter((t) => tokens.has(t)).length / refTokens.length };
  }).filter((entry) => entry.score >= 0.5).sort((a, b) => b.score - a.score);
  if (!scored.length) return { match: null, candidates: [], score: 0 };
  const best = scored[0].score;
  const top = scored.filter((entry) => entry.score === best);
  if (top.length > 1) return { match: null, candidates: top.map((entry) => entry.goal), score: best };
  return { match: scored[0].goal, candidates: [], score: best };
}

// ── reminders ────────────────────────────────────────────────────────────────────────────────────
export function createReminder(input: { tenantId: string; userId: string; text: string; dueAt: string; goalId?: string | null; source?: GoalSource; actor: GoalActor }): ReminderRecord {
  requireOwner(input.tenantId, input.userId);
  const text = clean(input.text, 500);
  if (!text) throw new Error('REMINDER_TEXT_REQUIRED');
  const dueAt = normalizeDueAt(input.dueAt);
  if (!dueAt) throw new Error('REMINDER_DUE_AT_REQUIRED');
  const created = mutate('reminder.create', () => {
    if (input.goalId && !getGoal(input.tenantId, input.userId, input.goalId)) throw new Error('GOAL_NOT_FOUND');
    const reminder: ReminderRecord = {
      reminderId: newId('rem'), tenantId: input.tenantId, userId: input.userId, text, dueAt, status: 'pending',
      goalId: input.goalId ?? null, source: { utteranceId: input.source?.utteranceId ?? null, mode: input.source?.mode ?? null },
      createdAt: nowIso(), firedAt: null,
    };
    getDb().prepare(`INSERT INTO cs_reminders (tenant_id, user_id, reminder_id, text, due_at, status, goal_id, source_json, created_at, fired_at)
      VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, NULL)`).run(reminder.tenantId, reminder.userId, reminder.reminderId, reminder.text, reminder.dueAt, reminder.goalId, JSON.stringify(reminder.source), reminder.createdAt);
    ledger({ tenantId: reminder.tenantId, userId: reminder.userId, kind: 'reminder.created', actor: input.actor, subjectId: reminder.reminderId, text: reminder.text, detail: { dueAt: reminder.dueAt, goalId: reminder.goalId } });
    return reminder;
  });
  notifyChanged(input.tenantId, { change: 'reminder_created', reminderId: created.reminderId, userId: input.userId });
  return created;
}

export function getReminder(tenantId: string, userId: string, reminderId: string): ReminderRecord | null {
  ensureGoalTables();
  const row = getDb().prepare('SELECT * FROM cs_reminders WHERE tenant_id = ? AND user_id = ? AND reminder_id = ?').get(tenantId, userId, reminderId) as Row | undefined;
  return row ? toReminder(row) : null;
}

export function listReminders(tenantId: string, userId: string, options: { status?: ReminderStatus | 'all'; limit?: number } = {}): ReminderRecord[] {
  ensureGoalTables();
  const limit = Math.max(1, Math.min(500, Math.floor(options.limit ?? 200)));
  const status = options.status ?? 'pending';
  const rows = (status === 'all'
    ? getDb().prepare('SELECT * FROM cs_reminders WHERE tenant_id = ? AND user_id = ? ORDER BY due_at ASC LIMIT ?').all(tenantId, userId, limit)
    : getDb().prepare('SELECT * FROM cs_reminders WHERE tenant_id = ? AND user_id = ? AND status = ? ORDER BY due_at ASC LIMIT ?').all(tenantId, userId, status, limit)) as Row[];
  return rows.map(toReminder);
}

export function cancelReminder(input: { tenantId: string; userId: string; reminderId: string; actor: GoalActor }): boolean {
  requireOwner(input.tenantId, input.userId);
  const cancelled = mutate('reminder.cancel', () => {
    const current = getReminder(input.tenantId, input.userId, input.reminderId);
    if (!current || current.status !== 'pending') return false;
    getDb().prepare("UPDATE cs_reminders SET status = 'cancelled' WHERE tenant_id = ? AND user_id = ? AND reminder_id = ? AND status = 'pending'").run(input.tenantId, input.userId, input.reminderId);
    ledger({ tenantId: input.tenantId, userId: input.userId, kind: 'reminder.cancelled', actor: input.actor, subjectId: input.reminderId, text: current.text });
    return true;
  });
  if (cancelled) notifyChanged(input.tenantId, { change: 'reminder_cancelled', reminderId: input.reminderId, userId: input.userId });
  return cancelled;
}

export function resolveReminderRef(tenantId: string, userId: string, ref: string): RefResolution<ReminderRecord> {
  const refTokens = [...new Set(contentTokens(ref))];
  if (!refTokens.length) return { match: null, candidates: [], score: 0 };
  const scored = listReminders(tenantId, userId, { status: 'pending' }).map((reminder) => {
    const tokens = new Set(contentTokens(reminder.text));
    return { reminder, score: refTokens.filter((t) => tokens.has(t)).length / refTokens.length };
  }).filter((entry) => entry.score >= 0.5).sort((a, b) => b.score - a.score);
  if (!scored.length) return { match: null, candidates: [], score: 0 };
  const top = scored.filter((entry) => entry.score === scored[0].score);
  if (top.length > 1) return { match: null, candidates: top.map((entry) => entry.reminder), score: scored[0].score };
  return { match: scored[0].reminder, candidates: [], score: scored[0].score };
}

/**
 * Claim every pending reminder due at or before `nowIso`, marking it fired in the same governed
 * transaction as its ledger row. The UPDATE is guarded on status='pending', so a reminder is
 * claimed exactly once even if two ticks race.
 */
export function claimDueReminders(now: Date, limit = 50): ReminderRecord[] {
  ensureGoalTables();
  const due = getDb().prepare("SELECT * FROM cs_reminders WHERE status = 'pending' AND due_at <= ? ORDER BY due_at ASC LIMIT ?")
    .all(now.toISOString(), Math.max(1, Math.min(500, limit))) as Row[];
  const claimed: ReminderRecord[] = [];
  for (const row of due) {
    const reminder = toReminder(row);
    const firedAt = now.toISOString();
    const won = mutate('reminder.fire', () => {
      const changes = Number(getDb().prepare("UPDATE cs_reminders SET status = 'fired', fired_at = ? WHERE tenant_id = ? AND reminder_id = ? AND status = 'pending'")
        .run(firedAt, reminder.tenantId, reminder.reminderId).changes ?? 0);
      if (changes !== 1) return false;
      ledger({ tenantId: reminder.tenantId, userId: reminder.userId, kind: 'reminder.fired', actor: { principalKind: 'system', principalReason: 'system' }, subjectId: reminder.reminderId, text: reminder.text, detail: { dueAt: reminder.dueAt } });
      return true;
    });
    if (won) claimed.push({ ...reminder, status: 'fired', firedAt });
  }
  return claimed;
}

/** Put a claimed reminder back to pending (its reminder.due event could not be published). */
export function reopenReminder(tenantId: string, reminderId: string): boolean {
  return mutate('reminder.reopen', () => {
    const row = getDb().prepare('SELECT * FROM cs_reminders WHERE tenant_id = ? AND reminder_id = ?').get(tenantId, reminderId) as Row | undefined;
    if (!row || String(row.status) !== 'fired') return false;
    getDb().prepare("UPDATE cs_reminders SET status = 'pending', fired_at = NULL WHERE tenant_id = ? AND reminder_id = ? AND status = 'fired'").run(tenantId, reminderId);
    const reminder = toReminder(row);
    ledger({ tenantId, userId: reminder.userId, kind: 'reminder.reopened', actor: { principalKind: 'system', principalReason: 'system' }, subjectId: reminderId, text: reminder.text, status: 'PUBLISH_FAILED' });
    return true;
  });
}

/** Test seam. */
export function __resetGoalStoreEnsure(): void { ensuredFor = null; }
