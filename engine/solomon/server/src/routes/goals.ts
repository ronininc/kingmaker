// WP5 — /api/goals (architecture E3): the owner's goals and reminders over HTTP, for the GoalsPanel.
//
//   GET    /                      list goals            (?status=active|paused|done|dropped|all)
//   POST   /                      capture a goal        {title, detail?, horizon?, dueAt?, when?, priority?, metric?, parentGoalId?}
//   PATCH  /:id                   edit a goal           {title?, detail?, horizon?, dueAt?, priority?, status?, metric?, parentGoalId?}
//   DELETE /:id                   delete a goal
//   GET    /:id/events            a goal's history
//   GET    /reminders             reminders             (?status=pending|fired|cancelled|all)
//   POST   /reminders             set a reminder        {text, dueAt? | when?}
//   DELETE /reminders/:id         cancel a reminder
//
// Tenant comes from requireBoundTenantIdFromRequest (the session, never the body); the user is the
// session account. Goals are PRIVATE data (architecture B3: a private READ also needs canAuthorize),
// so every route — reads included — requires the operator_typed principal through the contract's
// requireOperatorTyped: the desktop's authoritative window (desktop nonce) or a real bearer session.
// With no PrincipalVerifier registered the routes answer 503 (fail closed).
import { Router, type Request, type Response } from 'express';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { getRequestAuthenticatedSession } from '../runtime/account-auth.js';
import { requireOperatorTyped, type GoalStatus, type Principal } from '../runtime/control-surface/contracts.js';
import {
  cancelReminder,
  captureGoal,
  createReminder,
  deleteGoal,
  getGoal,
  getReminder,
  GOAL_STATUSES,
  listGoalEvents,
  listGoals,
  listReminders,
  updateGoal,
  type GoalActor,
  type GoalPatch,
  type ReminderStatus,
} from '../runtime/goals/goal-store.js';
import { parseWhen } from '../runtime/goals/time-parse.js';

export const goalsRouter = Router();

interface Owner { tenantId: string; userId: string; principal: Principal }

/** Tenant + user + an operator_typed principal, or the response has already been sent. */
function authorize(req: Request, res: Response): Owner | null {
  let tenantId: string;
  try {
    tenantId = requireBoundTenantIdFromRequest(req, res, { includeBody: true, includeQuery: true });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return null;
    throw error;
  }
  const userId = getRequestAuthenticatedSession(req)?.account.id ?? null;
  if (!userId) { res.status(401).json({ ok: false, error: 'session_required' }); return null; }
  const gate = requireOperatorTyped(req, { tenantId, userId });
  if (!gate.ok) { res.status(gate.status).json({ ok: false, error: gate.error }); return null; }
  return { tenantId, userId, principal: gate.principal };
}

function actorOf(owner: Owner): GoalActor {
  return { principalKind: owner.principal.kind, principalReason: owner.principal.reason, decisionId: owner.principal.decisionId };
}

function fail(res: Response, error: unknown): Response {
  const message = error instanceof Error ? error.message : String(error);
  const known = /^(GOAL_TITLE_REQUIRED|INVALID_DUE_AT|INVALID_GOAL_STATUS|PARENT_GOAL_NOT_FOUND|REMINDER_TEXT_REQUIRED|REMINDER_DUE_AT_REQUIRED|GOAL_NOT_FOUND|INVALID_GOAL_OUTCOME)/.exec(message);
  if (known) return res.status(known[1].endsWith('NOT_FOUND') ? 404 : 400).json({ ok: false, error: known[1] });
  return res.status(500).json({ ok: false, error: 'goals_unavailable', message: message.slice(0, 200) });
}

function optionalString(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  return typeof value === 'string' ? value : undefined;
}

/** dueAt wins; otherwise a natural "when" ("by March", "tomorrow at 6pm") is parsed deterministically. */
function resolveDue(body: Record<string, unknown>, dayDefault: 'end' | 'morning'): { dueAt: string | null; horizon: string | null } {
  if (typeof body.dueAt === 'string' && body.dueAt.trim()) return { dueAt: body.dueAt.trim(), horizon: null };
  if (typeof body.when === 'string' && body.when.trim()) {
    const parsed = parseWhen(body.when, { dayDefault });
    if (!parsed.dueAt) throw new Error('INVALID_DUE_AT: could not read a time from "when".');
    return { dueAt: parsed.dueAt, horizon: parsed.horizon };
  }
  return { dueAt: null, horizon: null };
}

// ── reminders (declared before /:id so "reminders" is never read as a goal id) ─────────────────
goalsRouter.get('/reminders', (req, res) => {
  const owner = authorize(req, res);
  if (!owner) return undefined;
  try {
    const raw = String(req.query.status ?? 'pending');
    const status = (['pending', 'fired', 'cancelled', 'all'].includes(raw) ? raw : 'pending') as ReminderStatus | 'all';
    return res.json({ ok: true, data: { reminders: listReminders(owner.tenantId, owner.userId, { status }) } });
  } catch (error) { return fail(res, error); }
});

goalsRouter.post('/reminders', (req, res) => {
  const owner = authorize(req, res);
  if (!owner) return undefined;
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const { dueAt } = resolveDue(body, 'morning');
    if (!dueAt) return res.status(400).json({ ok: false, error: 'REMINDER_DUE_AT_REQUIRED' });
    const reminder = createReminder({
      tenantId: owner.tenantId, userId: owner.userId, text: String(body.text ?? ''), dueAt,
      goalId: typeof body.goalId === 'string' && body.goalId ? body.goalId : null, source: { mode: 'ui' }, actor: actorOf(owner),
    });
    return res.status(201).json({ ok: true, data: { reminder } });
  } catch (error) { return fail(res, error); }
});

goalsRouter.delete('/reminders/:id', (req, res) => {
  const owner = authorize(req, res);
  if (!owner) return undefined;
  try {
    const id = String(req.params.id ?? '');
    if (!getReminder(owner.tenantId, owner.userId, id)) return res.status(404).json({ ok: false, error: 'REMINDER_NOT_FOUND' });
    const cancelled = cancelReminder({ tenantId: owner.tenantId, userId: owner.userId, reminderId: id, actor: actorOf(owner) });
    return res.json({ ok: true, data: { cancelled, reminder: getReminder(owner.tenantId, owner.userId, id) } });
  } catch (error) { return fail(res, error); }
});

// ── goals ────────────────────────────────────────────────────────────────────────────────────────
goalsRouter.get('/', (req, res) => {
  const owner = authorize(req, res);
  if (!owner) return undefined;
  try {
    const raw = String(req.query.status ?? 'all');
    const status = (GOAL_STATUSES as readonly string[]).includes(raw) ? raw as GoalStatus : 'all';
    return res.json({ ok: true, data: { goals: listGoals(owner.tenantId, owner.userId, { status }) } });
  } catch (error) { return fail(res, error); }
});

goalsRouter.post('/', (req, res) => {
  const owner = authorize(req, res);
  if (!owner) return undefined;
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const due = resolveDue(body, 'end');
    const goal = captureGoal({
      tenantId: owner.tenantId, userId: owner.userId, title: String(body.title ?? ''),
      detail: optionalString(body.detail) ?? null, horizon: optionalString(body.horizon) ?? due.horizon, dueAt: due.dueAt,
      metric: optionalString(body.metric) ?? null, priority: typeof body.priority === 'number' ? body.priority : null,
      parentGoalId: optionalString(body.parentGoalId) ?? null, source: { mode: 'ui' }, actor: actorOf(owner),
    });
    return res.status(201).json({ ok: true, data: { goal } });
  } catch (error) { return fail(res, error); }
});

goalsRouter.patch('/:id', (req, res) => {
  const owner = authorize(req, res);
  if (!owner) return undefined;
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const patch: GoalPatch = {};
    if (typeof body.title === 'string') patch.title = body.title;
    if (body.detail !== undefined) patch.detail = optionalString(body.detail) ?? null;
    if (body.horizon !== undefined) patch.horizon = optionalString(body.horizon) ?? null;
    if (body.dueAt !== undefined || body.when !== undefined) {
      const due = body.dueAt === null ? { dueAt: null, horizon: null } : resolveDue(body, 'end');
      patch.dueAt = due.dueAt;
      if (due.horizon && body.horizon === undefined) patch.horizon = due.horizon;
    }
    if (body.metric !== undefined) patch.metric = optionalString(body.metric) ?? null;
    if (typeof body.priority === 'number') patch.priority = body.priority;
    if (typeof body.status === 'string') patch.status = body.status as GoalStatus;
    if (body.parentGoalId !== undefined) patch.parentGoalId = optionalString(body.parentGoalId) ?? null;
    const goal = updateGoal({ tenantId: owner.tenantId, userId: owner.userId, goalId: String(req.params.id ?? ''), patch, actor: actorOf(owner) });
    if (!goal) return res.status(404).json({ ok: false, error: 'GOAL_NOT_FOUND' });
    return res.json({ ok: true, data: { goal } });
  } catch (error) { return fail(res, error); }
});

goalsRouter.delete('/:id', (req, res) => {
  const owner = authorize(req, res);
  if (!owner) return undefined;
  try {
    const deleted = deleteGoal({ tenantId: owner.tenantId, userId: owner.userId, goalId: String(req.params.id ?? ''), actor: actorOf(owner) });
    if (!deleted) return res.status(404).json({ ok: false, error: 'GOAL_NOT_FOUND' });
    return res.json({ ok: true, data: { deleted: true } });
  } catch (error) { return fail(res, error); }
});

goalsRouter.get('/:id/events', (req, res) => {
  const owner = authorize(req, res);
  if (!owner) return undefined;
  try {
    const id = String(req.params.id ?? '');
    if (!getGoal(owner.tenantId, owner.userId, id)) return res.status(404).json({ ok: false, error: 'GOAL_NOT_FOUND' });
    return res.json({ ok: true, data: { events: listGoalEvents(owner.tenantId, owner.userId, id) } });
  } catch (error) { return fail(res, error); }
});
