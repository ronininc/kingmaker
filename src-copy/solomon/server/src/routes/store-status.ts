import { Router, type Request, type Response } from 'express';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { listStoreStatuses } from '../runtime/store-status-aggregator.js';

// ── Multi-store status command deck surface. READ ONLY. Returns the whole live
// store fleet's revenue/status snapshot for the server-bound tenant. It performs
// NO merchant writes (writes stay in the governed write runtime, voice-gated).
export const storeStatusRouter = Router();

// GET /api/stores/status?tenantId=<bound tenant> → StoreStatus[]
storeStatusRouter.get('/status', (req: Request, res: Response) => {
  Promise.resolve()
    .then(async () => {
      const tenantId = requireBoundTenantIdFromRequest(req, res, { includeQuery: true });
      const data = await listStoreStatuses(tenantId);
      res.json({ ok: true, data });
    })
    .catch((error) => {
      if (sendTenantAccessDenied(res, error)) return;
      res.status(400).json({ ok: false, error: error instanceof Error ? error.message : 'STORE_STATUS_FAILED', externalActionTaken: false });
    });
});
