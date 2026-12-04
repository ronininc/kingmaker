import { Router, Request, Response } from 'express';
import { replayDecision } from '../runtime/replay-engine.js';
import { isReplayAllowed, getLicenseMode } from '../runtime/entitlement-engine.js';
import { logger } from '../utils/logging.js';

export const replayRouter = Router();

replayRouter.post('/:decisionId', async (req: Request, res: Response) => {
  try {
    const tenantId = (req.headers['x-tenant-id'] as string) || req.query.tenantId as string;
    const { decisionId } = req.params;

    if (!tenantId) {
      return res.status(400).json({ error: 'FAIL_CLOSED', message: 'tenantId required' });
    }
    if (!decisionId) {
      return res.status(400).json({ error: 'FAIL_CLOSED', message: 'decisionId required' });
    }

    // ── Entitlement check — replay not available in DEMO_MODE ────────────────
    if (!isReplayAllowed()) {
      const mode = getLicenseMode();
      logger.warn('route:replay', 'Replay blocked — license mode restriction', { tenantId, mode });
      return res.status(402).json({
        ok:          false,
        error:       'REPLAY_NOT_AVAILABLE',
        message:     'Replay verification is not available in demo mode — full runtime access required.',
        licenseMode: mode,
      });
    }

    logger.info('route:replay', 'Replay requested', { decisionId, tenantId });
    const result = await replayDecision(decisionId, tenantId);
    return res.status(200).json({ ok: true, data: result });
  } catch (err) {
    const message = (err as Error).message;
    logger.error('route:replay', 'Replay failed', message);
    return res.status(message.startsWith('FAIL_CLOSED:') ? 422 : 500).json({
      ok: false, error: 'REPLAY_FAILED', message,
    });
  }
});

