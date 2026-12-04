// CAPABILITY ACTIVATION — what the owner's confirmed tap does.
//
// The activation request (routes/capability-search.ts) proposes a RED action on the control surface, and
// the owner confirms it with the two-word challenge. This continuation is what that confirmation runs, and
// it is the only thing in the capability search that turns a capability on: it approves the capability's
// STAGED Vault entry AS THE OWNER, through the same governed Vault transition the Vault route uses (a
// distinct approver from the build worker, audited on the hash chain).
//
// It activates nothing, and says why, when: the principal cannot authorize; the proposal's arguments are
// malformed; no capability-search proposal exists for that exact commit; or the sandboxed build has not
// reached the Vault yet.

import { appendAuditEvent, getGovernanceStorage } from '../storage/db.js';
import type { ApprovalIdentity } from '../execution/execution-approval-gate.js';
import { getSharedVault, type VaultStore } from './capability-vault.js';
import { canAuthorize, type ActionProposal, type ContinuationResult, type Principal } from './control-surface/contracts.js';
import { CAPABILITY_SEARCH_AUDIT, CAPABILITY_SEARCH_ENTITY } from './github-capability-contracts.js';
import { getKingmakerLifecycle, transitionLifecycleVaultEntry } from './kingmaker-lifecycle-join.js';
import { createFileOpenDev } from './open-dev-hall-of-fame.js';

/** The control-surface origin the activation request proposes under; this continuation is registered for it. */
export const CAPABILITY_ACTIVATION_ORIGIN = 'capability-activation';

const COMMIT_SHA = /^[0-9a-f]{40}$/;

export interface CapabilityActivationDeps {
  vault?: VaultStore;
}

/** The approver identity the owner's verified principal stands for. Only a principal that can authorize has one. */
export function approverForPrincipal(principal: Principal | null | undefined): ApprovalIdentity | null {
  if (!principal || !canAuthorize(principal) || !principal.userId.trim()) return null;
  return { approverId: principal.userId, authMethod: principal.kind === 'owner_voice' ? 'SIGNED_TOKEN' : 'SESSION' };
}

function lifecycleForCommit(tenantId: string, gapKey: string, pinnedSha: string): string | null {
  const rows = getGovernanceStorage().read('capabilityActivationProposal', (db) => db.prepare(`
    SELECT payloadJson FROM governed_mutation_events
    WHERE tenantId = ? AND mutationType = ? AND entityId = ?
    ORDER BY sequence DESC
  `).all(tenantId, CAPABILITY_SEARCH_AUDIT.proposal, gapKey) as Array<{ payloadJson: string }>);
  for (const row of rows) {
    try {
      const payload = JSON.parse(row.payloadJson) as { candidate?: { pinnedSha?: string }; lifecycleId?: string };
      if (payload.candidate?.pinnedSha === pinnedSha && payload.lifecycleId) return payload.lifecycleId;
    } catch {
      continue;
    }
  }
  return null;
}

export async function capabilityActivationContinuation(
  proposal: ActionProposal,
  approvalId: string,
  principal: Principal,
  deps: CapabilityActivationDeps = {},
): Promise<ContinuationResult> {
  const args = (proposal.toolCall?.args ?? {}) as Record<string, unknown>;
  const gapKey = typeof args.gapKey === 'string' ? args.gapKey : '';
  const fullName = typeof args.fullName === 'string' ? args.fullName : '';
  const pinnedSha = typeof args.pinnedSha === 'string' ? args.pinnedSha : '';
  const tenantId = proposal.tenantId;

  const record = (outcome: string, extra: Record<string, unknown> = {}): void => {
    try {
      appendAuditEvent({
        tenantId, userId: principal?.userId || proposal.userId || 'operator',
        mutationType: CAPABILITY_SEARCH_AUDIT.activationRequested, entityType: CAPABILITY_SEARCH_ENTITY, entityId: fullName || gapKey || 'unknown',
        operation: CAPABILITY_SEARCH_AUDIT.activationRequested,
        payload: { gapKey, fullName, pinnedSha, proposalId: proposal.proposalId, approvalId, outcome, ...extra },
      });
    } catch { /* the Vault transition carries its own audit row */ }
  };
  const refuse = (outcome: string, spoken: string): ContinuationResult => {
    record(outcome);
    return { spoken, status: 'REFUSED', verified: false, data: { activated: false, outcome } };
  };

  const identity = approverForPrincipal(principal);
  if (!identity) return refuse('PRINCIPAL_CANNOT_AUTHORIZE', 'Nothing was activated: that confirmation did not come from you.');
  if (!gapKey || !fullName || !COMMIT_SHA.test(pinnedSha)) return refuse('MALFORMED_PROPOSAL', 'Nothing was activated: the activation request was incomplete.');

  const lifecycleId = lifecycleForCommit(tenantId, gapKey, pinnedSha);
  if (!lifecycleId) return refuse('NO_PROPOSAL_FOR_COMMIT', `Nothing was activated: there is no proposal for ${fullName} at ${pinnedSha.slice(0, 7)}.`);
  const lifecycle = getKingmakerLifecycle({ tenantId, lifecycleId });
  if (!lifecycle?.vaultId) {
    return refuse('NOT_IN_VAULT_YET', `Nothing was activated yet: the sandboxed build of ${fullName} has not reached the Vault.`);
  }

  const outcome = transitionLifecycleVaultEntry({
    vault: deps.vault ?? getSharedVault(),
    vaultId: lifecycle.vaultId,
    action: 'approve',
    identity,
    openDev: createFileOpenDev(),
    fallbackTenantId: tenantId,
    actingTenantId: tenantId,
  });
  if (!outcome.result.ok) {
    return refuse(`VAULT_${outcome.result.code}`, `Nothing was activated: the Vault refused it (${outcome.result.reason}).`);
  }
  record('ACTIVATED', { lifecycleId, vaultId: lifecycle.vaultId, vaultAuditEventId: outcome.auditEventId });
  return {
    spoken: `${fullName} is approved in the Vault at ${pinnedSha.slice(0, 7)}.`,
    status: 'EXECUTED',
    verified: true,
    data: { activated: true, lifecycleId, vaultId: lifecycle.vaultId, vaultStatus: outcome.result.entry.status },
  };
}
