import { Router } from 'express';
import { requireTenantIdFromRequest } from '../runtime/tenant-context.js';
import { constructReality, getRealityConstructStatus, getRealityGraph } from '../reality_engine/reality-construction-engine.js';
import type { RealityConstructSource } from '../reality_engine/reality-model.js';

export const realityConstructRouter = Router();

realityConstructRouter.post('/', (req, res) => {
  const tenantId = requireTenantIdFromRequest(req, { includeBody: true });
  const sources = Array.isArray(req.body?.sources) ? req.body.sources as RealityConstructSource[] : [];
  const question = String(req.body?.question || 'Construct reality from sources');
  try {
    const result = constructReality({ tenantId, question, sources });
    return res.json({ ok: true, data: result });
  } catch (error) {
    return res.status(400).json({ ok: false, message: error instanceof Error ? error.message : String(error) });
  }
});

realityConstructRouter.get('/:id/status', (req, res) => {
  const tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
  const graph = getRealityConstructStatus(tenantId, req.params.id);
  return graph ? res.json({ ok: true, data: { graph_id: graph.graph_id, events: graph.construction_events, updated_at: graph.updated_at } }) : res.status(404).json({ ok: false, message: 'Reality construction not found' });
});

realityConstructRouter.get('/graph/:id', (req, res) => {
  const tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
  const graph = getRealityGraph(tenantId, req.params.id);
  return graph ? res.json({ ok: true, data: graph }) : res.status(404).json({ ok: false, message: 'RealityGraph not found' });
});
