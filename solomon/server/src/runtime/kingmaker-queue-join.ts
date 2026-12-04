// KINGMAKER QUEUE JOIN — the missing seam between Founder-Review-Pending and the
// build queue.
//
// The fragments already existed independently: the transformation engine PARKS
// alteration-sensitive requests as founder-review items (operating-system.ts),
// and a build-program queue can enqueue work (build-program-queue-runtime.ts).
// What did not exist was the JOIN — a governed state transition that moves a
// parked review to APPROVED or REJECTED, and, on approval, writes the item into
// the build queue. Without it a review could only ever sit in "pending" forever.
//
// The two hard rules this seam enforces:
//   1. AUTHORITY IS EXTERNAL. A review is raised by a requester (often the system
//      itself, e.g. "system-transformation-engine"). The approver must be an
//      authenticated identity that is NOT the requester. Self-approval is the one
//      failure this join exists to make impossible — it reuses the proven
//      separation-of-duties primitive `decideApproval` rather than re-deriving it.
//   2. ONLY APPROVAL ENQUEUES. A rejection is durable and writes NOTHING to the
//      build queue. Approval is the sole path that calls the build-queue writer.
//
// Every outcome — permitted or refused — is appended to the governed audit chain,
// so a refusal is recorded as a refusal rather than vanishing.

import {
  decideApproval,
  buildAttribution,
  type ApprovalIdentity,
  type ApprovalRefusalCode,
  type ApprovalSubject,
} from '../execution/execution-approval-gate.js';
import {
  getFounderReviewItem,
  updateFounderReviewStatus,
  type FounderReviewItem,
  type FounderReviewStatus,
} from '../storage/operating-system.js';
import {
  createBuildProgram,
  type BuildProgramRecord,
} from './build-program-queue-runtime.js';
import { appendAuditEvent } from '../storage/db.js';

export type FounderReviewDecision = 'APPROVE' | 'REJECT';

export interface FounderReviewTransitionInput {
  tenantId: string;
  reviewId: string;
  decision: FounderReviewDecision;
  /**
   * Resolved from an authenticated session — never taken from a request body field.
   * `null` is accepted and flows through the gate as a standard
   * APPROVER_NOT_AUTHENTICATED refusal rather than being special-cased here.
   */
  approver: ApprovalIdentity | null;
  /** Optional free-text note recorded on the audit event. */
  note?: string;
}

export type FounderReviewTransitionResult =
  | {
      ok: true;
      decision: 'APPROVE';
      review: FounderReviewItem;
      buildProgram: BuildProgramRecord;
      auditEventId: string;
      gateReason: string;
    }
  | {
      ok: true;
      decision: 'REJECT';
      review: FounderReviewItem;
      buildProgram: null;
      auditEventId: string;
      gateReason: string;
    }
  | {
      ok: false;
      refusalCode: ApprovalRefusalCode;
      reason: string;
      auditEventId: string;
    };

/**
 * Map a founder-review status onto the approval subject the separation-of-duties
 * gate understands. This is what lets the join reuse `decideApproval` unchanged:
 * a PARKED/QUEUED/UNDER_REVIEW item is "pending approval"; an already-decided or
 * closed item maps onto a state the gate refuses (ALREADY_DECIDED / ALREADY_EXECUTED),
 * so a review can never be approved or rejected twice.
 */
function toApprovalSubject(review: FounderReviewItem): ApprovalSubject {
  const base: ApprovalSubject = {
    actionState: 'PendingApproval',
    requestedBy: review.requesterUserId,
    capacityDecision: 'proceed',
    policyDecision: 'requires_approval',
    approvalState: 'pending',
  };
  switch (review.status) {
    case 'PARKED':
    case 'QUEUED':
    case 'UNDER_REVIEW':
      return base;
    case 'APPROVED':
    case 'AUTO_APPROVED_BUILD':
      return { ...base, approvalState: 'approved' };
    case 'REJECTED':
      return { ...base, actionState: 'Rejected', approvalState: 'rejected' };
    case 'CLOSED':
      return { ...base, actionState: 'Completed', approvalState: 'approved' };
    default:
      return base;
  }
}

function targetStatus(decision: FounderReviewDecision): FounderReviewStatus {
  return decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
}

/**
 * Derive a build-program brief from an approved review. Kept deterministic so the
 * enqueued program is a faithful, auditable projection of the review that
 * authorised it — never invented scope.
 */
function buildProgramFromReview(review: FounderReviewItem): BuildProgramRecord {
  const plan = createBuildProgram({
    tenantId: review.tenantId,
    projectName: `${review.requestClass}: ${review.reviewId}`,
    brief: review.requestPlain,
    source: `founder_review:${review.reviewId}`,
    // The Kingmaker lifecycle blueprint (scope → build → validate → Vault packet). The founder approval
    // that reached this line IS the FOUNDER_REVIEW gate, so it is recorded satisfied — a worker can then
    // claim the program from the queue (transitionBuildProgram refuses an unsatisfied founder gate).
    blueprint: 'CAPABILITY_BUILD',
    satisfiedGates: ['FOUNDER_REVIEW'],
  });
  return plan.program;
}

/**
 * The governed approve/reject transition. Returns a refusal (audited) rather than
 * throwing on a denied authority decision, so a caller can surface WHY without a
 * try/catch, and a self-approval attempt is a first-class, recorded refusal.
 */
export function transitionFounderReview(input: FounderReviewTransitionInput): FounderReviewTransitionResult {
  const tenantId = (input.tenantId ?? '').trim();
  if (!tenantId) throw new Error('FAIL_CLOSED: tenantId is required to transition a founder review item.');
  const reviewId = (input.reviewId ?? '').trim();
  if (!reviewId) throw new Error('FAIL_CLOSED: reviewId is required to transition a founder review item.');
  if (input.decision !== 'APPROVE' && input.decision !== 'REJECT') {
    throw new Error('FAIL_CLOSED: decision must be APPROVE or REJECT.');
  }

  const review = getFounderReviewItem({ tenantId, reviewId });
  if (!review) {
    // Refuse a phantom review the same way the gate refuses a missing graph, and
    // record the attempt so a probe for non-existent reviews is itself visible.
    const proof = appendAuditEvent({
      tenantId,
      userId: input.approver?.approverId || 'unknown',
      mutationType: 'founder_review.transition_refused',
      entityType: 'founder_review_item',
      entityId: reviewId,
      operation: 'founder_review.transition_refused',
      payload: { decision: input.decision, refusalCode: 'GRAPH_NOT_FOUND', reason: 'review not found' },
    });
    return {
      ok: false,
      refusalCode: 'GRAPH_NOT_FOUND',
      reason: `Founder review item "${reviewId}" was not found for tenant "${tenantId}".`,
      auditEventId: proof.eventId,
    };
  }

  const subject = toApprovalSubject(review);
  const gate = decideApproval({ identity: input.approver, subject });

  // A denied authority decision (unauthenticated, self-approval, already decided,
  // already executed, capacity-blocked) is recorded as a refusal and stops here —
  // no status change, and above all NOTHING is written to the build queue.
  if (!gate.permitted) {
    const proof = appendAuditEvent({
      tenantId,
      userId: input.approver?.approverId?.trim() || 'unauthenticated',
      mutationType: 'founder_review.transition_refused',
      entityType: 'founder_review_item',
      entityId: reviewId,
      operation: 'founder_review.transition_refused',
      payload: {
        decision: input.decision,
        refusalCode: gate.code,
        reason: gate.reason,
        requesterUserId: review.requesterUserId,
        fromStatus: review.status,
        note: input.note ?? null,
      },
    });
    return { ok: false, refusalCode: gate.code, reason: gate.reason, auditEventId: proof.eventId };
  }

  // PERMITTED. `gate.permitted === true` is only reachable when the approver was a
  // real authenticated identity (decideApproval refuses a null/blank one first),
  // so the identity is non-null here.
  const approver = input.approver as ApprovalIdentity;

  // Persist the durable status transition first, then — on approval only — write
  // the item into the build queue.
  const nextStatus = targetStatus(input.decision);
  const updated = updateFounderReviewStatus({ tenantId, reviewId, status: nextStatus });
  const attribution = buildAttribution(approver, subject, gate);

  if (input.decision === 'REJECT') {
    const proof = appendAuditEvent({
      tenantId,
      userId: approver.approverId,
      mutationType: 'founder_review.rejected',
      entityType: 'founder_review_item',
      entityId: reviewId,
      operation: 'founder_review.rejected',
      payload: {
        decision: 'REJECT',
        attribution,
        fromStatus: review.status,
        toStatus: nextStatus,
        buildProgramId: null,
        note: input.note ?? null,
      },
    });
    return { ok: true, decision: 'REJECT', review: updated, buildProgram: null, auditEventId: proof.eventId, gateReason: gate.reason };
  }

  // APPROVE → the build-queue writer join. This is the ONLY path that enqueues.
  const buildProgram = buildProgramFromReview(updated);
  const proof = appendAuditEvent({
    tenantId,
    userId: approver.approverId,
    mutationType: 'founder_review.approved',
    entityType: 'founder_review_item',
    entityId: reviewId,
    operation: 'founder_review.approved',
    payload: {
      decision: 'APPROVE',
      attribution,
      fromStatus: review.status,
      toStatus: nextStatus,
      buildProgramId: buildProgram.programId,
      note: input.note ?? null,
    },
  });
  return { ok: true, decision: 'APPROVE', review: updated, buildProgram, auditEventId: proof.eventId, gateReason: gate.reason };
}
