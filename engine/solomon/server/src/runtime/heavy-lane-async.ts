// ANSWER FAST, DELIVER LATER — the race between a heavy lane and the acknowledgement budget.
//
// The lane is NOT changed and NOT bypassed: the governed turn hands this module the exact closure it
// would have awaited (plan → governed execute, with every confirm gate and rail inside it). If that
// closure settles within the acknowledgement budget, its outcome is returned and the turn proceeds
// exactly as before — a fast poster, a NEEDS question, a proposal waiting for "go ahead" are all
// unchanged. Only when it is still running at the budget does the turn stop waiting: a task is
// registered, a short honest acknowledgement is returned, and the SAME promise keeps running. When it
// settles, the task is completed (or failed) and the result is published on the conversation's turn
// feed, where the renderer shows it and the desktop speaks "It's ready — …".
//
// Flag: SOLOMON_ASYNC_HEAVY_LANES (default ON; 0/false/off restores the fully synchronous turn).
// Budget: SOLOMON_ASYNC_ACK_MS is the target for the WHOLE turn to acknowledge (default 2500 ms). What
// the turn already spent before dispatch is subtracted, with a small floor so a fast lane still gets a
// fair chance to answer in-line instead of announcing work that is already done.
import {
  backgroundAckLine,
  completeBackgroundTask,
  createBackgroundTask,
  failBackgroundTask,
  markBackgroundTaskRunning,
  type BackgroundTask,
  type BackgroundTaskKind,
} from './background-task-registry.js';
import { currentTurnId, publishTurnEvent } from './turn-feed.js';

export function asyncHeavyLanesEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = String(env.SOLOMON_ASYNC_HEAVY_LANES ?? '').trim().toLowerCase();
  return !(raw === '0' || raw === 'false' || raw === 'off' || raw === 'no');
}

/** Which background task kind a governed route is, when it is one of the heavy lanes. */
export function heavyLaneKind(route: string | null | undefined): BackgroundTaskKind | null {
  if (route === 'codegen') return 'codegen';
  if (route === 'decision') return 'decision';
  if (route === 'create') return 'create';
  return null;
}

const ACK_TARGET_DEFAULT_MS = 2_500;
const ACK_FLOOR_MS = 400;

/** How long this turn may still wait on the lane before acknowledging instead. */
export function heavyLaneAckBudgetMs(turnStartedAtMs: number, nowMs = Date.now(), env: NodeJS.ProcessEnv = process.env): number {
  const pin = Number(env.SOLOMON_ASYNC_ACK_MS);
  const target = Number.isFinite(pin) && pin >= 0 ? Math.floor(pin) : ACK_TARGET_DEFAULT_MS;
  const spent = Math.max(0, nowMs - turnStartedAtMs);
  return Math.max(Math.min(ACK_FLOOR_MS, target), target - spent);
}

/** Everything the governed turn reads back from one dispatch of a route. */
export interface HeavyLaneOutcome {
  spoken: string | null;
  spokenKind: 'engine-report' | 'reasoned';
  executed: boolean;
  artifactId: string | null;
  awaitingSlotId: string | null;
  /** The lane proposed and is waiting for "go ahead" (the normal confirm flow). */
  awaitingConfirmation: boolean;
  evidence: { label: string; value: string; detail?: string } | null;
  confidence: number | null;
  /** Small, renderable summary of the produced output (urls, kind) — never a large payload. */
  output: Record<string, unknown> | null;
  /** Set when the lane could not run at all (its own honest failure line is in `spoken`). */
  error?: string | null;
  /** Set when the lane settled with an honest best effort: why part of the result could not be produced. */
  partial?: string | null;
}

export type HeavyLaneRace =
  | { kind: 'settled'; outcome: HeavyLaneOutcome }
  | { kind: 'background'; task: BackgroundTask; ack: string };

const SETTLE_TIMEOUT = Symbol('heavy-lane-ack-budget');

/**
 * Keep only renderable, small fields of an engine output (a poster SVG body is not sent on the feed). A website
 * build also keeps its served index (localhostPreviewUrl), its folder, and the checks that did not pass, so the
 * workflow map can open the site and say why it is incomplete (operator, 2026-10-05: "clicking on this doesn't
 * show me the website"). The served index is deliberately NOT an outputUrl: that one is shown as an image.
 */
export function summarizeOutput(output: Record<string, unknown> | null | undefined): Record<string, unknown> | null {
  if (!output || typeof output !== 'object') return null;
  const keep: Record<string, unknown> = {};
  for (const key of ['kind', 'imageUrl', 'videoUrl', 'thumbnailUrl', 'svgUrl', 'previewUrl', 'url', 'subject', 'place', 'title', 'projectType', 'localhostPreviewUrl', 'projectRoot', 'projectName']) {
    const value = (output as Record<string, unknown>)[key];
    if (typeof value === 'string' && value.length <= 2_000) keep[key] = value;
  }
  const checks = (output as { validationChecks?: unknown }).validationChecks;
  const failed = Array.isArray(checks)
    ? checks.filter((check) => check && typeof check === 'object' && (check as { passed?: unknown }).passed === false)
      .map((check) => { const { name, detail } = check as { name?: unknown; detail?: unknown }; return String(detail || name || '').trim(); })
      .filter(Boolean)
    : [];
  if (failed.length) keep.problem = failed.join(' ').slice(0, 600);
  return Object.keys(keep).length ? keep : null;
}

function outputUrlOf(output: Record<string, unknown> | null | undefined): string | null {
  const o = summarizeOutput(output);
  if (!o) return null;
  for (const key of ['videoUrl', 'imageUrl', 'svgUrl', 'previewUrl', 'thumbnailUrl', 'url']) {
    const v = o[key];
    if (typeof v === 'string' && (/^https?:\/\//.test(v) || v.startsWith('/'))) return v;
  }
  return null;
}

/**
 * Run `work` against the acknowledgement budget. Settles in-line when fast; otherwise registers a task,
 * returns the acknowledgement, and delivers the result on the turn feed when the same work finishes.
 * A rejection inside the budget is re-thrown so the caller's existing honest-failure path handles it.
 */
export async function raceHeavyLane(input: {
  tenantId: string;
  conversationId: string;
  route: string;
  kind: BackgroundTaskKind;
  transcript: string;
  budgetMs: number;
  work: () => Promise<HeavyLaneOutcome>;
  /** Called once the backgrounded work has settled and the task is recorded (tests, extra fan-out). */
  onDelivered?: (task: BackgroundTask) => void;
}): Promise<HeavyLaneRace> {
  // The delivery lands AFTER this turn has returned (its turn scope is closed by then), so the turn it
  // belongs to is captured now and passed explicitly — the board settles THIS question's tile, no other.
  const turnId = currentTurnId();
  const running = input.work();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const budget = new Promise<typeof SETTLE_TIMEOUT>((resolve) => {
    timer = setTimeout(() => resolve(SETTLE_TIMEOUT), Math.max(0, input.budgetMs));
  });
  let first: HeavyLaneOutcome | typeof SETTLE_TIMEOUT;
  try {
    first = await Promise.race([running, budget]);
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (first !== SETTLE_TIMEOUT) return { kind: 'settled', outcome: first };

  const task = createBackgroundTask({
    tenantId: input.tenantId, conversationId: input.conversationId, kind: input.kind, route: input.route, transcript: input.transcript,
  });
  markBackgroundTaskRunning(task.id, input.kind === 'decision' ? 'Weighing it' : input.kind === 'create' ? 'Designing' : 'Writing');
  const ack = backgroundAckLine(input.kind, input.transcript);
  const taskMeta = (t: BackgroundTask) => ({ id: t.id, kind: t.kind, title: t.title, status: t.status, route: t.route, startedAt: t.startedAt, finishedAt: t.finishedAt });
  publishTurnEvent(input.conversationId, 'executing', `Working in the background: ${task.title}`, {
    tenantId: input.tenantId, engine: input.route, turnId, meta: { backgroundTask: taskMeta(task) },
  });

  void running.then(
    (outcome) => {
      if (outcome.error) {
        const failed = failBackgroundTask(task.id, outcome.error);
        if (!failed) return;
        publishTurnEvent(input.conversationId, 'failed', failed.readyLine ?? 'The background task did not finish.', {
          tenantId: input.tenantId, engine: input.route, turnId,
          meta: { backgroundTask: taskMeta(failed), backgroundTaskDelivered: true, readyLine: failed.readyLine, error: failed.error, answer: outcome.spoken },
        });
        try { input.onDelivered?.(failed); } catch { /* observers never break delivery */ }
        return;
      }
      const done = completeBackgroundTask(task.id, {
        spoken: String(outcome.spoken ?? '').trim() || 'The lane finished without anything to say.',
        spokenKind: outcome.spokenKind,
        executed: outcome.executed,
        artifactId: outcome.artifactId,
        awaitingSlotId: outcome.awaitingSlotId,
        awaitingConfirmation: outcome.awaitingConfirmation,
        outputUrl: outputUrlOf(outcome.output),
        output: summarizeOutput(outcome.output),
        partial: outcome.partial ?? null,
      });
      if (!done) return;
      publishTurnEvent(input.conversationId, outcome.executed || input.kind === 'decision' || outcome.awaitingConfirmation || outcome.awaitingSlotId ? 'answered' : 'failed', done.readyLine ?? '', {
        tenantId: input.tenantId, engine: input.route, turnId,
        meta: {
          backgroundTask: taskMeta(done), backgroundTaskDelivered: true,
          answer: done.result?.spoken ?? null, readyLine: done.readyLine,
          dispatchExecuted: outcome.executed, artifactId: outcome.artifactId,
          awaitingSlotId: outcome.awaitingSlotId, awaitingConfirmation: outcome.awaitingConfirmation,
          output: summarizeOutput(outcome.output),
          partial: outcome.partial ?? null,
        },
      });
      try { input.onDelivered?.(done); } catch { /* observers never break delivery */ }
    },
    (error) => {
      const failed = failBackgroundTask(task.id, (error as Error)?.message ?? String(error));
      if (!failed) return;
      publishTurnEvent(input.conversationId, 'failed', failed.readyLine ?? 'The background task did not finish.', {
        tenantId: input.tenantId, engine: input.route, turnId,
        meta: { backgroundTask: taskMeta(failed), backgroundTaskDelivered: true, readyLine: failed.readyLine, error: failed.error },
      });
      try { input.onDelivered?.(failed); } catch { /* observers never break delivery */ }
    },
  );
  return { kind: 'background', task, ack };
}
