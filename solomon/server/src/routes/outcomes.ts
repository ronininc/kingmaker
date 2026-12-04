import { Router, Request, Response } from 'express';
import type { OutcomeStatus } from '../../../contracts/types.js';
import { listOutcomesForDecision, summarizeOutcomes } from '../storage/outcomes.js';
import { recordOutcomeWithMeasurement } from '../runtime/outcome-recording.js';
import { resolveRuntimeSystemState } from '../runtime/system-state.js';
import { resolveOperatorAuthState } from '../runtime/operator-auth.js';
import { buildDeterministicIntegrityFlags, normalizeDeterministicError } from '../utils/deterministic-errors.js';
import { traceId } from '../utils/ids.js';

export const outcomesRouter = Router();

async function outcomeRouteContext() {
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

outcomesRouter.get('/decision/:decisionId', async (req: Request, res: Response) => {
  try {
    const routeContext = await outcomeRouteContext();
    const tenantId = (req.headers['x-tenant-id'] as string) || req.query.tenantId as string;
    if (!tenantId) {
      return res.status(400).json({
        ok: false,
        error: 'FAIL_CLOSED',
        message: 'Tenant ID is required.',
        traceId: traceId(),
        systemMode: routeContext.systemMode,
        integrityFlags: buildDeterministicIntegrityFlags(routeContext.systemMode, routeContext.warningFlags),
        operatorAuth: routeContext.operatorAuth,
      });
    }

    const outcomes = listOutcomesForDecision(req.params.decisionId, tenantId);
    return res.status(200).json({
      ok: true,
      data: {
        decisionId: req.params.decisionId,
        outcomes,
        outcomeSummary: summarizeOutcomes(outcomes),
        systemMode: routeContext.systemMode,
        operatorAuth: routeContext.operatorAuth,
      },
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    const routeContext = await outcomeRouteContext();
    return res.status(normalized.httpStatus).json({
      ok: false,
      error: normalized.code,
      message: normalized.message,
      traceId: traceId(),
      systemMode: routeContext.systemMode,
      integrityFlags: buildDeterministicIntegrityFlags(routeContext.systemMode, routeContext.warningFlags),
      operatorAuth: routeContext.operatorAuth,
    });
  }
});

outcomesRouter.post('/record', async (req: Request, res: Response) => {
  try {
    const routeContext = await outcomeRouteContext();
    const tenantId = (req.headers['x-tenant-id'] as string) || req.body?.tenantId;
    const decisionId = req.body?.decisionId as string | undefined;
    const status = req.body?.status as OutcomeStatus | undefined;
    const summary = req.body?.summary as string | undefined;
    const measurementOutcomeId = typeof req.body?.outcomeId === 'string' ? req.body.outcomeId.trim() : '';
    const actualValue = req.body?.actualValue;

    if (!tenantId) {
      return res.status(400).json({ ok: false, error: 'FAIL_CLOSED', message: 'Tenant ID is required.' });
    }
    if (!decisionId?.trim()) {
      return res.status(400).json({ ok: false, error: 'FAIL_CLOSED', message: 'Decision ID is required.' });
    }
    if (status !== undefined && !['pending', 'success', 'failure', 'mixed', 'unknown'].includes(status)) {
      return res.status(400).json({ ok: false, error: 'FAIL_CLOSED', message: 'Pick a valid outcome status.' });
    }
    // A status is only accepted as the answer when there is nothing to measure against. When an
    // expectation is referenced the caller's status is recorded as a claim and the measurement
    // decides — so it must not be the field that gates the request.
    if (!measurementOutcomeId && !status) {
      return res.status(400).json({ ok: false, error: 'FAIL_CLOSED', message: 'Pick a valid outcome status.' });
    }
    if (!summary?.trim()) {
      return res.status(400).json({ ok: false, error: 'FAIL_CLOSED', message: 'Outcome summary is required.' });
    }
    if (measurementOutcomeId && (typeof actualValue !== 'number' || !Number.isFinite(actualValue))) {
      return res.status(400).json({ ok: false, error: 'FAIL_CLOSED', message: 'A finite actualValue is required to measure this outcome.' });
    }
    if (!measurementOutcomeId && actualValue !== undefined) {
      return res.status(400).json({ ok: false, error: 'FAIL_CLOSED', message: 'An outcomeId is required to measure an actualValue against its expectation.' });
    }

    const result = recordOutcomeWithMeasurement({
      decisionId: decisionId.trim(),
      tenantId: tenantId.trim(),
      summary,
      traceId: req.body?.traceId?.trim?.() || traceId(),
      ...(status ? { assertedStatus: status } : {}),
      ...(measurementOutcomeId
        ? {
          measurement: {
            outcomeId: measurementOutcomeId,
            actualValue: actualValue as number,
            ...(typeof req.body?.evidenceReference === 'string' && req.body.evidenceReference.trim()
              ? { evidenceReference: req.body.evidenceReference.trim() }
              : {}),
          },
        }
        : {}),
      ...(typeof req.body?.actionId === 'string' && req.body.actionId.trim()
        ? { actionId: req.body.actionId.trim() }
        : {}),
      ...(typeof req.body?.operatorId === 'string' && req.body.operatorId.trim()
        ? { operatorId: req.body.operatorId.trim() }
        : {}),
      ...(typeof req.body?.notes === 'string' && req.body.notes.trim()
        ? { notes: req.body.notes.trim() }
        : {}),
    });

    return res.status(200).json({
      ok: true,
      data: {
        ...result,
        systemMode: routeContext.systemMode,
        operatorAuth: routeContext.operatorAuth,
      },
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    const routeContext = await outcomeRouteContext();
    return res.status(normalized.httpStatus).json({
      ok: false,
      error: normalized.code,
      message: normalized.message,
      traceId: traceId(),
      systemMode: routeContext.systemMode,
      integrityFlags: buildDeterministicIntegrityFlags(routeContext.systemMode, routeContext.warningFlags),
      operatorAuth: routeContext.operatorAuth,
    });
  }
});

