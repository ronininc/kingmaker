import { Router } from 'express';
import { requireTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { compileAutomationGraph, createAutomationGraphWorkflow } from '../runtime/control-plane/automation-graph.js';
import { getDeterministicWorkflow, listDeterministicWorkflows } from '../runtime/control-plane/workflow-engine.js';

export const automationWorkflowsRouter = Router();

function tenant(req: Parameters<typeof requireTenantIdFromRequest>[0]): string { return requireTenantIdFromRequest(req, { includeBody: true, includeQuery: true }); }
function fail(res: any, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes('TENANT')) { sendTenantAccessDenied(res, error); return; }
  res.status(400).json({ ok: false, error: message });
}

automationWorkflowsRouter.post('/validate', (req, res) => {
  try { tenant(req); res.json({ ok: true, data: compileAutomationGraph(req.body?.graph ?? req.body) }); } catch (error) { fail(res, error); }
});

automationWorkflowsRouter.post('/', (req, res) => {
  try {
    const result = createAutomationGraphWorkflow({ tenantId: tenant(req), userId: String(req.body?.userId ?? 'operator'), graph: req.body?.graph ?? req.body });
    res.status(201).json({ ok: true, data: result });
  } catch (error) { fail(res, error); }
});

automationWorkflowsRouter.get('/', (req, res) => {
  try { const tenantId = tenant(req); res.json({ ok: true, data: { workflows: listDeterministicWorkflows().filter((workflow) => workflow.tenantId === tenantId && workflow.workflowType === 'automation_graph') } }); } catch (error) { fail(res, error); }
});

automationWorkflowsRouter.get('/:workflowId', (req, res) => {
  try {
    const tenantId = tenant(req); const workflow = getDeterministicWorkflow(req.params.workflowId);
    if (workflow.tenantId !== tenantId || workflow.workflowType !== 'automation_graph') return res.status(404).json({ ok: false, error: 'AUTOMATION_WORKFLOW_NOT_FOUND' });
    res.json({ ok: true, data: workflow });
  } catch (error) { fail(res, error); }
});
