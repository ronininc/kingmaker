// Governed HTTP surface for the Claude Ads paid-media audit capability.
// Analysis is draft-only and never executes; the write lane only ever PLANS a
// change (CORPORATE approval + connector-write grant + operator confirmation are
// enforced inside the runtime). The router carries no execution authority.
import { Router, type Request, type Response } from 'express';
import {
  runPaidMediaAudit,
  planAdAccountWrite,
  generatePaidMediaOptimizationPlan,
  PAID_MEDIA_AUDIT_CONTRACT,
  PAID_MEDIA_AUDIT_SCHEMA_VERSION,
  PAID_MEDIA_AUDIT_CAPABILITY_ID,
  PAID_MEDIA_WRITE_GOVERNANCE_ACTION,
  PAID_MEDIA_WRITE_SCOPE,
  type PaidMediaAuditInput,
  type AdAccountWriteRequest,
} from '../runtime/claude-ads-audit.js';
import { requireTenantIdFromRequest } from '../runtime/tenant-context.js';
import { normalizeDeterministicError } from '../utils/deterministic-errors.js';

export const paidMediaAuditRouter = Router();

/** Session id is the requester authority in production; the body value is only a
 * fallback for the offline route proof (bare mount, no auth session). */
function resolveActorId(req: Request, res: Response): string {
  const sessionUserId = res.locals?.authSession?.account?.id;
  if (typeof sessionUserId === 'string' && sessionUserId.trim()) return sessionUserId.trim();
  const bodyUserId = req.body?.userId ?? req.body?.requestedBy;
  return typeof bodyUserId === 'string' ? bodyUserId.trim() : '';
}

function fail(res: Response, error: unknown): Response {
  const normalized = normalizeDeterministicError(error);
  return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
}

// The governance invariants this surface upholds — no side effects.
paidMediaAuditRouter.get('/contract', (_req: Request, res: Response) => {
  res.json({
    ok: true,
    data: {
      capabilityId: PAID_MEDIA_AUDIT_CAPABILITY_ID,
      schemaVersion: PAID_MEDIA_AUDIT_SCHEMA_VERSION,
      writeGovernanceAction: PAID_MEDIA_WRITE_GOVERNANCE_ACTION,
      writeScope: PAID_MEDIA_WRITE_SCOPE,
      contract: PAID_MEDIA_AUDIT_CONTRACT,
    },
  });
});

// Analysis-only DRAFT over VERIFIED metrics; unverified metrics stay unknowns.
paidMediaAuditRouter.post('/audit', (req: Request, res: Response) => {
  try {
    const tenantId = requireTenantIdFromRequest(req, { includeBody: true });
    const input: PaidMediaAuditInput = {
      tenantId,
      userId: resolveActorId(req, res),
      runId: typeof req.body?.runId === 'string' ? req.body.runId : '',
      accessMode: req.body?.accessMode,
      metrics: Array.isArray(req.body?.metrics) ? req.body.metrics : [],
      objective: req.body?.objective,
      externalConnectorReady: req.body?.externalConnectorReady === true,
    };
    return res.json({ ok: true, data: runPaidMediaAudit(input) });
  } catch (error) {
    return fail(res, error);
  }
});

// PLAN (never perform) an ad-account write. Returns exactly what still gates it.
paidMediaAuditRouter.post('/plan-write', (req: Request, res: Response) => {
  try {
    const tenantId = requireTenantIdFromRequest(req, { includeBody: true });
    const request: AdAccountWriteRequest = {
      tenantId,
      requestedBy: resolveActorId(req, res),
      accessMode: req.body?.accessMode,
      connectorId: typeof req.body?.connectorId === 'string' ? req.body.connectorId : '',
      platform: req.body?.platform,
      changeSummary: typeof req.body?.changeSummary === 'string' ? req.body.changeSummary : '',
      diffPresented: typeof req.body?.diffPresented === 'string' ? req.body.diffPresented : '',
      operatorConfirmed: req.body?.operatorConfirmed === true,
      approvedBy: typeof req.body?.approvedBy === 'string' ? req.body.approvedBy : undefined,
    };
    return res.json({ ok: true, data: planAdAccountWrite(request) });
  } catch (error) {
    return fail(res, error);
  }
});

// Optional optimization narrative — a governed proposal that fails closed with
// no local reasoner and never a hidden cloud call.
paidMediaAuditRouter.post('/optimization-plan', async (req: Request, res: Response) => {
  try {
    const tenantId = requireTenantIdFromRequest(req, { includeBody: true });
    const audit = runPaidMediaAudit({
      tenantId,
      userId: resolveActorId(req, res),
      runId: typeof req.body?.runId === 'string' ? req.body.runId : '',
      accessMode: req.body?.accessMode,
      metrics: Array.isArray(req.body?.metrics) ? req.body.metrics : [],
      objective: req.body?.objective,
      externalConnectorReady: req.body?.externalConnectorReady === true,
    });
    const plan = await generatePaidMediaOptimizationPlan(audit);
    return res.json({ ok: true, data: { audit, plan } });
  } catch (error) {
    return fail(res, error);
  }
});
