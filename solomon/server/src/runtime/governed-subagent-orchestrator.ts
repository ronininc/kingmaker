// GOVERNED PARALLEL SUBAGENT ORCHESTRATOR — the Hermes "subagent spawning / parallel orchestration" part,
// WRAPPED natively (SOLOMON_HERMES_ADOPTION_PLAN.md §4: WRAP "into parallel gate-closing mode, proof-gated").
// Clean-room: Hermes is a parts donor for the IDEA (fan out sub-tasks, aggregate results); every sub-task here
// crosses Solomon's governance before it runs (§5: identity/authorization → policy → fail-closed → audit).
//
// What it does
//   • Fans out sub-tasks to INJECTED executors (one per capability). No executor is built in, no network, no
//     model: the orchestrator is pure coordination, so it is hermetic in proofs and governed in production.
//   • Concurrency sized for an 8GB box: at most ONE heavy sub-task at a time (local model / render / build —
//     the heavy cap is clamped to 1 whatever the caller asks) and N light ones. A heavy slot can be delegated
//     to the spine's heavy-slot manager through an injected `acquireHeavy` seam.
//   • Per-sub-task governance BEFORE execution:
//       – HARD floor (not overridable by any authorizer): money / credential side effects NEVER auto-execute;
//         a READ_ONLY principal can only run side-effect-free sub-tasks; outward / irreversible side effects
//         need an explicit confirmation from an identity DISTINCT from the requester (separation of duties).
//       – then the injected authorizer (identity / capability permission / policy). No authorizer → every
//         sub-task is DENIED (fail-closed default).
//   • Budget: a shared unit budget (reserved by estimate before start, settled by reported actual usage) and a
//     per-sub-task wall-clock timeout; a sub-task that cannot be funded is skipped, never half-run.
//   • Cancellation: an external AbortSignal cancels queued sub-tasks and aborts running ones. An executor that
//     ignores its abort signal keeps its slot (so the 8GB cap is never over-subscribed) until a grace period
//     passes; it is then reported as `abandoned` — never silently counted as finished.
//   • Audit: every decision / start / finish is a hash-chained event (tamper-evident), streamed to a sink.
//   • Aggregation with HONEST status: `complete` only when every sub-task succeeded; otherwise `partial`
//     (some succeeded), `failed` (none did), or `cancelled`. Results keep input order.
import { createHash } from 'node:crypto';

export type SubtaskWeight = 'heavy' | 'light';
export type SideEffectClass = 'none' | 'outward' | 'irreversible' | 'money' | 'credentials';
export type PrincipalAuthority = 'READ_ONLY' | 'EXECUTE_WITH_APPROVAL' | 'EXECUTE_AUTONOMOUS';

export interface Principal { tenantId: string; userId: string; authority: PrincipalAuthority }

export interface SubtaskSpec<I = unknown> {
  id: string;
  capability: string;
  weight: SubtaskWeight;
  input: I;
  sideEffect?: SideEffectClass;
  /** Units reserved from the shared budget before start (default 1). */
  estimatedUnits?: number;
  /** Per-sub-task wall-clock limit (default: options.defaultTimeoutMs). */
  timeoutMs?: number;
  /** Required for outward/irreversible side effects: who confirmed, distinct from the requester. */
  confirmation?: { confirmedBy: string; at: string };
}

export interface ExecutorContext { signal: AbortSignal; principal: Principal; reportUsage(units: number): void }
export interface ExecutorResult<O = unknown> { output: O; usageUnits?: number }
export type SubtaskExecutor<I = unknown, O = unknown> = (task: SubtaskSpec<I>, ctx: ExecutorContext) => Promise<ExecutorResult<O>>;

export interface GovernanceDecision { allowed: boolean; reason: string }
export type SubtaskAuthorizer = (task: SubtaskSpec, principal: Principal) => GovernanceDecision | Promise<GovernanceDecision>;

export type SubtaskStatus = 'succeeded' | 'failed' | 'denied' | 'cancelled' | 'timed_out' | 'skipped_budget' | 'no_executor';

export interface SubtaskResult<O = unknown> {
  id: string;
  capability: string;
  weight: SubtaskWeight;
  status: SubtaskStatus;
  reason: string;
  output?: O;
  usageUnits: number;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number;
  /** The executor ignored cancellation/timeout and was still running when the grace period ended. */
  abandoned?: boolean;
}

export interface AuditEvent { seq: number; at: string; runId: string; kind: string; subtaskId: string | null; detail: Record<string, unknown>; prevHash: string; hash: string }

export type OverallStatus = 'complete' | 'partial' | 'failed' | 'cancelled';

export interface OrchestrationReport<O = unknown> {
  runId: string;
  status: OverallStatus;
  honestSummary: string;
  results: SubtaskResult<O>[];
  counts: Record<SubtaskStatus, number>;
  budget: { limitUnits: number | null; spentUnits: number };
  peak: { heavy: number; light: number };
  audit: AuditEvent[];
}

export interface OrchestratorOptions {
  principal: Principal;
  executors: Record<string, SubtaskExecutor<any, any>>;
  /** Identity / permission / policy check per sub-task. Omitted → fail-closed (everything denied). */
  authorize?: SubtaskAuthorizer;
  /** Light-lane concurrency (default 3, clamped 1..8). The heavy lane is always 1. */
  lightConcurrency?: number;
  /** Requested heavy concurrency — clamped to 1 (8GB doctrine); recorded in the audit if a caller asked for more. */
  heavyConcurrency?: number;
  /** Shared unit budget for the whole fan-out (null/undefined = unmetered). */
  budgetUnits?: number | null;
  defaultTimeoutMs?: number;
  /** How long to wait for an executor that ignores its abort before reporting it abandoned (default 2000ms). */
  abandonGraceMs?: number;
  signal?: AbortSignal;
  /** Delegate the heavy slot to the spine's heavy-slot manager (returns a release function). */
  acquireHeavy?: (task: SubtaskSpec, signal: AbortSignal) => Promise<() => void>;
  auditSink?: (event: AuditEvent) => void;
  runId?: string;
  now?: () => Date;
}

const MAX_SUBTASKS = 256;
const SIDE_EFFECT_FLOOR: ReadonlySet<SideEffectClass> = new Set(['money', 'credentials']);
const NEEDS_CONFIRMATION: ReadonlySet<SideEffectClass> = new Set(['outward', 'irreversible']);

function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const o = value as Record<string, unknown>;
  return `{${Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
}

/** Verify an audit trail's hash chain; returns the first broken seq, or null when intact. */
export function verifyAuditChain(events: AuditEvent[]): number | null {
  let prev = 'GENESIS';
  for (const e of events) {
    const expect = createHash('sha256').update(canonical({ prevHash: prev, seq: e.seq, at: e.at, runId: e.runId, kind: e.kind, subtaskId: e.subtaskId, detail: e.detail })).digest('hex');
    if (e.prevHash !== prev || e.hash !== expect) return e.seq;
    prev = e.hash;
  }
  return null;
}

/** The non-overridable governance floor. Returns a denial reason, or null when the floor allows the task. */
export function governanceFloor(task: SubtaskSpec, principal: Principal): string | null {
  const effect = task.sideEffect ?? 'none';
  if (SIDE_EFFECT_FLOOR.has(effect)) return `HARD_FLOOR: ${effect} side effects never auto-execute; the operator executes them.`;
  if (principal.authority === 'READ_ONLY' && effect !== 'none') return `AUTHORITY: a READ_ONLY principal cannot run a ${effect} sub-task.`;
  if (NEEDS_CONFIRMATION.has(effect)) {
    const by = task.confirmation?.confirmedBy?.trim();
    if (!by) return `CONFIRMATION_REQUIRED: ${effect} side effects need an explicit per-action confirmation.`;
    if (by === principal.userId) return 'SEPARATION_OF_DUTIES: the confirmer must be a different identity from the requester.';
  }
  return null;
}

class Lane {
  private active = 0;
  peak = 0;
  private readonly waiters: Array<() => void> = [];
  constructor(private readonly cap: number) {}
  async acquire(): Promise<void> {
    if (this.active < this.cap) { this.active++; this.peak = Math.max(this.peak, this.active); return; }
    await new Promise<void>((resolve) => this.waiters.push(resolve));
    this.active++;
    this.peak = Math.max(this.peak, this.active);
  }
  release(): void {
    this.active = Math.max(0, this.active - 1);
    const next = this.waiters.shift();
    if (next) next();
  }
}

export async function runGovernedSubagents<O = unknown>(tasks: SubtaskSpec[], options: OrchestratorOptions): Promise<OrchestrationReport<O>> {
  const now = options.now ?? (() => new Date());
  const runId = options.runId ?? `fanout_${createHash('sha256').update(`${now().toISOString()}:${Math.random()}`).digest('hex').slice(0, 12)}`;
  const audit: AuditEvent[] = [];
  const emit = (kind: string, subtaskId: string | null, detail: Record<string, unknown>): void => {
    const prevHash = audit.length ? audit[audit.length - 1].hash : 'GENESIS';
    const seq = audit.length + 1;
    const at = now().toISOString();
    const hash = createHash('sha256').update(canonical({ prevHash, seq, at, runId, kind, subtaskId, detail })).digest('hex');
    const event: AuditEvent = { seq, at, runId, kind, subtaskId, detail, prevHash, hash };
    audit.push(event);
    try { options.auditSink?.(event); } catch { /* a failing sink never breaks governance */ }
  };

  const principal = options.principal;
  if (!principal?.tenantId || !principal?.userId) throw new Error('FAIL_CLOSED: subagent orchestration requires an explicit tenant + user principal.');
  if (tasks.length > MAX_SUBTASKS) throw new Error(`FAIL_CLOSED: fan-out of ${tasks.length} exceeds the ${MAX_SUBTASKS}-sub-task cap.`);
  const ids = new Set<string>();
  for (const t of tasks) {
    if (!t?.id || ids.has(t.id)) throw new Error(`FAIL_CLOSED: sub-task ids must be present and unique (${String(t?.id)}).`);
    if (t.weight !== 'heavy' && t.weight !== 'light') throw new Error(`FAIL_CLOSED: sub-task ${t.id} has no heavy/light weight.`);
    ids.add(t.id);
  }

  const lightCap = Math.max(1, Math.min(8, Math.floor(options.lightConcurrency ?? 3)));
  const heavyLane = new Lane(1);
  const lightLane = new Lane(lightCap);
  const defaultTimeoutMs = options.defaultTimeoutMs ?? 120_000;
  const graceMs = options.abandonGraceMs ?? 2000;
  const limit = options.budgetUnits ?? null;
  let reserved = 0;
  let spent = 0;
  const cancelAll = new AbortController();
  const onExternalAbort = (): void => { cancelAll.abort(); emit('cancel_requested', null, { reason: 'external signal' }); };
  if (options.signal) {
    if (options.signal.aborted) onExternalAbort();
    else options.signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  emit('fanout_started', null, {
    principal: { tenantId: principal.tenantId, userId: principal.userId, authority: principal.authority },
    subtasks: tasks.map((t) => ({ id: t.id, capability: t.capability, weight: t.weight, sideEffect: t.sideEffect ?? 'none' })),
    lanes: { heavy: 1, light: lightCap, heavyRequested: options.heavyConcurrency ?? 1 },
    budgetUnits: limit,
    authorizer: options.authorize ? 'injected' : 'NONE (fail-closed)',
  });

  const run = async (task: SubtaskSpec): Promise<SubtaskResult<O>> => {
    const base = { id: task.id, capability: task.capability, weight: task.weight, usageUnits: 0, startedAt: null, finishedAt: null, durationMs: 0 };
    const done = (status: SubtaskStatus, reason: string, extra: Partial<SubtaskResult<O>> = {}): SubtaskResult<O> => {
      const r = { ...base, status, reason, ...extra } as SubtaskResult<O>;
      emit('subtask_finished', task.id, { status, reason, usageUnits: r.usageUnits, abandoned: r.abandoned ?? false });
      return r;
    };
    if (cancelAll.signal.aborted) return done('cancelled', 'Cancelled before governance.');

    // 1. Governance: hard floor, then the authorizer (fail-closed when absent or throwing).
    const floor = governanceFloor(task, principal);
    if (floor) { emit('governance', task.id, { allowed: false, layer: 'floor', reason: floor }); return done('denied', floor); }
    let decision: GovernanceDecision;
    if (!options.authorize) decision = { allowed: false, reason: 'FAIL_CLOSED: no authorizer was supplied, so no sub-task may run.' };
    else {
      try { decision = await options.authorize(task, principal); }
      catch (error) { decision = { allowed: false, reason: `FAIL_CLOSED: authorizer error (${error instanceof Error ? error.message : String(error)}).` }; }
      if (!decision || typeof decision.allowed !== 'boolean') decision = { allowed: false, reason: 'FAIL_CLOSED: authorizer returned no decision.' };
    }
    emit('governance', task.id, { allowed: decision.allowed, layer: 'authorizer', reason: decision.reason });
    if (!decision.allowed) return done('denied', decision.reason);

    const executor = options.executors[task.capability];
    if (typeof executor !== 'function') return done('no_executor', `No governed executor is registered for capability "${task.capability}" — nothing was run.`);

    // 2. Slot (heavy lane is 1; optionally the spine's heavy-slot manager as well).
    const lane = task.weight === 'heavy' ? heavyLane : lightLane;
    await lane.acquire();
    let releaseHeavy: (() => void) | null = null;
    let laneHeld = true;
    const releaseAll = (): void => {
      if (releaseHeavy) { try { releaseHeavy(); } catch { /* best-effort */ } releaseHeavy = null; }
      if (laneHeld) { lane.release(); laneHeld = false; }
    };
    try {
      if (cancelAll.signal.aborted) { releaseAll(); return done('cancelled', 'Cancelled while queued for a slot.'); }
      // 3. Budget reservation (by estimate) — a sub-task that cannot be funded is skipped, never half-run.
      const estimate = Math.max(0, Number(task.estimatedUnits ?? 1));
      if (limit !== null && spent + reserved + estimate > limit) {
        releaseAll();
        return done('skipped_budget', `Budget exhausted: needs ${estimate} unit(s), ${Math.max(0, limit - spent - reserved)} left of ${limit}.`);
      }
      reserved += estimate;
      if (task.weight === 'heavy' && options.acquireHeavy) {
        try { releaseHeavy = await options.acquireHeavy(task, cancelAll.signal); }
        catch (error) {
          reserved -= estimate;
          releaseAll();
          return done('failed', `Heavy slot unavailable: ${error instanceof Error ? error.message : String(error)}`);
        }
      }

      // 4. Execute with timeout + cancellation.
      const controller = new AbortController();
      const onCancel = (): void => controller.abort();
      cancelAll.signal.addEventListener('abort', onCancel, { once: true });
      let usage = 0;
      const startedMs = Date.now();
      const startedAt = now().toISOString();
      emit('subtask_started', task.id, { weight: task.weight, estimate });
      const timeoutMs = task.timeoutMs ?? defaultTimeoutMs;
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
      const ctx: ExecutorContext = { signal: controller.signal, principal, reportUsage: (u) => { if (Number.isFinite(u) && u > 0) usage += u; } };
      const settled = executor(task, ctx).then(
        (value) => ({ ok: true as const, value }),
        (error) => ({ ok: false as const, error }),
      );
      // Wait for the executor; once aborted, give it `graceMs` to honour the signal before abandoning it.
      let graceTimer: ReturnType<typeof setTimeout> | null = null;
      const arm = (resolve: (v: 'abandoned') => void): void => { graceTimer = setTimeout(() => resolve('abandoned'), graceMs); };
      let armListener: (() => void) | null = null;
      const abortedWait = new Promise<'abandoned'>((resolve) => {
        if (controller.signal.aborted) arm(resolve);
        else { armListener = () => arm(resolve); controller.signal.addEventListener('abort', armListener, { once: true }); }
      });
      const outcome = await Promise.race([settled, abortedWait]);
      clearTimeout(timer);
      if (graceTimer) clearTimeout(graceTimer);
      if (armListener) controller.signal.removeEventListener('abort', armListener);
      cancelAll.signal.removeEventListener('abort', onCancel);
      const extra = { startedAt, finishedAt: now().toISOString(), durationMs: Date.now() - startedMs };

      if (outcome === 'abandoned') {
        // Keep the lane held until the runaway executor actually settles, so the 8GB cap is never exceeded.
        reserved -= estimate; spent += estimate; // an abandoned run is charged its full estimate (honest cost)
        void settled.finally(releaseAll);
        const why = timedOut ? `Timed out after ${timeoutMs}ms` : 'Cancelled';
        return done(timedOut ? 'timed_out' : 'cancelled', `${why}; the executor ignored its abort signal and was abandoned.`, { ...extra, usageUnits: estimate, abandoned: true });
      }
      releaseAll();
      if (outcome.ok) {
        usage = Math.max(usage, Number(outcome.value?.usageUnits ?? 0) || 0);
        reserved -= estimate; spent += usage || estimate;
        if (controller.signal.aborted) {
          // Finished, but only after being told to stop: the output is discarded rather than trusted.
          return done(timedOut ? 'timed_out' : 'cancelled', timedOut ? `Timed out after ${timeoutMs}ms (late result discarded).` : 'Cancelled (late result discarded).', { ...extra, usageUnits: usage || estimate });
        }
        return done('succeeded', 'Completed under governance.', { ...extra, usageUnits: usage || estimate, output: outcome.value?.output as O });
      }
      reserved -= estimate; spent += usage || estimate;
      const msg = outcome.error instanceof Error ? outcome.error.message : String(outcome.error);
      if (controller.signal.aborted) return done(timedOut ? 'timed_out' : 'cancelled', timedOut ? `Timed out after ${timeoutMs}ms.` : `Cancelled (${msg}).`, { ...extra, usageUnits: usage || estimate });
      return done('failed', `Executor failed: ${msg}`, { ...extra, usageUnits: usage || estimate });
    } catch (error) {
      releaseAll();
      return done('failed', `Orchestrator error: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const results = await Promise.all(tasks.map((t) => run(t)));
  if (options.signal) options.signal.removeEventListener('abort', onExternalAbort);

  const counts = { succeeded: 0, failed: 0, denied: 0, cancelled: 0, timed_out: 0, skipped_budget: 0, no_executor: 0 } as Record<SubtaskStatus, number>;
  for (const r of results) counts[r.status]++;
  const status: OverallStatus = cancelAll.signal.aborted && counts.succeeded < results.length
    ? 'cancelled'
    : counts.succeeded === results.length && results.length > 0 ? 'complete'
      : counts.succeeded > 0 ? 'partial' : 'failed';
  const notDone = results.filter((r) => r.status !== 'succeeded');
  const honestSummary = results.length === 0
    ? 'No sub-tasks were submitted; nothing ran.'
    : `${counts.succeeded}/${results.length} sub-task(s) succeeded`
      + (notDone.length ? `; NOT done: ${notDone.map((r) => `${r.id} (${r.status})`).join(', ')}` : '')
      + `. Status: ${status}.`;
  emit('fanout_finished', null, { status, counts, spentUnits: spent, peak: { heavy: heavyLane.peak, light: lightLane.peak } });
  return { runId, status, honestSummary, results, counts, budget: { limitUnits: limit, spentUnits: spent }, peak: { heavy: heavyLane.peak, light: lightLane.peak }, audit };
}
