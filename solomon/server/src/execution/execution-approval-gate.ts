// EXECUTION APPROVAL GATE — separation of duties on the record that authorises work.
//
// An audit found that POST /api/execution/graphs/:id/approve took no
// authentication and defaulted the approver to the literal string 'operator', so
// an empty unauthenticated body flipped a capacity-BLOCKED graph to Verified and
// wrote an audit reading approved_by: "operator".
//
// That is worse than self-approval. Self-approval at least records who did it.
// This FORGED A HUMAN'S ATTRIBUTION onto work that never ran — and the record
// then propagated into the digital twin, so the falsehood spread to the thing
// downstream systems read as truth.
//
// ── THE FOUR THINGS THAT WERE MISSING ────────────────────────────────────────
//
// 1. IDENTITY. approvedBy came from the request body. An approver a caller can
//    type is not an approver; it is a field.
// 2. SEPARATION. Nothing checked that the approver differed from whoever asked.
//    A control both sides of which are the same person is not a control.
// 3. STATE. Nothing checked whether the graph was approvable. The capacity gate
//    could say Blocked and an approval would overwrite it — which makes the
//    capacity gate decorative, since anything it refuses can be approved anyway.
// 4. DURABILITY. A rejection could be re-approved by asking again. A decision
//    that can be retried until it succeeds has not been made.
//
// ── WHY THIS IS A PURE FUNCTION ──────────────────────────────────────────────
//
// The decision is separated from the mutation so it can be tested directly and
// so the route, the runtime and any future caller reach the same verdict. A gate
// that exists only inside the function that mutates is a gate each new caller can
// forget to pass through — which is precisely how the original hole was reached
// from a route.

export type ApprovalRefusalCode =
  | 'GRAPH_NOT_FOUND'
  | 'APPROVER_NOT_AUTHENTICATED'
  | 'SELF_APPROVAL'
  | 'CAPACITY_BLOCKED'
  | 'ALREADY_DECIDED'
  | 'ALREADY_EXECUTED'
  | 'NOT_PENDING';

export interface ApprovalIdentity {
  /** Resolved from an authenticated session — never from the request body. */
  approverId: string;
  /** How that identity was established. Absence of proof is not an identity. */
  authMethod: 'SESSION' | 'ROOT_LOCAL' | 'SIGNED_TOKEN';
}

export interface ApprovalSubject {
  /** Current state of the action being approved. */
  actionState: string;
  /** Whoever the plan was raised for. The approver must not be this identity. */
  requestedBy: string;
  /** What the capacity gate decided. 'proceed' or it did not. */
  capacityDecision?: string;
  policyDecision?: string;
  /** Current approval state: pending / approved / rejected. */
  approvalState?: string;
}

export type ApprovalDecision =
  | { permitted: true; reason: string }
  | { permitted: false; code: ApprovalRefusalCode; reason: string };

/** States from which an approval decision may still be made. */
const PENDING_STATES = new Set(['PendingApproval', 'Queued', 'Waiting']);
/** States that mean work already happened. Re-approving is meaningless. */
const TERMINAL_STATES = new Set(['Verified', 'Completed', 'RolledBack']);

/**
 * May this identity approve this graph?
 *
 * Refuses on every ambiguity. The cost of a wrong refusal is that a human clicks
 * again; the cost of a wrong permit is a forged record of authority, which is
 * unrecoverable because the record is what everything downstream trusts.
 */
export function decideApproval(input: {
  identity: ApprovalIdentity | null;
  subject: ApprovalSubject | null;
}): ApprovalDecision {
  if (!input.subject) {
    return { permitted: false, code: 'GRAPH_NOT_FOUND', reason: 'No execution graph was found to approve.' };
  }
  // IDENTITY FIRST. Everything below assumes we know who is asking, and a
  // refusal that leaks graph state to an unauthenticated caller is its own leak.
  if (!input.identity?.approverId?.trim()) {
    return {
      permitted: false,
      code: 'APPROVER_NOT_AUTHENTICATED',
      reason: 'Approval requires an authenticated identity. An approver taken from the request body is not an approver — it is a field the caller filled in, and recording it as a human decision forges attribution.',
    };
  }

  const subject = input.subject;

  if (TERMINAL_STATES.has(subject.actionState)) {
    return {
      permitted: false,
      code: 'ALREADY_EXECUTED',
      reason: `This execution is already ${subject.actionState}. Approving completed work would backdate authority onto something that already happened.`,
    };
  }

  // DURABLE REJECTION. A decision that can be retried until it succeeds has not
  // been made.
  if (subject.approvalState === 'rejected' || subject.actionState === 'Rejected') {
    return {
      permitted: false,
      code: 'ALREADY_DECIDED',
      reason: 'This was already rejected. A rejection is durable — raise a new plan rather than re-approving the refused one, so the refusal stays visible in the record.',
    };
  }
  if (subject.approvalState === 'approved') {
    return { permitted: false, code: 'ALREADY_DECIDED', reason: 'This was already approved; approving twice would add a second attribution to one decision.' };
  }

  // THE CAPACITY GATE MUST NOT BE OVERRIDABLE BY APPROVAL. If anything it blocks
  // can simply be approved instead, it is decorative.
  if (subject.actionState === 'Blocked' || (subject.capacityDecision && subject.capacityDecision !== 'proceed')) {
    return {
      permitted: false,
      code: 'CAPACITY_BLOCKED',
      reason: `The capacity gate returned "${subject.capacityDecision ?? 'blocked'}" and the action is ${subject.actionState}. Approval cannot overrule a capacity block — resolve the capacity constraint, which produces a new plan, rather than approving past it.`,
    };
  }

  if (!PENDING_STATES.has(subject.actionState)) {
    return {
      permitted: false,
      code: 'NOT_PENDING',
      reason: `An action in state "${subject.actionState}" is not awaiting approval.`,
    };
  }

  // SEPARATION OF DUTIES, checked last so that an identity failure is never
  // disclosed as a separation failure.
  if (subject.requestedBy?.trim()
    && subject.requestedBy.trim().toLowerCase() === input.identity.approverId.trim().toLowerCase()) {
    return {
      permitted: false,
      code: 'SELF_APPROVAL',
      reason: `"${input.identity.approverId}" both raised and approved this. Separation of duties is the entire control; one identity on both sides removes it.`,
    };
  }

  return {
    permitted: true,
    reason: `Approved by ${input.identity.approverId} (${input.identity.authMethod}), who is not the requester, on an action pending approval with capacity clear.`,
  };
}

/**
 * The audit fields an approval must record. Previously the audit carried a
 * hardcoded verification string and nothing about WHY the decision was allowed,
 * so a reader could not distinguish a real approval from a forged one.
 */
export interface ApprovalAttribution {
  approvedBy: string;
  authMethod: string;
  approvedAt: string;
  requestedBy: string;
  capacityDecision: string;
  policyDecision: string;
  gateReason: string;
}

export function buildAttribution(
  identity: ApprovalIdentity,
  subject: ApprovalSubject,
  decision: ApprovalDecision,
  now: () => Date = () => new Date(),
): ApprovalAttribution {
  return {
    approvedBy: identity.approverId,
    authMethod: identity.authMethod,
    approvedAt: now().toISOString(),
    requestedBy: subject.requestedBy,
    // Recorded even when it permitted, so an auditor can see the gate ran at all
    // rather than inferring it from the outcome.
    capacityDecision: subject.capacityDecision ?? 'unknown',
    policyDecision: subject.policyDecision ?? 'unknown',
    gateReason: decision.reason,
  };
}
