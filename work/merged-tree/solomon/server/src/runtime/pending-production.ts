// PENDING-PRODUCTION CONTINUITY — closes the propose→confirm→produce loop.
//
// WHY THIS EXISTS
// A create/render/codegen/fabrication route returns a READY plan whose `spoken` text
// PROPOSES the work ("Say go ahead and I will produce it") and carries an `execute()`
// closure that actually makes the artifact. On the live /turn path that closure was
// never invoked and nothing remembered the proposal, so the very next "go ahead" was
// re-classified from scratch as a fresh, context-free question — the loop never closed
// and no artifact was ever produced. This module is the missing memory: when a turn
// proposes-without-executing, the /turn handler ARMS a token here; when the next turn is
// a plain affirmation, it RESUMES the token and executes the stored production for real.
//
// TRUTH BOUNDARY
// - Durable SQLite, TTL-bounded, capacity-bounded. It holds only the ORIGINAL
//   transcript and its route — never the bare "go ahead" — so a resume re-dispatches the
//   real request, not the affirmation. It grants no new authority: the resumed turn runs
//   through the same planRoute/execute()/persistExecution path a first-turn explicit
//   command would, and the route's own action policy still governs the concrete operation.
// - A stale token (older than the TTL) is dropped, never executed: an idle "yeah" minutes
//   later must not silently kick off a build.
// - A token is ATOMICALLY CLAIMED before its production attempt runs and is deleted only
//   after a durable execution receipt (`executed === true`) or explicit cancellation. A
//   transient failure (missing inputs, renderer capacity, an execution throw) restores a
//   BOUNDED retryable ARMED state under the SAME correlation id, so the audit trail for a
//   confirmed production is never fragmented across retries; a permanent failure (retries
//   exhausted) leaves a terminal record — never a runnable token — with its transcript
//   scrubbed immediately, since it will never be re-dispatched.
// - Bounded overall: idle/terminal entries are evicted past their TTL, and a strict
//   global + per-tenant capacity backstop evicts the oldest entries first. Only aggregate
//   counts are ever exposed for observability — never transcript text or conversation ids.
//
// HANDOFF: armed + resumed by server/src/routes/conversation.ts (the /turn handler).

import type { GovernedWorkflowRoute } from './governed-voice-workflow.js';
import { randomUUID, createHash } from 'node:crypto';
import { PendingProductionStore } from './pending-production-store.js';

/** Only the routes that PRODUCE an artifact via a READY plan's execute() are resumable. */
const RESUMABLE_ROUTES: ReadonlySet<GovernedWorkflowRoute> = new Set<GovernedWorkflowRoute>([
  'create',
  'render',
  'codegen',
  'fabrication',
]);

// A pending production only makes sense for the immediate next turn; 10 minutes is a
// generous ceiling that still forbids a much-later stray affirmation from firing a build.
// Retries (see resumePendingProduction) do NOT extend this — armedAt is never touched by a
// retry, so the original proposal's window is the one ceiling that governs every attempt.
const TTL_MS = 10 * 60 * 1000;

// A transient failure (missing inputs, renderer capacity, an execution throw) restores a
// retryable token rather than discarding it — but unboundedly retryable is its own hazard
// (a stuck engine burning a slot forever). After this many attempts the token is retired to
// a terminal FAILED record instead of staying "runnable". Env-tunable for ops.
const MAX_ATTEMPTS = Math.max(1, Number(process.env.SOLOMON_PENDING_PRODUCTION_MAX_ATTEMPTS) || 3);

// Bound idle entries in the durable store — each entry
// holds a full transcript, and an unbounded store is both a memory leak and a data-retention
// issue. Idle/terminal entries are evicted past TTL_MS; these are hard-cap backstops on top
// of that, enforced oldest-first. Env-tunable.
const MAX_TOTAL_ENTRIES = Math.max(1, Number(process.env.SOLOMON_PENDING_PRODUCTION_MAX_ENTRIES) || 2000);
const MAX_PER_TENANT_ENTRIES = Math.max(1, Number(process.env.SOLOMON_PENDING_PRODUCTION_MAX_PER_TENANT) || 200);

type PendingProductionState = 'ARMED' | 'CLAIMED' | 'FAILED';

interface StoreEntry {
  route: GovernedWorkflowRoute;
  /** Scrubbed to '' the instant the token stops being runnable — never retained past that. */
  transcript: string;
  /** Wall-clock of the ORIGINAL arm — untouched by retries, so it stays the one TTL ceiling. */
  armedAt: number;
  state: PendingProductionState;
  /** Stable across every retry of the same proposal, so audit correlates the whole lifecycle. */
  correlationId: string;
  attempts: number;
  lastFailureReason?: string;
  claimOwner?: string;
  requestDigest?: string;
}

const store = new PendingProductionStore<StoreEntry>();
const processOwner = randomUUID();

// Encode the pair structurally: no legal identifier can collide through a delimiter.
const keyFor = (tenantId: string, conversationId: string): string => JSON.stringify([tenantId, conversationId]);
function history(key: string, entry: StoreEntry, event: string, detail: Record<string, unknown> = {}, at = Date.now()): void {
  // Evidence of a proposal/confirmation, never a reusable authorization grant.
  store.appendHistory(key, entry.correlationId, { event, correlationId: entry.correlationId, route: entry.route,
    requestDigest: entry.requestDigest ?? createHash('sha256').update(JSON.stringify([key, entry.route, entry.transcript])).digest('hex'),
    armedAt: entry.armedAt, at, attempt: entry.attempts, ...detail });
}
export function getProductionConfirmationHistory(tenantId: string, conversationId: string, after = 0, limit = 100) {
  if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error('Invalid history page.');
  return store.history(keyFor(tenantId, conversationId), after, limit);
}
function removeWithHistory(key: string, entry: StoreEntry, event: string, at = Date.now()): void {
  if (store.deleteIfMatches(key, entry)) history(key, entry, event, {}, at);
}
const tenantOfKey = (key: string): string => {
  return (JSON.parse(key) as [string, string])[0];
};

/** Replacing a row moves it to the end of insertion order for idle-entry eviction. */
function putEntry(key: string, entry: StoreEntry): void {
  store.set(key, entry);
}

function newCorrelationId(nowMs: number): string {
  return `pp_${nowMs.toString(36)}_${randomUUID()}`;
}

/**
 * Evict what must never be retained: idle/terminal entries past their TTL, then anything
 * over the per-tenant or global hard cap (oldest-first). A CLAIMED entry is owned
 * by the claiming process and is left alone: after a crash it must be reconciled,
 * not silently evicted and potentially replayed. Capacity limits apply to idle rows;
 * unresolved claims can exceed them and remain visible in the metrics.
 */
function sweep(nowMs: number): void {
  store.transaction(() => sweepEntries(nowMs));
}

/** One snapshot and one commit: expiry must not fsync separately for every row. */
function sweepEntries(nowMs: number): void {
  const entries = [...store].filter(([key, entry]) => {
    if (entry.state !== 'CLAIMED' && nowMs - entry.armedAt > TTL_MS) {
      removeWithHistory(key, entry, 'EXPIRED', nowMs); return false;
    }
    return true;
  });
  const perTenant = new Map<string, number>();
  let remaining = entries.length;
  for (const [key] of entries) perTenant.set(tenantOfKey(key), (perTenant.get(tenantOfKey(key)) ?? 0) + 1);
  for (const [key, entry] of entries) {
    if (entry.state === 'CLAIMED') continue;
    const tenant = tenantOfKey(key);
    const count = perTenant.get(tenant) ?? 0;
    if (count > MAX_PER_TENANT_ENTRIES || remaining > MAX_TOTAL_ENTRIES) {
      removeWithHistory(key, entry, 'EVICTED', nowMs); remaining -= 1;
      perTenant.set(tenant, count - 1);
    }
  }
}

/** Test/ops seam: run the eviction sweep on demand (it also runs on every arm/resume). */
export function runPendingProductionMaintenance(nowMs: number = Date.now()): void {
  sweep(nowMs);
}

/** Aggregate counts only — never transcript text or conversation/tenant identity. */
export function getPendingProductionMetrics(): { total: number; armed: number; claimed: number; failed: number } {
  let armed = 0;
  let claimed = 0;
  let failed = 0;
  for (const entry of store.values()) {
    if (entry.state === 'ARMED') armed += 1;
    else if (entry.state === 'CLAIMED') claimed += 1;
    else failed += 1;
  }
  return { total: store.size, armed, claimed, failed };
}

export function isResumableProductionRoute(route: string): route is GovernedWorkflowRoute {
  return RESUMABLE_ROUTES.has(route as GovernedWorkflowRoute);
}

/**
 * Remember that THIS conversation just proposed a production and is waiting on a
 * "go ahead". Overwrites any older token for the same conversation (the newest proposal
 * is the one a confirmation refers to). `nowMs` is injected so tests are deterministic.
 */
export function armPendingProduction(
  tenantId: string,
  conversationId: string,
  input: { route: GovernedWorkflowRoute; transcript: string },
  nowMs: number = Date.now(),
): void {
  if (!tenantId || !conversationId) return;
  if (!isResumableProductionRoute(input.route)) return;
  const transcript = String(input.transcript ?? '').trim();
  if (!transcript) return;
  store.transaction(() => {
    const key = keyFor(tenantId, conversationId);
    const previous = store.get(key);
    if (previous) history(key, previous, 'SUPERSEDED', {}, nowMs);
    const entry: StoreEntry = {
      route: input.route,
      transcript,
      armedAt: nowMs,
      state: 'ARMED',
      correlationId: newCorrelationId(nowMs),
      attempts: 0,
      requestDigest: createHash('sha256').update(JSON.stringify([key, input.route, transcript])).digest('hex'),
    };
    putEntry(key, entry);
    history(key, entry, 'PROPOSED', {}, nowMs);
    sweepEntries(nowMs);
  });
}

/** Explicit cancellation: the operator withdrew the proposal ("never mind"). */
export function cancelPendingProduction(tenantId: string, conversationId: string): void {
  if (!tenantId || !conversationId) return;
  store.transaction(() => {
    const key = keyFor(tenantId, conversationId); const entry = store.get(key);
    if (entry) removeWithHistory(key, entry, 'CANCELLED');
  });
}

export type PendingProductionAttemptOutcome<T> =
  | { outcome: 'SUCCESS'; result: T; receiptId?: string }
  /** The re-planned request is no longer actionable right now (e.g. a required input went
   *  missing). Distinct from a thrown error — nothing crashed, there is just nothing to run. */
  | { outcome: 'NOT_READY' }
  /** The attempt failed but may succeed on a later confirmation (a renderer at capacity, an
   *  interrupted run, an execution throw). Never treated as a permanent "no". */
  | { outcome: 'RETRYABLE_FAILURE'; reason: string };

export type PendingProductionResumeResult<T> =
  /** A durable execution receipt was produced; the token is gone. */
  | { status: 'EXECUTED'; result: T }
  /** Nothing armed, it was stale, or it is already being resumed elsewhere. */
  | { status: 'NOT_ARMED' }
  /** A different process owns/owned this attempt; its effect must be reconciled before retry. */
  | { status: 'RECOVERY_REQUIRED'; correlationId: string; route: GovernedWorkflowRoute }
  | { status: 'SUPERSEDED' }
  /** A transient failure restored a bounded retryable token under the same correlation id. */
  | { status: 'RETRY_SCHEDULED'; correlationId: string; attempts: number; reason: string }
  /** Attempts exhausted: a terminal audit record remains, never a runnable token. */
  | { status: 'FAILED_TERMINAL'; correlationId: string; attempts: number; reason: string };

/**
 * Atomically resume the pending production for this conversation, if one is armed and
 * still fresh: claims it (so a second concurrent resume cannot double-fire the same build),
 * runs `attempt` against the ORIGINAL stored route/transcript, and only then decides the
 * token's fate. `attempt` must never throw for an expected failure — it reports
 * NOT_READY/RETRYABLE_FAILURE instead — but a thrown error is caught here too and treated
 * as a retryable failure, so the caller's own execute() throwing can never destroy the
 * confirmation without a trace.
 */
export async function resumePendingProduction<T>(
  tenantId: string,
  conversationId: string,
  attempt: (pending: { route: GovernedWorkflowRoute; transcript: string; correlationId: string; attempts: number }) => Promise<PendingProductionAttemptOutcome<T>>,
  nowMs: number = Date.now(),
): Promise<PendingProductionResumeResult<T>> {
  if (!tenantId || !conversationId) return { status: 'NOT_ARMED' };
  sweep(nowMs);
  const key = keyFor(tenantId, conversationId);
  const entry = store.get(key);
  if (!entry) return { status: 'NOT_ARMED' };
  if (entry.state === 'CLAIMED' && entry.claimOwner !== processOwner) {
    return { status: 'RECOVERY_REQUIRED', correlationId: entry.correlationId, route: entry.route };
  }
  if (entry.state !== 'ARMED') return { status: 'NOT_ARMED' };
  if (nowMs - entry.armedAt > TTL_MS) {
    store.transaction(() => removeWithHistory(key, entry, 'EXPIRED', nowMs));
    return { status: 'NOT_ARMED' };
  }

  // ATOMIC CLAIM: flip to CLAIMED synchronously, before the (possibly slow) attempt runs and
  // with no await between the read above and this write, so a second concurrent resume for
  // the same key observes CLAIMED and backs off instead of double-firing the same build.
  const requestDigest = entry.requestDigest ?? createHash('sha256').update(JSON.stringify([key, entry.route, entry.transcript])).digest('hex');
  const claimed: StoreEntry = { ...entry, requestDigest, state: 'CLAIMED', claimOwner: processOwner };
  const didClaim = store.transaction(() => {
    if (!store.replace(key, entry, claimed)) return false;
    history(key, entry, 'CONFIRMED', { attempt: entry.attempts + 1 }, nowMs);
    return true;
  });
  if (!didClaim) return { status: 'NOT_ARMED' };

  let outcome: PendingProductionAttemptOutcome<T>;
  try {
    outcome = await attempt({ route: entry.route, transcript: entry.transcript, correlationId: entry.correlationId, attempts: entry.attempts });
  } catch (error) {
    outcome = { outcome: 'RETRYABLE_FAILURE', reason: error instanceof Error ? error.message : String(error) };
  }

  if (outcome.outcome === 'SUCCESS') {
    // Durable execution receipt achieved — the token has done its one job.
    store.transaction(() => {
      const current = store.deleteIfMatches(key, claimed);
      history(key, entry, 'EXECUTED', { attempt: entry.attempts + 1, current, receiptId: outcome.receiptId });
    });
    return { status: 'EXECUTED', result: outcome.result };
  }

  const attempts = entry.attempts + 1;
  const reason = outcome.outcome === 'RETRYABLE_FAILURE' ? outcome.reason : 'plan not ready on resume';
  if (attempts >= MAX_ATTEMPTS) {
    // Permanent failure: retain a terminal record for audit — never a runnable token, and
    // never the transcript text past the moment it stopped being needed.
    const current = store.transaction(() => {
      const changed = store.replace(key, claimed, { ...entry, requestDigest, state: 'FAILED', transcript: '', attempts, lastFailureReason: reason });
      history(key, entry, 'FAILED_TERMINAL', { attempt: attempts, reason, current: changed }); return changed;
    });
    if (!current) return { status: 'SUPERSEDED' };
    return { status: 'FAILED_TERMINAL', correlationId: entry.correlationId, attempts, reason };
  }
  // Transient failure: restore a bounded retryable ARMED state under the SAME correlationId
  // and the ORIGINAL armedAt, so the audit trail stays one lineage and the first proposal's
  // TTL ceiling — not a fresh one — still governs every retry.
  const current = store.transaction(() => {
    const changed = store.replace(key, claimed, { ...entry, requestDigest, state: 'ARMED', attempts });
    history(key, entry, 'RETRY_REQUIRED', { attempt: attempts, reason, current: changed }); return changed;
  });
  if (!current) return { status: 'SUPERSEDED' };
  return { status: 'RETRY_SCHEDULED', correlationId: entry.correlationId, attempts, reason };
}

/** Test/observability seam: read-only snapshot of a token's internal state. Never used by a
 *  production code path — production only ever goes through resumePendingProduction. */
export function __peekPendingProduction(
  tenantId: string,
  conversationId: string,
): { state: PendingProductionState; route: GovernedWorkflowRoute; transcript: string; attempts: number; correlationId: string } | null {
  const entry = store.get(keyFor(tenantId, conversationId));
  if (!entry) return null;
  return { state: entry.state, route: entry.route, transcript: entry.transcript, attempts: entry.attempts, correlationId: entry.correlationId };
}

/** Test/lifecycle seam: clear all armed tokens. */
export function __resetPendingProductions(): void {
  store.clear();
}

// Bounded affirmation vocabulary. A confirmation is a SHORT, standalone "yes, do it" —
// it must START the utterance, so a sentence that merely contains "yes" somewhere is not
// swept up. Anchored, case-insensitive.
// Deliberately excludes the ambiguous create-verbs ("make it", "build it", "render it",
// "generate it", bare "go"): "make it blue" / "go to the menu" are new instructions, not a
// confirmation, and would wrongly resume the ORIGINAL unchanged request. Only clearly
// affirmative openers are here.
const AFFIRMATION = /^\s*(?:(?:hey\s+)?solomon[,\s]+)?(?:please\s+)?(?:yes|yep|yeah|yup|sure|ok(?:ay)?|affirmative|go ahead|go for it|do it|do that|proceed|produce it|run it|ship it|confirm(?:ed|s)?|sounds good|let'?s do it)\b/i;

// The ONLY residual content a confirmation may carry after its affirmative opener(s) are
// peeled off. Deliberately an ALLOWLIST, not a blocklist: a blocklist of "redirection"
// keywords only catches the words someone thought to name (it missed "yes, tell me the
// price" — a substantive new question with no listed keyword in it — which silently ran the
// stale stored request instead of answering the price question). An allowlist has the
// opposite failure mode, which is the safe one here: anything NOT recognized as harmless
// closer noise is treated as substantive and routes through normal handling instead of
// resuming the unchanged proposal.
const HARMLESS_TRAILING_TOKEN = /^(?:please|thanks|thank\s+you|now|right\s+now|okay|ok)$/i;

const LEADING_NOISE = /^[\s,.!?;:]+/;

/** The gate prompts quote the reply to type ('Say "yes"…'); a copied reply keeps the quotes. Strip one wrapping pair. */
export function unwrapQuotedReply(text: string): string {
  return String(text ?? '').trim().replace(/^["“'‘](.*)["”'’]$/s, '$1').trim();
}

export function isAffirmation(text: string): boolean {
  let remainder = unwrapQuotedReply(text);
  if (!AFFIRMATION.test(remainder)) return false;
  // Peel off every leading affirmative phrase — a voice transcript can restate it ("yes yes,
  // go ahead, produce it now") — plus the punctuation/whitespace between them, so only
  // content AFTER the full affirmative run is judged against the harmless-trailing allowlist.
  let stripped = remainder.replace(AFFIRMATION, '').replace(LEADING_NOISE, '');
  while (stripped !== remainder && AFFIRMATION.test(stripped)) {
    remainder = stripped;
    stripped = remainder.replace(AFFIRMATION, '').replace(LEADING_NOISE, '');
  }
  remainder = stripped;
  if (!remainder) return true;
  const tokens = remainder.split(/[,.!?;:]+/).map((piece) => piece.trim()).filter(Boolean);
  return tokens.length > 0 && tokens.every((token) => HARMLESS_TRAILING_TOKEN.test(token));
}
