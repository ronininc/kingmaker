import { logger } from '../utils/logging.js';

// ── CREDENTIAL-ACCESS GATE ───────────────────────────────────────────────────────
// Encodes the operator's exact governance model for using vault credentials:
//
//   ONE approval gate  →  PERSISTENT complete access, CONTINGENT on the
//   determinism/authority proof (the accuracy gate). After that, the ongoing
//   authority gate is ACTION-BASED: Solomon ALWAYS confirms vocally BEFORE acting,
//   and accepts barge-ins for updates at any time.
//
// So there are two layers, both fail-closed:
//   1. ACCESS: a one-time operator approval grants access. It becomes PERSISTENT for
//      the session ONLY once the determinism proof is satisfied. Until then, each use
//      needs its own fresh per-use approval.
//   2. ACTION: every action requires an explicit confirmation (the vocal "yes"). No
//      confirmation → refused, regardless of access state.
//
// This gate is the policy layer that WRAPS the credential vault's injection lane. It
// never touches secret material.

export type VaultApprovalAuthMethod = 'VOCAL' | 'SESSION' | 'ROOT_LOCAL' | 'SIGNED_TOKEN';

interface VaultAccessGrant {
  tenantId: string;
  userId: string;
  approvalId: string;
  authMethod: VaultApprovalAuthMethod;
  grantedAt: string;
}

// Session-scoped grants (re-approve per runtime session — more conservative than a
// standing on-disk grant). Keyed by tenant:user.
const grants = new Map<string, VaultAccessGrant>();
// Per-use approvals consumed exactly once when persistent access is not yet active.
const oneTimeApprovals = new Map<string, { tenantId: string; userId: string; createdAt: string }>();

function grantKey(tenantId: string, userId: string): string { return `${tenantId}::${userId}`; }
function nowIso(): string { return new Date().toISOString(); }

// The determinism/authority proof is pluggable so the real accuracy gate can be wired
// in. Default is FAIL-CLOSED: no proof ⇒ access is never persistent (per-use only).
let authorityProofResolver: (tenantId: string) => boolean = (_tenantId: string) => {
  return (process.env.SOLOMON_VAULT_AUTHORITY_PROVEN ?? '').trim() === '1';
};
export function setVaultAuthorityProofResolver(resolver: (tenantId: string) => boolean): void {
  authorityProofResolver = resolver;
}
export function isDeterminismProofSatisfied(tenantId: string): boolean {
  try { return authorityProofResolver(tenantId) === true; } catch { return false; }
}

/** The operator's one approval gate. Records the grant; it only becomes PERSISTENT once
 *  the determinism proof is satisfied (checked at use time). Never carries a secret. */
export function grantVaultAccess(input: { tenantId: string; userId: string; approvalId: string; authMethod: VaultApprovalAuthMethod }): VaultAccessGrant {
  if (!input.tenantId?.trim() || !input.userId?.trim()) throw new Error('VAULT_ACCESS_GRANT_REQUIRES_IDENTITY');
  if (!input.approvalId?.trim()) throw new Error('VAULT_ACCESS_GRANT_REQUIRES_APPROVAL_ID');
  const grant: VaultAccessGrant = { tenantId: input.tenantId, userId: input.userId, approvalId: input.approvalId, authMethod: input.authMethod, grantedAt: nowIso() };
  grants.set(grantKey(input.tenantId, input.userId), grant);
  logger.audit('credential-access-gate', 'Vault access granted', { tenantId: input.tenantId, userId: input.userId, approvalId: input.approvalId, authMethod: input.authMethod });
  return grant;
}

/** Register a single-use approval for one upcoming action, used when persistent access
 *  is not yet active (determinism proof unmet). Consumed once. */
export function registerOneTimeApproval(input: { tenantId: string; userId: string; approvalId: string }): void {
  if (!input.approvalId?.trim()) throw new Error('ONE_TIME_APPROVAL_REQUIRES_ID');
  oneTimeApprovals.set(input.approvalId, { tenantId: input.tenantId, userId: input.userId, createdAt: nowIso() });
}

export function revokeVaultAccess(input: { tenantId: string; userId: string; reason: string }): void {
  grants.delete(grantKey(input.tenantId, input.userId));
  logger.audit('credential-access-gate', 'Vault access revoked', { tenantId: input.tenantId, userId: input.userId, reason: input.reason });
}

/** True when the operator has approved AND the determinism proof is satisfied — the only
 *  condition under which access is persistent (no per-use approval needed per action). */
export function isPersistentAccessActive(tenantId: string, userId: string): boolean {
  return grants.has(grantKey(tenantId, userId)) && isDeterminismProofSatisfied(tenantId);
}

export interface VaultActionDecision {
  allowed: boolean;
  mode: 'PERSISTENT' | 'PER_USE' | 'DENIED';
  reason: string;
}

/** THE GATE. Throws unless the action is allowed under the operator's model. Returns the
 *  decision (for audit) when allowed. Never touches secret material.
 *
 *  - `actionConfirmed` is the per-action vocal "yes" — ALWAYS required.
 *  - If persistent access is active (approval + determinism proof) → confirmation alone
 *    is enough. Otherwise a fresh single-use `approvalId` must be present and is consumed.
 */
export function assertVaultActionAllowed(input: {
  tenantId: string; userId: string; service: string; action: string;
  actionConfirmed: boolean; approvalId?: string;
}): VaultActionDecision {
  const { tenantId, userId, service, action } = input;
  // Layer 2 first: no vocal confirmation → refuse, whatever the access state.
  if (input.actionConfirmed !== true) {
    logger.audit('credential-access-gate', 'Vault action refused: unconfirmed', { tenantId, userId, service, action });
    throw new Error('VAULT_ACTION_CONFIRMATION_REQUIRED: Solomon must confirm this action (vocal yes) before acting.');
  }

  // Layer 1: persistent access (approval + determinism proof) needs no per-use approval.
  if (isPersistentAccessActive(tenantId, userId)) {
    const decision: VaultActionDecision = { allowed: true, mode: 'PERSISTENT', reason: 'Persistent access active (approved + determinism proof satisfied).' };
    logger.audit('credential-access-gate', 'Vault action allowed (persistent)', { tenantId, userId, service, action });
    return decision;
  }

  // Otherwise a fresh single-use approval is required for THIS action, consumed once.
  const approvalId = input.approvalId?.trim();
  const oneTime = approvalId ? oneTimeApprovals.get(approvalId) : undefined;
  if (approvalId && oneTime && oneTime.tenantId === tenantId && oneTime.userId === userId) {
    oneTimeApprovals.delete(approvalId); // consume
    const decision: VaultActionDecision = { allowed: true, mode: 'PER_USE', reason: 'Single-use approval consumed (determinism proof not yet satisfied).' };
    logger.audit('credential-access-gate', 'Vault action allowed (per-use)', { tenantId, userId, service, action, approvalId });
    return decision;
  }

  logger.audit('credential-access-gate', 'Vault action refused: no active approval', { tenantId, userId, service, action });
  throw new Error('VAULT_ACCESS_APPROVAL_REQUIRED: No persistent access (determinism proof unmet) and no valid single-use approval for this action.');
}

/** Test-only: clear all gate state + restore the default fail-closed proof resolver. */
export function __resetCredentialGateForTests(): void {
  grants.clear();
  oneTimeApprovals.clear();
  authorityProofResolver = (_tenantId: string) => (process.env.SOLOMON_VAULT_AUTHORITY_PROVEN ?? '').trim() === '1';
}
