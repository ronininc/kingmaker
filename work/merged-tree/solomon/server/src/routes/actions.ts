import { Router, Request, Response } from 'express';
import { actionPlanForReplay, approveGovernedAction, executeGovernedAction, resolveExecutionMode } from '../runtime/action-authority.js';
import { resolveRuntimeSystemState } from '../runtime/system-state.js';
import { logger } from '../utils/logging.js';
import { buildDeterministicIntegrityFlags, normalizeDeterministicError } from '../utils/deterministic-errors.js';
import { traceId } from '../utils/ids.js';

export const actionsRouter = Router();

async function actionRouteContext() {
  const runtimeState = await resolveRuntimeSystemState().catch(() => ({
    systemMode: 'SAFE_MODE' as const,
    warningFlags: ['RUNTIME_STATE_UNAVAILABLE'],
    operatorAuth: undefined,
    licenseActivation: undefined,
    diagnosticStatus: undefined,
  }));

  return {
    executionMode: resolveExecutionMode(process.env.SOLOMON_EXECUTION_MODE),
    systemMode: runtimeState.systemMode,
    warningFlags: runtimeState.warningFlags,
    operatorAuth: runtimeState.operatorAuth,
    licenseActivation: runtimeState.licenseActivation,
    diagnosticStatus: runtimeState.diagnosticStatus,
  };
}

function actionSummaryPlain(params: {
  executionMode: 'standard' | 'high-risk';
  systemMode: 'SAFE_MODE' | 'ACTIVE_MODE';
  operatorAuthMessage?: string;
  licenseSummaryPlain?: string;
}): string {
  return [
    params.systemMode === 'SAFE_MODE'
      ? 'I am in safe mode.'
      : 'I can use healthy external connectors.',
    params.executionMode === 'high-risk'
      ? 'Actions can run only after approval.'
      : 'Actions stay in plan-only mode.',
    params.licenseSummaryPlain,
    params.operatorAuthMessage,
  ].filter(Boolean).join(' ');
}

actionsRouter.get('/decision/:decisionId', async (req: Request, res: Response) => {
  try {
    const routeContext = await actionRouteContext();
    const tenantId = (req.headers['x-tenant-id'] as string) || req.query.tenantId as string;
    if (!tenantId) {
      return res.status(400).json({
        ok: false,
        error: 'FAIL_CLOSED',
        message: 'tenantId required',
        traceId: traceId(),
        systemMode: routeContext.systemMode,
        integrityFlags: buildDeterministicIntegrityFlags(routeContext.systemMode, routeContext.warningFlags),
        operatorAuth: routeContext.operatorAuth,
        licenseActivation: routeContext.licenseActivation,
      });
    }

    const plans = actionPlanForReplay(req.params.decisionId, tenantId);
    return res.status(200).json({
      ok: true,
      data: {
        decisionId: req.params.decisionId,
        actionPlan: plans,
        executionMode: routeContext.executionMode,
        systemMode: routeContext.systemMode,
        warningFlags: routeContext.warningFlags,
        operatorAuth: routeContext.operatorAuth,
        licenseActivation: routeContext.licenseActivation,
        diagnosticStatus: routeContext.diagnosticStatus,
        actionSummaryPlain: actionSummaryPlain({
          executionMode: routeContext.executionMode,
          systemMode: routeContext.systemMode,
          operatorAuthMessage: routeContext.operatorAuth?.message,
          licenseSummaryPlain: routeContext.licenseActivation?.summaryPlain,
        }),
      },
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    const routeContext = await actionRouteContext();
    return res.status(normalized.httpStatus).json({
      ok: false,
      error: normalized.code,
      message: normalized.message,
      traceId: traceId(),
      systemMode: routeContext.systemMode,
      integrityFlags: buildDeterministicIntegrityFlags(routeContext.systemMode, routeContext.warningFlags),
      operatorAuth: routeContext.operatorAuth,
      licenseActivation: routeContext.licenseActivation,
      diagnosticStatus: routeContext.diagnosticStatus,
    });
  }
});

actionsRouter.post('/:actionId/approval', async (req: Request, res: Response) => {
  try {
    const routeContext = await actionRouteContext();
    const tenantId = (req.headers['x-tenant-id'] as string) || req.body?.tenantId;
    const operatorId = req.body?.operatorId as string | undefined;
    const approvalState = req.body?.approvalState as 'APPROVED' | 'REJECTED' | undefined;
    const rationale = req.body?.rationale as string | undefined;
    const currentTraceId = traceId();

    if (!tenantId) return res.status(400).json({ ok: false, error: 'FAIL_CLOSED', message: 'tenantId required', traceId: currentTraceId, systemMode: routeContext.systemMode, integrityFlags: buildDeterministicIntegrityFlags(routeContext.systemMode, routeContext.warningFlags), operatorAuth: routeContext.operatorAuth, licenseActivation: routeContext.licenseActivation });
    if (!operatorId?.trim()) return res.status(400).json({ ok: false, error: 'FAIL_CLOSED', message: 'operatorId required', traceId: currentTraceId, systemMode: routeContext.systemMode, integrityFlags: buildDeterministicIntegrityFlags(routeContext.systemMode, routeContext.warningFlags), operatorAuth: routeContext.operatorAuth, licenseActivation: routeContext.licenseActivation });
    if (!approvalState || !['APPROVED', 'REJECTED'].includes(approvalState)) {
      return res.status(400).json({ ok: false, error: 'FAIL_CLOSED', message: 'approvalState must be APPROVED or REJECTED', traceId: currentTraceId, systemMode: routeContext.systemMode, integrityFlags: buildDeterministicIntegrityFlags(routeContext.systemMode, routeContext.warningFlags), operatorAuth: routeContext.operatorAuth, licenseActivation: routeContext.licenseActivation });
    }

    logger.info('route:actions', 'Action approval submitted', {
      actionId: req.params.actionId,
      tenantId,
      operatorId,
      approvalState,
      traceId: currentTraceId,
    });

    const result = await approveGovernedAction({
      actionId: req.params.actionId,
      tenantId,
      operatorId: operatorId.trim(),
      approvalState,
      rationale: typeof rationale === 'string' ? rationale : '',
      traceId: currentTraceId,
    });

    return res.status(200).json({
      ok: true,
      data: {
        ...result,
        executionMode: routeContext.executionMode,
        systemMode: routeContext.systemMode,
        warningFlags: routeContext.warningFlags,
        operatorAuth: routeContext.operatorAuth,
        licenseActivation: routeContext.licenseActivation,
        diagnosticStatus: routeContext.diagnosticStatus,
        actionSummaryPlain: actionSummaryPlain({
          executionMode: routeContext.executionMode,
          systemMode: routeContext.systemMode,
          operatorAuthMessage: routeContext.operatorAuth?.message,
          licenseSummaryPlain: routeContext.licenseActivation?.summaryPlain,
        }),
      },
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    const routeContext = await actionRouteContext();
    logger.error('route:actions', 'Action approval failed', normalized.message);
    return res.status(normalized.httpStatus).json({
      ok: false,
      error: normalized.code,
      message: normalized.message,
      traceId: traceId(),
      systemMode: routeContext.systemMode,
      integrityFlags: buildDeterministicIntegrityFlags(routeContext.systemMode, routeContext.warningFlags),
      operatorAuth: routeContext.operatorAuth,
      licenseActivation: routeContext.licenseActivation,
      diagnosticStatus: routeContext.diagnosticStatus,
    });
  }
});

actionsRouter.post('/:actionId/execute', async (req: Request, res: Response) => {
  try {
    const routeContext = await actionRouteContext();
    const tenantId = (req.headers['x-tenant-id'] as string) || req.body?.tenantId;
    const operatorId = req.body?.operatorId as string | undefined;
    const connectorId = req.body?.connectorId as string | undefined;
    const routeKey = req.body?.routeKey as string | undefined;
    const currentTraceId = traceId();

    if (!tenantId) return res.status(400).json({ ok: false, error: 'FAIL_CLOSED', message: 'tenantId required', traceId: currentTraceId, systemMode: routeContext.systemMode, integrityFlags: buildDeterministicIntegrityFlags(routeContext.systemMode, routeContext.warningFlags), operatorAuth: routeContext.operatorAuth, licenseActivation: routeContext.licenseActivation });
    if (!operatorId?.trim()) return res.status(400).json({ ok: false, error: 'FAIL_CLOSED', message: 'operatorId required', traceId: currentTraceId, systemMode: routeContext.systemMode, integrityFlags: buildDeterministicIntegrityFlags(routeContext.systemMode, routeContext.warningFlags), operatorAuth: routeContext.operatorAuth, licenseActivation: routeContext.licenseActivation });

    logger.info('route:actions', 'Action execution requested', {
      actionId: req.params.actionId,
      tenantId,
      operatorId,
      connectorId,
      traceId: currentTraceId,
    });

    const result = await executeGovernedAction({
      actionId: req.params.actionId,
      tenantId,
      operatorId: operatorId.trim(),
      connectorId: connectorId?.trim() || undefined,
      routeKey: routeKey?.trim() || undefined,
      payload: req.body?.payload,
      traceId: currentTraceId,
    });

    return res.status(200).json({
      ok: true,
      data: {
        ...result,
        executionMode: routeContext.executionMode,
        systemMode: routeContext.systemMode,
        warningFlags: routeContext.warningFlags,
        operatorAuth: routeContext.operatorAuth,
        licenseActivation: routeContext.licenseActivation,
        diagnosticStatus: routeContext.diagnosticStatus,
        actionSummaryPlain: actionSummaryPlain({
          executionMode: routeContext.executionMode,
          systemMode: routeContext.systemMode,
          operatorAuthMessage: routeContext.operatorAuth?.message,
          licenseSummaryPlain: routeContext.licenseActivation?.summaryPlain,
        }),
      },
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    const routeContext = await actionRouteContext();
    logger.error('route:actions', 'Action execution failed', normalized.message);
    return res.status(normalized.httpStatus).json({
      ok: false,
      error: normalized.code,
      message: normalized.message,
      traceId: traceId(),
      systemMode: routeContext.systemMode,
      integrityFlags: buildDeterministicIntegrityFlags(routeContext.systemMode, routeContext.warningFlags),
      operatorAuth: routeContext.operatorAuth,
      licenseActivation: routeContext.licenseActivation,
      diagnosticStatus: routeContext.diagnosticStatus,
    });
  }
});

