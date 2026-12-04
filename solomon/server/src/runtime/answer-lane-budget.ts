// ANSWER-LANE BUDGET — one wall-clock for every step of the answer lane.
//
// The lane's steps (stable-knowledge model call → live research → grounded synthesis, each with its own
// cloud-overflow fallback) used to carry their OWN timeouts: 6 s + 10 s + 8 s on voice, plus a Kimi/NIM
// retry per model call at the same size again. They stacked into 11-20 s "pre-comms" phases under a
// nominal 9 s deadline (turn-timing, 2026-09-28). Every step now draws its timeout from the SAME
// remaining budget, and `race` hard-stops a step at that remaining time even if the step ignores its own
// timeout (a heavy-slot wait, a scheduler queue). When the budget is gone the caller keeps whatever
// grounded material it already has and says so — the budget bounds latency; it never invents content.

export const VOICE_ANSWER_LANE_BUDGET_MS = 9_000;
export const TYPED_ANSWER_LANE_BUDGET_MS = 18_000;

export function answerLaneBudgetMs(mode: string | undefined, env: NodeJS.ProcessEnv = process.env): number {
  const voice = mode === 'voice';
  const pin = Number(voice ? env.SOLOMON_VOICE_ANSWER_LANE_BUDGET_MS : env.SOLOMON_TYPED_ANSWER_LANE_BUDGET_MS);
  if (Number.isFinite(pin) && pin >= 1_000) return Math.floor(pin);
  return voice ? VOICE_ANSWER_LANE_BUDGET_MS : TYPED_ANSWER_LANE_BUDGET_MS;
}

export interface LaneBudget {
  /** Absolute deadline (epoch ms) shared by every step — pass it on as ReasoningOptions.deadlineAt. */
  readonly deadlineAt: number;
  /** Milliseconds left before the shared deadline (never negative). */
  remainingMs(): number;
  /** A step's timeout: its own cap, clamped to what is left of the shared budget. */
  stepTimeoutMs(capMs: number): number;
  /** Whether at least `minMs` is left — below it a step is not worth starting. */
  has(minMs: number): boolean;
  /** Run a step bounded by min(capMs, remaining); resolves `onTimeout()` when the budget runs out first. */
  race<T>(work: () => Promise<T>, capMs: number, onTimeout: () => T): Promise<T>;
}

export function createLaneBudget(totalMs: number, now: () => number = Date.now): LaneBudget {
  const deadlineAt = now() + Math.max(0, totalMs);
  const remainingMs = (): number => Math.max(0, deadlineAt - now());
  const stepTimeoutMs = (capMs: number): number => Math.max(0, Math.min(capMs, remainingMs()));
  return {
    deadlineAt,
    remainingMs,
    stepTimeoutMs,
    has: (minMs) => remainingMs() >= minMs,
    async race<T>(work: () => Promise<T>, capMs: number, onTimeout: () => T): Promise<T> {
      const ms = stepTimeoutMs(capMs);
      if (ms <= 0) return onTimeout();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<T>((resolve) => { timer = setTimeout(() => resolve(onTimeout()), ms); });
      try { return await Promise.race([work(), late]); } finally { if (timer) clearTimeout(timer); }
    },
  };
}
