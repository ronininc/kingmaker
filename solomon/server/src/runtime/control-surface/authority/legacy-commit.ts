// LEGACY COMMIT CLAIM (WP1). The legacy yes-lanes (pending-intent, credential-login voice command) commit on
// an AFFIRM when mayCommitLegacy(currentTurnPrincipal()) holds. For an attested OWNER voice that is not
// enough on its own: the attestation's decisionId must also be SPENT here, exactly once, through the
// registered PrincipalVerifier's replay store — otherwise one token could commit again on every request that
// carries it inside the 15 s freshness window. A missing verifier fails closed for owner voice.
//
// Typed/UI operators and unenforced/no-context callers carry no decision and keep mayCommitLegacy semantics.

import { CS_KEYS, currentTurnPrincipal, getControlService, mayCommitLegacy, type Principal, type PrincipalVerifier } from '../contracts.js';

export function claimLegacyCommit(principal: Principal | null | undefined = currentTurnPrincipal()): boolean {
  if (!mayCommitLegacy(principal)) return false;
  if (!principal || principal.kind !== 'owner_voice') return true;
  const decisionId = String(principal.decisionId ?? '').trim();
  if (!decisionId) return false;
  const verifier = getControlService<PrincipalVerifier>(CS_KEYS.principal);
  if (!verifier) return false;
  try { return verifier.consumeDecision(decisionId) === true; } catch { return false; }
}
