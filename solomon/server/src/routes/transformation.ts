import { Router, Request, Response } from 'express';
import {
  createTransformationPlan,
  materializeTransformationPlan,
  type TransformationPlan,
} from '../runtime/transformation-engine.js';
import { resolveRuntimeSystemState } from '../runtime/system-state.js';
import { resolveOperatorAuthState } from '../runtime/operator-auth.js';
import { requireSessionBoundTenant, resolveApprovalIdentity } from '../runtime/approval-identity.js';
import { buildDeterministicIntegrityFlags, normalizeDeterministicError } from '../utils/deterministic-errors.js';
import { traceId } from '../utils/ids.js';

export const transformationRouter = Router();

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

function requestText(req: Request): string {
  const value = req.body?.request ?? req.body?.query ?? req.body?.input;
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * The authenticated session's OWN tenant (the local single-operator tenant for a caller with no session). An
 * x-tenant-id header or body tenantId naming another tenant is refused 403 TENANT_ACCESS_DENIED, never trusted, so a
 * caller cannot plan or materialize (project, tasks, a Kingmaker lifecycle) into another tenant by naming it.
 */
function tenantId(req: Request): string {
  return requireSessionBoundTenant(req, { includeBody: true });
}

function surface(req: Request): TransformationPlan['surface'] {
  return req.body?.surface === 'KINGMAKER_INTERNAL' ? 'KINGMAKER_INTERNAL' : 'SOLOMON_CUSTOMER';
}

transformationRouter.post('/plan', async (req: Request, res: Response) => {
  try {
    const context = await routeContext();
    const request = requestText(req);
    if (!request) {
      return res.status(400).json({
        ok: false,
        error: 'FAIL_CLOSED',
        message: 'Transformation request is required.',
        traceId: traceId(),
        systemMode: context.systemMode,
        integrityFlags: buildDeterministicIntegrityFlags(context.systemMode, context.warningFlags),
        operatorAuth: context.operatorAuth,
      });
    }

    const plan = createTransformationPlan({
      tenantId: tenantId(req),
      surface: surface(req),
      request,
    });

    return res.status(200).json({
      ok: true,
      data: {
        plan,
        executeRequiresApproval: true,
        nextAction: plan.askToExecute,
        systemMode: context.systemMode,
        operatorAuth: context.operatorAuth,
      },
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    const context = await routeContext();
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
});

transformationRouter.post('/materialize', async (req: Request, res: Response) => {
  try {
    const context = await routeContext();
    const request = requestText(req);
    const approved = req.body?.approved === true || req.body?.approval === 'APPROVED';

    if (!request) {
      return res.status(400).json({
        ok: false,
        error: 'FAIL_CLOSED',
        message: 'Transformation request is required.',
        traceId: traceId(),
        systemMode: context.systemMode,
        integrityFlags: buildDeterministicIntegrityFlags(context.systemMode, context.warningFlags),
        operatorAuth: context.operatorAuth,
      });
    }

    if (!approved) {
      const plan = createTransformationPlan({
        tenantId: tenantId(req),
        surface: surface(req),
        request,
      });
      return res.status(409).json({
        ok: false,
        error: 'APPROVAL_REQUIRED',
        message: 'Materializing a transformation plan requires explicit approval.',
        data: {
          plan,
          approvalRequiredPlain: plan.askToExecute,
        },
        traceId: traceId(),
        systemMode: context.systemMode,
        integrityFlags: buildDeterministicIntegrityFlags(context.systemMode, context.warningFlags),
        operatorAuth: context.operatorAuth,
      });
    }

    // The REQUESTER is the authenticated operator (the same fix /api/operating/pipeline uses), never the engine's
    // system identity: recorded on the Kingmaker lifecycle, it binds decideScopeBrief's distinct-approver rule, so
    // the operator who asks here cannot approve their own YELLOW brief. With no authenticated identity nothing is
    // materialized — an anonymous materialization would record a requester the caller could then approve past.
    const requester = resolveApprovalIdentity(req);
    if (!requester) {
      return res.status(401).json({
        ok: false,
        error: 'APPROVER_NOT_AUTHENTICATED',
        message: 'Materializing a transformation plan requires an authenticated operator, who is recorded as its requester.',
        traceId: traceId(),
        systemMode: context.systemMode,
        integrityFlags: buildDeterministicIntegrityFlags(context.systemMode, context.warningFlags),
        operatorAuth: context.operatorAuth,
      });
    }
    const plan = createTransformationPlan({
      tenantId: tenantId(req),
      surface: surface(req),
      request,
    });
    const materialized = materializeTransformationPlan(plan, { requesterUserId: requester.approverId });

    return res.status(200).json({
      ok: true,
      data: {
        ...materialized,
        systemMode: context.systemMode,
        operatorAuth: context.operatorAuth,
      },
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    const context = await routeContext();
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
});
