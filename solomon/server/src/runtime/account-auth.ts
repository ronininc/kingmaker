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
  getOwnerSovereignSession,
  type AuthenticatedSession,
} from '../storage/auth-accounts.js';
import { resolveLoginMode, resolveSovereignLocalSession } from './sovereign-local-session.js';
import { headlessRuntime, isHeadlessOwnerConsoleRequest, OWNER_CONSOLE_REQUIRED } from './headless-owner-console.js';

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

/**
 * Owner-only routes (headless-owner-console.ts). The window app: `windowMiddleware`, exactly as before.
 * Headless (SOLOMON_HEADLESS=1): the owner console's launch nonce from a direct local peer is the local owner
 * (the primary ROOT account, its own tenant); in a login-required install a real signed-in session still goes
 * through `windowMiddleware`; every other caller (any loopback program without the nonce, any remote peer)
 * gets 403 owner_console_required.
 */
export function ownerConsoleOr(windowMiddleware: (req: Request, res: Response, next: NextFunction) => Response | void) {
  return (req: Request, res: Response, next: NextFunction): Response | void => {
    if (!headlessRuntime()) return windowMiddleware(req, res, next);
    if (isHeadlessOwnerConsoleRequest(req)) {
      const owner = getOwnerSovereignSession();
      if (!owner) return res.status(401).json(authFailurePayload('The local owner account is not available.', 401, null));
      const enforced = enforceSessionState(req, res, owner);
      if (enforced) return enforced;
      return next();
    }
    // Sovereign loopback mode: any local program can mint itself a signed session, so only the nonce is proof.
    if (resolveLoginMode() === 'login-required' && bearerToken(req)) return windowMiddleware(req, res, next);
    return res.status(403).json({
      ok: false,
      error: OWNER_CONSOLE_REQUIRED,
      message: "This is the owner's. With no window, only the owner's console can use it (the Kingmaker console, or a local owner CLI holding this launch's owner secret).",
      traceId: traceId(),
      systemMode: 'SAFE_MODE',
      integrityFlags: buildDeterministicIntegrityFlags('SAFE_MODE', ['ROLE_RESTRICTED']),
    });
  };
}

/** /api/vault, /api/cli-anything, …: the owner console headless, a session otherwise. */
export const ownerAuthSessionMiddleware = ownerConsoleOr(authSessionMiddleware);
/** /api/key-handoff: the owner console headless; the window app keeps optional auth (its shell routes carry their own token). */
export const ownerOptionalAuthSessionMiddleware = ownerConsoleOr(optionalAuthSessionMiddleware);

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

