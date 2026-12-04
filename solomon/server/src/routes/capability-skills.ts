import { Router, type Request, type Response } from 'express';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { capabilitySkillTemplates, generateCapabilitySkill, listCapabilitySkills, registerCapabilitySkill } from '../runtime/capability-skill-registry.js';
import { bindCapabilitySkillCredential, invokeCapabilitySkill, listCapabilitySkillInvocations } from '../runtime/capability-skill-executor.js';
import { acquireSatelliteImagery } from '../runtime/nasa-satellite-imagery.js';

export const capabilitySkillsRouter = Router();

const tenant = (req: Request, res: Response) => requireBoundTenantIdFromRequest(req, res, { includeBody: true, includeQuery: true });

function safe(res: Response, fn: () => unknown): void {
  try {
    res.json({ ok: true, data: fn() });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return;
    res.status(400).json({ ok: false, error: error instanceof Error ? error.message : 'CAPABILITY_SKILL_FAILED', externalActionTaken: false });
  }
}

capabilitySkillsRouter.get('/templates', (req, res) => safe(res, () => capabilitySkillTemplates(tenant(req, res))));
capabilitySkillsRouter.get('/', (req, res) => safe(res, () => listCapabilitySkills(tenant(req, res))));
// Structured entry point for God’s Eye/rendering tasks. Still calls the registered
// skill executor; no credential, provider URL, or arbitrary dimensions accepted.
capabilitySkillsRouter.post('/nasa-imagery/acquire', async (req, res) => {
  try {
    const data = await acquireSatelliteImagery({ tenantId: tenant(req, res), date: req.body?.date, bbox: req.body?.bbox });
    res.json({ ok: true, data });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return;
    res.status(400).json({ ok: false, error: error instanceof Error ? error.message : 'NASA_IMAGERY_FAILED' });
  }
});
capabilitySkillsRouter.post('/generate', (req, res) => safe(res, () => generateCapabilitySkill(tenant(req, res), req.body)));
capabilitySkillsRouter.post('/:id/register', (req, res) => safe(res, () => registerCapabilitySkill(tenant(req, res), req.params.id, req.body?.operatorConfirmed === true)));
capabilitySkillsRouter.post('/:id/credentials/bind', (req, res) => safe(res, () => bindCapabilitySkillCredential({
  tenantId: tenant(req, res),
  skillId: req.params.id,
  credentialReference: String(req.body?.credentialReference ?? ''),
  scopes: Array.isArray(req.body?.scopes) ? req.body.scopes.map(String) : [],
  operatorConfirmed: req.body?.operatorConfirmed === true,
})));
capabilitySkillsRouter.post('/:id/invoke', async (req, res) => {
  try {
    const data = await invokeCapabilitySkill({
      tenantId: tenant(req, res),
      skillId: req.params.id,
      operationId: String(req.body?.operationId ?? ''),
      pathParams: req.body?.pathParams,
      query: req.body?.query,
      body: req.body?.body,
      idempotencyKey: req.body?.idempotencyKey ? String(req.body.idempotencyKey) : undefined,
      operatorConfirmed: req.body?.operatorConfirmed === true,
    });
    res.json({ ok: true, data });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return;
    res.status(400).json({ ok: false, error: error instanceof Error ? error.message : 'CAPABILITY_SKILL_INVOCATION_FAILED', externalActionTaken: false });
  }
});
capabilitySkillsRouter.get('/:id/invocations', (req, res) => safe(res, () => listCapabilitySkillInvocations(tenant(req, res), req.params.id)));
