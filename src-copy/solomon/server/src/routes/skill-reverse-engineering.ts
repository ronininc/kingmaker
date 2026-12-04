import { Router, type Request, type Response } from 'express';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import {
  reverseEngineerSkill,
  listReverseEngineeredSkills,
  getReverseEngineeredSkill,
  activateReverseEngineeredSkill,
} from '../runtime/skill-reverse-engineering.js';

export const skillReverseEngineeringRouter = Router();

const tenant = (req: Request, res: Response) => requireBoundTenantIdFromRequest(req, res, { includeBody: true, includeQuery: true });

function safe(res: Response, fn: () => unknown): void {
  try {
    res.json({ ok: true, data: fn() });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return;
    res.status(400).json({ ok: false, error: error instanceof Error ? error.message : 'SKILL_REVERSE_ENGINEERING_FAILED', externalActionTaken: false });
  }
}

// Observe -> extract -> quarantined-register. Registers a governed QUARANTINED descriptor; never executes.
skillReverseEngineeringRouter.post('/reverse-engineer', (req, res) => safe(res, () => reverseEngineerSkill(tenant(req, res), req.body)));
skillReverseEngineeringRouter.get('/', (req, res) => safe(res, () => listReverseEngineeredSkills(tenant(req, res))));
skillReverseEngineeringRouter.get('/:id', (req, res) => safe(res, () => getReverseEngineeredSkill(tenant(req, res), req.params.id)));
// Operator-confirmed activation (propose -> confirm). Fail-closed; still never enables execution.
skillReverseEngineeringRouter.post('/:id/activate', (req, res) => safe(res, () => activateReverseEngineeredSkill(tenant(req, res), req.params.id, req.body?.operatorConfirmed === true)));
