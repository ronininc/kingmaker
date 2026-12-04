import { Router, type Request, type Response } from 'express';
import {
  buildAuthStatus,
  createBootstrapRootAccount,
  createManagedAccount,
  getAuthBootstrapStatus,
  listAccounts,
  loginWithCredentials,
  resolveAuthenticatedSession,
  revokeSession,
  updateAccountStatus,
} from '../storage/auth-accounts.js';
import { authSessionMiddleware, buildBannedExportResponse, getAuthenticatedSession, requireRoles } from '../runtime/account-auth.js';
import { resolveSovereignLocalSession } from '../runtime/sovereign-local-session.js';
import { normalizeDeterministicError } from '../utils/deterministic-errors.js';
import { normalizeTenantId } from '../runtime/tenant-context.js';

export const authRouter = Router();

function bearerToken(req: Request): string | null {
  const auth = req.headers.authorization;
  if (!auth) return null;
  const [scheme, token] = auth.split(/\s+/, 2);
  if (scheme?.toLowerCase() !== 'bearer' || !token?.trim()) return null;
  return token.trim();
}

authRouter.get('/status', (req: Request, res: Response) => {
  // Sovereign local mode reports the loopback owner as an authenticated ROOT so the UI
  // opens straight into the full program with no password gate; inert in hosted mode.
  const session = resolveAuthenticatedSession(bearerToken(req)) ?? resolveSovereignLocalSession(req);
  return res.json({ ok: true, data: buildAuthStatus(session) });
});

authRouter.post('/bootstrap', (req: Request, res: Response) => {
  try {
    const bootstrap = getAuthBootstrapStatus();
    if (!bootstrap.bootstrapRequired) {
      return res.status(409).json({ ok: false, error: 'bootstrap_closed', message: 'A ROOT account already exists.' });
    }
    const created = createBootstrapRootAccount({
      username: String(req.body?.username ?? ''),
      email: String(req.body?.email ?? ''),
      password: String(req.body?.password ?? ''),
    });
    return res.json({
      ok: true,
      data: {
        sessionToken: created.sessionToken,
        ...buildAuthStatus(created),
      },
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

authRouter.post('/login', (req: Request, res: Response) => {
  try {
    const session = loginWithCredentials(String(req.body?.login ?? ''), String(req.body?.password ?? ''));
    return res.json({
      ok: true,
      data: {
        sessionToken: session.sessionToken,
        ...buildAuthStatus(session),
      },
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

authRouter.post('/logout', authSessionMiddleware, (req: Request, res: Response) => {
  const token = bearerToken(req);
  if (token) {
    revokeSession(token);
  }
  return res.json({ ok: true, data: { loggedOut: true } });
});

authRouter.post('/export', authSessionMiddleware, (req: Request, res: Response) => {
  try {
    const exported = buildBannedExportResponse(res);
    return res.json({ ok: true, data: exported });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

authRouter.get('/accounts', authSessionMiddleware, requireRoles(['ROOT']), (_req: Request, res: Response) => {
  return res.json({ ok: true, data: { accounts: listAccounts() } });
});

authRouter.post('/accounts', authSessionMiddleware, requireRoles(['ROOT']), (req: Request, res: Response) => {
  try {
    const actor = getAuthenticatedSession(res);
    const account = createManagedAccount({
      actorAccountId: actor.account.id,
      username: String(req.body?.username ?? ''),
      email: String(req.body?.email ?? ''),
      password: String(req.body?.password ?? ''),
      role: (String(req.body?.role ?? 'CUSTOMER').toUpperCase() as 'ROOT' | 'OWNER' | 'ADMIN' | 'OPERATOR' | 'SUPPORT' | 'CUSTOMER' | 'MERCHANT'),
      defaultTenantId: normalizeTenantId(req.body?.defaultTenantId, 'defaultTenantId'),
    });
    return res.json({ ok: true, data: { account } });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

authRouter.post('/accounts/:accountId/status', authSessionMiddleware, requireRoles(['ROOT']), (req: Request, res: Response) => {
  try {
    const actor = getAuthenticatedSession(res);
    const account = updateAccountStatus({
      actorAccountId: actor.account.id,
      targetAccountId: req.params.accountId,
      nextStatus: (String(req.body?.status ?? 'ACTIVE').toUpperCase() as 'ACTIVE' | 'SUSPENDED' | 'BANNED'),
      reason: String(req.body?.reason ?? ''),
      suspendUntil: typeof req.body?.suspendUntil === 'string' ? req.body.suspendUntil : null,
      exportWindowHours: typeof req.body?.exportWindowHours === 'number' ? req.body.exportWindowHours : undefined,
    });
    return res.json({ ok: true, data: { account } });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

