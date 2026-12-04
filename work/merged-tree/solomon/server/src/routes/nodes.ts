import { Router, type Request, type Response } from 'express';
import { executeNodePack, installNodePack, listInstalledNodes } from '../runtime/node-packs.js';
import { hasDownloadableNodes } from '../runtime/edition-profile.js';
import { getAuthenticatedSession } from '../runtime/account-auth.js';
import { normalizeDeterministicError } from '../utils/deterministic-errors.js';
import { normalizeTenantId, requireTenantIdFromRequest } from '../runtime/tenant-context.js';

export const nodesRouter = Router();

function assertRootSession(res: Response): void {
  const session = getAuthenticatedSession(res);
  if (session.account.role !== 'ROOT') {
    throw new Error('FAIL_CLOSED: Downloadable node management requires ROOT authority.');
  }
}

nodesRouter.use((_req: Request, res: Response, next) => {
  if (!hasDownloadableNodes()) {
    return res.status(404).json({
      ok: false,
      error: 'FABRICATION_EDITION_NODE_PACKS_UNAVAILABLE',
      message: 'Downloadable node packs are not available in Fabrication Edition.',
    });
  }
  return next();
});

nodesRouter.get('/', (_req: Request, res: Response) => {
  try {
    return res.json({ ok: true, data: listInstalledNodes() });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

nodesRouter.post('/install', async (req: Request, res: Response) => {
  try {
    assertRootSession(res);
    const session = getAuthenticatedSession(res);
    const body = (req.body ?? {}) as { manifestPath?: string; downloadUrl?: string };
    return res.json({
      ok: true,
      data: await installNodePack({
        ...body,
        tenantId: session.account.defaultTenantId,
        userId: session.account.id,
        role: session.account.role,
      }),
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

nodesRouter.post('/execute', async (req: Request, res: Response) => {
  try {
    const session = (() => {
      try {
        return getAuthenticatedSession(res);
      } catch {
        return null;
      }
    })();
    const body = (req.body ?? {}) as {
      tenantId?: string;
      userId?: string;
      nodeId?: string;
      capability?: string;
      input?: Record<string, unknown>;
    };
    return res.json({
      ok: true,
      data: await executeNodePack({
        tenantId: body.tenantId?.trim()
          ? normalizeTenantId(body.tenantId)
          : session?.account.defaultTenantId
            ? normalizeTenantId(session.account.defaultTenantId)
            : requireTenantIdFromRequest(req, { includeBody: true }),
        userId: body.userId?.trim() || session?.account.id || 'root-node-execution',
        nodeId: body.nodeId?.trim() || '',
        capability: body.capability?.trim() || '',
        input: body.input ?? {},
        promptOrigin: body.input && typeof body.input === 'object' && (body.input as Record<string, unknown>).promptOrigin === 'voice' ? 'voice' : 'typed',
        surfaceOrigin: body.input && typeof body.input === 'object' && typeof (body.input as Record<string, unknown>).surfaceOrigin === 'string'
          ? String((body.input as Record<string, unknown>).surfaceOrigin)
          : 'node_capability_surface',
        role: session?.account.role ?? null,
      }),
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

