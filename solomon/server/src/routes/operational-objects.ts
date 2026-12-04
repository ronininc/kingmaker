import { Router } from 'express';
import { getEvidencePacketById, listEvidencePackets, listOperationalObjects, updateOperationalObject } from '../storage/evidence-runtime.js';
import { requireTenantIdFromRequest } from '../runtime/tenant-context.js';

export const operationalObjectsRouter = Router();

operationalObjectsRouter.get('/', (req, res) => {
  const tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
  let objects = listOperationalObjects(tenantId, { entityType: typeof req.query.entity_type === 'string' ? req.query.entity_type : undefined, limit: 250 });
  if (typeof req.query.keyword === 'string') objects = objects.filter((object) => [object.display_name, object.notes, ...object.retrieval_keywords].join(' ').toLowerCase().includes(req.query.keyword!.toString().toLowerCase()));
  if (typeof req.query.source_reference === 'string') objects = objects.filter((object) => object.source_reference.includes(String(req.query.source_reference)));
  if (typeof req.query.min_confidence === 'string') objects = objects.filter((object) => object.confidence >= Number(req.query.min_confidence));
  if (typeof req.query.max_confidence === 'string') objects = objects.filter((object) => object.confidence <= Number(req.query.max_confidence));
  res.json({ ok: true, data: objects });
});

operationalObjectsRouter.get('/:id', (req, res) => {
  const tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
  const object = listOperationalObjects(tenantId, { limit: 250 }).find((entry) => entry.entity_id === req.params.id);
  if (!object) return res.status(404).json({ ok: false, message: 'Operational object not found' });
  return res.json({ ok: true, data: object });
});

operationalObjectsRouter.patch('/:id', (req, res) => {
  const tenantId = requireTenantIdFromRequest(req, { includeBody: true, includeQuery: true });
  const updated = updateOperationalObject(tenantId, req.params.id, {
    display_name: typeof req.body?.display_name === 'string' ? req.body.display_name : undefined,
    operational_status: typeof req.body?.operational_status === 'string' ? req.body.operational_status : undefined,
    notes: typeof req.body?.notes === 'string' ? req.body.notes : undefined,
    retrieval_keywords: Array.isArray(req.body?.retrieval_keywords) ? req.body.retrieval_keywords.map(String) : undefined,
  });
  if (!updated) return res.status(404).json({ ok: false, message: 'Operational object not found' });
  return res.json({ ok: true, data: updated });
});

operationalObjectsRouter.get('/:id/evidence', (req, res) => {
  const tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
  const packets = listEvidencePackets(tenantId, 100).filter((packet) => packet.related_entities.includes(req.params.id) || [...packet.supporting_evidence, ...packet.conflicting_evidence].some((record) => record.entity_links.includes(req.params.id)));
  res.json({ ok: true, data: packets });
});

operationalObjectsRouter.get('/:id/history', (req, res) => {
  const tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
  const packets = listEvidencePackets(tenantId, 100).filter((packet) => packet.related_entities.includes(req.params.id));
  res.json({ ok: true, data: { objectId: req.params.id, evidencePackets: packets } });
});
operationalObjectsRouter.get('/:id/related', (req, res) => {
  const tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
  const object = listOperationalObjects(tenantId, { limit: 250 }).find((entry) => entry.entity_id === req.params.id);
  if (!object) return res.status(404).json({ ok: false, message: 'Operational object not found' });
  const related = listOperationalObjects(tenantId, { limit: 250 }).filter((entry) => object.related_entities.includes(entry.entity_id) || entry.related_entities.includes(object.entity_id));
  return res.json({ ok: true, data: related });
});
