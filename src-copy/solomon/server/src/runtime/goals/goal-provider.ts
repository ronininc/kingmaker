// WP5 — tool provider 'goals' (architecture E4). Every tool touches the owner's private data.
//
//   GREEN  goals.capture {title, detail?, horizon?, dueAt?, priority?}
//          goals.update  {goalRef, status?, priority?}
//          reminders.create {text, dueAt}
//          reminders.cancel {reminderRef}
//          (goals.capture and a status/priority goals.update are classified YELLOW per call — see
//           classifyGoalCall — so they are always PROPOSED with a read-back, never auto-approved)
//   READ   goals.list {}, goals.review {goalRef}, reminders.list {}
//
// execute() is called only by the ToolGate (WP1), which consumes the broker's approval first. The
// provider still refuses any call that arrives without an approval id (defence in depth: all of
// these tools are private, so even a READ needs one). Tenant and user come from the execution
// context — never from the arguments. Every write is read back before it is reported, so
// `verified` is observed, not assumed.
import type { EffectHint, ToolCall, ToolDescriptor, ToolExecContext, ToolObservation, ToolProvider } from '../control-surface/contracts.js';
import { canAuthorize, currentTurnPrincipal } from '../control-surface/contracts.js';
import {
  cancelReminder,
  captureGoal,
  createReminder,
  getGoal,
  getReminder,
  listActiveGoalsOrdered,
  listGoalEvents,
  listGoals,
  listReminders,
  resolveGoalRef,
  resolveReminderRef,
  updateGoal,
  type GoalActor,
  type GoalRecord,
} from './goal-store.js';
import { parseGoalUtterance } from './goal-grammar.js';
import { formatWhen } from './time-parse.js';
import type { GoalStatus } from '../control-surface/contracts.js';

export const GOALS_PROVIDER_ID = 'goals';

const PRIVATE = { touchesPrivateData: true, untrustedDescription: false, enabled: true, reversible: true, externalWrite: false, movesMoney: false } as const;

export const GOAL_TOOL_DESCRIPTORS: readonly ToolDescriptor[] = Object.freeze([
  {
    ...PRIVATE, toolId: 'goals.capture', providerId: GOALS_PROVIDER_ID, source: 'goals', title: 'Save a goal',
    description: "Save one of the owner's goals with an optional horizon, due date and priority.",
    inputSchema: { type: 'object', additionalProperties: false, required: ['title'], properties: {
      title: { type: 'string', minLength: 1, maxLength: 200 }, detail: { type: 'string', maxLength: 2000 },
      horizon: { type: 'string', maxLength: 80 }, dueAt: { type: 'string', maxLength: 40 }, priority: { type: 'integer', minimum: 1, maximum: 5 },
    } },
    riskTier: 'GREEN', actionClass: 'goals.capture', keywords: ['goal', 'goals', 'objective', 'aim', 'target'], verbs: ['add', 'save', 'set', 'capture'], latencyClass: 'instant',
  },
  {
    ...PRIVATE, toolId: 'goals.update', providerId: GOALS_PROVIDER_ID, source: 'goals', title: 'Update a goal',
    description: 'Mark a goal done, dropped, paused or active again, or change its priority.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['goalRef'], properties: {
      goalRef: { type: 'string', minLength: 1, maxLength: 200 }, status: { type: 'string', enum: ['active', 'paused', 'done', 'dropped'] },
      priority: { type: 'integer', minimum: 1, maximum: 5 },
    } },
    riskTier: 'GREEN', actionClass: 'goals.update', keywords: ['goal', 'priority', 'done', 'drop', 'pause'], verbs: ['mark', 'drop', 'pause', 'resume', 'make', 'finish'], latencyClass: 'instant',
  },
  {
    ...PRIVATE, toolId: 'goals.list', providerId: GOALS_PROVIDER_ID, source: 'goals', title: 'List goals',
    description: "List the owner's active goals, most important first.",
    inputSchema: { type: 'object', additionalProperties: false, properties: { top: { type: 'boolean' } } },
    riskTier: 'READ', actionClass: 'goals.list', keywords: ['goals', 'priorities', 'objectives'], verbs: ['list', 'show', 'tell'], latencyClass: 'instant',
  },
  {
    ...PRIVATE, toolId: 'goals.review', providerId: GOALS_PROVIDER_ID, source: 'goals', title: 'Review a goal',
    description: 'Report the status, deadline and recorded progress of one goal.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['goalRef'], properties: { goalRef: { type: 'string', minLength: 1, maxLength: 200 } } },
    riskTier: 'READ', actionClass: 'goals.review', keywords: ['goal', 'progress', 'doing'], verbs: ['review', 'check'], latencyClass: 'instant',
  },
  {
    ...PRIVATE, toolId: 'reminders.create', providerId: GOALS_PROVIDER_ID, source: 'goals', title: 'Set a reminder',
    description: 'Remind the owner of something at a time. Nothing is sent anywhere: the reminder surfaces in Solomon.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['text', 'dueAt'], properties: {
      text: { type: 'string', minLength: 1, maxLength: 500 }, dueAt: { type: 'string', minLength: 10, maxLength: 40 },
    } },
    riskTier: 'GREEN', actionClass: 'reminders.create', keywords: ['remind', 'reminder'], verbs: ['remind', 'set'], latencyClass: 'instant',
  },
  {
    ...PRIVATE, toolId: 'reminders.cancel', providerId: GOALS_PROVIDER_ID, source: 'goals', title: 'Cancel a reminder',
    description: 'Cancel one pending reminder.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['reminderRef'], properties: { reminderRef: { type: 'string', minLength: 1, maxLength: 200 } } },
    riskTier: 'GREEN', actionClass: 'reminders.cancel', keywords: ['reminder', 'cancel'], verbs: ['cancel', 'delete', 'remove'], latencyClass: 'instant',
  },
  {
    ...PRIVATE, toolId: 'reminders.list', providerId: GOALS_PROVIDER_ID, source: 'goals', title: 'List reminders',
    description: "List the owner's pending reminders.",
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
    riskTier: 'READ', actionClass: 'reminders.list', keywords: ['reminders'], verbs: ['list', 'show'], latencyClass: 'instant',
  },
] satisfies ToolDescriptor[]);

function observation(status: ToolObservation['status'], text: string, extra: Partial<ToolObservation> = {}): ToolObservation {
  return { status, text: text.slice(0, 4000), untrusted: false, provenance: 'goals', verified: false, ...extra };
}

function actorOf(ctx: ToolExecContext): GoalActor {
  return { principalKind: ctx.principal?.kind ?? 'none', principalReason: ctx.principal?.reason ?? null, decisionId: ctx.principal?.decisionId ?? null };
}

function describeGoal(goal: GoalRecord): string {
  const when = goal.horizon ?? (goal.dueAt ? `by ${formatWhen(goal.dueAt)}` : null);
  return when ? `${goal.title} (${when})` : goal.title;
}

/** "Saved your goal: ship the beta, this quarter." */
export function captureReadBack(goal: Pick<GoalRecord, 'title' | 'horizon'>): string {
  return `Saved your goal: ${goal.title}, ${goal.horizon ?? 'no deadline set'}.`;
}

function str(value: unknown): string { return typeof value === 'string' ? value : ''; }

function candidatesObservation(kind: 'goal' | 'reminder', ref: string, candidates: Array<{ id: string; label: string }>): ToolObservation {
  return observation('NEEDS_DISAMBIGUATION', `More than one ${kind} matches "${ref}": ${candidates.map((c) => c.label).join('; ')}. Which one?`, {
    candidates: candidates.map((c) => ({ label: c.label, ref: c.id })),
    question: `Which ${kind} did you mean?`,
  });
}

export async function executeGoalTool(call: ToolCall, ctx: ToolExecContext): Promise<ToolObservation> {
  const { tenantId, userId } = ctx;
  if (!ctx.approvalId) return observation('REFUSED', 'Goals are private: that needs an approved request.');
  const args = call.args ?? {};
  const actor = actorOf(ctx);
  switch (call.toolId) {
    case 'goals.capture': {
      const goal = captureGoal({
        tenantId, userId, title: str(args.title), detail: str(args.detail) || null, horizon: str(args.horizon) || null,
        dueAt: str(args.dueAt) || null, priority: typeof args.priority === 'number' ? args.priority : null,
        source: { mode: ctx.principal?.kind === 'owner_voice' || ctx.principal?.kind === 'unverified_voice' ? 'voice' : 'text' }, actor,
      });
      const stored = getGoal(tenantId, userId, goal.goalId);
      ctx.audit({ kind: 'goal.captured', toolId: call.toolId, detail: goal.goalId });
      return observation(stored ? 'OK' : 'FAILED', stored ? captureReadBack(stored) : "I couldn't save that goal.", { verified: Boolean(stored), data: stored ? { goalId: stored.goalId } : undefined });
    }
    case 'goals.update': {
      const ref = str(args.goalRef);
      const resolved = resolveGoalRef(tenantId, userId, ref, { includeClosed: true });
      if (!resolved.match) {
        if (resolved.candidates.length) return candidatesObservation('goal', ref, resolved.candidates.map((g) => ({ id: g.goalId, label: g.title })));
        return observation('FAILED', `I couldn't find a goal matching "${ref}".`);
      }
      const status = typeof args.status === 'string' ? args.status as GoalStatus : undefined;
      const priority = typeof args.priority === 'number' ? args.priority : undefined;
      if (status === undefined && priority === undefined) return observation('NEEDS_INFO', 'What should change about that goal?', { question: 'Mark it done, drop it, pause it, or change its priority?' });
      const updated = updateGoal({ tenantId, userId, goalId: resolved.match.goalId, patch: { ...(status ? { status } : {}), ...(priority !== undefined ? { priority } : {}) }, actor });
      const reread = updated ? getGoal(tenantId, userId, updated.goalId) : null;
      const ok = Boolean(reread && (status === undefined || reread.status === status) && (priority === undefined || reread.priority === Math.max(1, Math.min(5, Math.round(priority)))));
      ctx.audit({ kind: 'goal.updated', toolId: call.toolId, detail: resolved.match.goalId });
      const what = status ? ({ done: 'marked done', dropped: 'dropped', paused: 'paused', active: 'active again' } as Record<string, string>)[status] : `priority ${reread?.priority}`;
      return observation(ok ? 'OK' : 'FAILED', ok ? `Your goal "${reread!.title}" is ${what}.` : "I couldn't update that goal.", { verified: ok, data: reread ? { goalId: reread.goalId, status: reread.status, priority: reread.priority } : undefined });
    }
    case 'goals.list': {
      const goals = listActiveGoalsOrdered(tenantId, userId, args.top === true ? 1 : 5);
      if (!goals.length) return observation('OK', "You don't have any active goals saved yet.", { verified: true, data: { goals: [] } });
      const lines = goals.map((g, i) => `${i + 1}) ${describeGoal(g)}`);
      const total = listGoals(tenantId, userId, { status: 'active', limit: 500 }).length;
      const head = args.top === true ? 'Your top goal is' : `You have ${total} active goal${total === 1 ? '' : 's'}${total > goals.length ? `; the top ${goals.length} are` : ''}:`;
      return observation('OK', args.top === true ? `${head} ${describeGoal(goals[0])}.` : `${head} ${lines.join('; ')}.`, { verified: true, data: { goals: goals.map((g) => ({ goalId: g.goalId, title: g.title, priority: g.priority, dueAt: g.dueAt, horizon: g.horizon })) } });
    }
    case 'goals.review': {
      const ref = str(args.goalRef);
      const resolved = resolveGoalRef(tenantId, userId, ref, { includeClosed: true });
      if (!resolved.match) {
        if (resolved.candidates.length) return candidatesObservation('goal', ref, resolved.candidates.map((g) => ({ id: g.goalId, label: g.title })));
        return observation('FAILED', `I couldn't find a goal matching "${ref}".`);
      }
      const goal = resolved.match;
      const events = listGoalEvents(tenantId, userId, goal.goalId).filter((e) => e.kind === 'outcome');
      const advanced = events.filter((e) => e.outcome === 'advanced').length;
      const failed = events.filter((e) => e.outcome === 'failed').length;
      const last = events[events.length - 1];
      const due = goal.dueAt ? ` It's due ${formatWhen(goal.dueAt)}.` : '';
      const progress = events.length
        ? ` I've recorded ${events.length} step${events.length === 1 ? '' : 's'} toward it: ${advanced} moved it forward${failed ? `, ${failed} didn't work` : ''}.${last?.note ? ` Most recent: ${last.note}.` : ''}`
        : " I haven't recorded any steps toward it yet.";
      return observation('OK', `"${goal.title}" is ${goal.status}, priority ${goal.priority}.${due}${progress}`, { verified: true, data: { goalId: goal.goalId, status: goal.status, events: events.length, advanced, failed } });
    }
    case 'reminders.create': {
      const dueAt = str(args.dueAt);
      const due = new Date(dueAt);
      if (Number.isNaN(due.getTime())) return observation('NEEDS_INFO', 'When should I remind you?', { question: 'When should I remind you?' });
      if (due.getTime() <= Date.now() - 60_000) return observation('NEEDS_INFO', 'That time has already passed. When should I remind you?', { question: 'When should I remind you?' });
      const reminder = createReminder({ tenantId, userId, text: str(args.text), dueAt, actor });
      const stored = getReminder(tenantId, userId, reminder.reminderId);
      ctx.audit({ kind: 'reminder.created', toolId: call.toolId, detail: reminder.reminderId });
      return observation(stored ? 'OK' : 'FAILED', stored ? `Reminder set: ${stored.text} — ${formatWhen(stored.dueAt)}. It will show up here in Solomon; nothing is sent anywhere.` : "I couldn't set that reminder.", { verified: Boolean(stored), data: stored ? { reminderId: stored.reminderId, dueAt: stored.dueAt } : undefined });
    }
    case 'reminders.cancel': {
      const ref = str(args.reminderRef);
      const resolved = resolveReminderRef(tenantId, userId, ref);
      if (!resolved.match) {
        if (resolved.candidates.length) return candidatesObservation('reminder', ref, resolved.candidates.map((r) => ({ id: r.reminderId, label: `${r.text} (${formatWhen(r.dueAt)})` })));
        return observation('FAILED', `I couldn't find a pending reminder matching "${ref}".`);
      }
      const ok = cancelReminder({ tenantId, userId, reminderId: resolved.match.reminderId, actor });
      const reread = getReminder(tenantId, userId, resolved.match.reminderId);
      ctx.audit({ kind: 'reminder.cancelled', toolId: call.toolId, detail: resolved.match.reminderId });
      const verified = ok && reread?.status === 'cancelled';
      return observation(verified ? 'OK' : 'FAILED', verified ? `Cancelled the reminder to ${resolved.match.text}.` : "I couldn't cancel that reminder.", { verified });
    }
    case 'reminders.list': {
      const reminders = listReminders(tenantId, userId, { status: 'pending', limit: 20 });
      if (!reminders.length) return observation('OK', "You don't have any pending reminders.", { verified: true, data: { reminders: [] } });
      return observation('OK', `You have ${reminders.length} pending reminder${reminders.length === 1 ? '' : 's'}: ${reminders.slice(0, 5).map((r) => `${r.text} (${formatWhen(r.dueAt)})`).join('; ')}.`, { verified: true, data: { reminders: reminders.map((r) => ({ reminderId: r.reminderId, text: r.text, dueAt: r.dueAt })) } });
    }
    default:
      return observation('REFUSED', `The goals provider has no tool ${call.toolId}.`);
  }
}

// ── Goal writes are never auto-approved ──────────────────────────────────────────────────────────────
// A goals.capture, and a goals.update that changes status or priority, is a write to the owner's goal model
// that the deterministic grammar can misread (a status remark captured as a new goal, a qualifier the ref
// guard does not know). Under FD-2 the broker auto-approves an owner's GREEN grammar command, so the frozen
// contract's only per-call lever is the provider floor: these calls are raised to YELLOW, which the broker
// always PROPOSES (externalWrite stays false; here YELLOW means "always confirm", nothing leaves the box).
// The turn interceptor then reads the goal back ("Save this as a goal: …? Say yes to save it.") and only the
// owner's yes writes it. Reads (goals.list/review, reminders.list) and reminders are unchanged.
export const GOAL_WRITE_CONFIRM_TIER = 'YELLOW' as const;

/** True when this call writes the goal model and must be confirmed by the owner (never AUTO_APPROVED). */
export function goalWriteNeedsConfirmation(call: Pick<ToolCall, 'toolId' | 'args'>): boolean {
  if (call.toolId === 'goals.capture') return true;
  if (call.toolId === 'goals.update') {
    const args = call.args ?? {};
    return args.status !== undefined || args.priority !== undefined;
  }
  return false;
}

export function classifyGoalCall(call: ToolCall, descriptor: ToolDescriptor): EffectHint {
  if (goalWriteNeedsConfirmation(call)) return { tier: GOAL_WRITE_CONFIRM_TIER, reasons: ['goal_write_read_back_confirmation'] };
  return { tier: descriptor.riskTier, reasons: [] };
}

function quoteForReadBack(value: unknown, max = 120): string {
  const text = String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/["“”]/g, "'").replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** The read-back question for a goal write: what exactly will be stored or changed. */
export function goalReadBackSummary(call: Pick<ToolCall, 'toolId' | 'args'>, resolved?: { title: string } | null): string {
  const args = call.args ?? {};
  if (call.toolId === 'goals.capture') {
    const when = typeof args.horizon === 'string' && args.horizon ? args.horizon : (typeof args.dueAt === 'string' && args.dueAt ? `by ${formatWhen(args.dueAt)}` : '');
    const top = args.priority === 5 ? ', as your top priority' : '';
    return `Save this as a goal: “${quoteForReadBack(args.title)}”${when ? `, ${quoteForReadBack(when, 60)}` : ''}${top}?`;
  }
  const name = quoteForReadBack(resolved?.title ?? args.goalRef);
  const status = typeof args.status === 'string' ? args.status : null;
  const change = status
    ? ({ done: 'as done', dropped: 'as dropped', paused: 'as paused', active: 'as active again' } as Record<string, string>)[status] ?? `as ${quoteForReadBack(status, 20)}`
    : `to priority ${Number(args.priority)}${args.priority === 5 ? ' (your top priority)' : ''}`;
  return status ? `Mark your goal “${name}” ${change}?` : `Change your goal “${name}” ${change}?`;
}

/** The spoken suffix: the owner's yes saves it; "cancel" (or anything else) stores nothing. */
export function goalReadBackPrompt(call: Pick<ToolCall, 'toolId'>): string {
  return call.toolId === 'goals.capture' ? 'Say yes to save it, or "cancel".' : 'Say yes to change it, or "cancel".';
}

function rawTokens(text: string): string[] {
  return (String(text ?? '').toLowerCase().normalize('NFKC').replace(/[‘’ʼ]/g, "'").match(/[\p{L}\p{N}']+/gu) ?? [])
    .map((token) => token.replace(/'s$/, '').replace(/'/g, ''))
    .filter(Boolean);
}
/** True when EVERY raw word of `ref` (stop-words included) is a word of the goal's title or one of its keywords. */
function refFullyCoveredBy(ref: string, goal: { title: string; keywords: string[] }): boolean {
  const vocabulary = new Set([...rawTokens(goal.title), ...goal.keywords.map((k) => k.toLowerCase())]);
  const tokens = rawTokens(ref);
  return tokens.length > 0 && tokens.every((token) => vocabulary.has(token));
}

/**
 * Map a parsed goal utterance to tool calls, binding every required argument from the utterance.
 *
 * `storeReads: false` makes the mapping a pure function of the utterance: the goal store is never consulted,
 * so the result cannot differ with what the owner has stored. It is REQUIRED whenever the planning requester
 * cannot authorize (a local program, an unverified voice): otherwise the precision/coverage guards below —
 * which read the store — turn "is there a planner hit?" into an existence oracle over the owner's goals, one
 * keyword per request ("mark acme as done" binds, "mark google as done" does not). In that mode a review or
 * update that does not say "goal" is never bound (it needs the store to be told apart from another tool's
 * utterance), and one that does say "goal" is bound without the coverage check (the executor, behind the
 * broker's owner gate, resolves it).
 */
export function goalGrammarCalls(input: { tenantId: string; userId: string; utterance: string; now?: Date; storeReads?: boolean }): ToolCall[] | null {
  const intent = parseGoalUtterance(input.utterance, input.now ?? new Date());
  if (!intent) return null;
  const storeReads = input.storeReads !== false;
  switch (intent.kind) {
    case 'capture':
      return [{ toolId: 'goals.capture', args: { title: intent.title, ...(intent.horizon ? { horizon: intent.horizon } : {}), ...(intent.dueAt ? { dueAt: intent.dueAt } : {}), ...(intent.priority ? { priority: intent.priority } : {}) }, rationale: 'goal grammar: capture' }];
    case 'list':
      return [{ toolId: 'goals.list', args: intent.top ? { top: true } : {}, rationale: 'goal grammar: list' }];
    case 'review':
    case 'update': {
      // Precision guard: without the word "goal", a reference that matches none of the owner's goals
      // is not a goal utterance ("mark the laundry task done" belongs to another tool).
      const mentionsGoal = /\bgoals?\b/i.test(input.utterance);
      if (!storeReads) {
        if (!mentionsGoal) return null;
        if (intent.kind === 'review') return [{ toolId: 'goals.review', args: { goalRef: intent.ref }, rationale: 'goal grammar: review' }];
        return [{ toolId: 'goals.update', args: { goalRef: intent.ref, ...(intent.status ? { status: intent.status } : {}), ...(intent.priority !== undefined ? { priority: intent.priority } : {}) }, rationale: 'goal grammar: update' }];
      }
      if (!mentionsGoal) {
        const resolved = resolveGoalRef(input.tenantId, input.userId, intent.ref, { includeClosed: true });
        if (!resolved.match && !resolved.candidates.length) return null;
      }
      if (intent.kind === 'review') return [{ toolId: 'goals.review', args: { goalRef: intent.ref }, rationale: 'goal grammar: review' }];
      // A grammar-bound update is read back to the owner as "<goal title>", so its reference must be FULLY
      // accounted for by the goal(s) it binds to: every content word of the ref must be in that goal. A partial match
      // means the ref carries words the goal does not ("beta almost", "almost the beta", "beta kind"), i.e.
      // a qualifier the grammar did not recognise rode along — never bind that into a goal write.
      // (No match at all is left to the executor, which reports "couldn't find a goal" and changes nothing.)
      // The resolver scores only CONTENT words (stop-words are dropped), so a qualifier built entirely from
      // stop-words ("will be", "to get", "that we need", "some") would score 1 and ride along. Coverage is
      // therefore checked on the RAW ref tokens: every word of the ref must appear in the bound goal's own
      // title (or its derived keywords), stop-words included.
      const bound = resolveGoalRef(input.tenantId, input.userId, intent.ref, { includeClosed: true });
      const boundGoals = bound.match ? [bound.match] : bound.candidates;
      if (boundGoals.length && (bound.score < 1 || !boundGoals.every((goal) => refFullyCoveredBy(intent.ref, goal)))) return null;
      return [{ toolId: 'goals.update', args: { goalRef: intent.ref, ...(intent.status ? { status: intent.status } : {}), ...(intent.priority !== undefined ? { priority: intent.priority } : {}) }, rationale: 'goal grammar: update' }];
    }
    case 'reminder_create':
      return [{ toolId: 'reminders.create', args: { text: intent.text, dueAt: intent.dueAt }, rationale: 'goal grammar: reminder' }];
    case 'reminder_list':
      return [{ toolId: 'reminders.list', args: {}, rationale: 'goal grammar: reminders' }];
    case 'reminder_cancel':
      return [{ toolId: 'reminders.cancel', args: { reminderRef: intent.ref }, rationale: 'goal grammar: cancel reminder' }];
    default:
      return null;
  }
}

export function createGoalProvider(options: { now?: () => Date } = {}): ToolProvider {
  return {
    providerId: GOALS_PROVIDER_ID,
    source: 'goals',
    async listTools() { return GOAL_TOOL_DESCRIPTORS.map((d) => ({ ...d, inputSchema: { ...d.inputSchema }, keywords: [...d.keywords], verbs: [...d.verbs] })); },
    async execute(call, ctx) {
      try { return await executeGoalTool(call, ctx); } catch (error) {
        // Store writes are transactional (row + ledger or nothing), so a failure inside one changed nothing;
        // the message still does not claim more than it knows.
        return observation('FAILED', `The goals tool failed: ${(error as Error)?.message ?? 'unknown error'}.`);
      }
    },
    classifyCall(call, descriptor) { return classifyGoalCall(call, descriptor); },
    async grammar(input) {
      // grammar() is handed no principal, so it reads the ambient turn principal (the turn interceptor and every
      // HTTP turn run inside runWithTurnPrincipal). A requester that cannot authorize gets the store-free mapping,
      // so no planner — WP5's own read-back, or WP2's grammar planner / task detector — can learn from a
      // hit-vs-miss whether one of the owner's goals exists. No turn context at all (an internal caller) keeps
      // the legacy mapping.
      const principal = currentTurnPrincipal();
      const storeReads = principal === undefined ? true : canAuthorize(principal);
      try { return goalGrammarCalls({ ...input, now: options.now ? options.now() : new Date(), storeReads }); } catch { return null; }
    },
    async status() { return { available: true, state: 'LIVE', detail: 'Goals and reminders are stored locally; reminders surface in Solomon and are never sent externally.' }; },
  };
}
