import { Router } from 'express';
import { buildExecutiveOperationsBriefFromStorage } from '../executive_brief/executive-brief.js';
import { requireTenantIdFromRequest } from '../runtime/tenant-context.js';

export const executiveBriefCommandRouter = Router();
const cache = new Map<string, { id: string; tenantId: string; brief: unknown; createdAt: string }>();
function latest(tenantId: string) { return [...cache.values()].filter((entry) => entry.tenantId === tenantId).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null; }
executiveBriefCommandRouter.get('/latest', (req, res) => { const tenantId = requireTenantIdFromRequest(req, { includeQuery: true }); const entry = latest(tenantId) ?? { id: 'generated-latest', tenantId, brief: buildExecutiveOperationsBriefFromStorage(tenantId), createdAt: new Date().toISOString() }; cache.set(entry.id, entry); res.json({ ok: true, data: entry }); });
executiveBriefCommandRouter.post('/generate', (req, res) => { const tenantId = requireTenantIdFromRequest(req, { includeBody: true }); const entry = { id: `brief_${Date.now().toString(36)}`, tenantId, brief: buildExecutiveOperationsBriefFromStorage(tenantId), createdAt: new Date().toISOString() }; cache.set(entry.id, entry); res.json({ ok: true, data: entry }); });
executiveBriefCommandRouter.get('/:id', (req, res) => { const tenantId = requireTenantIdFromRequest(req, { includeQuery: true }); const entry = cache.get(req.params.id); return entry && entry.tenantId === tenantId ? res.json({ ok: true, data: entry }) : res.status(404).json({ ok: false, message: 'Executive brief not found' }); });
executiveBriefCommandRouter.get('/:id/evidence', (req, res) => { const tenantId = requireTenantIdFromRequest(req, { includeQuery: true }); const entry = cache.get(req.params.id); const brief = entry?.brief as any; return entry && entry.tenantId === tenantId ? res.json({ ok: true, data: brief.evidence_packets ?? [] }) : res.status(404).json({ ok: false, message: 'Executive brief not found' }); });
