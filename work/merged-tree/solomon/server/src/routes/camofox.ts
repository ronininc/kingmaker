// Governed HTTP surface for the camofox browser-capture (evidence) adapter.
// Capture fails closed unless the operator approved it and the target is a public
// URL; it bypasses no third-party security and never fabricates a capture. The
// disclosure and prohibited-capability list are exposed for auditability.
import { Router, type Request, type Response } from 'express';
import {
  captureWithCamofox,
  CAMOFOX_ADAPTER_ID,
  CAMOFOX_CONTRACT_SCHEMA_VERSION,
  CAMOFOX_CAPTURE_CONTRACT,
  CAMOFOX_DISCLOSURE,
  CAMOFOX_PROHIBITED_CAPABILITIES,
  type CamofoxCaptureRequest,
} from '../runtime/camofox/camofox-adapter.js';
import { requireTenantIdFromRequest } from '../runtime/tenant-context.js';
import { normalizeDeterministicError } from '../utils/deterministic-errors.js';

export const camofoxRouter = Router();

function resolveActorId(req: Request, res: Response): string {
  const sessionUserId = res.locals?.authSession?.account?.id;
  if (typeof sessionUserId === 'string' && sessionUserId.trim()) return sessionUserId.trim();
  const bodyUserId = req.body?.userId;
  return typeof bodyUserId === 'string' ? bodyUserId.trim() : '';
}

function fail(res: Response, error: unknown): Response {
  const normalized = normalizeDeterministicError(error);
  return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
}

camofoxRouter.get('/contract', (_req: Request, res: Response) => {
  res.json({
    ok: true,
    data: {
      adapterId: CAMOFOX_ADAPTER_ID,
      schemaVersion: CAMOFOX_CONTRACT_SCHEMA_VERSION,
      contract: CAMOFOX_CAPTURE_CONTRACT,
      disclosure: CAMOFOX_DISCLOSURE,
      prohibitedCapabilities: CAMOFOX_PROHIBITED_CAPABILITIES,
    },
  });
});

// Governed capture. BLOCKED unless the operator approved it and the target is a
// public URL; a truthful BLOCKED verdict is a valid governed outcome (HTTP 200).
camofoxRouter.post('/capture', async (req: Request, res: Response) => {
  try {
    const tenantId = requireTenantIdFromRequest(req, { includeBody: true });
    const request: CamofoxCaptureRequest = {
      url: typeof req.body?.url === 'string' ? req.body.url : '',
      tenantId,
      userId: resolveActorId(req, res),
      purpose: typeof req.body?.purpose === 'string' ? req.body.purpose : '',
      operatorApproved: req.body?.operatorApproved === true,
      maxFileSizeBytes: typeof req.body?.maxFileSizeBytes === 'number' ? req.body.maxFileSizeBytes : undefined,
    };
    return res.json({ ok: true, data: await captureWithCamofox(request) });
  } catch (error) {
    return fail(res, error);
  }
});
