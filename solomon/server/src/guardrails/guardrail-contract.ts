// Shared, versioned guardrail-decision contract (mission item 8).
//
// A SolomonGuardrailDecision is defense-in-depth METADATA attached to the same
// request/correlation/mission/sequence as the governed turn. It is NEVER inserted as
// a factual EvidencePacket claim, and a NeMo ALLOW means only "continue to Solomon
// validation" — guardrails are not evidence/mission/execution/confirmation authority.
//
// Raw prompt/response/evidence/tool content is never stored on a decision — only
// hashes + safe structured metadata (rawContentStored is the literal `false`).

import { createHash } from 'node:crypto';

export const GUARDRAIL_DECISION_SCHEMA_VERSION = '1.0' as const;

export type GuardrailStage =
  | 'INPUT' | 'RETRIEVAL' | 'PROPOSAL_OUTPUT' | 'TOOL_CALL' | 'TOOL_RESULT'
  | 'CANONICAL_OUTPUT' | 'STYLED_OUTPUT';

export type GuardrailMode = 'DISABLED' | 'SHADOW' | 'ENFORCING';

export type GuardrailDecisionValue = 'ALLOW' | 'BLOCK' | 'REDACT' | 'REQUIRE_REVIEW' | 'DEGRADED';

export interface SolomonGuardrailDecision {
  schemaVersion: typeof GUARDRAIL_DECISION_SCHEMA_VERSION;
  decisionId: string;
  requestId: string;
  correlationId: string;
  tenantId: string;
  missionId: string | null;
  responseId: string | null;
  runtimeSequence: number | null;
  stage: GuardrailStage;
  mode: GuardrailMode;
  decision: GuardrailDecisionValue;
  reasonCodes: string[];
  policyVersion: string;
  inputHash: string;
  outputHash: string | null;
  evidenceIds: string[];
  toolName: string | null;
  latencyMs: number;
  modelId: string | null;
  modelDigest: string | null;
  rawContentStored: false;
  timestamp: string;
}

export function hashContent(value: unknown): string {
  const s = typeof value === 'string' ? value : JSON.stringify(value ?? null);
  return `sha256:${createHash('sha256').update(s).digest('hex').slice(0, 32)}`;
}

let decisionCounter = 0;
const seenDecisionIds = new Set<string>();

export interface DecisionContext {
  requestId: string;
  correlationId: string;
  tenantId: string;
  missionId?: string | null;
  responseId?: string | null;
  runtimeSequence?: number | null;
  policyVersion: string;
  currentGeneration?: number;
}

/** Build a decision. `content` is hashed, never stored raw. */
export function buildGuardrailDecision(
  ctx: DecisionContext,
  stage: GuardrailStage,
  mode: GuardrailMode,
  decision: GuardrailDecisionValue,
  reasonCodes: string[],
  opts: { content?: unknown; output?: unknown; evidenceIds?: string[]; toolName?: string | null; latencyMs?: number; modelId?: string | null; modelDigest?: string | null } = {},
): SolomonGuardrailDecision {
  decisionCounter += 1;
  const decisionId = `gd_${Date.now().toString(36)}_${decisionCounter}_${Math.random().toString(36).slice(2, 6)}`;
  return {
    schemaVersion: GUARDRAIL_DECISION_SCHEMA_VERSION,
    decisionId,
    requestId: ctx.requestId,
    correlationId: ctx.correlationId,
    tenantId: ctx.tenantId,
    missionId: ctx.missionId ?? null,
    responseId: ctx.responseId ?? null,
    runtimeSequence: ctx.runtimeSequence ?? null,
    stage,
    mode,
    decision,
    reasonCodes,
    policyVersion: ctx.policyVersion,
    inputHash: hashContent(opts.content ?? ''),
    outputHash: opts.output === undefined ? null : hashContent(opts.output),
    evidenceIds: opts.evidenceIds ?? [],
    toolName: opts.toolName ?? null,
    latencyMs: opts.latencyMs ?? 0,
    modelId: opts.modelId ?? null,
    modelDigest: opts.modelDigest ?? null,
    rawContentStored: false,
    timestamp: new Date().toISOString(),
  };
}

/**
 * Fail-closed predicate for SEMANTIC enforcement. A semantic (NeMo) decision may block a
 * turn ONLY when (a) enforcement is explicitly enabled — default OFF — AND (b) the sidecar
 * returned a confident `BLOCK`.
 *
 * This is the single safety invariant that keeps the enforcing rail safe on a host where
 * NeMo is not running (e.g. an 8GB Mac): by construction, an unavailable / not-ready /
 * timed-out / model-less sidecar can only ever yield `DEGRADED` (see
 * semantic-guardrail-client.checkSemantic) — never `BLOCK`. So this returns false for
 * DEGRADED, ALLOW, REDACT, REQUIRE_REVIEW, a null decision, and any state with the flag
 * off. The turn then proceeds on the deterministic ENFORCING rails alone. The ONLY path to
 * a block is a live sidecar that affirmatively decided BLOCK while enforcement is on.
 */
export function shouldEnforceSemanticBlock(
  decision: Pick<SolomonGuardrailDecision, 'decision'> | null | undefined,
  enforcementEnabled: boolean,
): boolean {
  return enforcementEnabled === true && decision?.decision === 'BLOCK';
}

export type DecisionRejectReason =
  | 'OK' | 'STALE_SEQUENCE' | 'WRONG_TENANT' | 'WRONG_MISSION' | 'WRONG_RESPONSE'
  | 'WRONG_CORRELATION' | 'REUSED_DECISION_ID' | 'SUPERSEDED_GENERATION';

export interface DecisionAcceptState {
  tenantId: string;
  missionId: string | null;
  responseId: string | null;
  correlationId: string;
  lastSequence: number;
  generation: number;
}

/** Fail-closed acceptance of a decision into the audit stream (mission item 8). */
export function acceptGuardrailDecision(
  decision: SolomonGuardrailDecision,
  state: DecisionAcceptState,
  decisionGeneration?: number,
): { accepted: boolean; reason: DecisionRejectReason } {
  if (seenDecisionIds.has(decision.decisionId)) return { accepted: false, reason: 'REUSED_DECISION_ID' };
  if (decision.tenantId !== state.tenantId) return { accepted: false, reason: 'WRONG_TENANT' };
  if (state.missionId !== null && decision.missionId !== null && decision.missionId !== state.missionId) return { accepted: false, reason: 'WRONG_MISSION' };
  if (state.responseId !== null && decision.responseId !== null && decision.responseId !== state.responseId) return { accepted: false, reason: 'WRONG_RESPONSE' };
  if (decision.correlationId !== state.correlationId) return { accepted: false, reason: 'WRONG_CORRELATION' };
  if (typeof decisionGeneration === 'number' && decisionGeneration !== state.generation) return { accepted: false, reason: 'SUPERSEDED_GENERATION' };
  if (decision.runtimeSequence !== null && decision.runtimeSequence <= state.lastSequence) return { accepted: false, reason: 'STALE_SEQUENCE' };
  seenDecisionIds.add(decision.decisionId);
  if (decision.runtimeSequence !== null) state.lastSequence = decision.runtimeSequence;
  return { accepted: true, reason: 'OK' };
}

export function __resetGuardrailDecisionState(): void { seenDecisionIds.clear(); decisionCounter = 0; }
