import { Router } from 'express';
import { renderEvidenceDashboardState } from '../evidence_dashboard/evidence-dashboard.js';
import { createRepairItemFromPacket, getEvidencePacketById, listEvidencePackets, listOperationalObjects } from '../storage/evidence-runtime.js';
import { requireTenantIdFromRequest } from '../runtime/tenant-context.js';

export const evidencePacketsRouter = Router();

evidencePacketsRouter.get('/', (req, res) => {
  const tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
  res.json({ ok: true, data: listEvidencePackets(tenantId, Number(req.query.limit ?? 50)) });
});

evidencePacketsRouter.get('/:id', (req, res) => {
  const tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
  const packet = getEvidencePacketById(tenantId, req.params.id);
  if (!packet) return res.status(404).json({ ok: false, message: 'EvidencePacket not found' });
  return res.json({ ok: true, data: packet });
});

evidencePacketsRouter.get('/:id/dashboard', (req, res) => {
  const tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
  const packet = getEvidencePacketById(tenantId, req.params.id);
  if (!packet) return res.status(404).json({ ok: false, message: 'EvidencePacket not found' });
  return res.json({ ok: true, data: renderEvidenceDashboardState(packet) });
});

evidencePacketsRouter.get('/:id/sources', (req, res) => {
  const tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
  const packet = getEvidencePacketById(tenantId, req.params.id);
  if (!packet) return res.status(404).json({ ok: false, message: 'EvidencePacket not found' });
  return res.json({ ok: true, data: [...packet.supporting_evidence, ...packet.conflicting_evidence] });
});

evidencePacketsRouter.get('/:id/related-objects', (req, res) => {
  const tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
  const packet = getEvidencePacketById(tenantId, req.params.id);
  if (!packet) return res.status(404).json({ ok: false, message: 'EvidencePacket not found' });
  const objects = listOperationalObjects(tenantId, { limit: 250 }).filter((object) => packet.related_entities.includes(object.entity_id));
  return res.json({ ok: true, data: objects });
});

evidencePacketsRouter.get('/:id/repair-plan', (req, res) => {
  const tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
  const packet = getEvidencePacketById(tenantId, req.params.id);
  if (!packet) return res.status(404).json({ ok: false, message: 'EvidencePacket not found' });
  const item = createRepairItemFromPacket(tenantId, packet);
  return res.json({ ok: true, data: { repair_plan: packet.repair_plan ?? null, repair_item: item } });
});
