import type { NextFunction, Request, Response } from 'express';
import type { AuthAccountRole } from '../../../contracts/types.js';
import { traceId } from '../utils/ids.js';
import { buildDeterministicIntegrityFlags } from '../utils/deterministic-errors.js';
import {
  AUTH_APPEAL_EMAIL,
  buildAuthStatus,
  exportBannedAccountData,
  resolveAuthenticatedSession,
  revokeSession,
  type AuthenticatedSession,
} from '../storage/auth-accounts.js';
import { resolveSovereignLocalSession } from './sovereign-local-session.js';

interface AuthLocals {
  authSession?: AuthenticatedSession;
}

interface AuthenticatedRequest extends Request {
  solomonAuthSession?: AuthenticatedSession;
}

function bearerToken(req: Request): string | null {
  const auth = req.headers.authorization;
  if (!auth) return null;
  const [scheme, token] = auth.split(/\s+/, 2);
  if (scheme?.toLowerCase() !== 'bearer' || !token?.trim()) return null;
  return token.trim();
}

function authSession(res: Response): AuthenticatedSession {
  const session = (res.locals as AuthLocals).authSession;
  if (!session) {
    throw new Error('FAIL_CLOSED: Missing authenticated session.');
  }
  return session;
}

function authFailurePayload(message: string, statusCode: number, session: AuthenticatedSession | null) {
  return {
    ok: false,
    error: statusCode === 401 ? 'auth_required' : 'account_restricted',
    message,
    traceId: traceId(),
    systemMode: 'SAFE_MODE',
    integrityFlags: buildDeterministicIntegrityFlags('SAFE_MODE', ['AUTH_REQUIRED']),
    auth: buildAuthStatus(session),
  };
}

function enforceSessionState(req: Request, res: Response, session: AuthenticatedSession): Response | void {
  const bannedAllowedPath = req.path === '/export' || req.path === '/logout' || req.path.endsWith('/auth/export') || req.path.endsWith('/auth/logout');

  if (session.account.accountStatus === 'SUSPENDED') {
    revokeSession(session.sessionToken);
    return res.status(403).json({
      ...authFailurePayload(
        session.account.statusReason ?? 'This account is suspended right now.',
        403,
        session,
      ),
      restrictedState: {
        state: 'SUSPENDED',
        reason: session.account.statusReason,
        suspendedUntil: session.account.suspendedUntil,
      },
    });
  }

  if (session.account.accountStatus === 'BANNED' && !bannedAllowedPath) {
    revokeSession(session.sessionToken);
    return res.status(403).json({
      ...authFailurePayload(
        session.account.statusReason ?? 'This account is banned.',
        403,
        session,
      ),
      restrictedState: {
        state: 'BANNED',
        reason: session.account.statusReason,
        exportAvailable: session.account.exportAvailable,
        exportExpiresAt: session.account.exportExpiresAt,
        appealEmail: AUTH_APPEAL_EMAIL,
      },
    });
  }

  (res.locals as AuthLocals).authSession = session;
  (req as AuthenticatedRequest).solomonAuthSession = session;
  return undefined;
}

export function getRequestAuthenticatedSession(req: Request): AuthenticatedSession | null {
  return (req as AuthenticatedRequest).solomonAuthSession ?? null;
}

export function authSessionMiddleware(req: Request, res: Response, next: NextFunction): Response | void {
  const token = bearerToken(req);
  // Sovereign local mode admits the loopback owner as ROOT with no login; it is inert
  // in public-saas / SOLOMON_REQUIRE_LOGIN mode and in unit tests, where this stays 401.
  const session = resolveAuthenticatedSession(token) ?? resolveSovereignLocalSession(req);
  if (!session) {
    return res.status(401).json(authFailurePayload('ROOT session active or login required based on live auth status.', 401, null));
  }

  const enforced = enforceSessionState(req, res, session);
  if (enforced) return enforced;
  return next();
}

export function optionalAuthSessionMiddleware(req: Request, res: Response, next: NextFunction): Response | void {
  const token = bearerToken(req);
  // A present-but-stale token degrades to guest (never a hard 401 on an optional route).
  // In sovereign local mode the loopback owner is resolved as ROOT even with no token,
  // so optional-auth routes see the owner too — but only in the real local runtime;
  // this is inert in public-saas / SOLOMON_REQUIRE_LOGIN mode and in unit tests.
  const session = (token ? resolveAuthenticatedSession(token) : null) ?? resolveSovereignLocalSession(req);
  if (!session) {
    return next();
  }

  const enforced = enforceSessionState(req, res, session);
  if (enforced) return enforced;
  return next();
}

export function requireRoles(allowedRoles: AuthAccountRole[]) {
  return (_req: Request, res: Response, next: NextFunction): Response | void => {
    const session = authSession(res);
    if (allowedRoles.includes(session.account.role)) {
      return next();
    }
    return res.status(403).json({
      ok: false,
      error: 'forbidden',
      message: 'This area is not available for this account role.',
      traceId: traceId(),
      systemMode: 'SAFE_MODE',
      integrityFlags: buildDeterministicIntegrityFlags('SAFE_MODE', ['ROLE_RESTRICTED']),
      auth: buildAuthStatus(session),
    });
  };
}

export function getAuthenticatedSession(res: Response): AuthenticatedSession {
  return authSession(res);
}

export function buildBannedExportResponse(res: Response) {
  const session = authSession(res);
  const result = exportBannedAccountData(session.account.id);
  return {
    account: session.account,
    appealEmail: AUTH_APPEAL_EMAIL,
    ...result,
  };
}

