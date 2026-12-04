// WP5 — the D5 reply payload for a turn the control surface handled.
//
// Shape: the same reduced turn-data the other special-case builders in routes/conversation.ts
// return (producedTurnData & co.), so every client that tolerates those tolerates this one:
//   answerSource 'route-engine'           the control surface's own words, spoken verbatim;
//   answerContract                        verbatim contract of exactly the spoken line;
//   spokenResponse === spoken             what the voice path says;
//   dispatchExecuted === executed         what ACTUALLY executed — never optimistic;
//   groundedResponsePacket null           nothing was grounded; the line is not a claim about the world;
//   workflowRoute 'control';
//   controlSurface {kind, status, proposalId, runId, tier, verified, plannerSource, plannerModel}.
import { buildAnswerContract } from '../../../intelligence/answer-contract.js';
import type { AnswerContract } from '../../../../../contracts/types.js';
import type { ControlTurnResult, PlannerSource, RiskTier } from '../contracts.js';

export const CONTROL_TURN_DATA_SCHEMA = 'control-turn-data-v1' as const;

/** ControlTurnResult plus optional planner/tier metadata the WP5 interceptor attaches. */
export type ControlTurnResultWithMeta = ControlTurnResult & {
  meta?: {
    tier?: RiskTier | null;
    plannerSource?: PlannerSource | 'none' | null;
    plannerModel?: string | null;
    continuationStatus?: string | null;
    /** A lane that answers through the control surface may name its own route (default 'control'). */
    route?: string | null;
    /** True only when the lane really read the internet for this turn. */
    internetUsed?: boolean;
    /** Small, allowlisted structured output for clients (e.g. the model-trial results table). */
    output?: Record<string, unknown> | null;
  };
};

export interface ControlSurfaceTurnSummary {
  schemaVersion: typeof CONTROL_TURN_DATA_SCHEMA;
  kind: ControlTurnResult['kind'];
  status: string;
  proposalId: string | null;
  runId: string | null;
  tier: RiskTier | null;
  verified: boolean;
  plannerSource: string | null;
  plannerModel: string | null;
}

/** The verbatim contract shape conversation.ts uses for engine reports (duplicated here, per spec). */
export function verbatimAnswerContract(text: string, percent: number | null): AnswerContract | null {
  try {
    const contract = buildAnswerContract({ query: '', fullAnswer: text, answerEvidence: null, mode: 'verbatim', verbatimText: text });
    const band: AnswerContract['band'] = percent === null ? null : percent >= 70 ? 'HIGH' : percent >= 40 ? 'MODERATE' : 'LOW';
    return { ...contract, confidence: percent, band };
  } catch { return null; }
}

export function summarizeControlTurn(result: ControlTurnResultWithMeta): ControlSurfaceTurnSummary {
  return {
    schemaVersion: CONTROL_TURN_DATA_SCHEMA,
    kind: result.kind,
    status: String(result.status ?? ''),
    proposalId: result.proposal?.proposalId ?? null,
    runId: result.runId ?? result.proposal?.runId ?? null,
    tier: result.meta?.tier ?? result.proposal?.riskTier ?? null,
    verified: result.verified === true,
    plannerSource: result.meta?.plannerSource ?? (result.proposal?.plannerSource ?? null),
    plannerModel: result.meta?.plannerModel ?? null,
  };
}

export function buildControlTurnData(input: {
  conversationId: string;
  result: ControlTurnResultWithMeta;
  mode: string;
  transcript: string;
  guardrailDecisions: unknown[];
}) {
  const { result } = input;
  const spoken = String(result.spoken ?? '').trim();
  const executed = result.executed === true;
  const verified = executed && result.verified === true;
  const awaiting = result.status === 'AWAITING_CONFIRMATION' || (result.proposal?.status === 'PENDING');
  const refused = result.kind === 'owner_required';
  return {
    conversationId: input.conversationId,
    turnId: `turn_control_${Date.now()}`,
    solomonResponse: spoken,
    styledResponse: spoken,
    spokenResponse: spoken,
    answerContract: verbatimAnswerContract(spoken, verified ? 100 : null),
    transcript: input.transcript,
    intent: 'CONTROL',
    authority: refused ? 'BLOCKED' : awaiting ? 'REQUIRES_CONFIRMATION' : 'CUSTOMER_SAFE',
    workflowRoute: result.meta?.route || 'control',
    confirmationRequired: awaiting,
    nextActions: [],
    truthState: { sourceMode: result.meta?.internetUsed ? 'GOVERNED_ONLINE' : 'LOCAL_ONLY', internetUsed: result.meta?.internetUsed === true, memoryUsed: false, uploadedContextUsed: false },
    governance: {},
    governanceFlags: [
      'NO_FAKE_INTERNET',
      'CONTROL_SURFACE_TURN',
      ...(refused ? ['OWNER_REQUIRED'] : []),
      ...(awaiting ? ['CONFIRMATION_REQUIRED'] : []),
      ...(executed ? (verified ? ['EXECUTED_VERIFIED'] : ['EXECUTED_UNVERIFIED']) : ['NOTHING_EXECUTED']),
    ],
    mode: input.mode,
    timestamp: new Date().toISOString(),
    internetUsed: result.meta?.internetUsed === true,
    memoryUsed: false,
    confidence: verified ? 1 : 0,
    answerSource: 'route-engine' as const,
    dispatchExecuted: executed,
    dispatchArtifactId: null,
    awaitingSlotId: null,
    output: result.meta?.output ?? null,
    conversationResult: {
      schemaVersion: '1.0',
      disposition: refused ? 'BLOCKED' : awaiting ? 'AWAITING_CONFIRMATION' : 'ACCEPTED',
    },
    runtimeTrace: null,
    groundedResponsePacket: null,
    guardrailDecisions: input.guardrailDecisions,
    controlSurface: summarizeControlTurn(result),
  };
}
