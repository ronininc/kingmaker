import type { DispatchResult } from './execution-dispatcher.js';
import type { EvidenceCompilation } from './evidence-engine.js';

export type OutcomeStatus = 'NOT_RUN' | 'SUCCEEDED' | 'FAILED' | 'PARTIAL' | 'BLOCKED' | 'NEEDS_REVIEW';
export type ReplayVerdict = 'REPEAT' | 'ADJUST' | 'STOP' | 'REQUIRES_EVIDENCE' | 'REQUIRES_AUTHORITY';

export interface OutcomeRecord {
  id: string;
  tenantId: string;
  objectiveId: string;
  planId?: string;
  graphId?: string;
  status: OutcomeStatus;
  replayVerdict: ReplayVerdict;
  summary: string;
  succeededNodeIds: string[];
  failedNodeIds: string[];
  blockedNodeIds: string[];
  approvalBlockedNodeIds: string[];
  evidenceGapCount: number;
  externalActionsTaken: number;
  createdAt: string;
}

export interface OutcomeInput {
  tenantId: string;
  objectiveId: string;
  planId?: string;
  graphId?: string;
  dispatchResults?: DispatchResult[];
  evidenceCompilation?: EvidenceCompilation;
}

function nowId(prefix: string): string {
  const entropy = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${entropy}`;
}

function classifyOutcome(input: OutcomeInput): Pick<OutcomeRecord, 'status' | 'replayVerdict' | 'summary'> {
  const dispatches = input.dispatchResults ?? [];
  const evidence = input.evidenceCompilation;

  if (!dispatches.length) {
    return {
      status: 'NOT_RUN',
      replayVerdict: 'REQUIRES_AUTHORITY',
      summary: 'No dispatch results exist. Workflow is staged but has not run.',
    };
  }

  const blocked = dispatches.filter((item) => item.status === 'BLOCKED');
  const failed = dispatches.filter((item) => item.status === 'FAILED');
  const executed = dispatches.filter((item) => item.status === 'EXECUTED');
  const needsApproval = dispatches.filter((item) => item.status === 'NEEDS_APPROVAL');

  if (blocked.length) {
    return {
      status: 'BLOCKED',
      replayVerdict: 'ADJUST',
      summary: `Execution blocked by ${blocked.length} node(s). Resolve connector, authority, or manual-only constraints before retry.`,
    };
  }

  if (failed.length) {
    return {
      status: executed.length ? 'PARTIAL' : 'FAILED',
      replayVerdict: 'ADJUST',
      summary: `Execution failed on ${failed.length} node(s). Review failure cause before retry.`,
    };
  }

  if (needsApproval.length) {
    return {
      status: 'NEEDS_REVIEW',
      replayVerdict: 'REQUIRES_AUTHORITY',
      summary: `${needsApproval.length} node(s) require approval before external action.`,
    };
  }

  if (evidence && evidence.gaps.length) {
    return {
      status: executed.length ? 'PARTIAL' : 'NEEDS_REVIEW',
      replayVerdict: 'REQUIRES_EVIDENCE',
      summary: `Execution is staged or partially complete, but ${evidence.gaps.length} evidence gap(s) remain. Numerical claims remain UNKNOWN.`,
    };
  }

  if (executed.length === dispatches.length) {
    return {
      status: 'SUCCEEDED',
      replayVerdict: 'REPEAT',
      summary: 'All dispatched nodes executed. Record performance metrics before repeating.',
    };
  }

  return {
    status: 'PARTIAL',
    replayVerdict: 'ADJUST',
    summary: 'Workflow is partially complete or staged. Review remaining nodes before deployment.',
  };
}

export function compileOutcome(input: OutcomeInput): OutcomeRecord {
  const dispatches = input.dispatchResults ?? [];
  const classification = classifyOutcome(input);

  return {
    id: nowId('outcome'),
    tenantId: input.tenantId,
    objectiveId: input.objectiveId,
    planId: input.planId,
    graphId: input.graphId,
    status: classification.status,
    replayVerdict: classification.replayVerdict,
    summary: classification.summary,
    succeededNodeIds: dispatches.filter((item) => item.status === 'EXECUTED').map((item) => item.nodeId),
    failedNodeIds: dispatches.filter((item) => item.status === 'FAILED').map((item) => item.nodeId),
    blockedNodeIds: dispatches.filter((item) => item.status === 'BLOCKED').map((item) => item.nodeId),
    approvalBlockedNodeIds: dispatches.filter((item) => item.status === 'NEEDS_APPROVAL').map((item) => item.nodeId),
    evidenceGapCount: input.evidenceCompilation?.gaps.length ?? 0,
    externalActionsTaken: dispatches.filter((item) => item.externalActionTaken).length,
    createdAt: new Date().toISOString(),
  };
}

export function outcomeReplaySummary(outcome: OutcomeRecord): string {
  return [
    `Outcome: ${outcome.status}`,
    `Replay verdict: ${outcome.replayVerdict}`,
    `Summary: ${outcome.summary}`,
    `External actions taken: ${outcome.externalActionsTaken}`,
    `Evidence gaps: ${outcome.evidenceGapCount}`,
    `Succeeded nodes: ${outcome.succeededNodeIds.length}`,
    `Failed nodes: ${outcome.failedNodeIds.length}`,
    `Blocked nodes: ${outcome.blockedNodeIds.length}`,
    `Approval-blocked nodes: ${outcome.approvalBlockedNodeIds.length}`,
  ].join('\n');
}
