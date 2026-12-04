// ELICITATION SESSION — holding a goal across turns, and letting the operator
// change it mid-sentence.
//
// Every turn until now was independent: a question in, an answer out, nothing
// carried. An interview cannot work that way. This holds the deliverable, the
// checklist, what has been answered and what is left, so "we're building a
// website today" starts something rather than being answered and forgotten.
//
// ── THE WAKE WORD DURING SPEECH IS A CORRECTION, NOT A NEW QUESTION ──────────
//
// The operator's rule, and it is the right one: saying the wake word while
// I am talking means STOP — and whatever follows re-scopes the WHOLE
// session, not just the next answer.
//
// That is how correction actually works in speech. Nobody waits politely for a
// wrong answer to finish. Interrupting means "you have this wrong", and the thing
// they say next is the fix — applied to everything downstream, because the wrong
// premise has been shaping every question since it was set.
//
// "Actually it's for the catering side, not the restaurant" cannot mean only the
// next question. Every generic lookup was done for a restaurant; the offering and
// the purpose were answered about a restaurant. A correction that changed only the
// next slot would leave Solomon confidently building the wrong thing out of
// answers the operator already disowned.
//
// ── WHAT A CORRECTION KEEPS AND WHAT IT DROPS ────────────────────────────────
//
// It keeps what the operator SAID, where the slot still exists. Making them repeat
// their phone number because they changed the subject is the behaviour that makes
// people stop correcting things.
//
// It drops everything RESEARCHED, because that was fetched for the old goal and is
// now an answer to a question nobody asked.

import type { Checklist, RequirementSlot, FillSources } from '../intelligence/requirement-elicitation.js';
import { autoFill, nextQuestion, readyToBuild, openingRemark, buildStartPlan, factsFromRequest } from '../intelligence/requirement-elicitation.js';
import { researchChecklist } from './checklist-research.js';
import { applyProjectMutation, type MutationRecord } from './project-mutation.js';

/** "We're building a website today" — an intent to BUILD, not a question.
 *  The gap is LAZY so the FIRST deliverable noun wins: greedy, "make me a website for a taco shop"
 *  captured "shop" — a deliverable with no checklist — and the session held zero requirements. */
const BUILD_INTENT =
  /\b(?:we(?:'| a)?re|i(?:'m| am)|let'?s|lets|start(?:ing)?|build(?:ing)?|make?(?:ing)?|creat(?:e|ing)|fabricat(?:e|ing)|design(?:ing)?|put together|work(?:ing)? on)\b[^.?!]{0,40}?\b(website|site|web page|landing page|menu|video|logo|flyer|storefront|shop|app|fabrication|cad|prototype|digital twin|mechanical part|device)\b/i;

export interface ElicitationIntent {
  deliverable: string;
  /** What they said, kept so the goal is quotable back to them. */
  raw: string;
}

/**
 * Is this the start of a build, or an ordinary question?
 *
 * Deliberately narrow. "How do I build a website" is a question with an answer;
 * "we're building a website today" is a job. Treating the first as an interview
 * would mean answering a request for information with nine questions.
 */
export function detectElicitationIntent(text: string): ElicitationIntent | null {
  const t = String(text ?? '').trim();
  if (!t) return null;
  // A question mark, or an interrogative opener, means they want an answer.
  if (/\?\s*$/.test(t)) return null;
  if (/^\s*(?:how|what|why|when|where|which|who|can|should|do|does|is|are)\b/i.test(t)) return null;
  const m = BUILD_INTENT.exec(t);
  if (!m) return null;
  const rawDeliverable = String(m[1]).toLowerCase();
  const deliverable = /^(?:web page|landing page|site)$/.test(rawDeliverable) ? 'website'
    : /^(?:cad|prototype|digital twin|mechanical part|device)$/.test(rawDeliverable) ? 'fabrication'
      : rawDeliverable;
  return { deliverable, raw: t };
}

export interface ElicitationSession {
  sessionId: string;
  /** The current goal, in the operator's words. Corrections replace it. */
  goal: string;
  deliverable: string;
  forWhom?: string;
  checklist: Checklist;
  answers: Record<string, string>;
  connected: Record<string, string>;
  researched: Record<string, string>;
  /** Every correction, so the operator can see how the goal moved. */
  corrections: Array<{ at: string; from: string; to: string; dropped: string[] }>;
  /**
   * Every parameter change, spoken or touched, in one list.
   *
   * One list because there is one mutation lane — an edit made on the console and
   * an answer given aloud are the same act recorded the same way, and a reader of
   * this history cannot tell them apart except by the origin field, which is the
   * point.
   */
  edits: MutationRecord[];
  askedSlotId?: string;
}

export interface StartInput {
  sessionId: string;
  intent: ElicitationIntent;
  forWhom?: string;
  tenantId: string;
  userId: string;
  connected?: Record<string, string>;
  retrieve?: (query: string) => Promise<Array<{ url: string; extract: string }>>;
  /** TRUE when the caller has actually dispatched the build (the opening may then say "I've started"). */
  buildStarted?: boolean;
}

export interface TurnResult {
  /** What Solomon says next. */
  say: string;
  /** Set when this is a question awaiting an answer. */
  awaitingSlotId?: string;
  /** TRUE when every blocking requirement is answered. */
  readyToBuild: boolean;
  /** Set when the turn was a correction, describing what moved. */
  corrected?: { from: string; to: string; dropped: string[] };
  progress: { answered: number; remaining: number };
  /**
   * BUILD FIRST (operator decision 2026-09-27): a build starts immediately; this is TRUE on the
   * opening turn. `readyToBuild` keeps meaning "complete — no placeholders left".
   */
  buildStarted?: boolean;
  /** The visible markers the build carries for blocking facts nobody has given yet. */
  placeholders?: string[];
  /** The instruction for the builder: known facts verbatim, unknown ones as the markers above. */
  builderInstruction?: string;
}

/** Begin a session, having researched what the thing needs first. */
export async function startElicitation(input: StartInput): Promise<{ session: ElicitationSession; opening: TurnResult }> {
  const researched = await researchChecklist({
    deliverable: input.intent.deliverable,
    forWhom: input.forWhom,
    tenantId: input.tenantId,
    userId: input.userId,
    retrieve: input.retrieve,
  });

  const session: ElicitationSession = {
    sessionId: input.sessionId,
    goal: input.intent.raw,
    deliverable: input.intent.deliverable,
    forWhom: input.forWhom,
    checklist: researched.checklist,
    answers: {},
    connected: input.connected ?? {},
    researched: researched.researchedValues,
    corrections: [],
    edits: [],
  };

  // What the operator's own request states outright (e.g. "a taco shop called Taco Loco") is THEIR
  // answer — recorded through the one mutation lane, never re-asked, never inferred beyond the words.
  for (const [slotId, value] of Object.entries(factsFromRequest(input.intent.raw))) {
    if (session.checklist.slots.some((s) => s.id === slotId)) applyProjectMutation(session, { slotId, value, origin: 'VOICE' });
  }

  // THE BUILD STARTS NOW. The opening says so and names what is still open; the first question is
  // asked alongside the work, not as a gate in front of it.
  const plan = buildStartPlan(session.checklist, sourcesOf(session));
  const opening = advance(session, openingRemark(session.checklist, sourcesOf(session), { buildStarted: input.buildStarted === true }));
  return {
    session,
    opening: {
      ...opening,
      buildStarted: input.buildStarted === true,
      placeholders: plan.placeholders.map((p) => p.marker),
      builderInstruction: plan.builderInstruction,
    },
  };
}

function sourcesOf(session: ElicitationSession): FillSources {
  return { connected: session.connected, researched: session.researched, answered: session.answers };
}

/** Fill, then either ask the next thing or declare readiness. */
function advance(session: ElicitationSession, prefix = ''): TurnResult {
  const filled = autoFill(session.checklist, sourcesOf(session));
  const question = nextQuestion(filled);
  const ready = readyToBuild(filled);
  const answered = filled.slots.filter((s) => s.value).length;

  if (!question) {
    session.askedSlotId = undefined;
    return {
      say: `${prefix} ${ready.ready ? 'That is everything I need — I can start building with no placeholders left.' : ready.reason}`.trim(),
      readyToBuild: ready.ready,
      progress: { answered, remaining: filled.slots.length - answered },
    };
  }
  session.askedSlotId = question.slotId;
  return {
    say: `${prefix} ${question.question}`.trim(),
    awaitingSlotId: question.slotId,
    readyToBuild: ready.ready,
    progress: { answered, remaining: question.progress.remaining },
  };
}

/**
 * An ordinary answer to the question just asked.
 *
 * Recorded against the slot Solomon actually asked about — not guessed at from
 * the content — so an ambiguous reply cannot silently populate the wrong
 * requirement.
 */
export function answerCurrent(session: ElicitationSession, text: string): TurnResult {
  const slotId = session.askedSlotId;
  if (!slotId) return advance(session);
  const answer = String(text ?? '').trim();
  // THROUGH THE MUTATION LANE, not around it. A spoken answer and a console edit
  // are the same act on the same project, and writing session.answers directly
  // here would be a second implementation of that act — free to drift from the
  // one the screen uses, which is how the voice and the display came to disagree
  // once already.
  if (answer) applyProjectMutation(session, { slotId, value: answer, origin: 'VOICE' });
  return advance(session);
}

/**
 * THE INTERRUPT. The operator said the wake word while I was talking, and
 * what follows re-scopes the session.
 *
 * Applied to the WHOLE goal rather than the next question, because the wrong
 * premise has been shaping every question since it was set. Research done for the
 * old goal is dropped — it is an answer to a question nobody is asking any more —
 * and what the operator SAID is kept wherever the slot survives, because making
 * them repeat their phone number for changing the subject is how people learn not
 * to correct things.
 */
export async function applyCorrection(
  session: ElicitationSession,
  correction: string,
  options: { tenantId: string; userId: string; retrieve?: StartInput['retrieve'] },
): Promise<TurnResult> {
  const text = String(correction ?? '').trim();
  if (!text) return advance(session);

  const previousGoal = session.goal;
  // The correction becomes the goal. It is not merged with the old one: the
  // operator interrupted precisely because the old framing was wrong, and
  // averaging a correction with the thing it corrects produces neither.
  session.goal = text;

  // A correction may change WHO this is for, which changes what the generic
  // lookup should have asked.
  const forWhom = /\bfor (?:the |our |my )?([a-z][a-z\s-]{2,24}?)(?:\s+(?:side|business|arm|division)\b|[,.]|$)/i.exec(text)?.[1]?.trim();
  const reScoped = forWhom && forWhom.toLowerCase() !== (session.forWhom ?? '').toLowerCase();
  if (forWhom) session.forWhom = forWhom;

  const dropped: string[] = [];
  if (reScoped) {
    // Everything researched was fetched for the old scope.
    dropped.push(...Object.keys(session.researched));
    session.researched = {};
    const refreshed = await researchChecklist({
      deliverable: session.deliverable, forWhom: session.forWhom,
      tenantId: options.tenantId, userId: options.userId, retrieve: options.retrieve,
    });
    session.checklist = refreshed.checklist;
    session.researched = refreshed.researchedValues;

    // Operator answers survive ONLY where the slot still exists. A slot the new
    // checklist does not have is a question that is no longer being asked.
    const surviving = new Set(session.checklist.slots.map((s: RequirementSlot) => s.id));
    for (const id of Object.keys(session.answers)) {
      if (!surviving.has(id)) { delete session.answers[id]; dropped.push(id); }
    }
  }

  session.corrections.push({ at: new Date().toISOString(), from: previousGoal, to: text, dropped });
  // Solomon states what it now believes, so a misread correction is caught here
  // rather than in the finished artifact.
  const acknowledgement = reScoped
    ? `Understood — ${session.forWhom} rather than what I had. I have dropped what I looked up for the old one${dropped.length > 0 ? ` and ${dropped.length} answer(s) that no longer apply` : ''}.`
    : 'Understood — I have updated the goal for the rest of this.';
  const result = advance(session, acknowledgement);
  return { ...result, corrected: { from: previousGoal, to: text, dropped } };
}
