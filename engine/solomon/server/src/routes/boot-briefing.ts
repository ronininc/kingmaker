import { Router, type Request, type Response } from 'express';
import { buildBootBriefing } from '../runtime/boot-briefing.js';
import { normalizeDeterministicError } from '../utils/deterministic-errors.js';
import { requireTenantIdFromRequest } from '../runtime/tenant-context.js';

export const bootBriefingRouter = Router();

bootBriefingRouter.get('/', async (req: Request, res: Response) => {
  try {
    const tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
    const userId = typeof req.query.userId === 'string' && req.query.userId.trim()
      ? req.query.userId.trim()
      : 'guest-customer';

    return res.json({
      ok: true,
      data: await buildBootBriefing({ tenantId, userId }),
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({
      ok: false,
      error: normalized.code,
      message: normalized.message,
    });
  }
});
