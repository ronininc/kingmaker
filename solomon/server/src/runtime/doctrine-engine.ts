import type {
  DecisionRequest,
  DecisionResponse,
  DoctrineReport,
} from '../../../contracts/types.js';
import { collapseVeto } from './veto-collapse.js';

const CORE_LAW: string[] = [
  'Same input -> same governed reasoning path; audit metadata is tracked separately',
  'No partial builds; incomplete control state is rejected',
  'Fail-closed always; instability locks execution',
  'Full audit; every governed action is tracked and explainable',
  'No hidden behavior; state changes must stay visible to the operator',
];

const CHILD_RULE =
  'If someone says "you cannot," find the blocker, expose it, and remove that thing.';

function unique(items: Array<string | undefined | null>): string[] {
  return [...new Set(items.map((item) => item?.trim()).filter(Boolean) as string[])];
}

function toList(values: string[]): string {
  return values.join(', ');
}

function buildBlockers(response: DecisionResponse): string[] {
  const blockers: string[] = [];
  const missingFields = response.normalizedInput?.missing_fields ?? [];
  const ambiguityFlags = response.normalizedInput?.ambiguity_flags ?? [];

  if (missingFields.length > 0) {
    blockers.push(`Missing validated inputs: ${toList(missingFields)}`);
  }
  if (ambiguityFlags.length > 0) {
    blockers.push(`Ambiguous input signals: ${toList(ambiguityFlags)}`);
  }
  if (response.verdict === 'BLOCKED') {
    blockers.push('Governance policy blocked execution');
  }
  if (response.verdict === 'ESCALATED' || response.escalation?.posture === 'REVIEW') {
    blockers.push('Human review is still required');
  }
  if (response.escalation?.posture === 'HOLD') {
    blockers.push(response.escalation.reason);
  }
  if (
    response.divergenceInfo &&
    ['DISAGREEMENT', 'CONSENSUS_LOW'].includes(response.divergenceInfo.outcome)
  ) {
    blockers.push(`Provider alignment is ${response.divergenceInfo.alignmentLabel.toLowerCase()}`);
  }
  if (!response.auditHash && response.intentType !== 'RETRIEVAL') {
    blockers.push('Append-only audit hash is missing from the returned record');
  }
  if (response.intentType === 'RETRIEVAL' && response.retrievalResult?.count === 0) {
    blockers.push('No records were found in the requested audit window');
  }
  if (response.intentType === 'RETRIEVAL' && response.retrievalResult?.isDefaultRange) {
    blockers.push('The retrieval window is still on the default 30-day range');
  }

  return unique(blockers);
}

function buildRemovalPlan(response: DecisionResponse, blockers: string[]): string[] {
  const actions: string[] = [];
  const missingFields = response.normalizedInput?.missing_fields ?? [];
  const ambiguityFlags = response.normalizedInput?.ambiguity_flags ?? [];

  if (missingFields.length > 0) {
    actions.push(`Provide validated values for: ${toList(missingFields)}`);
  }
  if (ambiguityFlags.length > 0) {
    actions.push(`Clarify ambiguous inputs: ${toList(ambiguityFlags)}`);
  }
  if (response.escalation?.posture === 'HOLD') {
    actions.push('Resolve the hold condition before any execution attempt');
  }
  if (response.verdict === 'ESCALATED' || response.escalation?.posture === 'REVIEW') {
    actions.push('Assign an operator review and record the approval or rejection outcome');
  }
  if (
    response.divergenceInfo &&
    ['DISAGREEMENT', 'CONSENSUS_LOW'].includes(response.divergenceInfo.outcome)
  ) {
    actions.push('Pin the execution path to a controlled provider set or local governed execution');
  }
  if (!response.auditHash && response.intentType !== 'RETRIEVAL') {
    actions.push('Keep this action on a ledger-backed path until an audit hash is attached');
  }
  if (response.intentType === 'RETRIEVAL' && response.retrievalResult?.count === 0) {
    actions.push('Widen the retrieval range or create governed records before querying again');
  }
  if (response.intentType === 'RETRIEVAL' && response.retrievalResult?.isDefaultRange) {
    actions.push('Specify an explicit date range so the audit window is intentional');
  }
  if (actions.length === 0 && blockers.length === 0) {
    actions.push('No blocker is active; document the decision and execute within current controls');
  }

  return unique(actions);
}

function buildVisibleState(response: DecisionResponse): string[] {
  return unique([
    `Intent: ${response.intentType ?? 'DECISION'}`,
    `Verdict: ${response.verdict}`,
    `Policy status: ${response.policyStatus}`,
    response.escalation ? `Escalation posture: ${response.escalation.posture}` : undefined,
    response.executionType ? `Execution type: ${response.executionType}` : undefined,
    response.providerDisplayName
      ? `Provider: ${response.providerDisplayName}`
      : response.providerUsed
        ? `Provider: ${response.providerUsed}`
        : undefined,
    response.decisionType ? `Decision type: ${response.decisionType}` : undefined,
    response.auditHash ? 'Audit hash present: yes' : 'Audit hash present: no',
  ]);
}

function buildSupersystemReport(
  request: DecisionRequest,
  response: DecisionResponse,
  blockers: string[],
  removalPlan: string[],
): DoctrineReport['supersystem'] {
  const intent = response.intentType ?? 'DECISION';
  const execution = response.executionType ?? (response.providerUsed === 'local' ? 'LOCAL' : 'PROVIDER');
  const posture = response.escalation?.posture ?? (response.policyStatus === 'PASSED' ? 'PASS' : 'REVIEW');
  const auditState = response.auditHash ? 'audit hash attached' : 'no audit hash attached';
  const needs = unique([
    response.normalizedInput?.missing_fields?.length
      ? `validated inputs for ${toList(response.normalizedInput.missing_fields)}`
      : undefined,
    response.verdict === 'ESCALATED' || response.escalation?.posture === 'REVIEW'
      ? 'an operator review decision'
      : undefined,
    response.divergenceInfo && ['DISAGREEMENT', 'CONSENSUS_LOW'].includes(response.divergenceInfo.outcome)
      ? 'a pinned execution path'
      : undefined,
    !response.auditHash && response.intentType !== 'RETRIEVAL'
      ? 'ledger-backed audit persistence'
      : undefined,
    response.intentType === 'RETRIEVAL' && response.retrievalResult?.count === 0
      ? 'governed records or a wider audit window'
      : undefined,
  ]);

  return {
    whatExistsNow:
      `${intent} handling currently returns ${response.verdict} with ${posture} posture through ` +
      `${execution} execution; ${auditState}.`,
    whatIsBetter:
      blockers.length > 0
        ? 'Move this path to validated, operator-cleared, fully visible execution.'
        : 'Keep this path on a documented controlled-release track with no hidden state.',
    whatBreaksCurrentLimits:
      'A doctrine-applied output makes the control state, blockers, and removal path explicit instead of burying them in traces or operator memory.',
    whatIsStoppingIt:
      blockers.length > 0 ? blockers.join('; ') : 'No active blocker is stopping controlled execution.',
    howToRemoveObstacle:
      removalPlan.join('; '),
    whatYouNeedToMakeItReal:
      needs.length > 0
        ? needs.join('; ')
        : `Current request "${request.query}" already satisfies the visible doctrine requirements for this path.`,
  };
}

export function applyDoctrineReport(
  request: DecisionRequest,
  response: DecisionResponse,
): DecisionResponse {
  const blockers = buildBlockers(response);
  const removalPlan = buildRemovalPlan(response, blockers);
  // The one-veto doctrine, applied deterministically: a BLOCKED verdict is the only thing that reads
  // as a flat refusal, so that is what we test. A block that targets Solomon's own sovereignty is the
  // sanctioned anti-theft veto and STANDS; every other block collapses to warn -> commit ->
  // advise-with-options. The ruling is recorded here in the report AND reconciled into the live
  // verdict below (F3), so a collapsed block is a caution on the real output, not just an annotation.
  const vetoCollapse = collapseVeto({
    isHardRefusal: response.verdict === 'BLOCKED',
    domain: request.domain,
    requestText: request.query,
    refusalReasons: blockers,
  });
  const doctrineReport: DoctrineReport = {
    source: 'SOLOMON_OPERATOR_DOCTRINE',
    applied: true,
    doctrineScope:
      'Applied to the governed output contract, visible operator state, and execution blockers. Audit timestamps and IDs remain transport metadata.',
    coreLaw: CORE_LAW,
    childRule: CHILD_RULE,
    visibleState: buildVisibleState(response),
    blockers,
    removalPlan,
    supersystem: buildSupersystemReport(request, response, blockers, removalPlan),
    vetoCollapse,
  };

  // F3 — reconcile the one-veto doctrine into the LIVE verdict. A BLOCKED verdict that is NOT the
  // sanctioned anti-theft veto collapses from a flat refusal into warn -> commit -> advise-with-options:
  // the live verdict, policy status and operator-facing summary move together, so the block reads as a
  // caution, not a wall. The anti-theft veto (VETO_STANDS) and every non-BLOCKED verdict are left
  // exactly as they were. Collapsing the refusal does NOT run the action: side-effect execution stays
  // gated downstream by confirmationRequired and the fail-closed reversibility/capital caps in the
  // provider/decision layer.
  const collapsesToAdvisory =
    response.verdict === 'BLOCKED' && vetoCollapse.outcome === 'COLLAPSED_TO_ADVISORY';
  if (!collapsesToAdvisory) {
    return { ...response, doctrineReport };
  }

  const advisorySummary =
    (vetoCollapse.warning ? `${vetoCollapse.warning}. ` : '') +
    'Surfaced as a caution, not a block — you can proceed (logged as a warning), resolve it first, or ' +
    'have Solomon draft this as a governed proposal for your explicit confirmation before it commits.';

  return {
    ...response,
    verdict: vetoCollapse.verdict, // BLOCKED -> CONDITIONS (warn -> commit -> advise-with-options)
    policyStatus: 'PASSED', // no longer a policy block; the objection rides as a warning + options
    plainSummary: advisorySummary,
    doctrineReport,
  };
}

