import type { Request } from 'express';
import type { AuthAccountRole } from '../../../contracts/types.js';
import type { ResponseContext } from './personality/solomon-personality.js';
import { getRequestAuthenticatedSession } from './account-auth.js';

// Turn identity + tier authority.
//
// The personality tier ceiling (private_operator keeps the operator's full saved
// level; public_channel clamps to the public maximum) MUST be decided by the
// AUTHENTICATED session attached upstream by optionalAuthSessionMiddleware — never by
// a value in the request body. The old gate read `body.userId === 'guest-customer'`,
// so any request that simply omitted that field, or sent any other string, was served
// as private_operator: a forged body label lifted its own tier and unclamped the
// personality layer. That is the root this closes.
//
// Rules:
//   • A real session present → tier is derived from its ROLE, and the identity LABEL
//     is the account id (the sovereign loopback owner resolves to a ROOT session, so a
//     loopback turn is private_operator regardless of what the body claims).
//   • No session (public-SaaS guest, a stale token degraded to guest, or a unit-test
//     mount that never marks the sovereign runtime) → the body userId is a LABEL only,
//     never tier authority, and the turn stays a public channel. This is why the fix is
//     inert in public-SaaS: with no sovereign session the guest fallback is preserved.
//
// Only the operator-class roles run at the private ceiling. A logged-in customer or
// merchant on a hosted deploy is still a public channel — being signed in is not the
// same as being the operator whose own tone setting applies.
const PRIVATE_OPERATOR_ROLES: ReadonlySet<AuthAccountRole> = new Set<AuthAccountRole>([
  'ROOT',
  'OWNER',
  'ADMIN',
  'OPERATOR',
]);

export interface ResolvedTurnIdentity {
  /** Account id when a real authenticated session is attached; null otherwise, in which
   *  case the caller keeps its own body/default label (this helper never invents one). */
  accountId: string | null;
  /** Personality tier ceiling, derived from the AUTHENTICATED session — never the body. */
  personalityContext: ResponseContext;
  /** True when the tier was set by a real session rather than the public-channel fallback. */
  sessionAuthoritative: boolean;
  /** The session's account role (the sovereign loopback owner is ROOT); null with no session. */
  role: AuthAccountRole | null;
}

/**
 * Resolve the turn's identity and personality tier from the ROOT session (attached by
 * optionalAuthSessionMiddleware), independent of anything in the request body.
 */
export function resolveTurnIdentity(req: Request): ResolvedTurnIdentity {
  const session = getRequestAuthenticatedSession(req);
  if (!session) {
    // Public channel is the fail-safe: an unauthenticated caller can never talk its way
    // up to the operator's private tier through a body field.
    return { accountId: null, personalityContext: 'public_channel', sessionAuthoritative: false, role: null };
  }
  return {
    accountId: session.account.id,
    personalityContext: PRIVATE_OPERATOR_ROLES.has(session.account.role) ? 'private_operator' : 'public_channel',
    sessionAuthoritative: true,
    role: session.account.role,
  };
}
