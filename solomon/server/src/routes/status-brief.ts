// THE BRIEFING's audit trail, for the owner: every brief Solomon delivered (window, each spoken line with
// its figure, source and read time, the lines dropped because a read failed) and every brief withheld from
// an unrecognised voice — straight from the hash-chained governed audit, with each record's chain hashes.
// Owner surfaces only (ROOT/OPERATOR), bound to the session's own tenant: a ?tenantId naming any other
// tenant is refused, never served. Read-only.
import { Router, type Request, type Response } from 'express';

import { authSessionMiddleware, requireRoles } from '../runtime/account-auth.js';
import { listStatusBriefAudit, STATUS_BRIEF_ROLES } from '../runtime/status-brief-reader.js';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { normalizeDeterministicError } from '../utils/deterministic-errors.js';

export const statusBriefRouter = Router();

statusBriefRouter.get('/audit', authSessionMiddleware, requireRoles([...STATUS_BRIEF_ROLES]), (req: Request, res: Response) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeQuery: true });
    const limit = Math.max(1, Math.min(Number(req.query.limit) || 20, 200));
    return res.json({ ok: true, data: { entries: listStatusBriefAudit(tenantId, limit) } });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return;
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});
