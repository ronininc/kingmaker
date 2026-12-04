// Launch note: this route is inspection/visualization only; it renders supplied EvidencePacket data and must not create production conclusions outside Runtime Orchestrator.
import { Router, type Request, type Response } from 'express';
import { createPendingEvidenceDashboard, renderEvidenceDashboardState } from '../evidence_dashboard/evidence-dashboard.js';
import { gatherRuntimeEngineContributions } from '../runtime/runtime-engine-ensemble.js';
import { assembleEvidenceDashboard, type EngineActuals } from '../runtime/evidence-dashboard-render.js';
import { normalizeDeterministicError } from '../utils/deterministic-errors.js';

export const evidenceDashboardRouter = Router();

// Investigation board from an EvidencePacket (conclusion + supporting/conflicting lanes).
evidenceDashboardRouter.post('/pending', (req, res) => res.json({ ok: true, data: createPendingEvidenceDashboard(String(req.body?.question || '')) }));
evidenceDashboardRouter.post('/render', (req, res) => res.json({ ok: true, data: renderEvidenceDashboardState(req.body?.evidencePacket) }));

// Engines-in-tandem → the 3-box render dashboard (program render / program status / evidence status)
// + rotating source boxes. assembleEvidenceDashboard holds the truth invariant: a routing prior
// reads ROUTED/IDLE, never PRODUCED; only real supplied output flips a box to PRODUCED.
evidenceDashboardRouter.post('/compose', (req: Request, res: Response) => {
  try {
    const query = String(req.body?.query ?? '').trim();
    if (!query) return res.status(400).json({ ok: false, error: 'missing_query', message: 'A query is required to compose the dashboard.' });
    const activeSurfaceKind = req.body?.activeSurfaceKind ? String(req.body.activeSurfaceKind) : undefined;
    const actuals: EngineActuals = req.body?.actuals && typeof req.body.actuals === 'object' ? (req.body.actuals as EngineActuals) : {};
    const ensemble = gatherRuntimeEngineContributions(query, activeSurfaceKind ? { activeSurfaceKind } : {});
    const model = assembleEvidenceDashboard(ensemble, actuals);
    return res.json({ ok: true, data: model });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});
