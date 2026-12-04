import { Router, Request, Response } from 'express';
import {
  approveExecution,
  attachExecutionProof,
  completeExecution,
  createExecutionPackage,
  failExecution,
  getExecutionState,
  listExecutions,
  startExecution,
  verifyExecution,
  type ExecutionProofType,
  type ExecutionRiskClass,
} from '../runtime/execution-runtime.js';
import {
  approveExecution as approveExecutionGraph,
  executeApprovedPlan,
  getExecutionGraph,
  listExecutionGraphs,
  rollbackExecution,
} from '../execution/execution-runtime.js';
import { resolveRuntimeSystemState } from '../runtime/system-state.js';
import { resolveOperatorAuthState } from '../runtime/operator-auth.js';
import { buildDeterministicIntegrityFlags, normalizeDeterministicError } from '../utils/deterministic-errors.js';
import { traceId } from '../utils/ids.js';
import { resolveApprovalIdentity, resolveApprovalTenant } from '../runtime/approval-identity.js';
import { executeDeviceCommsSend } from '../runtime/device-comms-send.js';

export const executionRouter = Router();

// Roles that operate the whole business across tenants (Solomon's operator plane).
// A tenant-bound customer / merchant identity may only act on its own tenant; a
// privileged operator legitimately runs every tenant. Binding the operator to a
// single tenant would refuse the loopback ROOT owner (defaultTenantId 'primary')
// from approving or executing on any other tenant — that breaks the product, it
// does not secure it. The boundary being closed here is a NON-operator identity
// from tenant A being recorded on tenant B's plan via the x-tenant-id header.
// SUPPORT is intentionally NOT here: a support identity is not a full cross-tenant operator, and
// commerce-runtime.ts already excludes SUPPORT from external-mutation roles. Letting it approve/execute
// (or device-send) on any tenant via the x-tenant-id header would contradict that and over-grant it.
const CROSS_TENANT_OPERATOR_ROLES = new Set(['ROOT', 'OWNER', 'ADMIN', 'OPERATOR']);

/**
 * Is the authenticated caller allowed to approve / execute a plan under `resolvedTenant`?
 *
 * execution.ts binds approved_by / executed_by to the authenticated session, but
 * takes the TENANT it acts on from the attacker-controllable x-tenant-id header
 * (resolveTenant). Nothing previously checked that the authenticated identity is
 * authorized for that tenant, so a real identity from tenant A could be recorded
 * as approver / executor on tenant B's plan just by sending x-tenant-id: B.
 *
 * Returns a refusal message when the caller is NOT authorized (fail closed), or
 * null when the action may proceed.
 */
function tenantAuthorizationDenial(req: Request, resolvedTenant: string): string | null {
  const binding = resolveApprovalTenant(req);
  if (!binding) {
    return 'An authenticated identity bound to a tenant is required to approve or execute a governed plan.';
  }
  // The operator plane runs every tenant; a real, authenticated operator recorded
  // on any tenant's plan is correct attribution, not a forged cross-tenant one.
  if (CROSS_TENANT_OPERATOR_ROLES.has(binding.role)) return null;
  // A tenant-bound identity may act ONLY on its own home tenant.
  if (binding.tenantId && binding.tenantId === resolvedTenant) return null;
  return `Identity "${binding.identity.approverId}" is bound to tenant "${binding.tenantId || 'none'}" and is not authorized to act on tenant "${resolvedTenant}". approved_by / executed_by must never be recorded on another tenant's plan.`;
}

async function routeContext() {
  const runtimeState = await resolveRuntimeSystemState().catch(() => ({
    systemMode: 'SAFE_MODE' as const,
    warningFlags: ['RUNTIME_STATE_UNAVAILABLE'],
    operatorAuth: resolveOperatorAuthState(),
  }));

  return {
    systemMode: runtimeState.systemMode,
    warningFlags: runtimeState.warningFlags,
    operatorAuth: runtimeState.operatorAuth,
  };
}

function resolveTenant(req: Request): string {
  const headerTenant = req.headers['x-tenant-id'];
  if (typeof headerTenant === 'string' && headerTenant.trim()) return headerTenant.trim();
  const bodyTenant = req.body?.tenantId;
  if (typeof bodyTenant === 'string' && bodyTenant.trim()) return bodyTenant.trim();
  const queryTenant = req.query.tenantId;
  return typeof queryTenant === 'string' && queryTenant.trim() ? queryTenant.trim() : 'primary';
}

function requireText(value: unknown, label: string): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw new Error(`FAIL_CLOSED: ${label} is required.`);
  return text;
}

function stringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.map(String).map((item) => item.trim()).filter(Boolean);
}

function proofTypeArray(value: unknown): ExecutionProofType[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.map(String).filter((item): item is ExecutionProofType => (
    item === 'BUILD_LOG' ||
    item === 'TEST_RESULT' ||
    item === 'AUDIT_EVENT' ||
    item === 'USER_CONFIRMATION' ||
    item === 'CONNECTOR_RESULT' ||
    item === 'FILE_ARTIFACT' ||
    item === 'OUTCOME_MEASUREMENT'
  ));
}

function resolveRisk(value: unknown): ExecutionRiskClass {
  if (value === 'CRITICAL' || value === 'HIGH' || value === 'MEDIUM' || value === 'LOW') return value;
  return 'MEDIUM';
}

function resolveProofType(value: unknown): ExecutionProofType {
  if (
    value === 'BUILD_LOG' ||
    value === 'TEST_RESULT' ||
    value === 'AUDIT_EVENT' ||
    value === 'USER_CONFIRMATION' ||
    value === 'CONNECTOR_RESULT' ||
    value === 'FILE_ARTIFACT' ||
    value === 'OUTCOME_MEASUREMENT'
  ) return value;
  throw new Error('FAIL_CLOSED: Valid proof type is required.');
}

function errorResponse(error: unknown, context: Awaited<ReturnType<typeof routeContext>>, res: Response) {
  const normalized = normalizeDeterministicError(error);
  return res.status(normalized.httpStatus).json({
    ok: false,
    error: normalized.code,
    message: normalized.message,
    traceId: traceId(),
    systemMode: context.systemMode,
    integrityFlags: buildDeterministicIntegrityFlags(context.systemMode, context.warningFlags),
    operatorAuth: context.operatorAuth,
  });
}

executionRouter.get('/list', async (req: Request, res: Response) => {
  const context = await routeContext();
  try {
    const executions = listExecutions(resolveTenant(req));
    return res.status(200).json({ ok: true, data: { executions, systemMode: context.systemMode, operatorAuth: context.operatorAuth } });
  } catch (error) {
    return errorResponse(error, context, res);
  }
});

executionRouter.get('/graphs', (req: Request, res: Response) => {
  const tenantId = resolveTenant(req);
  return res.status(200).json({
    ok: true,
    data: { graphs: listExecutionGraphs(tenantId, req.query.sessionId ? String(req.query.sessionId) : undefined) },
  });
});

executionRouter.get('/graphs/:graphId', (req: Request, res: Response) => {
  const graph = getExecutionGraph(resolveTenant(req), requireText(req.params.graphId, 'ExecutionGraph ID'));
  return graph ? res.status(200).json({ ok: true, data: { graph } }) : res.status(404).json({ ok: false, message: 'ExecutionGraph not found' });
});

executionRouter.post('/graphs/:graphId/approve', (req: Request, res: Response) => {
  const identity = resolveApprovalIdentity(req);
  if (req.body?.approved !== false && !identity) {
    return res.status(401).json({
      ok: false,
      message: 'Approving execution requires an authenticated identity. Rejecting does not — refusing is never the dangerous direction.',
    });
  }
  const tenantId = resolveTenant(req);
  // TENANT BINDING. An APPROVAL must come from an identity authorized for the
  // tenant whose plan is being approved — otherwise the x-tenant-id header lets a
  // real identity from another tenant be recorded as this plan's approver. A
  // REJECTION (approved === false) is deliberately exempt: refusing is never the
  // dangerous direction, mirroring the identity gate above.
  if (req.body?.approved !== false) {
    const denial = tenantAuthorizationDenial(req, tenantId);
    if (denial) {
      return res.status(403).json({ ok: false, error: 'TENANT_ACCESS_DENIED', message: denial });
    }
  }
  const graph = approveExecutionGraph({
    tenantId,
    graphId: requireText(req.params.graphId, 'ExecutionGraph ID'),
    // NEVER from the body. The old line defaulted this to the literal string
    // 'operator', so an empty unauthenticated POST recorded a forged human
    // approval. Identity now comes from the authenticated session, and its
    // absence is a refusal rather than a default.
    approvedBy: identity?.approverId ?? '',
    identity: identity ?? undefined,
    approved: req.body?.approved !== false,
    reason: typeof req.body?.reason === 'string' ? req.body.reason : undefined,
  });
  return graph ? res.status(200).json({ ok: true, data: { graph } }) : res.status(404).json({ ok: false, message: 'ExecutionGraph not found' });
});

executionRouter.post('/graphs/:graphId/execute', (req: Request, res: Response) => {
  const identity = resolveApprovalIdentity(req);
  if (!identity) {
    return res.status(401).json({
      ok: false,
      message: 'Executing a governed plan requires an authenticated identity. executed_by is bound to the session, never taken from the request body.',
    });
  }
  const tenantId = resolveTenant(req);
  // TENANT BINDING. executed_by is bound to the session, but the tenant being
  // acted on comes from the x-tenant-id header. Without this check a real identity
  // from another tenant could be recorded as this plan's executor.
  const denial = tenantAuthorizationDenial(req, tenantId);
  if (denial) {
    return res.status(403).json({ ok: false, error: 'TENANT_ACCESS_DENIED', message: denial });
  }
  const graph = executeApprovedPlan({
    tenantId,
    graphId: requireText(req.params.graphId, 'ExecutionGraph ID'),
    // NEVER from the body. The old line defaulted executed_by to the literal 'operator', so an
    // unauthenticated POST wrote a forged executor into the append-only audit. Identity now comes
    // from the authenticated session, mirroring the /approve gate above.
    executedBy: identity.approverId,
  });
  return graph ? res.status(200).json({ ok: true, data: { graph } }) : res.status(404).json({ ok: false, message: 'ExecutionGraph not found' });
});

// CONFIRMED DEVICE SEND — the operator's "yes" turns a resolved comms plan into a real, verified, audited
// send. Identity is session-bound (never the body); the send itself is hard-gated fail-closed inside
// executeDeviceCommsSend (SOLOMON_DEVICE_SEND_ENABLED off by default). Nothing sends until every gate passes.
executionRouter.post('/device-comms/send', async (req: Request, res: Response) => {
  const identity = resolveApprovalIdentity(req);
  if (!identity) {
    return res.status(401).json({ ok: false, message: 'A device send requires an authenticated identity. The approver is bound to the session, never taken from the request body.' });
  }
  const tenantId = resolveTenant(req);
  const denial = tenantAuthorizationDenial(req, tenantId);
  if (denial) {
    return res.status(403).json({ ok: false, error: 'TENANT_ACCESS_DENIED', message: denial });
  }
  const result = await executeDeviceCommsSend({
    intent: typeof req.body?.intent === 'string' ? req.body.intent : '',
    confirmed: req.body?.confirmed === true,
    approverId: identity.approverId,
    tenantId,
    // Bind the send to what the operator saw in the preview (the client echoes the previewed handle/message);
    // if re-resolution drifts, the send is blocked rather than sent to the wrong recipient.
    expectedHandle: typeof req.body?.expectedHandle === 'string' ? req.body.expectedHandle : undefined,
    expectedMessage: typeof req.body?.expectedMessage === 'string' ? req.body.expectedMessage : undefined,
  });
  const code = result.status === 'sent' ? 200 : result.status === 'refused' ? 403 : result.status === 'blocked' ? 409 : 422;
  return res.status(code).json({ ok: result.status === 'sent', data: result });
});

executionRouter.post('/graphs/:graphId/rollback', (req: Request, res: Response) => {
  const graph = rollbackExecution({
    tenantId: resolveTenant(req),
    graphId: requireText(req.params.graphId, 'ExecutionGraph ID'),
    reason: typeof req.body?.reason === 'string' ? req.body.reason : 'Operator requested rollback.',
  });
  return graph ? res.status(200).json({ ok: true, data: { graph } }) : res.status(404).json({ ok: false, message: 'ExecutionGraph not found' });
});

executionRouter.get('/:executionId', async (req: Request, res: Response) => {
  const context = await routeContext();
  try {
    const state = getExecutionState(requireText(req.params.executionId, 'Execution ID'));
    return res.status(200).json({ ok: true, data: { ...state, systemMode: context.systemMode, operatorAuth: context.operatorAuth } });
  } catch (error) {
    return errorResponse(error, context, res);
  }
});

executionRouter.post('/create', async (req: Request, res: Response) => {
  const context = await routeContext();
  try {
    const execution = createExecutionPackage({
      tenantId: resolveTenant(req),
      taskId: requireText(req.body?.taskId, 'Task ID'),
      objectiveId: typeof req.body?.objectiveId === 'string' && req.body.objectiveId.trim() ? req.body.objectiveId.trim() : null,
      projectId: requireText(req.body?.projectId, 'Project ID'),
      title: requireText(req.body?.title, 'Execution title'),
      requiredInputs: stringArray(req.body?.requiredInputs),
      requiredNodes: stringArray(req.body?.requiredNodes),
      successCriteria: stringArray(req.body?.successCriteria),
      failureCriteria: stringArray(req.body?.failureCriteria),
      proofRequirements: proofTypeArray(req.body?.proofRequirements),
      rollbackPath: typeof req.body?.rollbackPath === 'string' ? req.body.rollbackPath : undefined,
      requiresApproval: req.body?.requiresApproval !== false,
      riskClass: resolveRisk(req.body?.riskClass),
    });
    return res.status(201).json({ ok: true, data: { execution, systemMode: context.systemMode, operatorAuth: context.operatorAuth } });
  } catch (error) {
    return errorResponse(error, context, res);
  }
});

executionRouter.post('/:executionId/approve', async (req: Request, res: Response) => {
  const context = await routeContext();
  try {
    const execution = approveExecution(requireText(req.params.executionId, 'Execution ID'));
    return res.status(200).json({ ok: true, data: { execution, systemMode: context.systemMode, operatorAuth: context.operatorAuth } });
  } catch (error) {
    return errorResponse(error, context, res);
  }
});

executionRouter.post('/:executionId/start', async (req: Request, res: Response) => {
  const context = await routeContext();
  try {
    const execution = startExecution(requireText(req.params.executionId, 'Execution ID'));
    return res.status(200).json({ ok: true, data: { execution, systemMode: context.systemMode, operatorAuth: context.operatorAuth } });
  } catch (error) {
    return errorResponse(error, context, res);
  }
});

executionRouter.post('/:executionId/proof', async (req: Request, res: Response) => {
  const context = await routeContext();
  try {
    const proof = attachExecutionProof({
      executionId: requireText(req.params.executionId, 'Execution ID'),
      tenantId: resolveTenant(req),
      proofType: resolveProofType(req.body?.proofType),
      summary: requireText(req.body?.summary, 'Proof summary'),
      reference: typeof req.body?.reference === 'string' ? req.body.reference : undefined,
      verified: req.body?.verified === true,
    });
    return res.status(201).json({ ok: true, data: { proof, systemMode: context.systemMode, operatorAuth: context.operatorAuth } });
  } catch (error) {
    return errorResponse(error, context, res);
  }
});

executionRouter.post('/:executionId/complete', async (req: Request, res: Response) => {
  const context = await routeContext();
  try {
    const execution = completeExecution(requireText(req.params.executionId, 'Execution ID'));
    return res.status(200).json({ ok: true, data: { execution, systemMode: context.systemMode, operatorAuth: context.operatorAuth } });
  } catch (error) {
    return errorResponse(error, context, res);
  }
});

executionRouter.post('/:executionId/verify', async (req: Request, res: Response) => {
  const context = await routeContext();
  try {
    const state = verifyExecution(requireText(req.params.executionId, 'Execution ID'));
    return res.status(200).json({ ok: true, data: { ...state, systemMode: context.systemMode, operatorAuth: context.operatorAuth } });
  } catch (error) {
    return errorResponse(error, context, res);
  }
});

executionRouter.post('/:executionId/fail', async (req: Request, res: Response) => {
  const context = await routeContext();
  try {
    const execution = failExecution(
      requireText(req.params.executionId, 'Execution ID'),
      requireText(req.body?.reason, 'Failure reason'),
    );
    return res.status(200).json({ ok: true, data: { execution, systemMode: context.systemMode, operatorAuth: context.operatorAuth } });
  } catch (error) {
    return errorResponse(error, context, res);
  }
});
