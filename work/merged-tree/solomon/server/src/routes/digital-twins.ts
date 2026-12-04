import { Router } from 'express';
import { requireTenantIdFromRequest } from '../runtime/tenant-context.js';
import { getFileCatalogEntry } from '../storage/file-catalog.js';
import { listOperationalObjects } from '../storage/evidence-runtime.js';
import { createDigitalTwinObject, digitalTwinFromOperationalObject, failedDigitalTwin, getDigitalTwinObject, listDigitalTwinAnchors, listDigitalTwinObjects, persistDigitalTwinObject, renderDigitalTwinSnapshot } from '../digital_twin/digital-twin-runtime.js';
import { createGeneralTwin, getGeneralTwin, projectGeneralTwinScenario, recordGeneralTwinObservation } from '../runtime/general-digital-twin-kernel.js';
import { createSovereignExecutionProposal, executeSovereignProposal, getSovereignExecutionProposal } from '../runtime/sovereign-execution-chain.js';
import { executeDistributedJob } from '../runtime/distributed-worker-runtime.js';
import { readCappedWorkerJson } from '../runtime/worker-transport.js';

export const digitalTwinsRouter = Router();

digitalTwinsRouter.post('/kernel', (req, res) => {
  try { const tenantId = requireTenantIdFromRequest(req, { includeBody: true }); return res.json({ ok: true, data: createGeneralTwin({ tenantId, twinType: String(req.body?.twinType ?? 'GENERAL'), schemaId: String(req.body?.schemaId ?? 'solomon.general.v1'), label: String(req.body?.label ?? ''), entities: Array.isArray(req.body?.entities) ? req.body.entities : [], relationships: Array.isArray(req.body?.relationships) ? req.body.relationships : [], evidenceIds: Array.isArray(req.body?.evidenceIds) ? req.body.evidenceIds.map(String) : [] }) }); }
  catch (error) { return res.status(400).json({ ok: false, error: error instanceof Error ? error.message : 'GENERAL_TWIN_CREATE_FAILED' }); }
});

digitalTwinsRouter.get('/kernel/:id', (req, res) => {
  try { const tenantId = requireTenantIdFromRequest(req, { includeQuery: true }); const twin = getGeneralTwin(tenantId,req.params.id); return twin ? res.json({ ok: true, data: twin }) : res.status(404).json({ ok: false, error: 'GENERAL_TWIN_NOT_FOUND' }); }
  catch (error) { return res.status(400).json({ ok: false, error: error instanceof Error ? error.message : 'GENERAL_TWIN_READ_FAILED' }); }
});

digitalTwinsRouter.post('/kernel/:id/observations', (req, res) => {
  try { const tenantId = requireTenantIdFromRequest(req, { includeBody: true }); return res.json({ ok: true, data: recordGeneralTwinObservation({ tenantId, twinId: req.params.id, entityId: String(req.body?.entityId ?? ''), patch: req.body?.patch && typeof req.body.patch === 'object' ? req.body.patch : {}, evidenceIds: Array.isArray(req.body?.evidenceIds) ? req.body.evidenceIds.map(String) : [], sourceKind: req.body?.sourceKind }) }); }
  catch (error) { return res.status(400).json({ ok: false, error: error instanceof Error ? error.message : 'GENERAL_TWIN_OBSERVATION_FAILED' }); }
});

digitalTwinsRouter.post('/kernel/:id/scenarios/proposals', (req, res) => {
  try {
    const tenantId = requireTenantIdFromRequest(req, { includeBody: true });
    const evidenceIds = Array.isArray(req.body?.evidenceIds) ? req.body.evidenceIds.map(String) : [];
    const proposal = createSovereignExecutionProposal({ tenantId, operatorId: String(req.body?.operatorId ?? ''), engineId: 'digital-twin-projector', intent: `Project scenario for ${req.params.id}`, evidenceReceiptIds: evidenceIds, policyDecision: req.body?.governanceApproved === true ? 'ALLOW' : 'DENY', policyReceiptId: String(req.body?.policyReceiptId ?? ''), recommendation: 'Run the scenario on an attested distributed projection worker.', parameters: { twinId: req.params.id, label: req.body?.label, assumptions: req.body?.assumptions, changes: req.body?.changes } });
    return res.status(201).json({ ok: true, data: proposal });
  } catch (error) { return res.status(400).json({ ok: false, error: error instanceof Error ? error.message : 'GENERAL_TWIN_PROPOSAL_FAILED' }); }
});

digitalTwinsRouter.post('/kernel/:id/scenarios/proposals/:proposalId/execute', async (req, res) => {
  try {
    const tenantId = requireTenantIdFromRequest(req, { includeBody: true });
    const proposal = getSovereignExecutionProposal(tenantId, req.params.proposalId);
    if (!proposal || proposal.engineId !== 'digital-twin-projector' || String(proposal.parameters.twinId) !== req.params.id) return res.status(404).json({ ok: false, error: 'GENERAL_TWIN_PROPOSAL_NOT_FOUND' });
    const label = String(proposal.parameters.label ?? 'Scenario');
    const assumptions = Array.isArray(proposal.parameters.assumptions) ? proposal.parameters.assumptions : [];
    const changes = proposal.parameters.changes && typeof proposal.parameters.changes === 'object' ? proposal.parameters.changes as Record<string, unknown> : {};
    const evidenceIds = proposal.evidenceReceiptIds;
    const execution = await executeSovereignProposal(proposal, { signatureBase64: String(req.body?.signatureBase64 ?? ''), publicKeyPem: String(req.body?.publicKeyPem ?? ''), authorizationReceiptId: String(req.body?.authorizationReceiptId ?? '') }, async () => {
      const job = await executeDistributedJob({ tenantId, capability: 'digital-twin-projection', adapterCandidates: ['DIGITAL_TWIN_PROJECTOR'], payload: { twinId: req.params.id, label, assumptions, changes, evidenceIds } }, {
        acquireModel: async () => undefined,
        execute: async (worker, adapterId, payload) => { const response = await fetch(`${worker.endpoint}/v1/jobs/execute`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ adapterId, tenantId, payload }) }); const body = await readCappedWorkerJson(response); if (!response.ok) { const err = new Error(`TWIN_WORKER_HTTP_${response.status}`) as Error & { body?: unknown }; err.body = body; throw err; } return body; },
      });
      if (job.state !== 'COMPLETED' || !job.outputJson) throw new Error(job.error ?? 'TWIN_PROJECTION_WORKER_FAILED');
      return JSON.parse(job.outputJson) as Record<string, unknown>;
    });
    if (execution.status !== 'COMPLETED' || !execution.output) return res.status(403).json({ ok: false, data: execution });
    const output = execution.output as { metrics?: Record<string, number>; confidence?: number; modelReceiptId?: string };
    const data = await projectGeneralTwinScenario({ tenantId, twinId: req.params.id, label, assumptions, changes, evidenceIds }, async () => ({ metrics: output.metrics ?? {}, confidence: Number(output.confidence), modelReceiptId: String(output.modelReceiptId ?? execution.outputHash ?? '') }));
    return res.json({ ok: true, data });
  } catch (error) { return res.status(400).json({ ok: false, error: error instanceof Error ? error.message : 'GENERAL_TWIN_PROJECTION_FAILED' }); }
});

digitalTwinsRouter.get('/', (req, res) => {
  const tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
  res.json({ ok: true, data: listDigitalTwinObjects(tenantId, { objectType: typeof req.query.object_type === 'string' ? req.query.object_type : undefined, sourceReference: typeof req.query.source_reference === 'string' ? req.query.source_reference : undefined, limit: Number(req.query.limit ?? 100) }) });
});

digitalTwinsRouter.get('/:id', (req, res) => {
  const tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
  const twin = getDigitalTwinObject(tenantId, req.params.id);
  return twin ? res.json({ ok: true, data: twin }) : res.status(404).json({ ok: false, message: 'DigitalTwinObject not found' });
});

digitalTwinsRouter.get('/:id/anchors', (req, res) => {
  const tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
  res.json({ ok: true, data: listDigitalTwinAnchors(tenantId, req.params.id) });
});

digitalTwinsRouter.get('/:id/render', (req, res) => {
  const tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
  const snapshot = renderDigitalTwinSnapshot(tenantId, req.params.id, typeof req.query.anchor_id === 'string' ? req.query.anchor_id : undefined);
  return snapshot ? res.json({ ok: true, data: snapshot }) : res.status(404).json({ ok: false, message: 'DigitalTwinObject not found' });
});

digitalTwinsRouter.get('/:id/relationships', (req, res) => {
  const tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
  const twin = getDigitalTwinObject(tenantId, req.params.id);
  return twin ? res.json({ ok: true, data: twin.relationships }) : res.status(404).json({ ok: false, message: 'DigitalTwinObject not found' });
});

digitalTwinsRouter.get('/:id/evidence', (req, res) => {
  const tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
  const twin = getDigitalTwinObject(tenantId, req.params.id);
  return twin ? res.json({ ok: true, data: { linked_evidence_packets: twin.linked_evidence_packets, anchors: twin.evidence_anchors } }) : res.status(404).json({ ok: false, message: 'DigitalTwinObject not found' });
});

digitalTwinsRouter.post('/from-operational-object', (req, res) => {
  const tenantId = requireTenantIdFromRequest(req, { includeBody: true });
  const object = listOperationalObjects(tenantId, { limit: 250 }).find((entry) => entry.entity_id === String(req.body?.entity_id));
  if (!object) return res.status(404).json({ ok: false, message: 'Operational object not found' });
  return res.json({ ok: true, data: digitalTwinFromOperationalObject(tenantId, object) });
});

digitalTwinsRouter.post('/from-upload', (req, res) => {
  const tenantId = requireTenantIdFromRequest(req, { includeBody: true });
  const entry = getFileCatalogEntry(tenantId, String(req.body?.file_id));
  if (!entry) return res.status(404).json({ ok: false, message: 'Upload not found' });
  const twin = createDigitalTwinObject({ tenantId, objectType: entry.extension === '.csv' || entry.extension === '.xlsx' ? 'spreadsheet' : 'document', displayName: entry.filename, sourceType: 'upload', sourceReference: `upload:${entry.id}:${entry.filename}`, content: entry.extractedText || entry.extractedSummary || entry.parseNotes || entry.filename, metadata: { fileCatalogId: entry.id } });
  persistDigitalTwinObject(twin);
  return res.json({ ok: true, data: twin });
});

digitalTwinsRouter.post('/from-source', (req, res) => {
  const tenantId = requireTenantIdFromRequest(req, { includeBody: true });
  const sourceReference = String(req.body?.source_reference || 'source:unknown');
  const content = typeof req.body?.content === 'string' ? req.body.content : '';
  const twin = content.trim()
    ? createDigitalTwinObject({ tenantId, objectType: String(req.body?.object_type || 'document') as any, displayName: String(req.body?.display_name || sourceReference), sourceType: String(req.body?.source_type || 'manual_source'), sourceReference, content })
    : failedDigitalTwin({ tenantId, sourceReference, attemptedSource: sourceReference, failureReason: String(req.body?.failure_reason || 'Source content unavailable; render surrogate could not be created.'), fallbackAttempts: Array.isArray(req.body?.fallback_attempts) ? req.body.fallback_attempts.map(String) : [] });
  persistDigitalTwinObject(twin);
  return res.json({ ok: true, data: twin });
});
