// WP5 — goal writes are ALWAYS a read-back confirmation, never an automatic write.
//
// Policy (integrator directive, round 7): goals.capture — and a goals.update that changes status or
// priority — is never AUTO_APPROVED through the grammar direct-command path (FD-2). The turn interceptor
// hands every goal-write utterance here BEFORE the agent loop: the call the goal grammar bound is
// PROPOSED to the broker with a read-back of exactly what would be stored —
//
//   'Save this as a goal: “ship the beta”, this quarter? Say yes to save it, or "cancel".'
//
// — and only the owner's yes (broker.resolveReply → the 'goals' continuation → the ToolGate) writes it. A
// misparse ("my goal is done" read as a new goal) therefore costs one spoken question, never a stored goal.
//
// Defence in depth, in order:
//   1. the provider classifies these calls YELLOW (classifyGoalCall), so ANY planner source that reaches the
//      broker — this path, the WP2 agent's grammar/LLM/retrieval planners — gets PROPOSED, not AUTO;
//   2. this module forces the verdict to at least YELLOW itself, even if the effect model ignored the hint;
//   3. if a broker still answers AUTO_APPROVED for a goal write, the approval is closed as FAILED and
//      NOTHING is executed or stored (the approval is never spent on the write).
// Tenant and user come from the turn; the proposal, the ledger rows and the store are all scoped by them.
// A goal UPDATE is resolved against the store (and its stored title read back) ONLY for a requester that
// canAuthorize; anyone else gets one fixed owner-required line and the store is never read for them.
//
// The spoken read-back is `${proposal.summary} ${goalReadBackPrompt}` and the summary is the BROKER's copy,
// not ours: WP1's sanitizeSummary rewrites any summary that itself parses as — or contains — a reply phrase
// (a goal titled "not drink soda", "cancel the gym", "yes to more sleep") into
//   'Here is the exact step I prepared for you to review, quoted word for word: “Save this as a goal: 'not
//    drink soda'?”. Say yes to save it, or "cancel".'
// That is deliberate (the read-back must never itself be heard as the owner's yes/no), so such a goal is read
// back quoted inside the review line rather than verbatim; what is stored on the yes is unchanged. The
// local-program prefix (WP1 rule (5)) is likewise the broker's. GM-CONFIRM pins both against a fake broker
// that applies the same sanitizer rule.
import {
  CS_KEYS,
  canAuthorize,
  getControlService,
  listToolProviders,
  maxTier,
  type ActionBroker,
  type ActionProposal,
  type ContinuationResult,
  type EffectModel,
  type EffectVerdict,
  type Principal,
  type ToolCall,
  type ToolGate,
  type ToolObservation,
} from '../control-surface/contracts.js';
import type { ControlTurnResultWithMeta } from '../control-surface/integration/control-turn-data.js';
import { appendTurnDecisionLedger } from '../control-surface/integration/turn-audit.js';
import { logger } from '../../utils/logging.js';
import {
  GOAL_TOOL_DESCRIPTORS,
  GOAL_WRITE_CONFIRM_TIER,
  GOALS_PROVIDER_ID,
  classifyGoalCall,
  goalReadBackPrompt,
  goalReadBackSummary,
  goalWriteNeedsConfirmation,
} from './goal-provider.js';
import { parseGoalUtterance } from './goal-grammar.js';
import { resolveGoalRef } from './goal-store.js';

/** The broker continuation key for goal-write proposals. */
export const GOAL_CONFIRM_ORIGIN = 'goals';
export const GOAL_NEVER_AUTO_LINE = "I didn't save anything: a goal is only saved after you hear it read back and say yes. Say it again and I'll read it back.";
export const GOAL_CONFIRM_UNAVAILABLE_LINE = "I couldn't save that goal: the confirmation step isn't available right now, so nothing was stored.";
/** A goal UPDATE from a requester that cannot authorize (a local program, an unverified voice). It is the SAME
 *  line whatever the owner's goals are: the store is never consulted for such a requester, so the reply can
 *  neither name a stored goal nor reveal whether one matches (B3: a private read needs canAuthorize). */
export const GOAL_UPDATE_NEEDS_OWNER_LINE = 'Only my owner can change one of their goals. Nothing was changed.';

const wiredBrokers = new WeakSet<object>();

function continuationStatus(observation: ToolObservation): ContinuationResult['status'] {
  switch (observation.status) {
    case 'OK': return 'EXECUTED';
    case 'NEEDS_DISAMBIGUATION':
    case 'NEEDS_INFO': return 'NEEDS_INFO';
    case 'REFUSED': return 'REFUSED';
    default: return 'FAILED';
  }
}

/** The broker runs this exactly once, after the owner confirms a goal-write proposal. */
export async function runConfirmedGoalWrite(proposal: ActionProposal, approvalId: string, principal: Principal, extra?: { signal?: AbortSignal }): Promise<ContinuationResult> {
  const gate = getControlService<ToolGate>(CS_KEYS.gate);
  if (!gate) return { spoken: GOAL_CONFIRM_UNAVAILABLE_LINE, status: 'FAILED', verified: false };
  const observation = await gate.execute({
    tenantId: proposal.tenantId,
    userId: proposal.userId,
    runId: proposal.runId ?? `goal_${proposal.proposalId}`,
    call: proposal.toolCall,
    approvalId,
    principal,
    signal: extra?.signal,
  });
  const status = continuationStatus(observation);
  return { spoken: String(observation.text ?? '').trim() || (status === 'EXECUTED' ? 'Done.' : "That didn't work, so nothing was saved."), status, verified: status === 'EXECUTED' && observation.verified === true, data: observation.data };
}

/** Idempotent: the 'goals' continuation is registered once per broker instance. */
export function ensureGoalContinuation(broker: ActionBroker): void {
  if (wiredBrokers.has(broker as object)) return;
  broker.registerContinuation(GOAL_CONFIRM_ORIGIN, runConfirmedGoalWrite as never);
  wiredBrokers.add(broker as object);
}

function ownerRequired(spoken: string): ControlTurnResultWithMeta {
  return { handled: true, kind: 'owner_required', spoken, executed: false, verified: false, status: 'NEEDS_OWNER', proposal: null, runId: null };
}

export interface GoalWriteTurnInput {
  tenantId: string;
  userId: string;
  conversationId: string | null;
  utterance: string;
  principal: Principal;
}

/**
 * If the goal grammar binds this utterance to a goal WRITE, propose it with a read-back and return the turn
 * result; otherwise null (the utterance is not a goal write — reads and reminders go to the agent as before).
 */
export async function interceptGoalWrite(input: GoalWriteTurnInput, broker: ActionBroker | undefined): Promise<ControlTurnResultWithMeta | null> {
  const provider = listToolProviders().find((p) => p.providerId === GOALS_PROVIDER_ID);
  if (!provider?.grammar) return null;

  // A goal UPDATE names one of the owner's stored goals, so binding it (the grammar's ref guard) and reading
  // it back (the resolved title) are both PRIVATE READS of the goal store. A requester that cannot authorize
  // (WP1 rule (5): a local program still gets PROPOSED) must never drive either — otherwise any loopback
  // program could list goal titles one keyword at a time through the read-back, or probe whether a goal
  // exists from whether a proposal came back at all. So for such a requester the utterance is classified by
  // the store-free parser only: an update that says "goal" gets one fixed owner-required line (audited), and
  // an update that does not is left to the agent (never intercepted here). Neither path touches the store: the
  // agent's grammar planner reaches the goal store only through the goals provider's grammar(), which for a
  // non-authorizing turn principal (the interceptor runs every turn inside runWithTurnPrincipal) is the
  // store-free mapping — a bare "mark acme as done" is unbound whether or not a goal matches.
  // A capture carries only the requester's own words, so it is still proposed below with its read-back.
  if (!canAuthorize(input.principal)) {
    let intent: ReturnType<typeof parseGoalUtterance> = null;
    try { intent = parseGoalUtterance(input.utterance); } catch { intent = null; }
    if (intent?.kind === 'update') {
      if (!/\bgoals?\b/i.test(input.utterance)) return null;
      appendTurnDecisionLedger({ tenantId: input.tenantId, userId: input.userId, event: 'owner_required', principal: input.principal, utterance: input.utterance, conversationId: input.conversationId, status: 'OWNER_REQUIRED', reason: 'goal_update_needs_owner', detail: { toolId: 'goals.update' } });
      return ownerRequired(GOAL_UPDATE_NEEDS_OWNER_LINE);
    }
    if (intent?.kind !== 'capture') return null;
  }
  let calls: ToolCall[] | null = null;
  try { calls = await provider.grammar({ tenantId: input.tenantId, userId: input.userId, utterance: input.utterance }); } catch { calls = null; }
  if (!calls || calls.length !== 1 || !goalWriteNeedsConfirmation(calls[0])) return null;
  const call: ToolCall = { ...calls[0], args: { ...calls[0].args } };

  // Fail closed: with no broker there is no confirmation authority, so nothing is written.
  if (!broker) return { handled: true, kind: 'agent', spoken: GOAL_CONFIRM_UNAVAILABLE_LINE, executed: false, verified: false, status: 'REFUSED', proposal: null, runId: null };
  const descriptor = GOAL_TOOL_DESCRIPTORS.find((d) => d.toolId === call.toolId);
  if (!descriptor) return null;

  let verdict: EffectVerdict;
  const effect = getControlService<EffectModel>(CS_KEYS.effect);
  try {
    verdict = effect
      ? effect.classify(descriptor, call, { text: typeof call.args.title === 'string' ? call.args.title : undefined })
      : { tier: descriptor.riskTier, reasons: ['floor'], reversible: descriptor.reversible, externalWrite: descriptor.externalWrite, movesMoney: descriptor.movesMoney, actionClass: descriptor.actionClass };
  } catch {
    verdict = { tier: descriptor.riskTier, reasons: ['floor'], reversible: descriptor.reversible, externalWrite: descriptor.externalWrite, movesMoney: descriptor.movesMoney, actionClass: descriptor.actionClass };
  }
  // Never below the read-back tier, whatever the effect model said (it may only ever raise it further).
  const tier = maxTier(verdict.tier, descriptor.riskTier, classifyGoalCall(call, descriptor).tier, GOAL_WRITE_CONFIRM_TIER);
  const reasons = verdict.reasons.includes('goal_write_read_back_confirmation') ? verdict.reasons : [...verdict.reasons, 'goal_write_read_back_confirmation'];

  // Only an authorizing requester reaches here with an update (see the guard above); the check is repeated so
  // the stored title can never be read back to anyone else, even if that guard is changed.
  if (call.toolId === 'goals.update' && !canAuthorize(input.principal)) return ownerRequired(GOAL_UPDATE_NEEDS_OWNER_LINE);
  const resolved = call.toolId === 'goals.update' && typeof call.args.goalRef === 'string'
    ? resolveGoalRef(input.tenantId, input.userId, call.args.goalRef, { includeClosed: true }).match
    : null;
  if (call.toolId === 'goals.update' && !resolved) {
    // Nothing to read back: the owner is told which goal could not be pinned down, and nothing is proposed.
    const lookup = resolveGoalRef(input.tenantId, input.userId, String(call.args.goalRef ?? ''), { includeClosed: true });
    const ref = String(call.args.goalRef ?? '').slice(0, 120);
    const spoken = lookup.candidates.length
      ? `More than one goal matches “${ref}”: ${lookup.candidates.slice(0, 5).map((g) => g.title).join('; ')}. Which one? Nothing was changed.`
      : `I couldn't find a goal matching “${ref}”, so nothing was changed.`;
    return { handled: true, kind: 'agent', spoken, executed: false, verified: false, status: 'NEEDS_INFO', proposal: null, runId: null, meta: { tier, plannerSource: 'grammar', plannerModel: null } };
  }
  const summary = goalReadBackSummary(call, resolved);

  ensureGoalContinuation(broker);
  let decision;
  try {
    decision = await broker.propose({
      tenantId: input.tenantId, userId: input.userId, conversationId: input.conversationId, origin: GOAL_CONFIRM_ORIGIN, runId: null,
      toolCall: call, descriptor, verdict: { ...verdict, tier, reasons, actionClass: verdict.actionClass || descriptor.actionClass },
      summary, requester: input.principal, plannerSource: 'grammar', untrustedInputsUsed: false,
    });
  } catch (error) {
    logger.warn('goals', 'goal read-back proposal failed; nothing was saved', { error: (error as Error)?.message });
    return { handled: true, kind: 'agent', spoken: GOAL_CONFIRM_UNAVAILABLE_LINE, executed: false, verified: false, status: 'FAILED', proposal: null, runId: null };
  }

  switch (decision.kind) {
    case 'PROPOSED': {
      const spoken = `${decision.proposal.summary} ${goalReadBackPrompt(call)}`;
      return {
        handled: true, kind: 'agent', spoken, executed: false, verified: false, status: 'AWAITING_CONFIRMATION',
        proposal: decision.proposal, runId: decision.proposal.runId ?? null,
        meta: { tier: decision.proposal.riskTier, plannerSource: 'grammar', plannerModel: null },
      };
    }
    case 'AUTO_APPROVED': {
      // Must never happen (the tier is at least YELLOW). If a broker does it anyway, the write is NOT run:
      // the approval is closed as FAILED unspent, the refusal is audited, and the owner is told nothing was saved.
      logger.warn('goals', 'a broker auto-approved a goal write; refusing to run it', { toolId: call.toolId, reason: decision.reason });
      try {
        await broker.markOutcome({ tenantId: input.tenantId, proposalId: null, approvalId: decision.approvalId, actionClass: descriptor.actionClass, status: 'FAILED', verified: false, detail: 'goal_write_never_auto_approved' });
      } catch { /* the write is refused regardless */ }
      appendTurnDecisionLedger({ tenantId: input.tenantId, userId: input.userId, event: 'goal_write_auto_refused', principal: input.principal, utterance: input.utterance, conversationId: input.conversationId, status: 'REFUSED', reason: 'goal_write_never_auto_approved', detail: { toolId: call.toolId } });
      return { handled: true, kind: 'agent', spoken: GOAL_NEVER_AUTO_LINE, executed: false, verified: false, status: 'REFUSED', proposal: null, runId: null, meta: { tier, plannerSource: 'grammar', plannerModel: null } };
    }
    case 'NEEDS_OWNER':
      appendTurnDecisionLedger({ tenantId: input.tenantId, userId: input.userId, event: 'owner_required', principal: input.principal, utterance: input.utterance, conversationId: input.conversationId, status: 'OWNER_REQUIRED', reason: 'goal_write_needs_owner', detail: { toolId: call.toolId } });
      return ownerRequired(decision.spoken);
    case 'REFUSED':
    default:
      return { handled: true, kind: 'agent', spoken: (decision as { spoken?: string }).spoken || "I didn't save that.", executed: false, verified: false, status: 'REFUSED', proposal: null, runId: null, meta: { tier, plannerSource: 'grammar', plannerModel: null } };
  }
}
