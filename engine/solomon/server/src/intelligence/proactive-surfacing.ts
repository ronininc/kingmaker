// PROACTIVE SURFACING — when I am allowed to speak first.
//
// The operator wants the Bagley experience: an assistant that notices something
// and says so before being asked. That is a genuinely different kind of system
// from one that answers questions, and the difference is not technical.
//
// An assistant that speaks unprompted and is RIGHT is invaluable. One that speaks
// unprompted and is WRONG is unbearable — and worse than unbearable here, because
// the operator is running a business on it. Fiction gets to be charmingly wrong.
// This does not.
//
// So the entire design is a set of conditions under which volunteering is
// justified, and the default answer is silence.
//
// ── THE FIVE GATES ───────────────────────────────────────────────────────────
//
// 1. GROUNDED. Solomon may not volunteer a guess. If it cannot cite something it
//    actually retrieved, it says nothing. This is stricter than the answer path,
//    where an ungrounded answer to a DIRECT question is at least responsive to
//    something the operator asked for.
// 2. MATERIAL. A discrepancy has to matter. Nobody wants "that supplier is 0.4%
//    above market" in the middle of a conversation.
// 3. THEIRS. It must concern the operator's own business — same stake test the
//    classifier uses. I do not editorialise about the world.
// 4. NOT REPEATED. Saying the same thing twice is how an assistant becomes
//    something you tune out, and a tuned-out assistant is worse than a silent one
//    because it still costs attention.
// 5. RATE LIMITED. Even five correct interruptions in a minute is an assistant
//    nobody keeps switched on.
//
// ── WHY ALL FIVE, AND NOT A SCORE ────────────────────────────────────────────
//
// A weighted score would let a very material, very fresh observation talk its way
// past being ungrounded. These are conjunctive on purpose: failing any one is
// silence, because the failure modes are not interchangeable.

import { concernsOperatorBusiness } from './operator-stake.js';

export type SurfacingRefusal =
  | 'UNGROUNDED'
  | 'NOT_MATERIAL'
  | 'NOT_THEIR_BUSINESS'
  | 'ALREADY_SAID'
  | 'RATE_LIMITED'
  | 'MUTED'
  | 'NO_OBSERVATION';

export interface Observation {
  /** What Solomon noticed, in the operator's own words where possible. */
  text: string;
  /** What it is about — used for the repeat check. */
  subject: string;
  /**
   * The sources backing it. EMPTY MEANS SILENCE — there is no volunteering a
   * hunch.
   */
  sources: Array<{ url: string; extract: string }>;
  /**
   * How much this moves, as a fraction. 0.12 for "12% above what I'm seeing".
   * Absent means unquantified, which cannot clear the materiality gate.
   */
  magnitude?: number;
  /**
   * TRUE when ownership was ESTABLISHED UPSTREAM, at extraction, rather than
   * inferred here.
   *
   * The trigger only produces a claim when the operator used a possessive AND
   * commercial language — so by the time an observation exists, ownership is a
   * settled fact. Its `subject` is then deliberately stripped of possessives and
   * identifiers so the outbound lookup cannot leak them, which means re-testing
   * ownership on that string asks the question against evidence that was removed
   * on purpose. "tomatoes case" reads as a market term precisely because the
   * sanitising worked.
   *
   * Absent, the ownership gate still applies — this is a carried FACT, not a
   * bypass, and an observation from an untrusted source simply will not set it.
   */
  concernsOperatorBusiness?: boolean;
  observedAt: string;
}

export interface SurfacingState {
  /** Subjects already raised, with when. */
  said: Map<string, number>;
  /** Timestamps of recent interjections, for the rate limit. */
  recent: number[];
  muted: boolean;
}

export function createSurfacingState(): SurfacingState {
  return { said: new Map(), recent: [], muted: false };
}

/**
 * Below this, a discrepancy is noise. Chosen high rather than low: the cost of
 * staying quiet about a 4% variance is that the operator finds it themselves
 * later; the cost of interrupting about one is that they stop listening.
 */
export const MATERIAL_THRESHOLD = 0.08;

/** No more than this many unprompted remarks in the window. */
export const MAX_PER_WINDOW = 2;
export const RATE_WINDOW_MS = 10 * 60_000;

/** Don't raise the same subject again within this. */
export const REPEAT_SUPPRESSION_MS = 6 * 60 * 60_000;

export type SurfacingDecision =
  | { speak: true; utterance: string; reason: string }
  | { speak: false; code: SurfacingRefusal; reason: string };

/**
 * May Solomon say this unprompted?
 *
 * Refuses readily and explains why, so a refusal is inspectable rather than the
 * assistant simply being quiet for unknown reasons.
 */
export function decideSurfacing(
  observation: Observation | null,
  state: SurfacingState,
  now: number = Date.now(),
): SurfacingDecision {
  if (!observation?.text?.trim()) {
    return { speak: false, code: 'NO_OBSERVATION', reason: 'Nothing was observed.' };
  }
  if (state.muted) {
    return { speak: false, code: 'MUTED', reason: 'The operator muted unprompted remarks. Their attention is theirs to allocate.' };
  }

  // GATE 1 — GROUNDED. Stricter than the answer path: an ungrounded reply to a
  // direct question is at least responsive to something asked for. Volunteering
  // an ungrounded claim is Solomon deciding on its own to assert a guess.
  const grounded = (observation.sources ?? []).filter((s) => s?.url && s?.extract?.trim());
  if (grounded.length === 0) {
    return { speak: false, code: 'UNGROUNDED', reason: 'Nothing retrieved backs this, and I do not volunteer a hunch. It stays available to answer if asked.' };
  }

  // GATE 2 — MATERIAL.
  if (typeof observation.magnitude !== 'number' || Math.abs(observation.magnitude) < MATERIAL_THRESHOLD) {
    return {
      speak: false,
      code: 'NOT_MATERIAL',
      reason: `${observation.magnitude === undefined ? 'The size of this is unquantified' : `${(Math.abs(observation.magnitude) * 100).toFixed(1)}% is below the ${MATERIAL_THRESHOLD * 100}% threshold`}. Interrupting about something small is how an assistant becomes one the operator stops hearing.`,
    };
  }

  // GATE 3 — THEIRS. The OWNERSHIP test, not the pending-decision test.
  //
  // The first version used detectOperatorStake, which asks "is a choice being
  // made?" — and an observation is not a decision. "my supplier pricing" is
  // squarely the operator's business and contains no pending choice, so the stake
  // detector correctly returned NONE and would have silenced every unprompted
  // remark. concernsOperatorBusiness is the right question, shared from the same
  // module so "their business" means one thing runtime-wide.
  const ownershipEstablishedUpstream = observation.concernsOperatorBusiness === true;
  if (!ownershipEstablishedUpstream
    && !concernsOperatorBusiness(`my ${observation.subject}`)
    && !concernsOperatorBusiness(observation.text)) {
    return { speak: false, code: 'NOT_THEIR_BUSINESS', reason: 'This is not about the operator’s own business. I do not editorialise about the world unprompted.' };
  }

  // GATE 4 — NOT REPEATED.
  const lastSaid = state.said.get(observation.subject.toLowerCase());
  if (lastSaid !== undefined && now - lastSaid < REPEAT_SUPPRESSION_MS) {
    const hours = Math.round((now - lastSaid) / 3_600_000);
    return { speak: false, code: 'ALREADY_SAID', reason: `Solomon already raised "${observation.subject}" ${hours}h ago. Repeating it is how an assistant becomes background noise.` };
  }

  // GATE 5 — RATE LIMIT.
  const inWindow = state.recent.filter((t) => now - t < RATE_WINDOW_MS);
  if (inWindow.length >= MAX_PER_WINDOW) {
    return { speak: false, code: 'RATE_LIMITED', reason: `${inWindow.length} unprompted remarks already in the last ${RATE_WINDOW_MS / 60_000} minutes. Even correct interruptions have a budget.` };
  }

  return {
    speak: true,
    utterance: observation.text.trim(),
    reason: `Grounded in ${grounded.length} source(s), ${(Math.abs(observation.magnitude) * 100).toFixed(0)}% movement on the operator's own ${observation.subject}, not raised recently, within the interruption budget.`,
  };
}

/** Record that it was said. Call ONLY after the utterance actually reached the operator. */
export function recordSurfaced(observation: Observation, state: SurfacingState, now: number = Date.now()): void {
  state.said.set(observation.subject.toLowerCase(), now);
  state.recent = [...state.recent.filter((t) => now - t < RATE_WINDOW_MS), now];
}

/**
 * The operator's off switch, and it must be immediate and total. An assistant
 * that keeps talking after being told to stop is not one anybody leaves running.
 */
export function setMuted(state: SurfacingState, muted: boolean): void {
  state.muted = muted;
}
