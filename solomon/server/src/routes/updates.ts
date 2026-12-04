import { Router, Request, Response } from 'express';
import {
  checkBundle,
  stageBundle,
  applyBundle,
  rejectBundle,
  rollbackUpdate,
  getUpdateStatus,
  getUpdatePolicy,
  setUpdatePolicy,
} from '../runtime/update-engine.js';
import { listUpdateHistory } from '../storage/updates.js';
import { logger } from '../utils/logging.js';
import type { UpdatePolicyConfig } from '../../../contracts/types.js';

export const updatesRouter = Router();
const SUPPORT_URL = 'https://www.ronininc.org';
const SUPPORT_MESSAGE = 'If this update or setup fails, go to www.ronininc.org and contact us.';

// GET /api/updates/status
updatesRouter.get('/status', (_req: Request, res: Response) => {
  try {
    const status = getUpdateStatus();
    return res.status(200).json({
      ok: true,
      data: {
        ...status,
        supportUrl: SUPPORT_URL,
        supportMessagePlain: SUPPORT_MESSAGE,
      },
    });
  } catch (err) {
    return res.status(500).json({ ok: false, message: (err as Error).message, supportUrl: SUPPORT_URL, supportMessagePlain: SUPPORT_MESSAGE });
  }
});

// GET /api/updates/policy
updatesRouter.get('/policy', (_req: Request, res: Response) => {
  try {
    return res.status(200).json({ ok: true, data: { ...getUpdatePolicy(), supportUrl: SUPPORT_URL, supportMessagePlain: SUPPORT_MESSAGE } });
  } catch (err) {
    return res.status(500).json({ ok: false, message: (err as Error).message, supportUrl: SUPPORT_URL, supportMessagePlain: SUPPORT_MESSAGE });
  }
});

// PUT /api/updates/policy
updatesRouter.put('/policy', (req: Request, res: Response) => {
  try {
    const { CLASS_A_SAFE, CLASS_B_GOVERNED, CLASS_C_CORE } = req.body as UpdatePolicyConfig;
    const validPolicies = ['AUTO_APPLY', 'NOTIFY_ONLY', 'MANUAL_APPROVAL'];
    if (
      !validPolicies.includes(CLASS_A_SAFE) ||
      !validPolicies.includes(CLASS_B_GOVERNED) ||
      !validPolicies.includes(CLASS_C_CORE)
    ) {
      return res.status(400).json({ ok: false, message: 'Invalid policy values. Must be AUTO_APPLY | NOTIFY_ONLY | MANUAL_APPROVAL', supportUrl: SUPPORT_URL, supportMessagePlain: SUPPORT_MESSAGE });
    }
    setUpdatePolicy({ CLASS_A_SAFE, CLASS_B_GOVERNED, CLASS_C_CORE });
    return res.status(200).json({ ok: true, data: { CLASS_A_SAFE, CLASS_B_GOVERNED, CLASS_C_CORE, supportUrl: SUPPORT_URL, supportMessagePlain: SUPPORT_MESSAGE } });
  } catch (err) {
    return res.status(500).json({ ok: false, message: (err as Error).message, supportUrl: SUPPORT_URL, supportMessagePlain: SUPPORT_MESSAGE });
  }
});

// POST /api/updates/check — validate bundle without staging
updatesRouter.post('/check', (req: Request, res: Response) => {
  try {
    const { bundleJson, bundle } = req.body as { bundleJson?: string; bundle?: string };
    const payload = bundleJson ?? bundle;
    if (!payload) {
      return res.status(400).json({ ok: false, message: 'bundleJson or bundle is required', supportUrl: SUPPORT_URL, supportMessagePlain: SUPPORT_MESSAGE });
    }
    const result = checkBundle(payload);
    return res.status(200).json({ ok: true, data: { ...result, supportUrl: SUPPORT_URL, supportMessagePlain: SUPPORT_MESSAGE } });
  } catch (err) {
    return res.status(500).json({ ok: false, message: (err as Error).message, supportUrl: SUPPORT_URL, supportMessagePlain: SUPPORT_MESSAGE });
  }
});

// POST /api/updates/stage — validate and stage bundle
updatesRouter.post('/stage', (req: Request, res: Response) => {
  try {
    const { bundleJson, bundle } = req.body as { bundleJson?: string; bundle?: string };
    const payload = bundleJson ?? bundle;
    if (!payload) {
      return res.status(400).json({ ok: false, message: 'bundleJson or bundle is required', supportUrl: SUPPORT_URL, supportMessagePlain: SUPPORT_MESSAGE });
    }
    const result = stageBundle(payload);
    if (!result.checkResult.valid) {
      return res.status(422).json({
        ok: false,
        error: 'BUNDLE_REJECTED',
        message: result.checkResult.reason,
        supportUrl: SUPPORT_URL,
        supportMessagePlain: SUPPORT_MESSAGE,
      });
    }
    return res.status(200).json({
      ok: true,
      data: {
        updateId: result.updateId,
        checkResult: result.checkResult,
        supportUrl: SUPPORT_URL,
        supportMessagePlain: SUPPORT_MESSAGE,
      },
    });
  } catch (err) {
    return res.status(500).json({ ok: false, message: (err as Error).message, supportUrl: SUPPORT_URL, supportMessagePlain: SUPPORT_MESSAGE });
  }
});

// POST /api/updates/apply/:updateId
updatesRouter.post('/apply/:updateId', (req: Request, res: Response) => {
  try {
    const { updateId } = req.params;
    const { operatorId } = req.body as { operatorId?: string };
    if (!operatorId) {
      return res.status(400).json({ ok: false, message: 'operatorId required', supportUrl: SUPPORT_URL, supportMessagePlain: SUPPORT_MESSAGE });
    }
    logger.info('route:updates', 'Apply requested', { updateId, operatorId });
    const result = applyBundle(updateId, operatorId);
    if (!result.success) {
      return res.status(422).json({ ok: false, error: 'APPLY_REJECTED', message: result.reason, supportUrl: SUPPORT_URL, supportMessagePlain: SUPPORT_MESSAGE });
    }
    return res.status(200).json({ ok: true, data: { updateId, result: result.reason, supportUrl: SUPPORT_URL, supportMessagePlain: SUPPORT_MESSAGE } });
  } catch (err) {
    return res.status(500).json({ ok: false, message: (err as Error).message, supportUrl: SUPPORT_URL, supportMessagePlain: SUPPORT_MESSAGE });
  }
});

// POST /api/updates/reject/:updateId
updatesRouter.post('/reject/:updateId', (req: Request, res: Response) => {
  try {
    const { updateId } = req.params;
    const { operatorId, rationale } = req.body as { operatorId?: string; rationale?: string };
    if (!operatorId) {
      return res.status(400).json({ ok: false, message: 'operatorId required', supportUrl: SUPPORT_URL, supportMessagePlain: SUPPORT_MESSAGE });
    }
    rejectBundle(updateId, operatorId, rationale ?? '');
    return res.status(200).json({ ok: true, data: { updateId, status: 'REJECTED', supportUrl: SUPPORT_URL, supportMessagePlain: SUPPORT_MESSAGE } });
  } catch (err) {
    return res.status(500).json({ ok: false, message: (err as Error).message, supportUrl: SUPPORT_URL, supportMessagePlain: SUPPORT_MESSAGE });
  }
});

// POST /api/updates/rollback/:updateId
updatesRouter.post('/rollback/:updateId', (req: Request, res: Response) => {
  try {
    const { updateId } = req.params;
    const { operatorId, rationale } = req.body as { operatorId?: string; rationale?: string };
    if (!operatorId) {
      return res.status(400).json({ ok: false, message: 'operatorId required', supportUrl: SUPPORT_URL, supportMessagePlain: SUPPORT_MESSAGE });
    }
    logger.info('route:updates', 'Rollback requested', { updateId, operatorId });
    const result = rollbackUpdate(updateId, operatorId, rationale ?? '');
    if (!result.success) {
      return res.status(422).json({ ok: false, error: 'ROLLBACK_FAILED', message: result.reason, supportUrl: SUPPORT_URL, supportMessagePlain: SUPPORT_MESSAGE });
    }
    return res.status(200).json({ ok: true, data: { updateId, result: result.reason, supportUrl: SUPPORT_URL, supportMessagePlain: SUPPORT_MESSAGE } });
  } catch (err) {
    return res.status(500).json({ ok: false, message: (err as Error).message, supportUrl: SUPPORT_URL, supportMessagePlain: SUPPORT_MESSAGE });
  }
});

// GET /api/updates/history
updatesRouter.get('/history', (_req: Request, res: Response) => {
  try {
    const limit = 50;
    const history = listUpdateHistory(limit);
    return res.status(200).json({ ok: true, data: { events: history, limit, supportUrl: SUPPORT_URL, supportMessagePlain: SUPPORT_MESSAGE } });
  } catch (err) {
    return res.status(500).json({ ok: false, message: (err as Error).message, supportUrl: SUPPORT_URL, supportMessagePlain: SUPPORT_MESSAGE });
  }
});

