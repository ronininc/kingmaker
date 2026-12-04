// ── TURN BOOKKEEPING BOUNDARY — background work never holds a user-facing turn ─────────────────────
//
// 2026-10-28, proven on the owner's 8 GB Mac: a voice turn ("what happened in the news today") took
// 124,219 ms end to end, of which 120,093 ms sat in ONE awaited bookkeeping step — the memory-palace
// accepted-source extraction. Its embedding ingest runs on the 'batch' lane, whose voice-window load
// clearance (voice-window-load-gate.ts) waits up to DEFAULT_VOICE_WINDOW_WAIT_MS = 120,000 ms while
// memory pressure holds the gate shut (PRESSURE_SHED). The answer existed at ~4 s; the operator heard
// silence, the client aborted at 90 s, and the turn was recorded as a timeout. Background bookkeeping
// was on the critical path of a user-facing turn. That is the defect this module exists to prevent.
//
// The rule: work a turn STARTS but does not need in order to ANSWER — palace folds, indexing, learning
// bookkeeping — is awaited only up to a small explicit budget. Inside the budget the caller keeps the
// synchronous receipt it has today (work that lands in time is reported as landed). Past the budget
// the turn proceeds WITHOUT the result, and the work itself is NOT cancelled: it keeps running
// detached, and the caller reports its real outcome when it settles (withinBookkeepingBudget hands
// back `settled` for exactly that). The 120 s gate wait remains available to genuine batch callers;
// it simply may no longer gate a turn.
//
// Same discipline as the enrichment deadline in governed-conversation-service.ts (enrichmentWithin):
// past the deadline the turn proceeds without the enrichment, logged — never silence.

/** Default budget for bookkeeping a governed turn awaits before answering without it. */
export const TURN_BOOKKEEPING_BUDGET_MS = Number(process.env.SOLOMON_TURN_BOOKKEEPING_BUDGET_MS ?? 5_000);

export type BookkeepingSettlement<T> =
  | { ok: true; value: T }
  | { ok: false; error: unknown };

export interface BookkeepingOutcome<T> {
  /** True when the work settled inside the budget and its outcome is in `settlement`. */
  completed: boolean;
  /** The work's outcome when `completed`; null while it is still running detached. */
  settlement: BookkeepingSettlement<T> | null;
  /** The work's outcome whenever it lands — await this OFF the turn's path to report completion. Never rejects. */
  settled: Promise<BookkeepingSettlement<T>>;
  /** How long the caller actually waited (≤ budget, modulo timer granularity). */
  waitedMs: number;
}

/**
 * Await `work` for at most `budgetMs`. Resolves with completed=true and the settlement when the work
 * lands in time; otherwise resolves at the budget with completed=false while the work continues
 * detached. `settled` always resolves with the work's real outcome, so a detached completion can be
 * reported truthfully (and a detached rejection can never surface as an unhandled rejection).
 */
export async function withinBookkeepingBudget<T>(
  work: Promise<T>,
  budgetMs: number = TURN_BOOKKEEPING_BUDGET_MS,
): Promise<BookkeepingOutcome<T>> {
  const started = Date.now();
  const settled: Promise<BookkeepingSettlement<T>> = work.then(
    (value): BookkeepingSettlement<T> => ({ ok: true, value }),
    (error): BookkeepingSettlement<T> => ({ ok: false, error }),
  );
  // The caller may legitimately never await `settled` (fire-and-forget bookkeeping). The derived
  // branch above already converts rejection into a settlement value, so this promise never rejects;
  // this extra handler is belt-and-braces against a future edit reintroducing a rejecting path.
  void settled.catch(() => undefined);
  if (!(budgetMs > 0)) {
    return { completed: false, settlement: null, settled, waitedMs: Date.now() - started };
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const budget = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), budgetMs);
    timer.unref?.();
  });
  const winner = await Promise.race([
    settled.then((settlement) => ({ settlement })),
    budget.then(() => null),
  ]);
  if (timer) clearTimeout(timer);
  if (winner === null) {
    return { completed: false, settlement: null, settled, waitedMs: Date.now() - started };
  }
  return { completed: true, settlement: winner.settlement, settled, waitedMs: Date.now() - started };
}
