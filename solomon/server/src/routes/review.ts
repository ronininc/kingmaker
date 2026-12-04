import { Router, Request, Response } from 'express';
import { processReviewAction, listReviewQueue, getReviewActions } from '../runtime/review-engine.js';
import { logger } from '../utils/logging.js';
import type { ReviewAction, ReviewStatus } from '../../../contracts/types.js';
import { getAuthenticatedSession } from '../runtime/account-auth.js';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { onReviewQueueChanged } from '../storage/reviews.js';
import { streamSnapshots } from '../runtime/snapshot-event-stream.js';

export const reviewRouter = Router();

// GET /api/review — list review queue for tenant
reviewRouter.get('/', (req: Request, res: Response) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeQuery: true });

    const status = req.query.status as ReviewStatus | undefined;
    const items = listReviewQueue(tenantId, status);
    return res.status(200).json({ ok: true, data: items });
  } catch (err) {
    if (sendTenantAccessDenied(res, err)) return;
    return res.status(500).json({ ok: false, error: 'INTERNAL_ERROR', message: (err as Error).message });
  }
});

// The same ROOT/session boundary as the queue read. Every connection receives
// current state, so a disconnect cannot hide a new escalation or action.
reviewRouter.get('/events', (req: Request, res: Response) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeQuery: true });
    const status = req.query.status as ReviewStatus | undefined;
    streamSnapshots(res, {
      event: 'review.snapshot',
      snapshot: () => ({ tenantId, items: listReviewQueue(tenantId, status) }),
      subscribe: (changed) => onReviewQueueChanged((tenant) => { if (tenant === tenantId) changed(); }),
    });
  } catch (err) {
    if (sendTenantAccessDenied(res, err)) return;
    return res.status(500).json({ ok: false, error: 'REVIEW_STREAM_FAILED' });
  }
});

// POST /api/review/:reviewItemId/action — submit a review action
reviewRouter.post('/:reviewItemId/action', async (req: Request, res: Response) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeBody: true, includeQuery: true });
    const { reviewItemId } = req.params;
    const { action, rationale } = req.body;
    const reviewerId = getAuthenticatedSession(res).account.id;

    if (!action || !['APPROVE', 'REJECT', 'RE_ESCALATE'].includes(action)) {
      return res.status(400).json({ error: 'FAIL_CLOSED', message: 'action must be APPROVE | REJECT | RE_ESCALATE' });
    }

    logger.info('route:review', 'Review action submitted', { reviewItemId, action, tenantId });

    const result = await processReviewAction({
      reviewItemId,
      tenantId,
      reviewerId,
      action: action as ReviewAction,
      rationale,
    });

    return res.status(200).json({ ok: true, data: result });
  } catch (err) {
    if (sendTenantAccessDenied(res, err)) return;
    const message = (err as Error).message;
    logger.error('route:review', 'Review action failed', message);
    return res.status(message.startsWith('FAIL_CLOSED:') ? 422 : 500).json({
      ok: false, error: 'REVIEW_FAILED', message,
    });
  }
});

// GET /api/review/actions/:decisionId — get actions for a decision
reviewRouter.get('/actions/:decisionId', (req: Request, res: Response) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeQuery: true });

    const actions = getReviewActions(req.params.decisionId, tenantId);
    return res.status(200).json({ ok: true, data: actions });
  } catch (err) {
    if (sendTenantAccessDenied(res, err)) return;
    return res.status(500).json({ ok: false, error: 'INTERNAL_ERROR', message: (err as Error).message });
  }
});
