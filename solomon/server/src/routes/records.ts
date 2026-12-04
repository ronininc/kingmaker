import { Router, Request, Response } from 'express';
import { getExecutionDecisionRecord } from '../runtime/decision-records.js';
import { traceId } from '../utils/ids.js';
import { normalizeDeterministicError } from '../utils/deterministic-errors.js';

export const recordsRouter = Router();

recordsRouter.post('/get', (req: Request, res: Response) => {
  const tenantId = (req.headers['x-tenant-id'] as string) || req.body?.tenantId;
  const currentTraceId = traceId();

  if (!tenantId) {
    return res.status(400).json({
      ok: false,
      error: 'GET_RECORD_BLOCKED',
      message: 'GET_RECORD_BLOCKED: tenantId required',
      traceId: currentTraceId,
    });
  }

  try {
    const record = getExecutionDecisionRecord({
      tenantId,
      decisionId: typeof req.body?.decisionId === 'string' ? req.body.decisionId : undefined,
      traceId: typeof req.body?.traceId === 'string' ? req.body.traceId : undefined,
      eventId: typeof req.body?.eventId === 'string' ? req.body.eventId : undefined,
    });
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.status(200).json({ ok: true, data: record });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    const message = normalized.message.startsWith('GET_RECORD_BLOCKED')
      ? normalized.message
      : `GET_RECORD_BLOCKED: ${normalized.message}`;
    return res.status(409).json({
      ok: false,
      error: 'GET_RECORD_BLOCKED',
      message,
      traceId: currentTraceId,
    });
  }
});

