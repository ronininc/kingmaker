/**
 * Review Engine — Human review workflow for ESCALATED decisions.
 * Every review action is logged immutably to the ledger.
 */
import type { ReviewAction, ReviewStatus, ReviewActionRecord, ReviewQueueItem } from '../../../contracts/types.js';
import {
  getReviewQueueItem,
  listReviewQueue,
  updateReviewStatus,
} from '../storage/reviews.js';
import { appendLedger } from '../storage/ledger.js';
import { reviewActionId } from '../utils/ids.js';
import { getDb, withFailClosed, withGovernedMutation } from '../storage/db.js';
import { logger } from '../utils/logging.js';

export { listReviewQueue };

export interface ReviewActionRequest {
  reviewItemId: string;
  tenantId: string;
  reviewerId: string;
  action: ReviewAction;
  rationale: string;
}

export async function processReviewAction(params: ReviewActionRequest): Promise<ReviewActionRecord> {
  return withGovernedMutation({ tenantId: params.tenantId, userId: params.reviewerId,
    mutationType: 'review.action', entityType: 'review_queue', entityId: params.reviewItemId,
    operation: 'processReviewAction', payload: { action: params.action, reviewItemId: params.reviewItemId },
  }, () => processReviewActionInTransaction(params)).result;
}

function processReviewActionInTransaction(params: ReviewActionRequest): ReviewActionRecord {
  // ── Assert item exists and belongs to tenant ──────────────────────────────
  const item = getReviewQueueItem(params.reviewItemId, params.tenantId);
  if (!item) {
    throw new Error(`FAIL_CLOSED: Review item not found or tenant mismatch: ${params.reviewItemId}`);
  }
  if (item.status !== 'PENDING' && params.action !== 'RE_ESCALATE') {
    throw new Error(`FAIL_CLOSED: Review item is not in PENDING state: current status is ${item.status}`);
  }

  // ── Validate rationale ───────────────────────────────────────────────────
  if (!params.rationale || params.rationale.trim().length < 10) {
    throw new Error('FAIL_CLOSED: Review rationale is required and must be substantive (min 10 chars)');
  }

  // ── Determine resulting status ────────────────────────────────────────────
  const resultingStatus = actionToStatus(params.action);

  // ── Update review queue ───────────────────────────────────────────────────
  updateReviewStatus(params.reviewItemId, params.tenantId, resultingStatus);

  // ── Write immutable review action to ledger ───────────────────────────────
  const timestamp = new Date().toISOString();
  const reviewRecord = {
    reviewItemId: params.reviewItemId,
    decisionId: item.decisionId,
    reviewerId: params.reviewerId,
    action: params.action,
    rationale: params.rationale.trim(),
    resultingStatus,
    timestamp,
  };

  const ledgerEntry = appendLedger({
    tenantId: params.tenantId,
    userId: params.reviewerId,
    requestPayload: { type: 'REVIEW_ACTION', reviewItemId: params.reviewItemId, decisionId: item.decisionId },
    responsePayload: reviewRecord,
    recordType: 'REVIEW',
  });

  // ── Persist review action record ──────────────────────────────────────────
  const id = reviewActionId();
  withFailClosed('insertReviewAction', () => {
    const db = getDb();
    db.prepare(`
      INSERT INTO review_actions
        (id, reviewItemId, decisionId, tenantId, reviewerId, action, rationale, timestamp, resultingStatus, ledgerHash, previousHash)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, params.reviewItemId, item.decisionId, params.tenantId,
      params.reviewerId, params.action, params.rationale.trim(),
      timestamp, resultingStatus, ledgerEntry.hash, ledgerEntry.previousHash
    );
  });

  logger.audit('review-engine', 'Review action processed', {
    id,
    reviewItemId: params.reviewItemId,
    action: params.action,
    resultingStatus,
    reviewerId: params.reviewerId,
    tenantId: params.tenantId,
  });

  return {
    id,
    reviewItemId: params.reviewItemId,
    decisionId: item.decisionId,
    tenantId: params.tenantId,
    reviewerId: params.reviewerId,
    action: params.action,
    rationale: params.rationale.trim(),
    timestamp,
    resultingStatus,
    ledgerHash: ledgerEntry.hash,
    previousHash: ledgerEntry.previousHash,
  };
}

export function getReviewActions(decisionId: string, tenantId: string): ReviewActionRecord[] {
  const db = getDb();
  return db.prepare(`
    SELECT * FROM review_actions WHERE decisionId = ? AND tenantId = ?
    ORDER BY timestamp ASC
  `).all(decisionId, tenantId) as unknown as ReviewActionRecord[];
}

function actionToStatus(action: ReviewAction): ReviewStatus {
  switch (action) {
    case 'APPROVE': return 'APPROVED';
    case 'REJECT':  return 'REJECTED';
    case 'RE_ESCALATE': return 'RE_ESCALATED';
  }
}
