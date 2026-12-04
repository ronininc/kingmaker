// PURSUIT ENGINE RUNNER — the REAL EngineRunner the conductor injects to actually PLAY the hops.
//
// The pursuit-conductor (Wave 1) deliberately took an INJECTED runner so it stays testable and never
// spawns a real engine inside a unit test. Its plan-only route passes no runner. This is the runner that
// makes the orchestra play — and it REUSES the existing per-route dispatch (route-dispatch.planRoute),
// exactly the way engine-tandem-runtime.runEngineTandem already runs ONE engine. It re-implements no
// engine: it maps a decomposed GoalHop (segment + route) onto planRoute, executes the READY plan, and
// reports an honest {ok, artifact, detail} back to the conductor's measure→learn step.
//
// GOVERNANCE: the conductor enforces the win-condition gate BEFORE any hop runs (money never auto; an
// irreversible pursuit halts at AWAITING_CONFIRM with no runner). By the time this runner is called the
// pursuit is already gated-OK. Per hop it still honors route-dispatch's own contract: a READY plan
// executes only when the hop is an activation command (isExplicitActivationCommand) — synthesized build
// hops are ("build the landing page…") — otherwise it reports "ready, not executed" rather than acting.
// A NEEDS plan (a missing fact) or a NONE route is an honest non-success, never a fabricated win.

import type { EngineRunner } from './pursuit-conductor.js';
import { planRoute, isExplicitActivationCommand, type RouteDispatchContext, type RoutePlan } from './route-dispatch.js';
import type { GovernedWorkflowRoute } from './governed-voice-workflow.js';

/** The operator/turn context a real dispatch needs (tenant, user, conversation). The conductor's runner
 *  is a per-hop closure over this, so conductPursuit stays context-free and testable. */
export interface PursuitRunnerContext {
  tenantId: string;
  userId: string;
  conversationId: string;
  liveTaskId?: string;
  /** Force the activation edge (the pursuit is confirmed/AUTO to run). Defaults to per-hop detection. */
  activated?: boolean;
  /** A stop request (disarm / the broker's 120 s bound). Honoured before planning and again right before the
   *  engine's execute(); an engine execute() already in flight cannot be interrupted from here, so the
   *  caller must never claim that a step it started was stopped. */
  signal?: AbortSignal;
}

/** Injectable dispatch — defaults to the real route-dispatch.planRoute; a test supplies a fake so the
 *  adapter logic is provable without spinning a real engine. */
export type RoutePlanner = (route: GovernedWorkflowRoute, ctx: RouteDispatchContext) => Promise<RoutePlan>;

/**
 * Build the real EngineRunner the conductor injects. Per hop: plan the hop's route through the existing
 * dispatch, then — for a READY plan on an activated pursuit — execute it and report the engine's honest
 * result. READY-without-activation, NEEDS and NONE all report ok:false with the real reason, so the
 * conductor's measure step can never mistake "the plan was drawn" for "the engine did the thing".
 */
export function createPursuitEngineRunner(
  ctx: PursuitRunnerContext,
  deps: { planRoute?: RoutePlanner } = {},
): EngineRunner {
  const plan = deps.planRoute ?? (planRoute as RoutePlanner);
  const stopped = () => ctx.signal?.aborted === true;
  return async (hop) => {
    if (stopped()) return { ok: false, detail: 'stopped before this hop ran' };
    const dispatchCtx: RouteDispatchContext = {
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      conversationId: ctx.conversationId,
      liveTaskId: ctx.liveTaskId,
      transcript: hop.segment,
    };
    const routePlan = await plan(hop.route, dispatchCtx);
    switch (routePlan.kind) {
      case 'READY': {
        const activated = ctx.activated ?? isExplicitActivationCommand(hop.segment);
        if (!activated) return { ok: false, detail: `ready but not executed (no activation edge): ${routePlan.spoken}` };
        // Planning can take a while: a stop that landed meanwhile means the engine never starts.
        if (stopped()) return { ok: false, detail: 'stopped before the engine started' };
        const execution = await routePlan.execute();
        return {
          ok: execution.executed === true,
          artifact: execution.artifactId ?? undefined,
          detail: routePlan.spoken,
        };
      }
      case 'ANSWER':
        // A read-only hop (research/decision) that already resolved — it produced its part.
        return { ok: true, detail: routePlan.spoken };
      case 'NEEDS':
        return { ok: false, detail: `needs input before this hop can run: ${routePlan.question}` };
      case 'NONE':
      default:
        return { ok: false, detail: `no engine dispatch for route '${hop.route}'` };
    }
  };
}
