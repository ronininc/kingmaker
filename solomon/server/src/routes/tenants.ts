import { Router, Request, Response } from 'express';
import { createTenant, listTenants, getTenant, updateTenantPolicy } from '../storage/tenants.js';
import { getLedgerForTenant, verifyTenantChain } from '../storage/ledger.js';
import type { GovernanceMode } from '../../../contracts/types.js';

export const tenantsRouter = Router();

tenantsRouter.get('/', (_req: Request, res: Response) => {
  try {
    const tenants = listTenants();
    return res.status(200).json({ ok: true, data: tenants });
  } catch (err) {
    return res.status(500).json({ ok: false, message: (err as Error).message });
  }
});

tenantsRouter.post('/', (req: Request, res: Response) => {
  try {
    const { id, name, governanceMode } = req.body;
    if (!id || !name) return res.status(400).json({ error: 'id and name required' });
    const tenant = createTenant(id, name, governanceMode as GovernanceMode);
    return res.status(201).json({ ok: true, data: tenant });
  } catch (err) {
    return res.status(500).json({ ok: false, message: (err as Error).message });
  }
});

tenantsRouter.get('/:tenantId', (req: Request, res: Response) => {
  const tenant = getTenant(req.params.tenantId);
  if (!tenant) return res.status(404).json({ error: 'Tenant not found' });
  return res.status(200).json({ ok: true, data: tenant });
});

tenantsRouter.put('/:tenantId/policy', (req: Request, res: Response) => {
  try {
    updateTenantPolicy(req.params.tenantId, req.body);
    return res.status(200).json({ ok: true });
  } catch (err) {
    return res.status(500).json({ ok: false, message: (err as Error).message });
  }
});

tenantsRouter.get('/:tenantId/ledger', (req: Request, res: Response) => {
  try {
    const limit = parseInt(req.query.limit as string) || 50;
    const records = getLedgerForTenant(req.params.tenantId, limit);
    return res.status(200).json({ ok: true, data: records });
  } catch (err) {
    return res.status(500).json({ ok: false, message: (err as Error).message });
  }
});

tenantsRouter.get('/:tenantId/chain-integrity', (_req: Request, res: Response) => {
  try {
    const result = verifyTenantChain(_req.params.tenantId);
    return res.status(200).json({ ok: true, data: result });
  } catch (err) {
    return res.status(500).json({ ok: false, message: (err as Error).message });
  }
});

