import type { Request, Response } from 'express';
import { assertTenantExists } from '../storage/tenants.js';

export const TENANT_ACCESS_DENIED = 'TENANT_ACCESS_DENIED';

export class TenantAccessDeniedError extends Error {
  readonly code = TENANT_ACCESS_DENIED;
  readonly httpStatus = 403;

  constructor(message: string) {
    super(`${TENANT_ACCESS_DENIED}: ${message}`);
    this.name = 'TenantAccessDeniedError';
  }
}

export function normalizeTenantId(value: unknown, label = 'tenantId'): string {
  const tenantId = typeof value === 'string' ? value.trim() : '';
  if (!tenantId) {
    throw new TenantAccessDeniedError(`${label} is required. I do not fall back to a shared tenant.`);
  }
  try {
    assertTenantExists(tenantId);
  } catch {
    throw new TenantAccessDeniedError(`${label} "${tenantId}" is unknown or inactive.`);
  }
  return tenantId;
}

export function optionalTenantId(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

export function requireTenantIdFromRequest(req: Request, options: {
  includeBody?: boolean;
  includeQuery?: boolean;
  sessionTenantId?: string | null;
} = {}): string {
  const candidate = (options.includeBody ? req.body?.tenantId : undefined)
    ?? (options.includeQuery ? req.query.tenantId : undefined);
  return normalizeTenantId(
    candidate
      ?? req.header('x-tenant-id')
      ?? options.sessionTenantId,
  );
}

/**
 * Bind a tenant-scoped optional-auth route to server-owned authority. An
 * authenticated request is pinned to the account's default tenant. A local
 * guest route may explicitly supply one fixed guest tenant, but the caller can
 * never switch tenants with a body, query, or header value.
 */
export function requireBoundTenantIdFromRequest(req: Request, res: Response, options: {
  includeBody?: boolean;
  includeQuery?: boolean;
  guestTenantId?: string;
} = {}): string {
  const sessionTenantId = typeof res.locals?.authSession?.account?.defaultTenantId === 'string'
    ? res.locals.authSession.account.defaultTenantId
    : undefined;
  const boundTenantId = sessionTenantId ?? options.guestTenantId;
  if (!boundTenantId) {
    throw new TenantAccessDeniedError('An authenticated tenant session is required.');
  }
  const requested = (options.includeBody ? optionalTenantId(req.body?.tenantId) : undefined)
    ?? (options.includeQuery ? optionalTenantId(req.query.tenantId) : undefined)
    ?? optionalTenantId(req.header('x-tenant-id'));
  const normalizedBound = normalizeTenantId(boundTenantId, 'bound tenant');
  if (requested && requested !== normalizedBound) {
    throw new TenantAccessDeniedError('The requested tenant does not match the server-bound tenant authority.');
  }
  return normalizedBound;
}

/**
 * The server-bound tenant for a READ that also serves shared content (the evidence wall): the same authority
 * as requireBoundTenantIdFromRequest, but a caller the server cannot bind — a guest naming a tenant that is
 * not the guest tenant, an unknown tenant — gets null instead of a 403, so it still receives the shared part
 * and none of any tenant's own content.
 */
export function boundViewerTenantIdOrNull(req: Request, res: Response, options: {
  includeBody?: boolean;
  includeQuery?: boolean;
  guestTenantId?: string;
} = {}): string | null {
  try {
    return requireBoundTenantIdFromRequest(req, res, options);
  } catch (error) {
    if (error instanceof TenantAccessDeniedError) return null;
    throw error;
  }
}

export function sendTenantAccessDenied(res: Response, error: unknown): boolean {
  if (error instanceof TenantAccessDeniedError || (error instanceof Error && error.message.includes(TENANT_ACCESS_DENIED))) {
    res.status(403).json({
      ok: false,
      error: TENANT_ACCESS_DENIED,
      message: error instanceof Error ? error.message : `${TENANT_ACCESS_DENIED}: Tenant access denied.`,
    });
    return true;
  }
  return false;
}
