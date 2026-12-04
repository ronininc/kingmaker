import { Router } from 'express';
import { requireTenantIdFromRequest } from '../runtime/tenant-context.js';
import { getRealityGraph } from '../reality_engine/reality-construction-engine.js';

export const realityGraphRouter = Router();
function load(req: any, res: any) { const tenantId = requireTenantIdFromRequest(req, { includeQuery: true }); const graph = getRealityGraph(tenantId, req.params.id); if (!graph) { res.status(404).json({ ok: false, message: 'RealityGraph not found' }); return null; } return graph; }
realityGraphRouter.get('/:id', (req, res) => { const graph = load(req, res); if (graph) res.json({ ok: true, data: graph }); });
realityGraphRouter.get('/:id/observations', (req, res) => { const graph = load(req, res); if (graph) res.json({ ok: true, data: graph.observations }); });
realityGraphRouter.get('/:id/conflicts', (req, res) => { const graph = load(req, res); if (graph) res.json({ ok: true, data: graph.conflicts }); });
realityGraphRouter.get('/:id/unknowns', (req, res) => { const graph = load(req, res); if (graph) res.json({ ok: true, data: graph.unknowns }); });
realityGraphRouter.get('/:id/origin-groups', (req, res) => { const graph = load(req, res); if (graph) res.json({ ok: true, data: graph.origin_groups }); });
