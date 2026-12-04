// ENGINE SELF-REPAIR — keeping production moving while the operator is selling.
//
// The job engine is honest but brittle: a stage that fails once is FAILED for
// good, and every stage depending on it is SKIPPED. One dropped connection at
// 11am therefore loses the rest of the day's work. The operator is out selling
// and will not be watching, so the runtime has to recover on its own.
//
// ── THE RULE THAT SHAPES EVERYTHING HERE ─────────────────────────────────────
//
// A repair loop that hides failures is WORSE than an engine that stops. If
// Solomon quietly retries, gives up, and reports something that reads like
// success, the operator finds out from an angry customer instead of from Solomon.
// So:
//
//   * `repaired` is true ONLY when a retry genuinely succeeded. There is no path
//     that sets it any other way.
//   * Anything not repaired is ESCALATED, with what failed, what was tried, and
//     what the operator has to do about it.
//   * The existing settle logic is untouched. This wraps executors; it never
//     rewrites a stage's status, so a stage that did not complete cannot be
//     dressed up as one that did.
//
// ── WHY NOT JUST RETRY EVERYTHING ────────────────────────────────────────────
//
// Retrying is only free when the failure was luck. Retrying a malformed input
// three times produces the same error three times, burns an 8GB box, and delays
// the escalation the operator actually needed. So failures are CLASSIFIED, and
// only genuinely retryable classes are retried. A wrong classification is
// handled conservatively: UNKNOWN gets one cautious attempt, never a full budget.

export type FailureClass =
  | 'TRANSIENT'
  | 'RESOURCE'
  | 'DETERMINISTIC'
  | 'CAPABILITY_ABSENT'
  | 'UNKNOWN';

export interface FailureVerdict {
  failureClass: FailureClass;
  retryable: boolean;
  /** Why it was classified this way — shown to the operator, so it must be plain. */
  rationale: string;
  /** The concrete thing the operator must do, when I cannot fix it myself. */
  operatorAction?: string;
}

const CLASSIFIERS: Array<{ pattern: RegExp; verdict: Omit<FailureVerdict, 'rationale'> & { rationale: string } }> = [
  {
    // Capability checked FIRST: "model not found" also contains "not found",
    // which would otherwise read as a transient lookup failure.
    // Bounded gap, NOT [^.]* — a model name like "qwen2.5-coder:3b" contains a
    // dot, which would end the match before reaching "not found".
    pattern: /\b(?:model|ollama)\b.{0,60}?\b(?:not (?:found|installed|available)|missing)\b|\bno such model\b/i,
    verdict: {
      failureClass: 'CAPABILITY_ABSENT', retryable: false,
      rationale: 'The model this engine needs is not installed. Retrying cannot install it.',
      operatorAction: 'Install the required model, then re-run this production.',
    },
  },
  {
    pattern: /\b(?:not configured|no credentials?|missing (?:api[\s-]?key|token|credential)|unauthori[sz]ed|401|403|forbidden)\b/i,
    verdict: {
      failureClass: 'CAPABILITY_ABSENT', retryable: false,
      rationale: 'The engine was refused for lack of valid credentials. A retry sends the same rejected credentials again.',
      operatorAction: 'Reconnect or re-authorise this connector, then re-run this production.',
    },
  },
  {
    pattern: /\b(?:internet access is disabled|FAIL_CLOSED|online mode is off|permission is off)\b/i,
    verdict: {
      failureClass: 'CAPABILITY_ABSENT', retryable: false,
      rationale: 'Governance refused this action. That is a deliberate decision, not a fault, and must not be retried around.',
      operatorAction: 'If this action is intended, grant the specific permission it named, then re-run.',
    },
  },
  {
    pattern: /\b(?:rate[\s-]?limit|too many requests|429|throttl)/i,
    verdict: {
      failureClass: 'TRANSIENT', retryable: true,
      rationale: 'The provider throttled the request. Backing off and retrying is the correct response.',
    },
  },
  {
    pattern: /\b(?:ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENETUNREACH|socket hang up|network|fetch failed|timed? ?out|timeout|temporar(?:y|ily)|503|502|504)\b/i,
    verdict: {
      failureClass: 'TRANSIENT', retryable: true,
      rationale: 'A network or upstream fault that commonly clears on its own.',
    },
  },
  {
    pattern: /\b(?:ENOMEM|out of memory|heap out of memory|ENOSPC|no space left|EMFILE|too many open files|resource temporarily unavailable)\b/i,
    verdict: {
      failureClass: 'RESOURCE', retryable: true,
      rationale: 'The machine ran out of a resource. Retrying after a pause can succeed once pressure drops.',
      operatorAction: 'If this repeats, the job is too large for this machine and needs to be split or run elsewhere.',
    },
  },
  {
    // Engines report these as one word ("SyntaxError"), so the space is optional.
    pattern: /\b(?:syntax\s*error|parse\s*error|type\s*error|reference\s*error|range\s*error|invalid (?:input|argument|json|schema)|validation failed|malformed|unsupported|ENOENT|no such file|not a function|cannot read propert)/i,
    verdict: {
      failureClass: 'DETERMINISTIC', retryable: false,
      rationale: 'The same input will fail the same way every time. Retrying only wastes the machine and delays the escalation.',
      operatorAction: 'The request or its inputs need correcting before this can succeed.',
    },
  },
];

/**
 * Classify a failure from the reason an engine reported. Deliberately
 * conservative: anything unrecognised is UNKNOWN, which earns one cautious
 * attempt rather than a full retry budget or an immediate write-off.
 */
export function classifyFailure(reason: string): FailureVerdict {
  const text = String(reason ?? '').trim();
  if (!text) {
    return {
      failureClass: 'UNKNOWN', retryable: true,
      rationale: 'The engine failed without stating a reason, so the cause is genuinely unknown. One cautious retry is allowed; it will not be assumed transient.',
      operatorAction: 'If this recurs, the engine needs to report why it failed.',
    };
  }
  for (const { pattern, verdict } of CLASSIFIERS) {
    if (pattern.test(text)) return { ...verdict };
  }
  return {
    failureClass: 'UNKNOWN', retryable: true,
    rationale: 'This failure does not match a known pattern. One cautious retry is allowed rather than guessing that it is transient.',
    operatorAction: 'Review the reason text; if this is a recurring failure it should be classified.',
  };
}

// ── Policy ───────────────────────────────────────────────────────────────────

export interface RepairPolicy {
  /** Attempts for a genuinely retryable failure, INCLUDING the first try. */
  maxAttempts: number;
  /** Attempts allowed for an UNKNOWN failure. Deliberately smaller. */
  maxUnknownAttempts: number;
  baseBackoffMs: number;
  /** Consecutive failures before an engine's circuit opens. */
  circuitThreshold: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface RepairEvent {
  kind: 'ATTEMPT_STARTED' | 'ATTEMPT_FINISHED' | 'ESCALATED';
  stageId: string;
  engine: string;
  attempt: number;
  ok?: boolean;
  reason?: string;
}

export const DEFAULT_REPAIR_POLICY: RepairPolicy = {
  maxAttempts: 3,
  maxUnknownAttempts: 2,
  baseBackoffMs: 1_000,
  circuitThreshold: 3,
};

// ── The ledger ───────────────────────────────────────────────────────────────

export interface RepairAttempt {
  stageId: string;
  engine: string;
  attempt: number;
  reason: string;
  failureClass: FailureClass;
  retried: boolean;
  backoffMs: number;
}

export interface Escalation {
  stageId: string;
  engine: string;
  label: string;
  finalReason: string;
  failureClass: FailureClass;
  attempts: number;
  /** What Solomon tried, in plain words. */
  triedWhat: string;
  /** What the operator must do. Never empty. */
  operatorAction: string;
}

export interface RepairLedger {
  attempts: RepairAttempt[];
  escalations: Escalation[];
  /** Stages that FAILED and then genuinely succeeded on a retry. */
  repairedStageIds: string[];
  /** Engines whose circuit opened. */
  openCircuits: string[];
}

export function createLedger(): RepairLedger {
  return { attempts: [], escalations: [], repairedStageIds: [], openCircuits: [] };
}

// ── The wrapper ──────────────────────────────────────────────────────────────

interface StageLike { id: string; engine: string; label: string }
interface ResultLike { ok: boolean; artifact?: string; reason?: string }
type ExecutorLike<S, J> = (stage: S, job: J, signal?: AbortSignal) => Promise<ResultLike>;

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Wrap an engine executor so a failed stage is diagnosed and — when the failure
 * is genuinely the retryable kind — attempted again with backoff.
 *
 * What this DOES NOT do is as important as what it does. It never converts a
 * failure into a success: if every attempt fails, the original failure is
 * returned unchanged, so the job engine settles it as FAILED exactly as before.
 * The only thing that changes is that Solomon tried, and recorded what it tried.
 */
export function withSelfRepair<S extends StageLike, J>(
  executor: ExecutorLike<S, J>,
  ledger: RepairLedger,
  policyInput: Partial<RepairPolicy> = {},
  /** Must commit before effects/retries. Storage errors deliberately propagate. */
  record?: (event: RepairEvent, ledger: RepairLedger) => void,
): ExecutorLike<S, J> {
  const policy: RepairPolicy = { ...DEFAULT_REPAIR_POLICY, ...policyInput };
  const sleep = policy.sleep ?? realSleep;
  // Consecutive failures per engine. A engine that is comprehensively broken
  // should stop being asked, rather than burning the machine for every stage.
  const consecutiveFailures = new Map<string, number>();

  return async (stage: S, job: J, signal?: AbortSignal): Promise<ResultLike> => {
    // Circuit open: refuse immediately and say so. This is a REFUSAL, reported as
    // a failure — never a silent skip that could read as "nothing to do".
    if ((consecutiveFailures.get(stage.engine) ?? 0) >= policy.circuitThreshold) {
      const reason = `${stage.engine} has failed ${policy.circuitThreshold} times in a row, so it was not called again for this stage. The earlier failures are the ones to fix.`;
      recordEscalation(ledger, stage, reason, {
        failureClass: 'CAPABILITY_ABSENT', retryable: false,
        rationale: 'Circuit opened after repeated consecutive failures.',
        operatorAction: `Fix the underlying ${stage.engine} failure reported above, then re-run this production.`,
      }, 0, 'not called — the engine\'s circuit was already open');
      record?.({ kind: 'ESCALATED', stageId: stage.id, engine: stage.engine, attempt: 0, reason }, ledger);
      return { ok: false, reason };
    }

    let lastResult: ResultLike = { ok: false, reason: 'no attempt was made' };
    let verdict: FailureVerdict = { failureClass: 'UNKNOWN', retryable: false, rationale: 'no attempt was made' };
    let attempt = 0;

    for (;;) {
      // Cancellation is not an engine failure: do not start or retry an attempt once
      // the operator has cancelled, and do not count it against the circuit breaker.
      if (signal?.aborted) return { ok: false, reason: 'cancelled by operator before this attempt' };
      attempt += 1;
      record?.({ kind: 'ATTEMPT_STARTED', stageId: stage.id, engine: stage.engine, attempt }, ledger);
      try {
        lastResult = await executor(stage, job, signal);
      } catch (error) {
        lastResult = { ok: false, reason: error instanceof Error ? error.message : String(error) };
      }

      // A cancel that landed during the attempt ends the stage here — return the
      // cancellation verbatim rather than classifying it as a retryable failure.
      if (signal?.aborted && !lastResult?.ok) {
        return { ok: false, reason: String(lastResult?.reason ?? '').trim() || 'cancelled by operator during this stage' };
      }

      if (lastResult?.ok) {
        consecutiveFailures.set(stage.engine, 0);
        // Only a retry that ACTUALLY succeeded counts as a repair.
        if (attempt > 1 && !ledger.repairedStageIds.includes(stage.id)) {
          ledger.repairedStageIds.push(stage.id);
        }
        record?.({ kind: 'ATTEMPT_FINISHED', stageId: stage.id, engine: stage.engine, attempt, ok: true }, ledger);
        return lastResult;
      }

      const reason = String(lastResult?.reason ?? '').trim() || 'engine reported failure without a reason';
      verdict = classifyFailure(reason);
      const budget = verdict.failureClass === 'UNKNOWN' ? policy.maxUnknownAttempts : policy.maxAttempts;
      const willRetry = verdict.retryable && attempt < budget;
      const backoffMs = willRetry ? policy.baseBackoffMs * Math.pow(2, attempt - 1) : 0;

      ledger.attempts.push({
        stageId: stage.id, engine: stage.engine, attempt,
        reason, failureClass: verdict.failureClass, retried: willRetry, backoffMs,
      });
      record?.({ kind: 'ATTEMPT_FINISHED', stageId: stage.id, engine: stage.engine, attempt, ok: false, reason }, ledger);

      if (!willRetry) break;
      await sleep(backoffMs);
    }

    // Exhausted. Count it against the engine and escalate honestly.
    const failures = (consecutiveFailures.get(stage.engine) ?? 0) + 1;
    consecutiveFailures.set(stage.engine, failures);
    if (failures >= policy.circuitThreshold && !ledger.openCircuits.includes(stage.engine)) {
      ledger.openCircuits.push(stage.engine);
    }

    const finalReason = String(lastResult?.reason ?? '').trim() || 'engine reported failure without a reason';
    recordEscalation(ledger, stage, finalReason, verdict, attempt,
      verdict.retryable
        ? `retried ${attempt} time(s) with backoff; it failed the same way each time`
        : `did not retry — ${verdict.rationale}`);
    record?.({ kind: 'ESCALATED', stageId: stage.id, engine: stage.engine, attempt, reason: finalReason }, ledger);

    // Return the ORIGINAL failure. The job engine settles it exactly as it would
    // have without this wrapper.
    return lastResult;
  };
}

function recordEscalation<S extends StageLike>(
  ledger: RepairLedger,
  stage: S,
  finalReason: string,
  verdict: FailureVerdict,
  attempts: number,
  triedWhat: string,
): void {
  ledger.escalations.push({
    stageId: stage.id,
    engine: stage.engine,
    label: stage.label,
    finalReason,
    failureClass: verdict.failureClass,
    attempts,
    triedWhat,
    // Never empty: an escalation with no action is just noise to an operator who
    // is busy selling.
    operatorAction: verdict.operatorAction
      ?? 'Review this failure and re-run the production once the cause is addressed.',
  });
}

// ── Reporting ────────────────────────────────────────────────────────────────

export interface RepairReport {
  /** TRUE only when nothing needs the operator. */
  clean: boolean;
  headline: string;
  repaired: string[];
  escalations: Escalation[];
  detail: string;
}

/**
 * The operator-facing account. Written for someone who has been selling all day
 * and wants to know, in one line, whether anything needs them.
 */
export function buildRepairReport(ledger: RepairLedger): RepairReport {
  const repaired = ledger.repairedStageIds;
  const escalations = ledger.escalations;
  const clean = escalations.length === 0;

  const headline = clean
    ? repaired.length > 0
      ? `Recovered on its own: ${repaired.length} stage(s) failed and then succeeded on retry. Nothing needs you.`
      : 'No failures. Nothing needs you.'
    : `${escalations.length} stage(s) need you.${repaired.length > 0 ? ` ${repaired.length} other(s) recovered on retry.` : ''}`;

  const lines: string[] = [];
  if (repaired.length > 0) {
    lines.push(`Recovered without help: ${repaired.join(', ')}.`);
  }
  for (const e of escalations) {
    lines.push(
      `STUCK — ${e.label} (${e.engine}): ${e.finalReason}`,
      `  what happened: ${e.failureClass} — ${e.triedWhat}`,
      `  what you need to do: ${e.operatorAction}`,
    );
  }
  if (ledger.openCircuits.length > 0) {
    lines.push(`Stopped calling entirely (too many consecutive failures): ${ledger.openCircuits.join(', ')}.`);
  }

  return { clean, headline, repaired, escalations, detail: lines.join('\n') };
}
