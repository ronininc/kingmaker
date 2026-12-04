// AMBIENT OBSERVATION LOOP — the wiring that lets Solomon speak first.
//
// Every piece existed and none of them were connected: the trigger finds a
// quantified claim, the boundary retrieves a benchmark, the comparison produces a
// candidate, and the surfacing gates decide whether it is worth an interruption.
// This runs them in order, once per ambient fragment.
//
// ── IT MUST BE CHEAP, BECAUSE IT RUNS CONSTANTLY ─────────────────────────────
//
// Ambient fragments arrive whenever the operator says anything near the machine.
// So the ordering is deliberate: extractQuantifiedClaim runs FIRST and rejects
// almost everything in microseconds — it needs both a possessive and commercial
// language, which ordinary conversation does not have. Retrieval, the only
// expensive step, is reached solely by fragments that are already a claim about
// the operator's own costs. And the evidence cache means the second mention of a
// supplier price costs no network at all.
//
// ── FAIL CLOSED ON THE ONE THING THAT LEAVES ─────────────────────────────────
//
// The lookup query is the only thing here that crosses the boundary. If it still
// carries the operator's figure or a possessive, this REFUSES TO SEARCH rather
// than searching anyway and hoping. A leak is not recoverable after the fact —
// once a search engine has their number, it has it.
//
// ── AND IT CANNOT CAUSE ANYTHING TO HAPPEN ───────────────────────────────────
//
// The loop returns an utterance or a reason. It executes nothing, writes to no
// connector, and touches no merchant system. Noticing is not acting, and the
// distance between them is the entire reason the operator can leave this on.

import {
  extractQuantifiedClaim, buildSafeLookupQuery, leaksOperatorData, observationFromComparison,
  type ObservationCandidate,
} from '../intelligence/ambient-observation-trigger.js';
import {
  decideSurfacing, recordSurfaced, type SurfacingState, type SurfacingRefusal,
} from '../intelligence/proactive-surfacing.js';
import { retrieveViaLocalBoundary } from './safe-local-retrieval.js';

export type LoopOutcome =
  | { spoke: true; utterance: string; subject: string; sources: number; reason: string }
  | { spoke: false; stage: 'NO_CLAIM' | 'WOULD_LEAK' | 'NO_EVIDENCE' | 'NO_BENCHMARK' | 'GATED'; code?: SurfacingRefusal; reason: string };

export interface LoopInput {
  fragment: string;
  tenantId: string;
  userId: string;
  state: SurfacingState;
  now?: number;
  /** Test seam. Production uses the SAFE_LOCAL boundary. */
  retrieve?: (query: string) => Promise<Array<{ url: string; extract: string }>>;
}

async function retrieveBenchmarks(query: string, tenantId: string, userId: string): Promise<Array<{ url: string; extract: string }>> {
  const result = await retrieveViaLocalBoundary({
    query, tenantId, userId,
    purpose: 'ambient observation benchmark (generic market lookup, no operator data)',
    limit: 6,
  });
  if (!result.ok) return [];
  return result.results.map((r) => ({ url: r.url, extract: r.content }));
}

/**
 * Run one ambient fragment through the whole chain.
 *
 * Returns an utterance only when every stage agrees. Each refusal names the stage
 * it stopped at, so "why didn't it say anything?" has an answer rather than being
 * a shrug — a silent assistant whose silence is unexplainable is one the operator
 * stops trusting.
 */
export async function runAmbientObservation(input: LoopInput): Promise<LoopOutcome> {
  const now = input.now ?? Date.now();

  // STAGE 1 — is this even a claim? Rejects almost everything, instantly.
  const claim = extractQuantifiedClaim(input.fragment);
  if (!claim) {
    return { spoke: false, stage: 'NO_CLAIM', reason: 'Nothing in that was a quantified claim about the operator\'s own business.' };
  }

  // STAGE 2 — THE BOUNDARY CHECK, before anything leaves.
  const query = buildSafeLookupQuery(claim);
  const leaks = leaksOperatorData(query, claim);
  if (leaks.length > 0) {
    // Refuse rather than sanitise-and-continue. A sanitiser that repairs its own
    // output silently is one nobody ever finds the bug in, and the cost of a miss
    // here is the operator's commercial position in a search engine's logs.
    return {
      spoke: false, stage: 'WOULD_LEAK',
      reason: `The lookup query would have carried ${leaks.join(' and ')}. Nothing was searched. This refuses rather than repairing itself, because a sanitiser that silently fixes its own output is one whose bugs are never found.`,
    };
  }

  // STAGE 3 — retrieve a generic benchmark. The only expensive step, and it is
  // reached only by fragments that are already a claim.
  const retrieve = input.retrieve ?? ((q: string) => retrieveBenchmarks(q, input.tenantId, input.userId));
  const sources = await retrieve(query);
  if (sources.length === 0) {
    return { spoke: false, stage: 'NO_EVIDENCE', reason: `Nothing came back for "${query}", so there is nothing to compare against.` };
  }

  // STAGE 4 — compare. Silent when no benchmark figure was actually found.
  const candidate: ObservationCandidate | null = observationFromComparison(claim, sources, () => new Date(now));
  if (!candidate) {
    return { spoke: false, stage: 'NO_BENCHMARK', reason: 'The retrieved text carried no comparable figure, and a missing benchmark is not a zero.' };
  }

  // STAGE 5 — the five gates.
  const decision = decideSurfacing(candidate, input.state, now);
  if (!decision.speak) {
    return { spoke: false, stage: 'GATED', code: decision.code, reason: decision.reason };
  }

  // Recorded ONLY here, after every gate passed — so a refused observation does
  // not consume the interruption budget or suppress a later, better one.
  recordSurfaced(candidate, input.state, now);
  return {
    spoke: true,
    utterance: decision.utterance,
    subject: candidate.subject,
    sources: candidate.sources.length,
    reason: decision.reason,
  };
}
