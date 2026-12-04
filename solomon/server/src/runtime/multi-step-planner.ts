// THE MULTI-STEP PLANNER — one utterance, an ordered chain of gated route hops.
//
// ── WHAT THIS FIXES ──────────────────────────────────────────────────────────
//
// planRoute (route-dispatch.ts) plans exactly ONE route per turn. So a single
// sentence that names two pieces of work — "add a lead for Vito's and build them
// a website", "build the site and deploy it to Cloudflare" — was classified to
// ONE route and the other half was silently dropped. There was no structure in
// which "build it" and "then deploy it" were two ordered steps, the second
// depending on the first's output.
//
// This module is that structure. It DECOMPOSES one utterance into an ordered list
// of hops, and for EACH hop it reuses the existing planRoute — no engine logic is
// re-implemented here, the planner only sequences the planners that already exist.
//
// ── THREE INVARIANTS, AND WHY EACH IS LOAD-BEARING ───────────────────────────
//
//   1. ORDER IS PRESERVED. Hop 0 runs before hop 1. "Deploy it" after "build it"
//      is meaningless in the other order, so the list is an ordered plan, not a set.
//
//   2. EVERY ACTION HOP IS GATED. A hop whose plan is READY is an ACTION — it can
//      mutate or actuate — so it carries requiresConfirmation. A chain of device
//      actions must be confirmable step by step; agreeing to "build a site" is not
//      agreement to "deploy it live". A read-only ANSWER hop carries no gate,
//      because reading changes nothing. This is the device-action rule applied
//      per hop rather than once for the whole sentence.
//
//   3. A CONSUMING HOP IS EVIDENCE-GATED. When hop N is a continuation of hop N-1
//      ("...and deploy IT"), it records consumesArtifactFromHop = N-1: it may not
//      run until the upstream hop actually produced an artifact. bindHopEvidence
//      is how that upstream artifact is threaded in — and it FAILS CLOSED against
//      an artifact that does not exist or belongs to another tenant, so a downstream
//      step can never execute against evidence that was never produced.
//
// This is a PLANNER. It builds and gates the structure; it never calls a hop's
// execute() closure. Running the chain — surfacing each proposal, collecting each
// confirmation, injecting each produced artifact into the next hop — belongs to the
// conversation service, exactly as it already does for the single-route path.

import { isSnippetRequest } from './codegen-snippet.js';
import type { GovernedWorkflowRoute } from './governed-voice-workflow.js';
import { inferWorkflowRoute, isEnumeratedInstruction } from './governed-voice-workflow.js';
import { planRoute, isExplicitActivationCommand, type RoutePlan, type RouteDispatchContext } from './route-dispatch.js';
import { decomposeImplicitGoal, decomposeRoutesToHops } from './goal-decomposer.js';
import { deriveEngineChainPriors, type EngineChainPrior } from './runtime-engine-ensemble.js';
import { getArtifact, type ArtifactKind } from '../storage/artifact-substrate.js';
import { planCompoundCommand, compoundHopSpecOf, type CompoundCommandPlan, type CompoundHopSpec } from './compound-command.js';

/**
 * The read-only ANSWER routes. planRoute for these two runs the engine AT PLAN
 * TIME — planResearch reaches the open web, planDecision reasons over CRM/uploads —
 * so calling planRoute here to *propose* a chain would perform (and, for research,
 * a network fetch of) work the operator has not yet confirmed. That violates this
 * module's first sentence: "it never calls a hop's execute() closure." The action
 * lanes (codegen/crm/fabrication/connector) plan cheaply and locally — planRoute
 * for them returns READY/NEEDS without running anything — so they still go through
 * planRoute verbatim. Only these two are represented by a deferred proposal here;
 * their real read runs later, when the chain reaches them and the operator has
 * confirmed the step. Executing a read is safe, but WHEN it runs is still the
 * operator's to gate, and paying a network round trip merely to draw the plan is not.
 */
const READ_ONLY_ANSWER_ROUTES = new Set<GovernedWorkflowRoute>(['research', 'decision']);

/**
 * A read-only hop's PROPOSAL — not its answer. It states, in the plan overview,
 * that this step retrieves or reasons and mutates nothing, so the operator sees the
 * whole ordered plan before any of it runs. The real research/decision engine is
 * invoked later, verbatim through planRoute, when the chain reaches this hop.
 */
function deferredReadOnlyPlan(route: GovernedWorkflowRoute, segment: string): RoutePlan {
  const verb = route === 'research' ? 'look this up' : 'weigh this decision';
  return {
    kind: 'ANSWER',
    spokenKind: 'engine-report',
    spoken: `I will ${verb} as a read-only step — it retrieves or reasons and changes nothing: "${segment}".`,
  };
}

function deferredSnippetPlan(segment: string): RoutePlan {
  return { kind: 'ANSWER', spokenKind: 'engine-report', spoken: `I will write and test this code as a read-only step when the chain reaches it: "${segment}".` };
}

/** What a hop's plan resolved to, flattened for the surface that renders the chain. */
export type HopKind = 'action' | 'answer' | 'needs' | 'none';

export interface PlannedHop {
  /** 0-based position in the ordered chain. Hop `index` runs after hop `index-1`. */
  index: number;
  /** The sub-utterance this hop was decomposed from — the words planRoute actually saw. */
  segment: string;
  /** The route this segment classified to, via the same classifier the single path uses. */
  route: GovernedWorkflowRoute;
  /** The real plan from planRoute for this hop. Never fabricated, never an engine run. */
  plan: RoutePlan;
  /** Flattened plan disposition for the rendering surface. */
  kind: HopKind;
  /**
   * True when this hop is an ACTION (plan.kind === 'READY') and therefore must be
   * confirmed on its own before it runs. Read-only ANSWER hops are false: there is
   * nothing to authorise. This is the per-hop confirm gate.
   */
  requiresConfirmation: boolean;
  /**
   * True when this hop mutates nothing — any non-READY plan (an ANSWER a read-only
   * engine already resolved, a deferred research/decision proposal, a NEEDS
   * question, or a NONE). The turn loop uses it to know a hop is safe to describe
   * without a mutation gate; it is the exact complement of requiresConfirmation for
   * a dispatched hop.
   */
  readOnly: boolean;
  /** What Solomon would say to propose this hop — the READY/ANSWER prose or the NEEDS question. */
  proposalSpoken: string;
  /**
   * The index of the earlier hop whose produced ARTIFACT this hop consumes, or null
   * when this hop stands alone. A non-null value is an EVIDENCE GATE: this hop may
   * not execute until that upstream hop produced its artifact (see bindHopEvidence).
   * Only set when the source hop actually PRODUCES an artifact (never a read-only ANSWER hop).
   */
  consumesArtifactFromHop: number | null;
  /**
   * The index of the earlier READ-ONLY ANSWER hop (research/decision) whose answer text this hop threads
   * in as CONTEXT, or null. A read-only hop produces no artifact, so it must NOT be an artifact evidence
   * gate — otherwise a chain like research→codegen halts because step 1 "produced nothing". Its answer is
   * threaded into this hop's ctx (priorAnswerText) instead, so "build a research-backed page" actually runs.
   */
  consumesAnswerFromHop: number | null;
  /**
   * Present when this hop came from a COMPOUND command (compound-command.ts): the verb class (SHOW /
   * SCAN / MAKE), the lane it runs on, and the clause with its cross-clause references resolved. The
   * chain runner executes such a hop through executeCompoundHop instead of planRoute.
   */
  compound?: CompoundHopSpec;
}

export interface MultiStepPlan {
  /** The full original utterance, unmodified. */
  transcript: string;
  /** The ordered hops. Always at least one; two or more means it was multi-step. */
  hops: PlannedHop[];
  /** True when the utterance decomposed into two or more ordered hops. */
  multiStep: boolean;
  /**
   * SUPPORTING engines the runtime ensemble scored in the next tier below the REQUIRED
   * hops — context, not dispatched hops. Present only when the chain was SEEDED from the
   * ensemble scores (not from the regex decomposers); carried for telemetry/evidence so a
   * surface can show which capabilities were considered supporting without dispatching them.
   */
  engineSupport?: Array<{ engineId: string; route: string; relevance: number; observation: string }>;
  /** True when the chain came from a compound SHOW/SCAN/MAKE command — its read-only and local-build
   *  hops run immediately (build-first); only gated hops wait for a go-ahead. */
  compound?: boolean;
}

/**
 * A compound command → the ordered, per-hop-gated plan. Nothing runs here: SHOW/SCAN/MAKE hops are
 * DESCRIBED (their real lanes run when the chain reaches them), so proposing the plan costs no network,
 * no render and no engine run. Dependencies are explicit: a hop built on a SCAN (or an earlier MAKE)
 * consumes that hop's ARTIFACT (evidence-gated); a hop built on a SHOW threads its live ANSWER in.
 */
function planFromCompound(transcript: string, compound: CompoundCommandPlan): MultiStepPlan {
  const hops: PlannedHop[] = compound.clauses.map((c) => {
    const source = c.consumesClause !== null ? compound.clauses[c.consumesClause] : null;
    const sourceProducesArtifact = Boolean(source && (source.verbClass === 'SCAN' || source.verbClass === 'MAKE'));
    const plan: RoutePlan = { kind: 'ANSWER', spokenKind: 'engine-report', spoken: c.proposal };
    return {
      index: c.index,
      segment: c.resolved,
      route: c.route,
      plan,
      kind: c.readOnly ? 'answer' : 'action',
      requiresConfirmation: c.requiresConfirmation,
      readOnly: c.readOnly,
      proposalSpoken: c.proposal,
      consumesArtifactFromHop: source && sourceProducesArtifact ? source.index : null,
      consumesAnswerFromHop: source && !sourceProducesArtifact ? source.index : null,
      compound: compoundHopSpecOf(c),
    };
  });
  return { transcript: String(transcript || ''), hops, multiStep: hops.length >= 2, compound: true };
}

/**
 * The imperative verbs that START a new step. Used two ways: to decide that " and
 * <verb>" introduces a fresh command (and is therefore a split point) rather than
 * a conjoined noun, and — for `deploy|publish|ship|put ... live` — to recognise a
 * continuation that consumes the previous hop's output.
 */
const COMMAND_VERB =
  'add|build|create|deploy|publish|ship|develop|fabricate|generate|make|open|produce|render|run|save|write|research|investigate|look|find|decide|recommend|schedule|send|draft|update|read|set';

/** Strong sequencing markers — an explicit "do X, then do Y" boundary (regex source, no flags). */
const STEP_COMMAND_VERB = `${COMMAND_VERB}|show|scan|capture|design|draw|stop|pause|close|delete|remove|list|give|tell|check|test|verify|watch`;
const SEQUENCER_SRC = `\\s*(?:,\\s*)?\\b(?:and\\s+then|then|after\\s+that|afterwards|followed\\s+by)\\b\\s+(?=(?:(?:please|also)\\s+)*(?:${STEP_COMMAND_VERB})\\b)`;
// "Next" also modifies nouns ("next best sales action", "next month").
// It starts another task only when followed by an imperative verb.
const NEXT_COMMAND_VERB = `${COMMAND_VERB}|show|scan|capture|design|draw|stop|pause|close|delete|remove|list|give|tell`;
const NEXT_SEQUENCER_SRC = `\\s*(?:,\\s*)?\\bnext\\b(?:\\s*,\\s*|\\s+)(?=(?:(?:please|also)\\s+)*(?:${NEXT_COMMAND_VERB})\\b)`;

/** A hop that begins by acting ON the previous hop's output. */
const CONTINUATION_LEAD = /^(?:deploy|publish|ship|put\s+(?:it|them|this|that))\b/i;
/** A back-reference to an earlier hop's output ("...for them", "...deploy it"). */
const BACKREF = /\b(?:it|them|that|this|the\s+(?:site|website|page|app|project|part|file|result))\b/i;

/**
 * One boundary matcher: a strong sequencer, OR a semicolon, OR " and <command-verb>".
 * Split points only — it contains no capturing groups (the verb sits behind a
 * zero-width lookahead), so String.split does not re-inject any matched text.
 */
const BOUNDARY = new RegExp(
  `(?:${SEQUENCER_SRC})|(?:${NEXT_SEQUENCER_SRC})|\\s*;\\s*|\\s+and\\s+(?=(?:${COMMAND_VERB})\\b)`,
  'gi',
);

/**
 * Split one utterance into ordered segments at sequence boundaries.
 *
 * Deliberately conservative about the bare word "and": it splits on " and <verb>"
 * (a new command) but never on " and <noun>" ("Bob and Sons" stays one name),
 * because a wrong split would hand half a sentence to an engine as if it were the
 * whole request. Splitting is done by regex directly, so segment text (which itself
 * contains spaces) is never disturbed.
 */
function segmentTranscript(transcript: string): string[] {
  const t = String(transcript || '').trim();
  if (!t) return [];
  return t
    .split(BOUNDARY)
    .map((s) => String(s ?? '').trim().replace(/^(?:please\s+|also\s+|then\s+)+/i, '').trim())
    .filter((s) => s.length > 0);
}

function hopKindOf(plan: RoutePlan): HopKind {
  switch (plan.kind) {
    case 'READY': return 'action';
    case 'ANSWER': return 'answer';
    case 'NEEDS': return 'needs';
    default: return 'none';
  }
}

function proposalSpokenOf(plan: RoutePlan, segment: string): string {
  switch (plan.kind) {
    case 'READY': return plan.spoken;
    case 'ANSWER': return plan.spoken;
    case 'NEEDS': return plan.question;
    default: return `No Solomon engine handles: "${segment}".`;
  }
}

/**
 * Decompose one utterance into an ordered, per-hop-gated plan.
 *
 * Each hop is planned by the EXISTING planRoute — this function sequences, it does
 * not re-implement any engine. A segment that classifies to `conversation` or
 * `unknown` carries no actionable route and is dropped; if nothing actionable
 * survives, the whole utterance is planned as a single hop so a turn is never lost.
 */
export async function planMultiStep(ctx: RouteDispatchContext): Promise<MultiStepPlan> {
  // AN ENUMERATED INSTRUCTION IS ONE TASK, NEVER A CHAIN. Its steps cross-reference each
  // other ("the codeword from step one") and are carried out by the brain in one pass on the
  // answer lane (planAnswerStrategy: model-first). Decomposing it here handed each fragment
  // to a different engine — a CRM offer for the writing step, an Atlas show for "show the
  // arithmetic" — and the instruction itself was never performed (4.3 gauntlet, 2026-10-25).
  // A single described hop keeps the turn on the ordinary single-route path, unchanged.
  if (isEnumeratedInstruction(ctx.transcript)) {
    const segment = String(ctx.transcript || '').trim();
    return {
      transcript: segment,
      multiStep: false,
      hops: [{
        index: 0, segment, route: inferWorkflowRoute(segment, ''), plan: { kind: 'NONE' },
        kind: 'none', requiresConfirmation: false, readOnly: true,
        proposalSpoken: proposalSpokenOf({ kind: 'NONE' }, segment), consumesArtifactFromHop: null, consumesAnswerFromHop: null,
      }],
    };
  }
  // COMPOUND SHOW/SCAN/MAKE COMMANDS first: "show me London, scan Big Ben and make a cutscene of a hero
  // landing in front of it" is three verbs → three engines. planCompoundCommand returns null for
  // anything that is not such a command (a question, one clause, no SHOW/SCAN verb, an "and" inside a
  // noun phrase), so every path below is unchanged for those.
  const compound = planCompoundCommand(ctx.transcript, { classify: (text) => inferWorkflowRoute(text, '') });
  if (compound) return planFromCompound(ctx.transcript, compound);

  const segments = segmentTranscript(ctx.transcript);

  const classified = segments
    .map((segment) => ({ segment, route: inferWorkflowRoute(segment, '') }))
    .filter((s) => s.route !== 'conversation' && s.route !== 'unknown');

  // IMPLICIT-GOAL DECOMPOSITION (Phase 2 "engines in tandem"). segmentTranscript only
  // splits on an EXPLICIT boundary, so a goal stated in one clause is a single segment
  // and yields one hop. When the operator did NOT already scaffold an explicit chain
  // (classified.length < 2) AND the utterance is an explicit build/activation command
  // (a bare question must never decompose), a single implicit goal is decomposed into
  // the fixed engine topology research→fabrication→create→codegen. Only a genuine
  // two-or-more-stage goal takes this path; anything less returns [] and the existing
  // regex-split / single-hop behavior below runs UNCHANGED.
  const canDecompose = classified.length < 2 && isExplicitActivationCommand(ctx.transcript);
  const goalHops = canDecompose ? decomposeImplicitGoal(ctx.transcript) : [];

  // ENSEMBLE-SEEDED CHAIN (Phase 2 "engines in tandem", build 4). The runtime ensemble
  // scores EVERY engine on the utterance; when the regex decomposers found nothing
  // (goalHops < 2) but two or more engines score in the REQUIRED band and map to a
  // DISPATCHED route, seed the chain from those scores — the hop list is produced by the
  // relevance ranking, not only decomposeImplicitGoal's regexes. Same gates as the regex
  // path (explicit activation, classified < 2), same fixed topology order, same per-hop
  // dispatch — it adds NO new dispatch path. `supporting` rides along as context only.
  // ANCHOR GUARD: only let the broad ensemble priors seed a chain when the utterance's
  // OWN primary classification is a producer/research command (build/make/fabricate/design/
  // research). This keeps the ensemble's affordance-oriented scores (which light up 'visual'
  // for a map, 'interactive' for a game) from manufacturing a nonsense build chain out of a
  // read-only request — a map/question/connector utterance is never decomposed by this path.
  const ENSEMBLE_ANCHOR_ROUTES = new Set<GovernedWorkflowRoute>(['codegen', 'fabrication', 'create', 'research', 'render']);
  const primaryClassified = classified[0]?.route ?? inferWorkflowRoute(ctx.transcript, '');
  let engineSupport: EngineChainPrior[] = [];
  const ensembleHops = (!canDecompose || goalHops.length >= 2 || !ENSEMBLE_ANCHOR_ROUTES.has(primaryClassified))
    ? []
    : (() => {
        const priors = deriveEngineChainPriors(ctx.transcript, {});
        const hops = decomposeRoutesToHops(ctx.transcript, priors.required.map((p) => p.route));
        if (hops.length >= 2) engineSupport = priors.supporting;
        return hops;
      })();

  // Hop source, in precedence order: the regex-decomposed goal (two+ stages) wins; then the
  // ensemble-seeded chain (two+ scored stages); then the classified regex-split segments
  // (unchanged); otherwise the whole utterance as one hop. A planner must never return an
  // empty chain and drop the turn.
  const effective: Array<{ segment: string; route: GovernedWorkflowRoute; consumesFromPrev?: boolean }> =
    goalHops.length >= 2
      ? goalHops.map((h) => ({ segment: h.segment, route: h.route, consumesFromPrev: h.consumesFromPrev }))
      : ensembleHops.length >= 2
        ? ensembleHops.map((h) => ({ segment: h.segment, route: h.route, consumesFromPrev: h.consumesFromPrev }))
        : classified.length > 0
          ? classified
          : [{ segment: String(ctx.transcript || '').trim(), route: inferWorkflowRoute(ctx.transcript, '') }];

  const hops: PlannedHop[] = [];
  // A SINGLE hop is never a chain: the caller runs it through the single-route path and discards this
  // plan (multiStep is false). Planning it anyway ran any answer-at-plan-time lane TWICE — measured
  // 2026-09-23: a code-snippet turn spent ~60-85s here generating a snippet that was thrown away, then
  // generated it again for real. So one hop is described, not planned.
  const singleHop = effective.length < 2;
  for (let i = 0; i < effective.length; i += 1) {
    const { segment, route } = effective[i];
    // ACTION lanes reuse the single-route planner verbatim (cheap, local, no run).
    // Read-only lanes (research/decision) are DEFERRED: their planRoute executes the
    // engine — and, for research, the network — at plan time, which a planner must
    // never do merely to propose a step. Their real read runs later, through the
    // same planRoute, when the confirmed chain reaches them.
    const plan: RoutePlan = singleHop
      ? { kind: 'NONE' }
      : READ_ONLY_ANSWER_ROUTES.has(route)
        ? deferredReadOnlyPlan(route, segment)
        // A code snippet is written AND RUN by its planner (codegen-snippet.ts) — minutes of local model
        // time — so in a chain it is deferred like research/decision and runs when the chain reaches it.
        : route === 'codegen' && isSnippetRequest(segment)
          ? deferredSnippetPlan(segment)
          : await planRoute(route, { ...ctx, transcript: segment });
    // A decomposed goal hop declares its dependency directly (consumesFromPrev); the
    // regex path (CONTINUATION_LEAD/BACKREF) is preserved unchanged for the split path.
    const isContinuation = i > 0 && (
      effective[i].consumesFromPrev === true
      || CONTINUATION_LEAD.test(segment)
      || BACKREF.test(segment)
    );
    // A read-only ANSWER source (research/decision) produces no artifact — so a continuation from it is an
    // ANSWER dependency (threaded as context), NOT an artifact evidence gate (which would halt the chain on
    // a phantom artifact). Only an artifact-PRODUCING source hop creates the artifact gate.
    const sourceIsReadOnly = isContinuation && READ_ONLY_ANSWER_ROUTES.has(effective[i - 1].route);
    hops.push({
      index: i,
      segment,
      route,
      plan,
      kind: hopKindOf(plan),
      requiresConfirmation: plan.kind === 'READY',
      readOnly: plan.kind !== 'READY',
      proposalSpoken: proposalSpokenOf(plan, segment),
      consumesArtifactFromHop: isContinuation && !sourceIsReadOnly ? i - 1 : null,
      consumesAnswerFromHop: sourceIsReadOnly ? i - 1 : null,
    });
  }

  return {
    transcript: String(ctx.transcript || ''),
    hops,
    multiStep: hops.length >= 2,
    // Carry SUPPORTING context only when the chain was actually seeded from the ensemble.
    ...(engineSupport.length
      ? { engineSupport: engineSupport.map((p) => ({ engineId: p.engineId, route: p.route, relevance: p.relevance, observation: p.observation })) }
      : {}),
  };
}

export interface HopEvidenceBinding {
  /** The hop that consumes the evidence. */
  consumerHopIndex: number;
  /** The earlier hop whose artifact is being threaded in. */
  sourceHopIndex: number;
  /** The upstream artifact's id (from build #1's putArtifact). */
  artifactId: string;
  /** The value to inject into the consumer hop's planRoute ctx (RouteDispatchContext.activeArtifactId). */
  activeArtifactId: string;
  /** The upstream artifact's kind, read back from the substrate. */
  evidenceKind: ArtifactKind;
}

export interface ArtifactEvidenceBinding {
  /** The upstream artifact's id, echoed back from the substrate record. */
  artifactId: string;
  /** The value to inject as RouteDispatchContext.activeArtifactId on the consumer. */
  activeArtifactId: string;
  /** The upstream artifact's kind, read back from the substrate. */
  evidenceKind: ArtifactKind;
}

/**
 * The evidence gate itself, factored out so the live turn loop can thread a
 * produced artifact into the next hop without reconstructing a whole PlannedHop.
 *
 * FAIL CLOSED: an id that resolves to nothing for this tenant (missing, or owned by
 * another tenant — getArtifact returns null for both) throws. Only a real,
 * same-tenant, existing artifact yields a binding, so a downstream step can never
 * run against evidence that was never produced or belongs to someone else.
 */
export function bindArtifactEvidence(producedArtifactId: string, tenantId: string): ArtifactEvidenceBinding {
  const id = String(producedArtifactId || '').trim();
  const record = id ? getArtifact(id, tenantId) : null;
  if (!record) {
    throw new Error('FAIL_CLOSED: upstream artifact not found for this tenant — evidence gate holds');
  }
  return { artifactId: record.artifactId, activeArtifactId: record.artifactId, evidenceKind: record.kind };
}

/**
 * Thread an upstream hop's produced artifact into a downstream consuming hop —
 * the evidence gate, enforced against the real artifact substrate (build #1).
 *
 * FAIL CLOSED on every way the evidence could be absent:
 *   - the consumer hop does not exist, or does not declare that it consumes evidence
 *     (consumesArtifactFromHop === null) — nothing legitimately binds here;
 *   - the artifact id resolves to nothing for this tenant (missing, or owned by a
 *     different tenant — getArtifact returns null for both, so a cross-tenant id
 *     can never be bound).
 *
 * Only a real, same-tenant, existing artifact yields a binding. That is what makes
 * "build the site THEN deploy it" honest: the deploy hop cannot proceed against a
 * site that was never built.
 */
export function bindHopEvidence(
  plan: MultiStepPlan,
  consumerHopIndex: number,
  producedArtifactId: string,
  tenantId: string,
): HopEvidenceBinding {
  const hop = plan.hops[consumerHopIndex];
  if (!hop) {
    throw new Error(`FAIL_CLOSED: no hop at index ${consumerHopIndex} to bind evidence to`);
  }
  const sourceHopIndex = hop.consumesArtifactFromHop;
  if (sourceHopIndex === null) {
    throw new Error(`FAIL_CLOSED: hop ${consumerHopIndex} does not consume an upstream artifact`);
  }
  // The upstream artifact must exist for this tenant. A downstream step may not run
  // against evidence that was never produced (or belongs to someone else) — the
  // shared binder throws FAIL_CLOSED for both.
  const bound = bindArtifactEvidence(producedArtifactId, tenantId);
  return {
    consumerHopIndex,
    sourceHopIndex,
    artifactId: bound.artifactId,
    activeArtifactId: bound.activeArtifactId,
    evidenceKind: bound.evidenceKind,
  };
}
