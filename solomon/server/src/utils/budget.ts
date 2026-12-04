/**
 * budget.ts — Execution budget enforcement utility.
 * Wraps any async operation with a hard timeout.
 * On breach: throws FAIL_CLOSED error — never silently hangs.
 */

export const DEFAULT_HANDLER_BUDGET_MS = 30_000; // 30 seconds per handler
export const PROVIDER_CALL_BUDGET_MS   = 25_000; // 25 seconds for provider calls

/**
 * Race an async operation against a timeout.
 * Throws a structured FAIL_CLOSED error if the budget is exceeded.
 */
export async function withBudget<T>(ms: number, label: string, fn: () => Promise<T>): Promise<T> {
  if (!Number.isFinite(ms) || ms <= 0) {
    throw new Error(`FAIL_CLOSED: Invalid execution budget for ${label} — expected a positive finite duration, received ${ms}`);
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(fn),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`FAIL_CLOSED: Execution budget exceeded — ${label} did not complete within ${ms}ms`));
        }, ms);
        // Allow Node to exit even if timer is pending
        if (timer.unref) timer.unref();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
