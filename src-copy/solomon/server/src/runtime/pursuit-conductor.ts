// PURSUIT CONDUCTOR — the "one orchestra, one doctrine" front door (Wave 1). Every task, whatever it
// is, flows through ONE governed loop: frame the win condition (type · honest confidence · gate) →
// enforce the gate (money is never auto) → decompose into the existing engine hops → play them through
// an INJECTED engine runner (the orchestra's parts — so the conductor is testable and never spawns a
// real engine inside a unit test, exactly like device-action-executor and production-jobs) → MEASURE
// against the win condition → LEARN (for a BUILDABLE/verifiable goal the outcome is known now and
// updates confidence; for an ADVERSARIAL/open goal the real outcome accrues later, so it is DEFERRED,
// never faked into a win).
//
// It does NOT re-implement decomposition (goal-decomposer), execution (engine-tandem-runtime) or the
// locked turn. It is the thin governed spine that ties them under the win-condition doctrine.

import { planPursuit, recordPursuitOutcome, learnedConfidence, type PursuitPlan } from './win-condition-engine.js';
import type { GoalHop } from './goal-decomposer.js';
import type { RouteDispatchContext, RoutePlan } from './route-dispatch.js';
import type { GovernedWorkflowRoute } from './governed-voice-workflow.js';
import {
  CS_KEYS, RISK_ORDER, getControlService, maxTier,
  type ActionBroker, type ActionProposal, type ContinuationResult, type EffectModel, type EffectVerdict, type Principal, type RiskTier, type ToolDescriptor,
} from './control-surface/contracts.js';

/** One decomposed hop's execution. Injected — the real runner drives the tandem/engines; a test injects
 *  a fake. Returns whether the hop produced its outcome and an honest detail. */
export type EngineRunner = (hop: GoalHop, plan: PursuitPlan) => Promise<{ ok: boolean; artifact?: string; detail: string }>;

export type PursuitPhase = 'PLANNED' | 'AWAITING_CONFIRM' | 'REFUSED' | 'EXECUTED' | 'PARTIAL' | 'FAILED';

export interface ConductedPursuit {
  plan: PursuitPlan;
  phase: PursuitPhase;
  results: Array<{ hop: string; ok: boolean; artifact?: string; detail: string }>;
  /** null = outcome deferred (adversarial/open — won is measured later, never assumed from execution). */
  won: boolean | null;
  confidenceBefore: number;
  confidenceAfter: number;
  narration: string;
}

/**
 * Conduct a pursuit. With no `runEngine`, it PLANS (frame → gate → decompose → render route) and stops —
 * the safe governed preview the cockpit shows, running no engine. With a `runEngine`, it plays the hops,
 * measures against the win condition, and learns. The gate is enforced first: a money-touching or
 * irreversible goal HALTS at AWAITING_CONFIRM until `confirmed`, and no engine runs before the yes.
 */
export async function conductPursuit(
  goal: string,
  /** `confirmed` is accepted for compatibility but no longer releases a gated pursuit (see the gate below). */
  opts: { confirmed?: boolean; runEngine?: EngineRunner } = {},
): Promise<ConductedPursuit> {
  const plan = planPursuit(goal);
  const before = plan.honestConfidence;
  const base = { plan, results: [] as ConductedPursuit['results'], won: null as boolean | null, confidenceBefore: before, confidenceAfter: before };

  // GATE FIRST — money is never auto; an irreversible step needs a yes PER ACTION. A single `confirmed`
  // flag no longer authorises a batch (WP1): a gated pursuit only ever advances hop-by-hop through the
  // control-surface broker (proposePursuit → confirm → that one hop runs). Nothing runs here.
  if (plan.gate === 'MONEY_NEVER_AUTO' || plan.gate === 'PROPOSE_CONFIRM') {
    return { ...base, phase: 'AWAITING_CONFIRM', narration: `${plan.narration} ${plan.gate === 'MONEY_NEVER_AUTO' ? 'This touches money — it will NEVER run on its own; say yes per action.' : 'This changes something irreversibly — each step is proposed for its own yes.'}` };
  }
  // No runner → a safe governed PLAN (the orchestra's score, not a performance). Nothing executes; nothing learns.
  if (!opts.runEngine) {
    return { ...base, phase: 'PLANNED', narration: `${plan.narration} ${plan.hops.length} stage(s) ready to play through the engines.` };
  }

  // PLAY the hops. A hard-dependency (consumesFromPrev) failure stops the chain — a stage never builds on missing input.
  const results: ConductedPursuit['results'] = [];
  for (const hop of plan.hops) {
    const r = await opts.runEngine(hop, plan);
    results.push({ hop: hop.segment, ok: r.ok, artifact: r.artifact, detail: r.detail });
    if (!r.ok && hop.consumesFromPrev) break;
  }
  const executed = results.filter((r) => r.ok).length;
  const allOk = results.length > 0 && executed === results.length;
  const phase: PursuitPhase = allOk ? 'EXECUTED' : executed > 0 ? 'PARTIAL' : 'FAILED';

  // MEASURE + LEARN. A BUILDABLE/verifiable win condition is PROVEN by execution — record it, confidence
  // updates. An ADVERSARIAL/open one is NOT: the real outcome (did you actually win the market/game?)
  // accrues later, so it is DEFERRED — recorded via recordPursuitOutcome when the truth is known, never
  // assumed from "the steps ran".
  let won: boolean | null = null;
  let after = before;
  if (plan.winCondition.verifiable) {
    won = allOk;
    recordPursuitOutcome(plan.winCondition.type, won);
    after = learnedConfidence(plan.winCondition);
  }
  const learnNote = won === null
    ? 'Outcome DEFERRED — this is adversarial/open, so winning is measured later, not assumed from execution.'
    : won ? `Won (verifiable) — confidence learned ${before} → ${after}.` : `Not won — confidence learned ${before} → ${after}.`;
  return { plan, phase, results, won, confidenceBefore: before, confidenceAfter: after, narration: `${plan.narration} ${learnNote}` };
}

// ── PER-HOP PROPOSALS THROUGH THE CONTROL-SURFACE BROKER (WP1) ─────────────────────────────────────────
// /api/pursue with execute:true no longer plays the hops. Every READY hop becomes its own broker proposal
// (origin 'pursue'); the 'pursue' continuation runs ONLY that hop once it is confirmed, then proposes the
// next one. Read-only (ANSWER) hops resolve during the walk because they commit nothing. Money-gated
// pursuits propose at RED (with a challenge); destructive words raise a hop through the EffectModel.

export type HopRoutePlanner = (route: GovernedWorkflowRoute, ctx: RouteDispatchContext) => Promise<RoutePlan>;
let plannerOverride: HopRoutePlanner | null = null;
/** OS/engine-boundary seam for hermetic proofs: the route planner the walk and the continuation use. */
export function __setPursuitRoutePlannerForTests(fn: HopRoutePlanner | null): void { plannerOverride = fn; }
async function hopPlanner(): Promise<HopRoutePlanner> {
  if (plannerOverride) return plannerOverride;
  const { planRoute } = await import('./route-dispatch.js');
  return planRoute as HopRoutePlanner;
}

export const PURSUE_HOP_TOOL_ID = 'pursue.hop';

function hopFloor(plan: PursuitPlan): RiskTier {
  return plan.gate === 'MONEY_NEVER_AUTO' ? 'RED' : 'YELLOW';
}

function hopDescriptor(plan: PursuitPlan, hop: GoalHop): ToolDescriptor {
  return {
    toolId: PURSUE_HOP_TOOL_ID, providerId: 'pursue', source: 'system', title: 'Run one stage of a pursuit',
    description: 'Run a single decomposed stage of a goal through its engine.',
    inputSchema: { type: 'object', required: ['goal', 'hopIndex', 'segment', 'route'] },
    riskTier: hopFloor(plan), actionClass: `pursue.${hop.route}`, reversible: false,
    externalWrite: plan.gate !== 'AUTO', movesMoney: false, touchesPrivateData: true, untrustedDescription: false,
    enabled: true, keywords: ['pursue'], verbs: [], latencyClass: 'slow',
  };
}

function hopVerdict(plan: PursuitPlan, descriptor: ToolDescriptor, args: Record<string, unknown>): EffectVerdict {
  const effect = getControlService<EffectModel>(CS_KEYS.effect);
  const floor = hopFloor(plan);
  if (!effect) {
    // Fail closed: without the effect model a hop is treated as high-risk.
    return { tier: maxTier(floor, 'RED'), reasons: ['effect_model_unavailable'], reversible: false, externalWrite: descriptor.externalWrite, movesMoney: false, actionClass: descriptor.actionClass };
  }
  const verdict = effect.classify(descriptor, { toolId: PURSUE_HOP_TOOL_ID, args }, { text: String(args.goal ?? '') });
  return RISK_ORDER[verdict.tier] < RISK_ORDER[floor] ? { ...verdict, tier: floor } : verdict;
}

export interface PursuitProposalResult {
  plan: PursuitPlan;
  phase: 'PROPOSED' | 'NEEDS_OWNER' | 'REFUSED' | 'NEEDS_INFO' | 'NO_READY_HOP' | 'COMPLETED';
  hopIndex: number | null;
  proposal: ActionProposal | null;
  spoken: string;
  results: Array<{ hop: string; ok: boolean; detail: string }>;
}

/** Walk the pursuit from `startAt` and propose the next READY hop through the broker. Nothing executes. */
export async function proposePursuit(input: {
  goal: string; tenantId: string; userId: string; conversationId: string | null; principal: Principal;
  broker?: ActionBroker; startAt?: number; priorOk?: boolean[];
}): Promise<PursuitProposalResult> {
  const plan = planPursuit(input.goal);
  const broker = input.broker ?? getControlService<ActionBroker>(CS_KEYS.broker);
  const results: PursuitProposalResult['results'] = [];
  const base = { plan, results, proposal: null as ActionProposal | null };
  if (!broker) return { ...base, phase: 'REFUSED', hopIndex: null, spoken: 'The control authority is not running, so nothing was proposed.' };
  const planner = await hopPlanner();
  const priorOk = [...(input.priorOk ?? [])];
  for (let i = Math.max(0, input.startAt ?? 0); i < plan.hops.length; i += 1) {
    const hop = plan.hops[i];
    const routePlan = await planner(hop.route, { tenantId: input.tenantId, userId: input.userId, conversationId: input.conversationId ?? `pursue-${input.tenantId}`, transcript: hop.segment });
    if (routePlan.kind === 'ANSWER') { results.push({ hop: hop.segment, ok: true, detail: routePlan.spoken }); priorOk.push(true); continue; }
    if (routePlan.kind === 'NEEDS') return { ...base, phase: 'NEEDS_INFO', hopIndex: i, spoken: routePlan.question };
    if (routePlan.kind !== 'READY') {
      results.push({ hop: hop.segment, ok: false, detail: `no engine dispatch for route '${hop.route}'` });
      priorOk.push(false);
      if (plan.hops[i + 1]?.consumesFromPrev) break;
      continue;
    }
    const args = { goal: plan.winCondition.goal, hopIndex: i, segment: hop.segment, route: hop.route, priorOk };
    const descriptor = hopDescriptor(plan, hop);
    const decision = await broker.propose({
      tenantId: input.tenantId, userId: input.userId, conversationId: input.conversationId, origin: 'pursue', runId: null,
      toolCall: { toolId: PURSUE_HOP_TOOL_ID, args }, descriptor, verdict: hopVerdict(plan, descriptor, args),
      summary: `Pursue "${plan.winCondition.goal}" — step ${i + 1} of ${plan.hops.length}: ${hop.segment} (${hop.route}).`,
      requester: input.principal, plannerSource: 'legacy_lane', untrustedInputsUsed: false,
    });
    if (decision.kind === 'PROPOSED') return { ...base, phase: 'PROPOSED', hopIndex: i, proposal: decision.proposal, spoken: decision.spoken };
    if (decision.kind === 'NEEDS_OWNER') return { ...base, phase: 'NEEDS_OWNER', hopIndex: i, spoken: decision.spoken };
    if (decision.kind === 'REFUSED') return { ...base, phase: 'REFUSED', hopIndex: i, spoken: decision.spoken };
    // A pursuit hop is never auto-approved (plannerSource legacy_lane); fail closed if it ever were.
    return { ...base, phase: 'REFUSED', hopIndex: i, spoken: 'That step was not proposed, so nothing ran.' };
  }
  return { ...base, phase: results.length > 0 ? 'COMPLETED' : 'NO_READY_HOP', hopIndex: null, spoken: results.length > 0 ? `${plan.narration} The read-only stages resolved; nothing needed your yes.` : `${plan.narration} No stage is ready to run.` };
}

/** The 'pursue' continuation: run ONLY the confirmed hop, then propose the next one. */
export async function pursueHopContinuation(proposal: ActionProposal, _approvalId: string, principal: Principal, ctx?: { signal?: AbortSignal }): Promise<ContinuationResult> {
  const args = (proposal.toolCall?.args ?? {}) as { goal?: unknown; hopIndex?: unknown; segment?: unknown; route?: unknown; priorOk?: unknown };
  const goal = typeof args.goal === 'string' ? args.goal : '';
  const hopIndex = Number.isInteger(args.hopIndex) ? Number(args.hopIndex) : -1;
  const plan = planPursuit(goal);
  const hop = plan.hops[hopIndex];
  if (!goal || !hop || hop.segment !== args.segment || hop.route !== args.route) {
    return { spoken: 'The plan changed since you approved it, so nothing ran.', status: 'FAILED', verified: false };
  }
  if (ctx?.signal?.aborted) return { spoken: 'Stopped before that step ran.', status: 'FAILED', verified: false };
  const planner = await hopPlanner();
  const { createPursuitEngineRunner } = await import('./pursuit-engine-runner.js');
  const conversationId = proposal.conversationId ?? `pursue-${proposal.proposalId}`;
  const runner = createPursuitEngineRunner({ tenantId: proposal.tenantId, userId: proposal.userId, conversationId, activated: true, signal: ctx?.signal }, { planRoute: planner });
  const r = await runner(hop, plan);
  if (ctx?.signal?.aborted) {
    // The stop landed while this hop was in flight: report what the hop ACTUALLY did, never "stopped" for a
    // step that ran, and propose nothing further.
    return {
      spoken: r.ok ? `A stop was requested, but this step had already finished: ${hop.segment}. Nothing further was proposed.` : `Stopped: ${hop.segment} did not complete. ${r.detail}`,
      status: r.ok ? 'EXECUTED' : 'FAILED',
      verified: false,
      data: { hopIndex, ok: r.ok, artifact: r.artifact ?? null, nextProposalId: null, stopRequested: true },
    };
  }
  const priorOk = [...(Array.isArray(args.priorOk) ? args.priorOk.map((v) => v === true) : []), r.ok];

  let next: PursuitProposalResult | null = null;
  const nextIndex = hopIndex + 1;
  if (nextIndex < plan.hops.length && (r.ok || !plan.hops[nextIndex].consumesFromPrev) && !ctx?.signal?.aborted) {
    next = await proposePursuit({ goal, tenantId: proposal.tenantId, userId: proposal.userId, conversationId: proposal.conversationId, principal, startAt: nextIndex, priorOk });
  }
  if (!next || next.phase !== 'PROPOSED') {
    // The chain is over: a verifiable win is measured now; an open one stays deferred (never faked).
    if (plan.winCondition.verifiable) {
      const all = [...priorOk, ...(next?.results ?? []).map((x) => x.ok)];
      recordPursuitOutcome(plan.winCondition.type, all.length === plan.hops.length && all.every(Boolean));
    }
  }
  const head = r.ok ? `Done: ${hop.segment}.` : `That step did not complete: ${hop.segment}. ${r.detail}`;
  const tail = next ? ` ${next.spoken}` : '';
  return {
    spoken: `${head}${tail}`.trim(),
    // The engine reported the result; no independent post-condition was OBSERVED here, so it is unverified.
    status: r.ok ? (next?.phase === 'PROPOSED' ? 'AWAITING_CONFIRMATION' : 'EXECUTED') : 'FAILED',
    verified: false,
    data: { hopIndex, ok: r.ok, artifact: r.artifact ?? null, nextProposalId: next?.proposal?.proposalId ?? null },
  };
}
