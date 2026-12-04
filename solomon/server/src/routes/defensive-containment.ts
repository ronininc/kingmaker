import { Router } from 'express';
import { getAuthenticatedSession } from '../runtime/account-auth.js';
import { listDefensiveBans, revokeDefensiveBan, DEFENSIVE_RETREAT_CONTRACT } from '../runtime/defensive-containment.js';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';

export const defensiveContainmentRouter = Router();

defensiveContainmentRouter.get('/', (req, res) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeQuery:true });
    return res.json({
      ok:true,
      data:{
        tenantId,
        retreatContract:DEFENSIVE_RETREAT_CONTRACT,
        bans:listDefensiveBans(tenantId, Number(req.query.limit ?? 200)),
        outboundRetaliationAllowed:false,
      },
    });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return;
    throw error;
  }
});

defensiveContainmentRouter.post('/:banId/revoke', (req, res) => {
  try {
    const session = getAuthenticatedSession(res);
    const tenantId = requireBoundTenantIdFromRequest(req, res, {
      includeBody:true,
      includeQuery:true,
    });
    const reason = typeof req.body?.reason === 'string' ? req.body.reason : '';
    const revoked = revokeDefensiveBan({ banId:req.params.banId, tenantId, operatorId:session.account.id, reason });
    if (!revoked) return res.status(404).json({ ok:false, error:'ACTIVE_BAN_NOT_FOUND' });
    return res.json({ ok:true, data:{ banId:req.params.banId, tenantId, status:'REVOKED', auditedOverride:true } });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return;
    throw error;
  }
});
