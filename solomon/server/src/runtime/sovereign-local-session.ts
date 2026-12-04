import type { Request } from 'express';
import { getOwnerSovereignSession, type AuthenticatedSession } from '../storage/auth-accounts.js';
import { isDirectLocalPeer } from './local-peer.js';

// Sovereign local mode (founder doctrine: "I touch Solomon directly").
//
// On the owner's own loopback, non-public-SaaS box there is no SaaS customer wall to
// cross, so the machine owner is admitted as ROOT with no login prompt. This removes
// the UI *password* gate WITHOUT weakening governance: resolveSovereignLocalSession()
// returns a REAL ROOT session, so audit trails, permission grants,
// propose→confirm→execute, tenant isolation and the Truth Envelope all keep running
// exactly as before. It only replaces "type a password to prove you are the owner"
// with "you are already at the owner's own machine."
//
// The gate is fenced so it can never soften a hosted deployment:
//   1. It is inert until the real server process calls markSovereignLocalRuntime()
//      at startup — unit tests mount routers directly and never flip it on, so every
//      auth-enforcement test keeps seeing the normal 401 wall.
//   2. markSovereignLocalRuntime() leaves it OFF when SOLOMON_DEPLOYMENT_PROFILE is
//      "public-saas" (a hosted deploy keeps full credential auth).
//   3. markSovereignLocalRuntime() leaves it OFF when SOLOMON_REQUIRE_LOGIN=1
//      (an explicit local opt back into the password wall).
//   4. Only loopback peers are ever admitted.

let sovereignRuntimeActive = false;

/**
 * The install's login mode, from configuration alone — the ONE decision both the gate
 * (markSovereignLocalRuntime) and every piece of login copy (operator-auth LOGIN_MODE_COPY) read:
 *   sovereign-loopback  the owner at this machine is admitted with no password (the default).
 *   login-required      SOLOMON_DEPLOYMENT_PROFILE=public-saas or SOLOMON_REQUIRE_LOGIN=1.
 */
export type LoginMode = 'sovereign-loopback' | 'login-required';
export function resolveLoginMode(env: NodeJS.ProcessEnv = process.env): LoginMode {
  const publicSaas = String(env.SOLOMON_DEPLOYMENT_PROFILE ?? '').trim().toLowerCase() === 'public-saas';
  const requireLogin = String(env.SOLOMON_REQUIRE_LOGIN ?? '').trim() === '1';
  return publicSaas || requireLogin ? 'login-required' : 'sovereign-loopback';
}

export function markSovereignLocalRuntime(env: NodeJS.ProcessEnv = process.env): boolean {
  sovereignRuntimeActive = resolveLoginMode(env) === 'sovereign-loopback';
  return sovereignRuntimeActive;
}

export function sovereignLocalRuntimeActive(): boolean {
  return sovereignRuntimeActive;
}

function loopbackPeer(req: Request): boolean {
  // SEC-002: an EMPTY remoteAddress is NOT trusted as loopback (isLoopbackSocket requires an explicit
  // loopback literal). And a loopback socket is not enough on its own: Cloudflare Tunnel and
  // `tailscale serve` relay REMOTE callers to Solomon from 127.0.0.1, so a relayed request is never
  // the owner at the desk — this guards the single highest-value decision in the system.
  return isDirectLocalPeer(req);
}

export function resolveSovereignLocalSession(req: Request): AuthenticatedSession | null {
  if (!sovereignRuntimeActive) return null;
  if (!loopbackPeer(req)) return null;
  return getOwnerSovereignSession();
}
