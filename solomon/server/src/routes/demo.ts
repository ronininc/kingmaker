import { Router, Request, Response } from 'express';
import { evaluateDecision } from '../runtime/decision-engine.js';
import { ingestPersonalData, summarizePersonalData } from '../storage/personal-data.js';
import { applyDoctrineReport } from '../runtime/doctrine-engine.js';
import { standardizeEvaluationResponse } from '../runtime/evaluation-response.js';
import { resolveRuntimeSystemState } from '../runtime/system-state.js';
import { logger } from '../utils/logging.js';
import { traceId } from '../utils/ids.js';
import { normalizeDeterministicError, buildDeterministicIntegrityFlags } from '../utils/deterministic-errors.js';

export const demoRouter = Router();

function ensureDemoData(): void {
  const summary = summarizePersonalData('primary', 'demo-user');
  if (summary.totalRecords > 0) return;

  ingestPersonalData({
    tenantId: 'primary',
    subjectUserId: 'demo-user',
    sourceLabel: 'demo-operating-metrics',
    schemaName: 'demo-governance',
    format: 'json',
    payload: [
      {
        revenue: 186000,
        cac: 342,
        payback_days: 78,
        churn_pct: 2.4,
        segment: 'smb',
        note: 'Q1 baseline',
      },
      {
        revenue: 194500,
        cac: 335,
        payback_days: 74,
        churn_pct: 2.2,
        segment: 'smb',
        note: 'Q2 trend',
      },
    ],
  });
}

demoRouter.get('/', async (_req: Request, res: Response) => {
  const currentTraceId = traceId();
  const start = Date.now();

  try {
    ensureDemoData();
    const runtimeState = await resolveRuntimeSystemState();

    const result = await evaluateDecision({
      tenantId: 'primary',
      userId: 'demo-user',
      query: 'Should we increase paid acquisition spend by $18,000 next month if revenue is rising, CAC is stable, and payback remains under 80 days?',
      framework: 'marketing',
      declaredValue: 18_000,
      governanceMode: 'standard',
      structuredInputs: {
        scenario: 'instant-demo',
        mode: 'SAFE_MODE_SHOWCASE',
        forceSafeMode: true,
      },
    });

    const doctrinal = applyDoctrineReport(
      {
        tenantId: 'primary',
        userId: 'demo-user',
        query: 'Instant demo scenario',
      },
      result,
    );
    const standardized = standardizeEvaluationResponse(
      {
        tenantId: 'primary',
        userId: 'demo-user',
        query: 'Instant demo scenario',
      },
      {
        ...doctrinal,
        warningFlags: [...(doctrinal.warningFlags ?? []), 'DEMO_RESPONSE'],
      },
      currentTraceId,
      {
        ...runtimeState,
        systemMode: 'SAFE_MODE',
        safeModeReason: 'Demo endpoint always presents deterministic local SAFE MODE.',
        warningFlags: [...runtimeState.warningFlags, 'DEMO_SAFE_MODE_FORCED'],
      },
    );

    logger.info('route:demo', 'Demo evaluation complete', {
      traceId: currentTraceId,
      durationMs: Date.now() - start,
      providersUsed: standardized.providersUsed,
      providersSkipped: standardized.providersSkipped,
      dataSourcesUsed: standardized.dataSourcesUsed,
      fallbackTriggered: standardized.fallbackTriggered,
    });

    return res.status(200).json({
      ok: true,
      data: standardized,
      durationMs: Date.now() - start,
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    logger.error('route:demo', 'Demo evaluation failed', {
      traceId: currentTraceId,
      message: normalized.message,
    });

    return res.status(normalized.httpStatus).json({
      ok: false,
      error: normalized.code,
      message: normalized.message,
      traceId: currentTraceId,
      systemMode: 'SAFE_MODE',
      integrityFlags: buildDeterministicIntegrityFlags('SAFE_MODE', ['DEMO_FAILURE']),
    });
  }
});

