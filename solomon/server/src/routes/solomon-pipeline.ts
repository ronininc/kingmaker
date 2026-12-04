import { Router, Request, Response } from 'express';
import type { DecisionRequest } from '../../../contracts/types.js';
import { requireTenantIdFromRequest } from '../runtime/tenant-context.js';
import { buildSolomonPipelineOverlay } from '../runtime/solomon-pipeline-integration-runtime.js';
import { buildDeterministicIntegrityFlags, normalizeDeterministicError } from '../utils/deterministic-errors.js';
import { traceId } from '../utils/ids.js';

export const solomonPipelineRouter = Router();

solomonPipelineRouter.post('/', async (req: Request, res: Response) => {
  const start = Date.now();
  const currentTraceId = traceId();

  try {
    const tenantId = requireTenantIdFromRequest(req, { includeBody: true });
    const body = req.body && typeof req.body === 'object' ? req.body as Record<string, unknown> : {};
    const request = {
      ...body,
      tenantId,
      userId: body.userId ?? 'local-user',
      query: body.query ?? body.prompt ?? body.message ?? body.text ?? '',
    } as DecisionRequest & Record<string, unknown>;

    const overlay = buildSolomonPipelineOverlay({
      tenantId,
      request,
      mode: body.voice === true || body.voiceMode === true ? 'VOICE' : undefined,
    });

    return res.status(200).json({
      ok: true,
      data: {
        tenantId,
        traceId: currentTraceId,
        solomonPipeline: overlay,
        responsePlain: overlay?.responsePlain ?? 'No Solomon pipeline overlay was triggered for this request.',
        recommendedNextAction: overlay?.recommendedNextAction ?? 'Continue governed evaluation.',
      },
      durationMs: Date.now() - start,
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({
      ok: false,
      error: normalized.code,
      message: normalized.message,
      traceId: currentTraceId,
      systemMode: 'SAFE_MODE',
      integrityFlags: buildDeterministicIntegrityFlags('SAFE_MODE', ['SOLOMON_PIPELINE_ROUTE_FAILED']),
      durationMs: Date.now() - start,
    });
  }
});
