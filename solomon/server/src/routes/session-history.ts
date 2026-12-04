import { Router, Request, Response } from 'express';
import { getSessionHistoryDetail, listSessionHistory } from '../storage/session-history.js';
import { requireTenantIdFromRequest } from '../runtime/tenant-context.js';

export const sessionHistoryRouter = Router();

sessionHistoryRouter.get('/', (req: Request, res: Response) => {
  try {
    const tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
    const records = listSessionHistory({
      tenantId,
      userId: stringQuery(req.query.userId),
      keyword: stringQuery(req.query.keyword),
      capability: stringQuery(req.query.capability),
      status: stringQuery(req.query.status),
      fileName: stringQuery(req.query.fileName),
      dateFrom: stringQuery(req.query.dateFrom),
      dateTo: stringQuery(req.query.dateTo),
      limit: numberQuery(req.query.limit, 25),
    });
    res.json({
      ok: true,
      data: {
        tenantId,
        records,
        unavailable: false,
      },
    });
  } catch (error) {
    res.status(403).json({
      ok: false,
      error: 'TENANT_ACCESS_DENIED',
      message: error instanceof Error ? error.message : 'TENANT_ACCESS_DENIED',
    });
  }
});

sessionHistoryRouter.get('/:id', (req: Request, res: Response) => {
  try {
    const tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
    const record = getSessionHistoryDetail(tenantId, req.params.id);
    if (!record) {
      return res.status(404).json({
        ok: false,
        message: 'Session history unavailable for that tenant/session.',
      });
    }
    return res.json({
      ok: true,
      data: record,
    });
  } catch (error) {
    return res.status(403).json({
      ok: false,
      error: 'TENANT_ACCESS_DENIED',
      message: error instanceof Error ? error.message : 'TENANT_ACCESS_DENIED',
    });
  }
});

function stringQuery(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function numberQuery(value: unknown, fallback: number): number {
  const n = typeof value === 'string' ? Number(value) : fallback;
  return Number.isFinite(n) ? n : fallback;
}
