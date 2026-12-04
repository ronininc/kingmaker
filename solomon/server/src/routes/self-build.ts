import { Router, type Response } from 'express';
import { getAuthenticatedSession } from '../runtime/account-auth.js';
import {
  getSelfBuildReadiness,
  getSelfBuildCandidatePatch,
  getSelfBuildRun,
  listSelfBuildRuns,
  promoteSelfBuildRun,
  rollbackPromotedSelfBuildRun,
  startSelfBuildRun,
  stopSelfBuildRun,
  type SelfBuildValidationProfile,
} from '../runtime/self-build-runtime.js';
import { normalizeDeterministicError } from '../utils/deterministic-errors.js';

export const selfBuildRouter = Router();

function ownership(res: Response) {
  const session = getAuthenticatedSession(res);
  return {
    tenantId: session.account.defaultTenantId,
    userId: session.account.id,
  };
}

function bodyRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
}

function handleError(res: Response, error: unknown) {
  const normalized = normalizeDeterministicError(error);
  return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
}

selfBuildRouter.get('/readiness', (_req, res) => {
  try {
    return res.json({ ok: true, data: getSelfBuildReadiness() });
  } catch (error) {
    return handleError(res, error);
  }
});

selfBuildRouter.get('/runs', (_req, res) => {
  try {
    const owner = ownership(res);
    return res.json({ ok: true, data: listSelfBuildRuns(owner.tenantId, owner.userId) });
  } catch (error) {
    return handleError(res, error);
  }
});

selfBuildRouter.get('/runs/:runId', (req, res) => {
  try {
    const owner = ownership(res);
    return res.json({ ok: true, data: getSelfBuildRun(owner.tenantId, owner.userId, req.params.runId) });
  } catch (error) {
    return handleError(res, error);
  }
});

selfBuildRouter.get('/runs/:runId/patch', (req, res) => {
  try {
    const owner = ownership(res);
    return res.json({ ok: true, data: getSelfBuildCandidatePatch(owner.tenantId, owner.userId, req.params.runId) });
  } catch (error) {
    return handleError(res, error);
  }
});

selfBuildRouter.post('/runs', (req, res) => {
  try {
    const owner = ownership(res);
    const body = bodyRecord(req.body);
    const rawChanges = bodyRecord(body.operatorChanges);
    const operatorChanges = Object.fromEntries(
      Object.entries(rawChanges).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
    );
    const run = startSelfBuildRun({
      ...owner,
      objective: typeof body.objective === 'string' ? body.objective : '',
      affectedFiles: stringArray(body.affectedFiles),
      validationProfiles: stringArray(body.validationProfiles) as SelfBuildValidationProfile[],
      ...(Object.keys(operatorChanges).length > 0 ? { operatorChanges } : {}),
    });
    return res.status(202).json({ ok: true, data: run });
  } catch (error) {
    return handleError(res, error);
  }
});

selfBuildRouter.post('/runs/:runId/stop', (req, res) => {
  try {
    const owner = ownership(res);
    return res.json({ ok: true, data: stopSelfBuildRun(owner.tenantId, owner.userId, req.params.runId) });
  } catch (error) {
    return handleError(res, error);
  }
});

selfBuildRouter.post('/runs/:runId/promote', (req, res) => {
  try {
    const owner = ownership(res);
    const body = bodyRecord(req.body);
    return res.json({
      ok: true,
      data: promoteSelfBuildRun(owner.tenantId, owner.userId, req.params.runId, {
        operatorConfirmed: body.operatorConfirmed === true,
        kingmakerSignatureBase64: typeof body.kingmakerSignatureBase64 === 'string'
          ? body.kingmakerSignatureBase64
          : undefined,
      }),
    });
  } catch (error) {
    return handleError(res, error);
  }
});

selfBuildRouter.post('/runs/:runId/rollback', (req, res) => {
  try {
    const owner = ownership(res);
    const body = bodyRecord(req.body);
    return res.json({
      ok: true,
      data: rollbackPromotedSelfBuildRun(owner.tenantId, owner.userId, req.params.runId, {
        operatorConfirmed: body.operatorConfirmed === true,
        kingmakerSignatureBase64: typeof body.kingmakerSignatureBase64 === 'string'
          ? body.kingmakerSignatureBase64
          : undefined,
      }),
    });
  } catch (error) {
    return handleError(res, error);
  }
});
