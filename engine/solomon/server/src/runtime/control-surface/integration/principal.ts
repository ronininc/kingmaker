// WP5 — the per-turn principal for POST /api/conversation/turn.
//
// The PrincipalVerifier is WP1's (CS_KEYS.principal). This module only asks it, and fails closed
// when it is absent or misbehaves: the turn then carries a `none` principal whose `enforced` flag
// comes from the environment (architecture B1). With enforcement off (a headless dev/test server)
// a `none` principal keeps legacy semantics through mayCommitLegacy(); with enforcement on (the
// desktop always sets the attestation key and the nonce) it can authorize nothing.
import type { Request } from 'express';
import {
  CS_KEYS,
  ENV,
  getControlService,
  nonePrincipal,
  type Principal,
  type PrincipalVerifier,
} from '../contracts.js';

/** Principal.enforced per B1: the attestation key or the desktop nonce is configured, or SOLOMON_CS_ENFORCE=1. */
export function controlSurfaceEnforcedFromEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(String(env[ENV.voiceAttestationKey] ?? '').trim())
    || Boolean(String(env[ENV.desktopNonce] ?? '').trim())
    || env[ENV.enforce] === '1';
}

export interface TurnPrincipalInput {
  req: Request;
  tenantId: string;
  userId: string;
  mode: 'voice' | 'text';
  /** The RAW body.userText, before correctVoiceTranscript — the attestation is bound to it. */
  rawUserText: string;
}

/**
 * Resolve the principal for one conversation turn. Never throws.
 * - No verifier registered → none/no_attestation (enforced from env).
 * - Verifier throws or returns a principal for another tenant/user → none/malformed (fail closed).
 */
export function resolveTurnPrincipal(input: TurnPrincipalInput): Principal {
  const enforced = controlSurfaceEnforcedFromEnv();
  const verifier = getControlService<PrincipalVerifier>(CS_KEYS.principal);
  if (!verifier || typeof verifier.fromTurn !== 'function') {
    return nonePrincipal(input.tenantId, input.userId, 'no_attestation', enforced);
  }
  try {
    const principal = verifier.fromTurn(input);
    if (!principal || typeof principal !== 'object' || typeof principal.kind !== 'string') {
      return nonePrincipal(input.tenantId, input.userId, 'malformed', enforced);
    }
    if (principal.tenantId !== input.tenantId || principal.userId !== input.userId) {
      // A principal about someone else is never this turn's authority.
      return nonePrincipal(input.tenantId, input.userId, 'malformed', true);
    }
    // Enforcement only ever widens: the environment can switch it on even if a verifier says off.
    return enforced && !principal.enforced ? { ...principal, enforced: true } : principal;
  } catch {
    return nonePrincipal(input.tenantId, input.userId, 'no_attestation', enforced);
  }
}
