/**
 * Publish Routes
 *
 * REST interface for the governed publish workflow.
 *
 * POST /api/publish/feature/:featureId
 *   Body: { operatorId, releaseNotes, promoteIfNeeded? }
 *   Runs full readiness check pipeline, writes immutable publish record.
 *   Merchant surface: 403 SURFACE_RESTRICTED.
 *
 * GET  /api/publish/records
 *   Returns all publish records, newest first.
 *   Query param: ?featureId= to filter by feature.
 *
 * GET  /api/publish/records/:featureId/latest
 *   Returns the most recent publish record for a feature.
 */

import { Router, Request, Response } from 'express';
import type { BetaFeatureId } from '../../../contracts/types.js';
import { publishFeature, listPublishRecords, getLatestPublishRecord } from '../runtime/publish-workflow.js';
import { resolveRuntimeSurface } from '../runtime/runtime-surface.js';

export const publishRouter = Router();

// ── Surface guard — merchant surface cannot access publish API ────────────────
function requireNonMerchant(req: Request, res: Response): boolean {
  const surface = resolveRuntimeSurface();
  if (surface === 'merchant') {
    res.status(403).json({
      ok: false,
      error: 'SURFACE_RESTRICTED',
      message: 'Publish workflow is not available on the merchant surface.',
    });
    return false;
  }
  return true;
}

// ── POST /api/publish/feature/:featureId ──────────────────────────────────────
publishRouter.post('/feature/:featureId', (req: Request, res: Response) => {
  if (!requireNonMerchant(req, res)) return;

  const featureId = req.params.featureId as BetaFeatureId;
  const { operatorId, releaseNotes, promoteIfNeeded = false } = req.body ?? {};

  if (!operatorId || typeof operatorId !== 'string' || operatorId.trim() === '') {
    return res.status(400).json({ ok: false, error: 'MISSING_OPERATOR', message: 'operatorId is required.' });
  }
  if (!releaseNotes || typeof releaseNotes !== 'string' || releaseNotes.trim() === '') {
    return res.status(400).json({ ok: false, error: 'MISSING_RELEASE_NOTES', message: 'releaseNotes are required.' });
  }

  try {
    const result = publishFeature({
      featureId,
      operatorId: operatorId.trim(),
      releaseNotes: releaseNotes.trim(),
      promoteIfNeeded: Boolean(promoteIfNeeded),
    });

    if (!result.ok) {
      return res.status(422).json({
        ok: false,
        error: 'READINESS_GATE_FAILED',
        message: 'Feature did not pass all readiness checks.',
        blocked: result.blocked,
      });
    }

    return res.status(200).json({ ok: true, record: result.record });
  } catch (err) {
    const message = (err as Error).message ?? 'Unknown error';
    if (message.includes('Unknown beta feature')) {
      return res.status(404).json({ ok: false, error: 'FEATURE_NOT_FOUND', message });
    }
    return res.status(500).json({ ok: false, error: 'PUBLISH_FAILED', message });
  }
});

// ── GET /api/publish/records ──────────────────────────────────────────────────
publishRouter.get('/records', (req: Request, res: Response) => {
  if (!requireNonMerchant(req, res)) return;

  const featureId = req.query.featureId as BetaFeatureId | undefined;
  try {
    const records = listPublishRecords(featureId);
    return res.status(200).json({ ok: true, records });
  } catch (err) {
    return res.status(500).json({ ok: false, error: 'QUERY_FAILED', message: (err as Error).message });
  }
});

// ── GET /api/publish/records/:featureId/latest ────────────────────────────────
publishRouter.get('/records/:featureId/latest', (req: Request, res: Response) => {
  if (!requireNonMerchant(req, res)) return;

  const featureId = req.params.featureId as BetaFeatureId;
  try {
    const record = getLatestPublishRecord(featureId);
    if (!record) {
      return res.status(404).json({ ok: false, error: 'NOT_FOUND', message: `No publish record for ${featureId}` });
    }
    return res.status(200).json({ ok: true, record });
  } catch (err) {
    return res.status(500).json({ ok: false, error: 'QUERY_FAILED', message: (err as Error).message });
  }
});

