// GOVERNED EXTERNAL-BRAIN DELEGATION — Solomon as the AUTHORITY over Claude / OpenAI.
//
// Phase-2 doctrine ([[tss-solomon-authority-over-external-brains]], docs/AGENTIC_ENGINEERING_DOCTRINE.md):
// once Solomon stands up on its own, an external brain (Claude Code, the Claude/OpenAI APIs) is a
// SUBORDINATE, governed tool. Solomon composes the task, decides when to delegate, and NOTHING the
// brain returns is shown, sent, committed, or paid until it clears Solomon's own gates. This module
// is that pipeline — composed, redacted, egress-gated, advisory-by-default, verified — with ONE wire
// deliberately left unplugged: the BrainRunner. Wiring the pipeline BEFORE the runner is the point:
// when the real Anthropic/OpenAI/Claude-Code runner is connected it plugs into the last mile and
// everything upstream is already proven.
//
// The invariants this enforces, in order:
//   1. REDACT   — free-text context is stripped of hard PII before it can leave the machine.
//   2. EGRESS   — the whole packet passes the egress firewall (external-llm lane); customer or
//                 biometric data that survived redaction FAILS CLOSED, and the runner is never called.
//   3. ADVISORY — a brain result is ALWAYS advisory. The external brain never certifies anything.
//   4. VERIFY   — the result is approved only when a verification pass confirms EVERY acceptance
//                 criterion. The default verifier fails closed (nothing is auto-approved), so an
//                 unverified external answer can never be treated as trusted.
//   5. HONEST   — with no runner wired, the result is RUNNER_NOT_WIRED; a runner error is BRAIN_ERROR.
//                 Nothing is ever fabricated to look like a delivered result.

import { assertResearchEgressClean, redactResearchQuery } from './egress-firewall.js';
import { generateId } from '../utils/ids.js';

/** The brains Solomon can delegate to. Wrappers over the existing provider adapters (added with the runner).
 *  'kimi' = Kimi‑K2 via Ollama Cloud, the non‑Claude overflow booster preferred for auto-delegations. */
export type BrainId = 'claude' | 'openai' | 'kimi' | 'poe';
// 'poe' = Poe (poe.com OpenAI-compatible API) — opt-in external AI; used only when the operator enabled
//         it AND network policy + external_llm consent allow it (runtime/inference/poe-provider.ts).

/** How Solomon escalates when the brain cannot satisfy the packet within its bounds. */
export type EscalationRule = 'ABORT' | 'ASK_OPERATOR' | 'LOCAL_FALLBACK';

/**
 * TASK PACKET v1 (the doctrine's contract). Everything the subordinate brain is given, and nothing
 * more. Free-text fields are redacted before egress; the context is the ONLY place external data
 * should ride, and it is minimized on purpose.
 */
export interface TaskPacket {
  taskId: string;
  /** What to produce, in Solomon's words. */
  goal: string;
  /** Testable criteria the output must satisfy to be accepted — the verification pass checks these. */
  acceptanceCriteria: string[];
  /** Hard limits (style, licence, "no external calls", "TypeScript only", …). */
  constraints: string[];
  /** The minimal, REDACTED context. Never raw customer records. */
  context: string;
  /** Tools the brain may use — an allowlist, never open-ended. */
  toolAllowlist: string[];
  /** The shape Solomon expects back (e.g. "a unified diff", "a JSON array of drafts"). */
  outputContract: string;
  /** Cost ceiling in output tokens; the runner must stop at it. */
  costCeilingTokens?: number;
  /** Wall-clock deadline in ms. */
  deadlineMs?: number;
  escalation: EscalationRule;
}

export interface ComposeTaskPacketInput {
  goal: string;
  acceptanceCriteria: string[];
  constraints?: string[];
  /** Free-text context; redacted unless redact:false (the egress firewall is still the backstop). */
  context?: string;
  toolAllowlist?: string[];
  outputContract?: string;
  costCeilingTokens?: number;
  deadlineMs?: number;
  escalation?: EscalationRule;
  /** Redact PII from the free-text fields (default true). Setting false does NOT bypass the egress gate. */
  redact?: boolean;
  /** Deterministic id (tests); a fresh id is generated otherwise. */
  taskId?: string;
}

export interface ComposedTaskPacket {
  packet: TaskPacket;
  /** How many PII redactions were applied composing this packet (0 when redact:false or already clean). */
  redactions: number;
}

/** The injected brain. Returns the brain's raw output; wiring a real one (Claude/OpenAI) is the last step. */
export interface BrainRunRequest {
  packet: TaskPacket;
  brain: BrainId;
}
export interface BrainRunResult {
  brain: BrainId;
  output: string;
  reasoning?: string[];
  toolCalls?: string[];
  usage?: { totalTokens?: number };
}
export type BrainRunner = (request: BrainRunRequest) => Promise<BrainRunResult>;

/** The verification pass: does the output satisfy each acceptance criterion? Injected so a real pass
 *  (run the tests, read the diff, adversarial refute) can replace the fail-closed default. */
export interface AcceptanceCheck {
  criterion: string;
  met: boolean;
  note?: string;
}
export type AcceptanceVerifier = (packet: TaskPacket, output: string) => AcceptanceCheck[] | Promise<AcceptanceCheck[]>;

export type DelegationStatus =
  | 'LOCAL_ONLY'          // selector deliberately did not call a helper; see localWork
  | 'ADVISORY_ACCEPTED'   // a brain ran, the result is advisory, and every criterion was verified met
  | 'ADVISORY_REJECTED'   // a brain ran, but verification did not confirm every criterion
  | 'EGRESS_REFUSED'      // the packet would leak customer/biometric data — the runner was never called
  | 'RUNNER_NOT_WIRED'    // no brain is connected yet (the expected state until the runner is wired)
  | 'BRAIN_ERROR';        // the brain runner threw

export interface GovernedDelegationResult {
  taskId: string;
  brain: BrainId;
  status: DelegationStatus;
  /** ALWAYS true for a brain result — the external brain never certifies; Solomon's gate decides trust. */
  advisory: true;
  /** The brain's output, present ONLY when a brain actually ran. Never shown/sent/committed unless approved. */
  output: string | null;
  acceptance: AcceptanceCheck[];
  /** true ONLY when status is ADVISORY_ACCEPTED and every acceptance criterion was verified met. */
  approved: boolean;
  reason: string;
  redactions: number;
}

export interface DelegateOptions {
  brain?: BrainId;
  /** The injected brain. Omit (or pass null) for the wired-but-not-invoked state → RUNNER_NOT_WIRED. */
  runner?: BrainRunner | null;
  /** The verification pass. Omit for the fail-closed default (nothing auto-approved). */
  verifier?: AcceptanceVerifier;
  /** Optional distillation sink — every result is offered here for the learning ledger (a follow-up wires it). */
  onResult?: (result: GovernedDelegationResult, packet: TaskPacket) => void;
}

const EXTERNAL_LLM_CHANNEL = 'external-llm' as const;

/** Compose a governed task packet from Solomon's intent. Redacts the free-text fields (default) and
 *  reports how many redactions were applied. Throws only on a malformed request (no goal / no criteria). */
export function composeTaskPacket(input: ComposeTaskPacketInput): ComposedTaskPacket {
  const goalRaw = String(input.goal ?? '').trim();
  if (!goalRaw) throw new Error('TASK_PACKET_INVALID: goal is required');
  const criteria = (input.acceptanceCriteria ?? []).map((c) => String(c).trim()).filter(Boolean);
  if (criteria.length === 0) throw new Error('TASK_PACKET_INVALID: at least one acceptance criterion is required');

  const redact = input.redact !== false;
  let redactions = 0;
  const clean = (value: string): string => {
    const out = redact ? redactResearchQuery(value) : value;
    if (redact && out !== value) redactions += 1;
    return out;
  };

  const packet: TaskPacket = {
    taskId: input.taskId ?? generateId('task'),
    goal: clean(goalRaw),
    acceptanceCriteria: criteria.map(clean),
    constraints: (input.constraints ?? []).map((c) => clean(String(c))),
    context: clean(String(input.context ?? '')),
    toolAllowlist: input.toolAllowlist ?? [],
    outputContract: String(input.outputContract ?? 'plain text'),
    costCeilingTokens: input.costCeilingTokens,
    deadlineMs: input.deadlineMs,
    escalation: input.escalation ?? 'ASK_OPERATOR',
  };
  return { packet, redactions };
}

/** The fail-closed default verifier: every criterion is UNMET until a real verification pass runs.
 *  So an external result is advisory AND unapproved by default — trust is never granted for free. */
export function failClosedVerifier(packet: TaskPacket): AcceptanceCheck[] {
  return packet.acceptanceCriteria.map((criterion) => ({
    criterion,
    met: false,
    note: 'no verification pass supplied — an external result is advisory and unapproved until verified',
  }));
}

/**
 * Delegate a composed packet to a subordinate brain under Solomon's authority. The pipeline is whole;
 * the only thing a caller must still supply to get a real answer is `runner` (the wired brain).
 */
export async function delegateToExternalBrain(
  composed: ComposedTaskPacket,
  options: DelegateOptions = {},
): Promise<GovernedDelegationResult> {
  const { packet, redactions } = composed;
  const brain: BrainId = options.brain ?? 'claude';
  const base = { taskId: packet.taskId, brain, advisory: true as const, redactions };

  const emit = (result: GovernedDelegationResult): GovernedDelegationResult => {
    try { options.onResult?.(result, packet); } catch { /* distillation is best-effort, never breaks the turn */ }
    return result;
  };

  // 2. EGRESS — the whole packet must be clean before ANY brain call. Fail closed; the runner never runs.
  try {
    assertResearchEgressClean(EXTERNAL_LLM_CHANNEL, packet, { reason: `delegation ${packet.taskId}` });
  } catch (error) {
    return emit({
      ...base,
      status: 'EGRESS_REFUSED',
      output: null,
      acceptance: [],
      approved: false,
      reason: error instanceof Error ? error.message : 'egress firewall refused the packet',
    });
  }

  // 5. HONEST — no runner wired yet. This is the expected state until the runner is connected.
  const runner = options.runner;
  if (!runner) {
    return emit({
      ...base,
      status: 'RUNNER_NOT_WIRED',
      output: null,
      acceptance: [],
      approved: false,
      reason: 'no brain runner is connected yet — the delegation pipeline is wired, the runner is the last step',
    });
  }

  // Run the subordinate brain.
  let brainResult: BrainRunResult;
  try {
    brainResult = await runner({ packet, brain });
  } catch (error) {
    return emit({
      ...base,
      status: 'BRAIN_ERROR',
      output: null,
      acceptance: [],
      approved: false,
      reason: error instanceof Error ? error.message : 'the brain runner threw',
    });
  }

  // 3 + 4. ADVISORY + VERIFY — wrap as advisory, run the verification pass, approve only if ALL met.
  const verifier = options.verifier ?? failClosedVerifier;
  const acceptance = await verifier(packet, brainResult.output);
  const allMet = acceptance.length > 0 && acceptance.every((check) => check.met);

  return emit({
    ...base,
    status: allMet ? 'ADVISORY_ACCEPTED' : 'ADVISORY_REJECTED',
    output: brainResult.output,
    acceptance,
    approved: allMet,
    reason: allMet
      ? 'brain result advisory and verified against every acceptance criterion'
      : 'brain result advisory but not every acceptance criterion was verified met — held for the operator',
  });
}

/**
 * The default runner is NULL by design — the brain is not invoked yet. When the runner is wired, a
 * real BrainRunner (wrapping the Anthropic / OpenAI providers or the Claude Code runner) is passed to
 * delegateToExternalBrain; until then every delegation honestly reports RUNNER_NOT_WIRED.
 */
export function defaultBrainRunner(): BrainRunner | null {
  return null;
}
