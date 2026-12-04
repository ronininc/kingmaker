import { isCrmEngineCommand } from './crm-engines.js';
import { isCrmReadRequest } from './crm-read.js';
import { isCrmCommand } from './crm-commands.js';
import { runEngineTandem, isTandemRequest, type TandemDispatchResult } from './engine-tandem-runtime.js';
import type { GovernedWorkflowRoute } from './governed-voice-workflow.js';
import type { EngineFit } from './operator-engine-selection.js';
import type { RouteDispatchContext } from './route-dispatch.js';

// ── THE ENGINE CONCERT ON A LIVE TURN ────────────────────────────────────────────
//
// A single request usually has more than one relevant engine, and the operator's dashboard
// has a box for each. Nothing filled them: runEngineTandem existed, was tested and
// soak-scripted, and had ZERO production callers — every reference to it outside its own
// module was a comment. So the only thing a box ever received was an `engine_planned`
// routing prior ("Conductor assessed codegen for this turn"), which the publisher itself
// documents as NOT engine execution and NOT engine-produced knowledge. The operator watched
// a dashboard of engines narrating that they had been considered while the work stayed
// invisible. Observed 2026-09-22: "them shits are supposed to be showing me as it builds it."
//
// This runs the REST of the concert — every relevant engine except the one the turn already
// dispatched — and publishes what each engine actually did, so a box carries produced output,
// an honest proposal, or the question that engine needs answered.
//
// It lives here, not inline in the turn service, so the safety properties below are provable
// on their own rather than only reachable through a 2,000-line turn.

/** Writes that must never be committed by the concert, however explicit the command was.
 *  The primary path deliberately PROPOSES a persistent side effect (its spoken proposal says
 *  "say go ahead to write it"), so the concert committing the same write behind the operator's
 *  back would be strictly worse than the gate the primary path enforces. These still PLAN, so
 *  their box is honest about what they would do. */
export const CONCERT_NEVER_EXECUTE: readonly GovernedWorkflowRoute[] = ['crm', 'guarded-mutation', 'connector'];

/** A bound on fan-out. Producers already serialize on a host the capacity planner marked
 *  SERIALIZED_HEAVY_ENGINES, so this is a second, independent guard against restaging the
 *  8 GB freeze rather than the only one. */
export const CONCERT_MAX_ENGINES = 4;

export type ConcertPhase = 'executed' | 'failed' | 'asked' | 'proposed';

export interface ConcertPublication {
  phase: ConcertPhase;
  engine: string;
  message: string;
  meta: Record<string, unknown>;
}

export interface EngineConcertInput {
  ctx: RouteDispatchContext;
  /** The route this turn already dispatched, or null if it dispatched none. */
  primaryRoute: string | null;
  /** True when the turn ended asking the operator something. */
  awaitingAnswer: boolean;
  /** Injected for tests; defaults to the real tandem. */
  dispatch?: (ctx: RouteDispatchContext, options: Parameters<typeof runEngineTandem>[1]) => Promise<TandemDispatchResult>;
}

/**
 * The engine set the concert gets: the operator's manual pick, else AUTO's extra engines, else nothing (the
 * older heuristic decides). Either way research is dropped when the answer lane already read the web for this
 * turn: a second research pass in the concert repeats it (live 2026-10-02: +8.7 s and +17.3 s, the second
 * pushing a turn past the voice deadline).
 */
export function concertEngineSet(input: {
  manualRoutes: readonly GovernedWorkflowRoute[];
  fitted: Pick<EngineFit, 'extra'> | null;
  answerInternetUsed: boolean;
}): Pick<RouteDispatchContext, 'operatorRoutes' | 'engineFit'> {
  const notRepeatResearch = (route: GovernedWorkflowRoute): boolean => !(input.answerInternetUsed && route === 'research');
  if (input.manualRoutes.length) return { operatorRoutes: input.manualRoutes.filter(notRepeatResearch), engineFit: 'manual' };
  if (input.fitted) return { operatorRoutes: input.fitted.extra.filter(notRepeatResearch), engineFit: 'auto' };
  return {};
}

/** Map an engine's tandem status onto the feed phase a box renders. */
export function concertPhaseFor(status: string, executed: boolean): ConcertPhase {
  if (status === 'EXECUTED') return executed ? 'executed' : 'failed';
  if (status === 'NEEDS_INPUT') return 'asked';
  if (status === 'PROPOSED') return 'proposed';
  if (status === 'FAILED') return 'failed';
  return 'executed';
}

/**
 * Decide whether this turn should fan out at all.
 *
 * Nothing runs while Solomon is waiting on an answer — a turn that asked a question is not a
 * turn that fans out — and nothing runs for a request with only one relevant engine, which is
 * what keeps an ordinary question from paying for a concert it does not need.
 */
export function shouldRunConcert(input: Pick<EngineConcertInput, 'ctx' | 'primaryRoute' | 'awaitingAnswer'>): boolean {
  if (input.awaitingAnswer) return false;
  const picked = input.ctx.operatorRoutes ?? [];
  const auto = input.ctx.engineFit === 'auto';
  // The operator PICKED engines to run in tandem: run them whenever any picked engine is not the one this
  // turn already dispatched — even for a plain question (that is the point of picking them).
  if (!auto && picked.length) return picked.some((route) => route !== input.primaryRoute);
  if (!input.primaryRoute) return false;
  // The WHOLE utterance is a precise CRM request (a compound read like "what ventures do I have and which skills
  // should I use for a restaurant site", or a named engine command): the CRM route already answered every part.
  // Running the concert here fired the decision engine on "should I" — 21 s of web research on a question the
  // CRM had answered in 0.5 s (measured 2026-09-25). A real tandem ("add a lead for Vito's and build them a
  // site") is not a precise CRM request, so it still runs.
  if (input.primaryRoute === 'crm') {
    const t = input.ctx.transcript;
    if (isCrmEngineCommand(t) || isCrmReadRequest(t) || isCrmCommand(t)) return false;
  }
  // AUTO fitted the fewest engines that finish the job: run only the ones beyond the dispatched route — none
  // when one engine was enough (never the keyword heuristic on top of it).
  if (auto) return picked.some((route) => route !== input.primaryRoute);
  return isTandemRequest(input.ctx);
}

/**
 * Run the concert and return what should be published, one entry per engine that did
 * something. Never throws: a concert failure is reported as its own publication and the
 * caller's turn is untouched.
 */
export async function runEngineConcertForTurn(input: EngineConcertInput): Promise<ConcertPublication[]> {
  if (!shouldRunConcert(input)) return [];
  const dispatch = input.dispatch ?? runEngineTandem;
  try {
    const concert = await dispatch(input.ctx, {
      // An operator pick runs every engine picked (still bounded by the known set); otherwise the usual cap.
      maxEngines: Math.max(CONCERT_MAX_ENGINES, input.ctx.operatorRoutes?.length ?? 0),
      // The primary route already ran above and spoke this turn's answer. Re-planning it here
      // would run it a second time.
      excludeRoutes: input.primaryRoute ? [input.primaryRoute as GovernedWorkflowRoute] : [],
      neverExecuteRoutes: CONCERT_NEVER_EXECUTE,
    });
    const out: ConcertPublication[] = [];
    for (const engineResult of concert.engines) {
      if (engineResult.status === 'NO_DISPATCH') continue;
      out.push({
        phase: concertPhaseFor(engineResult.status, engineResult.executed === true),
        engine: engineResult.route,
        message: engineResult.spoken,
        meta: {
          concert: true,
          status: engineResult.status,
          // The distinction the dashboard's truth invariant turns on: only real produced
          // output may read PRODUCED. A prior, a proposal or a question must not.
          executionObserved: engineResult.status === 'EXECUTED' && engineResult.executed === true,
          artifactId: engineResult.artifactId ?? null,
          question: engineResult.question ?? null,
          primaryRoute: input.primaryRoute,
          operatorPicked: input.ctx.engineFit !== 'auto' && Boolean(input.ctx.operatorRoutes?.length),
          ...(input.ctx.engineFit === 'auto' ? { autoFitted: true } : {}),
        },
      });
    }
    return out;
  } catch (error) {
    return [{
      phase: 'failed',
      engine: 'conductor',
      message: `The engine concert did not run: ${(error as Error)?.message ?? 'unknown error'}. The primary answer is unaffected.`,
      meta: { concert: true, status: 'FAILED', executionObserved: false },
    }];
  }
}
