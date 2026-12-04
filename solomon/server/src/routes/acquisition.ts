import { Router } from 'express';
import { buildProspectIntelligence } from '../acquisition_intelligence/acquisition-intelligence.js';
import { listOperationalObjects } from '../storage/evidence-runtime.js';
import { requireTenantIdFromRequest } from '../runtime/tenant-context.js';

export const acquisitionRouter = Router();
function prospects(tenantId: string) { return listOperationalObjects(tenantId, { limit: 250 }).filter((object) => object.entity_type === 'Prospect' || /prospect|lead|merchant/i.test(object.notes)); }
acquisitionRouter.get('/prospects', (req, res) => { const tenantId = requireTenantIdFromRequest(req, { includeQuery: true }); const ranked = prospects(tenantId).map((object) => ({ object, intelligence: buildProspectIntelligence({ prospect: object.display_name, capacity: { requestedWork: `outreach ${object.display_name}`, owner: 'sales', resourcesRequired: ['sales capacity'], resourcesAvailable: [], demandRisk: 'medium' } }) })).sort((a, b) => b.intelligence.merchant_score - a.intelligence.merchant_score); res.json({ ok: true, data: ranked }); });
acquisitionRouter.get('/prospects/:id', (req, res) => { const tenantId = requireTenantIdFromRequest(req, { includeQuery: true }); const object = prospects(tenantId).find((entry) => entry.entity_id === req.params.id); return object ? res.json({ ok: true, data: { object, intelligence: buildProspectIntelligence({ prospect: object.display_name }) } }) : res.status(404).json({ ok: false, message: 'Prospect not found' }); });
acquisitionRouter.post('/score', (req, res) => res.json({ ok: true, data: buildProspectIntelligence({ prospect: String(req.body?.prospect || 'Unknown prospect'), capacity: req.body?.capacity }) }));
acquisitionRouter.post('/route', (req, res) => res.json({ ok: true, data: buildProspectIntelligence({ prospect: String(req.body?.prospect || 'Unknown prospect'), capacity: req.body?.capacity }) }));
