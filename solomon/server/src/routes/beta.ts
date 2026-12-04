/**
 * Beta Feature Management Routes
 *
 * GET  /api/beta/features              — List all features with current status
 * POST /api/beta/promote/:featureId    — Apply a status override / promote to stable
 *
 * Access: operator and root surfaces only.
 * Merchant surface receives a 403 — stable customers do not see the beta portal.
 */

import { Router, Request, Response } from 'express';
import type { BetaFeatureId, BetaFeatureStatus } from '../../../contracts/types.js';
import {
  listBetaFeatures,
  applyBetaFeatureOverride,
  getBetaFeature,
} from '../runtime/beta-features.js';
import { resolveRuntimeSurface } from '../runtime/runtime-surface.js';
import { logger } from '../utils/logging.js';
import { traceId } from '../utils/ids.js';

export const betaRouter = Router();

const VALID_STATUSES = new Set<BetaFeatureStatus>([
  'STABLE',
  'READY_FOR_PROMOTION',
  'BETA',
  'PREVIEW_ONLY',
  'NOT_PRODUCTION_READY',
  'EXECUTION_BLOCKED',
  'PLANNING_ONLY',
]);

function requireOperatorOrRoot(req: Request, res: Response): boolean {
  const surface = resolveRuntimeSurface();
  if (surface === 'merchant') {
    res.status(403).json({
      ok: false,
      error: 'SURFACE_RESTRICTED',
      message: 'Beta portal is not available on the merchant surface.',
    });
    return false;
  }
  return true;
}

// ── GET /api/beta/features ────────────────────────────────────────────────────

betaRouter.get('/features', (req: Request, res: Response) => {
  if (!requireOperatorOrRoot(req, res)) return;

  try {
    const features = listBetaFeatures();
    const stable   = features.filter((f) => f.status === 'STABLE').length;
    const beta     = features.filter((f) => f.status === 'BETA').length;
    const planning = features.filter((f) => f.status === 'PLANNING_ONLY').length;

    return res.status(200).json({
      ok: true,
      data: {
        features,
        summary: {
          total:   features.length,
          stable,
          beta,
          planning,
          other:   features.length - stable - beta - planning,
        },
      },
    });
  } catch (error) {
    logger.error('beta', 'Failed to list beta features', { error: (error as Error).message });
    return res.status(500).json({ ok: false, error: 'INTERNAL_ERROR', message: 'Failed to load feature registry.' });
  }
});

// ── POST /api/beta/promote/:featureId ─────────────────────────────────────────

betaRouter.post('/promote/:featureId', (req: Request, res: Response) => {
  if (!requireOperatorOrRoot(req, res)) return;

  const currentTraceId = traceId();
  const featureId      = req.params.featureId as BetaFeatureId;
  const { status, operatorId, releaseNotes } = req.body as {
    status:       string;
    operatorId?:  string;
    releaseNotes?: string;
  };

  if (!featureId) {
    return res.status(400).json({ ok: false, error: 'MISSING_FEATURE_ID', message: 'featureId is required.' });
  }

  if (!status || !VALID_STATUSES.has(status as BetaFeatureStatus)) {
    return res.status(400).json({
      ok: false,
      error: 'INVALID_STATUS',
      message: `status must be one of: ${[...VALID_STATUSES].join(', ')}`,
    });
  }

  const existing = getBetaFeature(featureId);
  if (!existing) {
    return res.status(404).json({ ok: false, error: 'FEATURE_NOT_FOUND', message: `No feature registered with id: ${featureId}` });
  }

  const operator = (operatorId as string | undefined)?.trim() || 'operator';

  try {
    const updated = applyBetaFeatureOverride(
      featureId,
      status as BetaFeatureStatus,
      operator,
      releaseNotes,
    );

    const isPromotion = status === 'STABLE';
    logger.info('beta', isPromotion ? 'Feature promoted to STABLE' : 'Feature status updated', {
      featureId,
      previousStatus: existing.status,
      newStatus:      status,
      operatorId:     operator,
      traceId:        currentTraceId,
    });

    return res.status(200).json({
      ok:        true,
      data:      updated,
      promoted:  isPromotion,
      traceId:   currentTraceId,
      message:   isPromotion
        ? `${updated.name} promoted to stable production. Execution is now enabled on the stable path.`
        : `${updated.name} status updated to ${status}.`,
    });
  } catch (error) {
    logger.error('beta', 'Feature status update failed', {
      featureId,
      error: (error as Error).message,
      traceId: currentTraceId,
    });
    return res.status(500).json({
      ok:      false,
      error:   'PROMOTION_FAILED',
      message: (error as Error).message,
      traceId: currentTraceId,
    });
  }
});

