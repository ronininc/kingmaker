// STUDIO PROJECTS — the read side of background studio projects, plus the owner's grade.
//
//   GET  /api/studio-projects                      → this tenant's projects, newest first, with a spoken status
//   GET  /api/studio-projects/:id                  → one project (404 for another tenant's id)
//   GET  /api/studio-projects/:id/process-record   → the hash-chained process record, its verification, and the
//                                                    training example built from it (owner only)
//   POST /api/studio-projects/:id/grade            → a grade {verdict, why, grader}: the owner's is training material; an
//                                                    external grader's is a helper record (hash only, never trained on)
//
// Starting, approving and stopping go through the governed turn and the control broker, never through here.
import { Router, type Request, type Response } from 'express';
import { CS_KEYS, canAuthorize, getControlService, type PrincipalVerifier } from '../runtime/control-surface/contracts.js';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { readProcessRecords, recordGrade, trainingExampleFromRecords, verifyProcessChain } from '../runtime/studio-project/process-record.js';
import { recorderFor } from '../runtime/studio-project/runner.js';
import { speakStudioStatus } from '../runtime/studio-project/status.js';
import { getStudioProject, listStudioProjects, projectRecordFile } from '../runtime/studio-project/store.js';

export const studioProjectsRouter = Router();

function bound(req: Request, res: Response): { tenantId: string; userId: string } | null {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeQuery: true, includeBody: true, guestTenantId: 'primary' });
    return { tenantId, userId: String(res.locals?.authSession?.account?.id ?? '').trim() || 'local' };
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return null;
    throw error;
  }
}

function ownerOnly(req: Request, ids: { tenantId: string; userId: string }): boolean {
  const verifier = getControlService<PrincipalVerifier>(CS_KEYS.principal);
  if (!verifier) return false;
  const principal = verifier.fromHttpRequest(req, ids);
  return canAuthorize(principal) || !principal.enforced;
}

studioProjectsRouter.get('/', (req, res) => {
  const ids = bound(req, res); if (!ids) return undefined;
  const projects = listStudioProjects(ids.tenantId).map((p) => ({ ...p, spoken: speakStudioStatus(p) }));
  return res.json({ ok: true, data: { projects } });
});

studioProjectsRouter.get('/:id', (req, res) => {
  const ids = bound(req, res); if (!ids) return undefined;
  const p = getStudioProject(String(req.params.id ?? ''));
  if (!p || p.tenantId !== ids.tenantId) return res.status(404).json({ ok: false, error: 'not_found' });
  return res.json({ ok: true, data: { project: p, spoken: speakStudioStatus(p) } });
});

studioProjectsRouter.get('/:id/process-record', (req, res) => {
  const ids = bound(req, res); if (!ids) return undefined;
  if (!ownerOnly(req, ids)) return res.status(403).json({ ok: false, error: 'owner_required' });
  const p = getStudioProject(String(req.params.id ?? ''));
  if (!p || p.tenantId !== ids.tenantId) return res.status(404).json({ ok: false, error: 'not_found' });
  const records = readProcessRecords(projectRecordFile(p.id));
  return res.json({ ok: true, data: { chain: verifyProcessChain(records), records, trainingExample: trainingExampleFromRecords(p.id, records) } });
});

studioProjectsRouter.post('/:id/grade', (req, res) => {
  const ids = bound(req, res); if (!ids) return undefined;
  if (!ownerOnly(req, ids)) return res.status(403).json({ ok: false, error: 'owner_required' });
  const p = getStudioProject(String(req.params.id ?? ''));
  if (!p || p.tenantId !== ids.tenantId) return res.status(404).json({ ok: false, error: 'not_found' });
  const verdict = String(req.body?.verdict ?? '').toUpperCase();
  const why = String(req.body?.why ?? '').trim().slice(0, 1_000);
  if (!['PASS', 'PARTIAL', 'FAIL', 'GATED'].includes(verdict) || !why) return res.status(400).json({ ok: false, error: 'verdict (PASS|PARTIAL|FAIL|GATED) and why are required' });
  const grader = String(req.body?.grader ?? 'operator').slice(0, 60);
  const rec = recordGrade(recorderFor(p.id), { verdict, why, grader, benchId: typeof req.body?.benchId === 'string' ? req.body.benchId.slice(0, 60) : null });
  return res.json({ ok: true, data: { seq: rec.seq, hash: rec.hash, trainingUse: rec.helper_output ?? 'included' } });
});
