// MODEL TRIALS — read-only view of this device's trial record (the same data the lane speaks from).
//   GET /api/model-trials           the device, the running campaign (if any), per-model latest results, adoptions
//   GET /api/model-trials/runs      every run on this device (?role=coder&limit=100)
//   GET /api/model-trials/duds      remembered duds (never retried without a new reason)
// Nothing here starts, adopts or removes anything: those go through the turn lane and the owner's word.

import { Router, type Request, type Response } from 'express';
import { currentDeviceProfile } from '../runtime/model-trials/device-profile.js';
import { currentModelTrial, resultsAnswer } from '../runtime/model-trials/model-trial-lane.js';
import type { ModelTrialRole } from '../runtime/model-trials/model-licence-policy.js';
import { listDuds, listTrialRuns } from '../runtime/model-trials/trial-store.js';

export const modelTrialsRouter = Router();

const ROLES = new Set<ModelTrialRole>(['coder', 'planner', 'classifier', 'general']);
const roleOf = (req: Request): ModelTrialRole | null => {
  const r = String(req.query.role ?? '').trim() as ModelTrialRole;
  return ROLES.has(r) ? r : null;
};

modelTrialsRouter.get('/', (req: Request, res: Response) => {
  const device = currentDeviceProfile();
  const { spoken, output } = resultsAnswer(roleOf(req));
  return res.json({ ok: true, data: { ...output, device: { deviceId: device.deviceId, label: device.label, classKey: device.classKey }, running: currentModelTrial(), summary: spoken } });
});

modelTrialsRouter.get('/runs', (req: Request, res: Response) => {
  const limit = Number(req.query.limit);
  const role = roleOf(req);
  const runs = listTrialRuns({ deviceId: currentDeviceProfile().deviceId, ...(role ? { role } : {}), limit: Number.isFinite(limit) && limit > 0 ? limit : 100 });
  return res.json({ ok: true, data: { runs } });
});

modelTrialsRouter.get('/duds', (req: Request, res: Response) => {
  return res.json({ ok: true, data: { duds: listDuds(currentDeviceProfile().deviceId, roleOf(req) ?? undefined) } });
});
