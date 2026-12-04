// FAKE AUTHORITY SPINE (test double for the WP1 sibling package). WP3 is built in parallel against the
// frozen cs-v2 contract, so its proofs register these fakes through the REAL registry
// (registerControlService / CS_KEYS) instead of importing WP1's files. The fakes implement the
// contract's semantics that WP3 relies on, and nothing more:
//   - principal: an `x-test-principal` header picks operator_typed / local_process / none;
//   - effect: raise-only max(descriptor floor, provider.classifyCall);
//   - broker: propose -> PROPOSED (non-READ) with a stored proposal; confirmById (operator_typed only)
//     mints a single-use approval bound to {proposalId, toolId, argsHash} and runs the registered
//     continuation for the proposal's origin EXACTLY once; consumeApproval is single use.
import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import {
  CS_KEYS, argsHashOf, canAuthorize, canPropose, listToolProviders, maxTier, registerControlService,
  type ActionBroker, type ActionProposal, type EffectModel, type EffectVerdict, type Principal, type PrincipalVerifier,
  type ProposalContinuation, type ProposeDecision, type ReplyResult, type ToolCall, type ToolDescriptor,
} from '../../server/src/runtime/control-surface/contracts.js';

export function principal(kind: Principal['kind'], tenantId = 'primary', userId = 'owner-1'): Principal {
  return {
    kind, tenantId, userId, enforced: true, decisionId: null, utteranceId: null, transcriptSha256: null,
    similarity: null, speechMs: null, capturedDuringNarration: false,
    reason: kind === 'operator_typed' ? 'desktop_nonce' : kind === 'local_process' ? 'local_process' : 'no_attestation',
    verifiedAt: new Date().toISOString(),
  };
}

export class FakeVerifier implements PrincipalVerifier {
  fromTurn(): Principal { return principal('none'); }
  fromHttpRequest(req: Request, ids: { tenantId: string; userId: string }): Principal {
    const kind = String(req.header('x-test-principal') ?? '');
    if (kind === 'operator') return principal('operator_typed', ids.tenantId, ids.userId);
    if (kind === 'local') return principal('local_process', ids.tenantId, ids.userId);
    return principal('none', ids.tenantId, ids.userId);
  }
  consumeDecision(): boolean { return true; }
}

export class FakeEffect implements EffectModel {
  classify(descriptor: ToolDescriptor, call: ToolCall): EffectVerdict {
    const provider = listToolProviders().find((p) => p.providerId === descriptor.providerId);
    const hint = provider?.classifyCall?.(call, descriptor);
    const tier = maxTier(descriptor.riskTier, hint?.tier ?? 'READ');
    return { tier, reasons: hint?.reasons ?? [], reversible: descriptor.reversible, externalWrite: descriptor.externalWrite, movesMoney: descriptor.movesMoney, actionClass: descriptor.actionClass };
  }
}

interface Approval { approvalId: string; tenantId: string; toolId: string; argsHash: string; used: boolean; expiresAt: number }

export class FakeBroker implements ActionBroker {
  readonly proposals = new Map<string, ActionProposal>();
  readonly approvals = new Map<string, Approval>();
  readonly continuations = new Map<string, ProposalContinuation>();
  readonly outcomes: Array<{ proposalId: string | null; status: string; verified: boolean }> = [];
  async propose(input: Parameters<ActionBroker['propose']>[0]): Promise<ProposeDecision> {
    if (input.verdict.tier === 'PROHIBITED') return { kind: 'REFUSED', reason: 'prohibited', spoken: 'I never do that; you have to.' };
    if (input.verdict.tier === 'READ') return { kind: 'AUTO_APPROVED', approvalId: this.mint(input.tenantId, input.toolCall), reason: 'read' };
    if (!canPropose(input.requester)) return { kind: 'NEEDS_OWNER', spoken: "I can only do that for my owner's verified voice. Say it again, or type it." };
    const proposal: ActionProposal = {
      proposalId: `prop_${randomUUID()}`, tenantId: input.tenantId, userId: input.userId, conversationId: input.conversationId,
      origin: input.origin, runId: input.runId ?? null, toolCall: input.toolCall, argsHash: argsHashOf(input.toolCall),
      riskTier: input.verdict.tier, actionClass: input.verdict.actionClass, summary: input.summary, evidence: input.evidence,
      challenge: input.verdict.tier === 'RED' ? 'amber river' : null, requester: input.requester, plannerSource: input.plannerSource,
      untrustedInputsUsed: input.untrustedInputsUsed === true, createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(), status: 'PENDING',
    };
    this.proposals.set(proposal.proposalId, proposal);
    return { kind: 'PROPOSED', proposal, spoken: `${input.summary} Say "yes, go ahead" to confirm, or "cancel".` };
  }
  mint(tenantId: string, call: Pick<ToolCall, 'toolId' | 'args'>): string {
    const approvalId = `apr_${randomUUID()}`;
    this.approvals.set(approvalId, { approvalId, tenantId, toolId: call.toolId, argsHash: argsHashOf(call), used: false, expiresAt: Date.now() + 30_000 });
    return approvalId;
  }
  async resolveReply(): Promise<ReplyResult> { return { outcome: 'NOT_A_REPLY', spoken: '' }; }
  async confirmById(input: { tenantId: string; proposalId: string; principal: Principal }): Promise<ReplyResult> {
    const proposal = this.proposals.get(input.proposalId);
    if (!proposal || proposal.tenantId !== input.tenantId || proposal.status !== 'PENDING') return { outcome: 'NO_PENDING', spoken: 'Nothing is waiting.' };
    if (!canAuthorize(input.principal)) return { outcome: 'NEEDS_OWNER', proposal, spoken: 'I need my owner.' };
    proposal.status = 'CONFIRMED';
    const approvalId = this.mint(proposal.tenantId, proposal.toolCall);
    const fn = this.continuations.get(proposal.origin);
    if (!fn) { proposal.status = 'FAILED'; return { outcome: 'CONFIRMED', proposal, spoken: 'No continuation.' }; }
    const continuation = await fn(proposal, approvalId, input.principal);
    proposal.status = continuation.status === 'EXECUTED' ? 'EXECUTED' : 'FAILED';
    await this.markOutcome({ tenantId: proposal.tenantId, proposalId: proposal.proposalId, approvalId, actionClass: proposal.actionClass, status: continuation.status === 'EXECUTED' ? 'EXECUTED' : 'FAILED', verified: continuation.verified, detail: continuation.spoken });
    return { outcome: 'CONFIRMED', proposal, spoken: continuation.spoken, continuation };
  }
  async cancel(): Promise<boolean> { return true; }
  consumeApproval(input: { tenantId: string; approvalId: string; toolId: string; argsHash: string }): { ok: boolean; reason: string } {
    const a = this.approvals.get(String(input.approvalId ?? ''));
    if (!a) return { ok: false, reason: 'unknown_approval' };
    if (a.used) return { ok: false, reason: 'approval_already_used' };
    if (a.tenantId !== input.tenantId || a.toolId !== input.toolId || a.argsHash !== input.argsHash) return { ok: false, reason: 'approval_mismatch' };
    if (Date.now() > a.expiresAt) return { ok: false, reason: 'approval_expired' };
    a.used = true;
    return { ok: true, reason: 'ok' };
  }
  async markOutcome(input: { proposalId: string | null; status: 'EXECUTED' | 'FAILED'; verified: boolean }): Promise<void> {
    this.outcomes.push({ proposalId: input.proposalId, status: input.status, verified: input.verified });
  }
  registerContinuation(origin: string, fn: ProposalContinuation): void { this.continuations.set(origin, fn); }
  isArmed(): boolean { return true; }
  setArmed(): { ok: boolean; spoken: string } { return { ok: true, spoken: '' }; }
  pending(tenantId: string): ActionProposal[] { return [...this.proposals.values()].filter((p) => p.tenantId === tenantId && p.status === 'PENDING'); }
}

/** Register the fake spine through the real registry. Returns the broker for assertions. */
export function registerFakeAuthority(opts: { broker?: boolean } = {}): { broker: FakeBroker | null } {
  registerControlService(CS_KEYS.principal, new FakeVerifier());
  registerControlService(CS_KEYS.effect, new FakeEffect());
  let broker: FakeBroker | null = null;
  if (opts.broker !== false) { broker = new FakeBroker(); registerControlService(CS_KEYS.broker, broker); }
  return { broker };
}
