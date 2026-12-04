// APPROVAL IDENTITY — who is actually asking, established rather than accepted.
//
// The execution approve route previously read the approver from the request body
// and defaulted it to the literal string 'operator', so an empty unauthenticated
// POST recorded a forged human approval. This resolves it from the same
// authenticated session the rest of the runtime uses, and returns null when it
// cannot — a null the caller must handle is safer than a plausible default
// nobody notices.
//
// ── THE FIELDS ARE READ FROM THE REAL SHAPE, WHICH WAS NOT OBVIOUS ───────────
//
// The first version of this file read session.userId ?? session.accountId ??
// session.email. NONE of those exist. AuthenticatedSession is
// { sessionId, sessionToken, expiresAt, account }, and the identity lives on
// account.{username,email,id}.
//
// It type-checked because the reads were cast, and it failed CLOSED — every
// approval refused as unauthenticated, so nothing unsafe could happen. But
// nothing safe could happen either: the gate would have been permanently shut
// while looking like correct governance.
//
// That is the failure mode worth naming. FAIL-CLOSED HIDES ITS OWN DEFECTS. A
// gate that refuses everything and a gate that works both look like a gate that
// refuses what it should. Only an end-to-end test with a real session token can
// tell them apart, which is exactly why one was asked for.

import type { Request } from 'express';
import { resolveAuthenticatedSession, getOwnerSovereignSession } from '../storage/auth-accounts.js';
import type { AuthenticatedSession } from '../storage/auth-accounts.js';
import type { ApprovalIdentity } from '../execution/execution-approval-gate.js';
import { isDirectLocalPeer } from './local-peer.js';
import { TenantAccessDeniedError } from './tenant-context.js';
import { LOCAL_PRIMARY_TENANT } from './tenant-constants.js';

function bearer(req: Request): string | null {
  const header = String(req.headers?.authorization ?? '');
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (match?.[1]?.trim()) return match[1].trim();
  // The desktop shell carries the session on a cookie rather than a header.
  const cookie = String(req.headers?.cookie ?? '');
  return /(?:^|;\s*)solomon_session=([^;]+)/.exec(cookie)?.[1]?.trim() || null;
}

function isLoopback(req: Request): boolean {
  // The kernel peer, never req.ip (trust-proxy could make that a client-supplied header), and never a
  // relayed request (a tunnel re-opens remote callers from 127.0.0.1).
  return isDirectLocalPeer(req);
}

/** The stable identity of an account, preferring what stays readable in an audit. */
export function identityFromSession(
  session: AuthenticatedSession | null,
  method: ApprovalIdentity['authMethod'],
): ApprovalIdentity | null {
  const account = session?.account;
  if (!account) return null;
  // username first: an audit read a year from now is more useful with a name than
  // an opaque id.
  const approverId = String(account.username ?? account.email ?? account.id ?? '').trim();
  if (!approverId) return null;
  // A suspended or banned account is not a valid approver whatever its session
  // says — the session may predate the suspension.
  if (account.accountStatus && account.accountStatus !== 'ACTIVE') return null;
  return { approverId, authMethod: method };
}

/**
 * The authenticated session the approver is acting under, with the method that
 * established it. Identity AND tenant are both derived from this one resolution,
 * so the tenant a caller is checked against can never diverge from the identity
 * that is recorded as approved_by / executed_by.
 */
function resolveApprovalSession(
  req: Request,
): { session: AuthenticatedSession; method: ApprovalIdentity['authMethod'] } | null {
  const fromToken = resolveAuthenticatedSession(bearer(req));
  if (fromToken && identityFromSession(fromToken, 'SESSION')) return { session: fromToken, method: 'SESSION' };

  // SOVEREIGN LOCAL. On a loopback box the owner is admitted as ROOT without a
  // login — a deliberate, already-fenced property of this runtime. It is still a
  // REAL identity resolved from the account store rather than a default string,
  // and it is offered only to a loopback caller.
  if (isLoopback(req)) {
    const owner = getOwnerSovereignSession();
    if (owner && identityFromSession(owner, 'ROOT_LOCAL')) return { session: owner, method: 'ROOT_LOCAL' };
  }
  return null;
}

/**
 * Resolve the approver, or null. Never falls back to a name from the body — that
 * fallback is the defect this exists to close.
 */
export function resolveApprovalIdentity(req: Request): ApprovalIdentity | null {
  const resolved = resolveApprovalSession(req);
  return resolved ? identityFromSession(resolved.session, resolved.method) : null;
}

export interface ApprovalTenantBinding {
  identity: ApprovalIdentity;
  /** The tenant this authenticated identity actually belongs to (its home tenant). */
  tenantId: string;
  /** The account role, so the operator plane (ROOT/OWNER/…) can be told from a tenant-bound customer. */
  role: string;
}

/**
 * The tenant and role the approver actually belongs to, resolved from the SAME
 * authenticated session that stamps approved_by / executed_by.
 *
 * The execution routes take the tenant they act on from an attacker-controllable
 * x-tenant-id header. This is what a caller must be checked AGAINST: without it a
 * real, authenticated identity from one tenant can be recorded as the approver or
 * executor on ANOTHER tenant's plan simply by changing the header. Returning the
 * binding here (rather than re-deriving the session in the route) keeps the check
 * pinned to the exact identity being recorded — including the cookie-only desktop
 * session that the bearer-only optional-auth middleware never puts on res.locals.
 */
export function resolveApprovalTenant(req: Request): ApprovalTenantBinding | null {
  const resolved = resolveApprovalSession(req);
  if (!resolved) return null;
  const identity = identityFromSession(resolved.session, resolved.method);
  if (!identity) return null;
  return {
    identity,
    tenantId: String(resolved.session.account.defaultTenantId ?? '').trim(),
    role: String(resolved.session.account.role ?? '').trim(),
  };
}

/**
 * The tenant an optional-auth route acts in, bound to the SAME authenticated session that stamps the approver /
 * actor (resolveApprovalTenant — bearer, the desktop cookie, or the sovereign loopback owner). A caller with no
 * session is the local single-operator tenant (the guest tenant, as on /api/twin/intent). The x-tenant-id header
 * (and, when the route opts in, a body or query tenantId) is NEVER trusted: naming any tenant other than the bound
 * one is refused with TENANT_ACCESS_DENIED (403) rather than silently switching tenants — the same refusal
 * requireBoundTenantIdFromRequest gives /api/twin/intent. Naming the bound tenant itself is harmless and allowed.
 */
export function requireSessionBoundTenant(req: Request, options: { includeBody?: boolean; includeQuery?: boolean } = {}): string {
  const bound = resolveApprovalTenant(req)?.tenantId?.trim() || LOCAL_PRIMARY_TENANT;
  const named: unknown[] = [req.headers?.['x-tenant-id']];
  if (options.includeBody) named.push((req.body as Record<string, unknown> | undefined)?.tenantId);
  if (options.includeQuery) named.push((req.query as Record<string, unknown> | undefined)?.tenantId);
  for (const value of named) {
    if (value === undefined || value === null) continue;
    // A non-string (a repeated header array, a body object) is never a tenant we can compare — refuse it.
    const text = typeof value === 'string' ? value.trim() : null;
    if (text === '') continue;
    if (text !== bound) {
      throw new TenantAccessDeniedError('The requested tenant does not match the tenant of the authenticated session.');
    }
  }
  return bound;
}
