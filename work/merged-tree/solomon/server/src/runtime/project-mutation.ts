// PROJECT MUTATION — the single lane by which a project changes.
//
// The operator's model of the console is the correct one: what looks like Solomon
// bringing up evidence IS the build engine, and what looks like reading the screen
// IS editing the project. A card is not a summary of a slot. It is a bound
// parameter on live work, and both the voice and the pointer are ways of moving it.
//
// ── ONE LANE, TWO ENTRY POINTS ───────────────────────────────────────────────
//
// This runtime has already been bitten by the same shape twice: the voice turn
// that spoke one answer while the screen displayed another, because two paths
// computed the same thing separately. A console that edits project state through
// its own code path would be that bug again, on the project rather than the reply
// — and far worse, because the divergence would persist into the artifact instead
// of evaporating when the sentence ended.
//
// So answerCurrent() does not write session.answers. It calls this. Saying "the
// catering menu" and typing it into the card are the SAME mutation with a
// different origin, and there is no second implementation to drift.
//
// ── AN OVERRIDE MUST LOOK LIKE AN OVERRIDE ───────────────────────────────────
//
// Changing a value that came from Clover or from research is not the same act as
// filling an empty slot: the operator is contradicting a source. That is entirely
// their right — they are the authority on their own business — but it has to be
// VISIBLE afterwards, because a value silently replaced is a value they cannot
// audit later when the artifact is wrong.
//
// ── A MUTATION ANSWERS THE QUESTION IT MOOTS ─────────────────────────────────
//
// If the operator fills a slot from the console while I am mid-question
// about that slot, Solomon must not then ask it. Asking someone for something
// they just handed you is the single clearest sign that a system's screen and its
// voice are not the same system.

import type { ElicitationSession } from './elicitation-session.js';
import { autoFill, type SlotSource } from '../intelligence/requirement-elicitation.js';

/** How the operator moved this — spoken, or touched on the console. */
export type MutationOrigin = 'VOICE' | 'CONSOLE';

export interface ProjectMutation {
  slotId: string;
  /** Empty string CLEARS the slot, returning it to whatever a source can fill. */
  value: string;
  origin: MutationOrigin;
}

export interface MutationRecord {
  at: string;
  slotId: string;
  from?: string;
  to: string;
  origin: MutationOrigin;
  /** Set when this replaced a value that came from a source, not from them. */
  overrode?: SlotSource;
}

export interface MutationResult {
  applied: boolean;
  /** Why not, in words the console can show. */
  reason?: string;
  record?: MutationRecord;
  /** TRUE when this answered the question Solomon had pending. */
  answeredPending: boolean;
}

/**
 * Move one parameter on the project.
 *
 * REJECTS a slot the checklist does not have. A console can only ever show cards
 * the checklist produced, so an unknown id means the console is out of date —
 * most likely a correction re-scoped the build and dropped that slot underneath a
 * screen the operator was still looking at. Writing it anyway would put a value
 * into a project that has no place for it, and it would never appear again.
 */
export function applyProjectMutation(session: ElicitationSession, mutation: ProjectMutation): MutationResult {
  const slotId = String(mutation.slotId ?? '').trim();
  const value = String(mutation.value ?? '').trim();

  const slot = session.checklist.slots.find((s) => s.id === slotId);
  if (!slot) {
    return {
      applied: false,
      answeredPending: false,
      reason: `This build no longer has "${slotId}" — the goal changed since that was on screen.`,
    };
  }

  // What was there BEFORE, resolved the way the console renders it, so the record
  // reflects what the operator was actually looking at rather than the raw answer
  // map — which is empty for anything a source filled.
  const before = autoFill(session.checklist, {
    connected: session.connected, researched: session.researched, answered: session.answers,
  }).slots.find((s) => s.id === slotId);

  const previous = before?.value;
  const previousSource = before?.filledFrom;

  if (previous === value) {
    return { applied: false, answeredPending: false, reason: 'No change — that is already what I have.' };
  }

  if (value) {
    session.answers[slotId] = value;
  } else {
    // CLEARING is not the same as setting empty. Removing the operator's answer
    // lets the slot fall back to a connected or researched value if one exists,
    // which is what "no, take that out" should mean — not a blank that shadows a
    // source that could have answered it.
    delete session.answers[slotId];
  }

  // The question I was about to ask has been answered by the act of editing.
  const answeredPending = session.askedSlotId === slotId && Boolean(value);
  if (answeredPending) session.askedSlotId = undefined;

  const record: MutationRecord = {
    at: new Date().toISOString(),
    slotId,
    from: previous,
    to: value,
    origin: mutation.origin,
    // Only a SOURCE-filled value counts as an override. Replacing their own
    // earlier answer is just changing their mind, and flagging that as
    // contradicting something would be noise.
    overrode: previous && previousSource && previousSource !== 'OPERATOR' ? previousSource : undefined,
  };
  session.edits.push(record);

  return { applied: true, answeredPending, record };
}

/**
 * What Solomon says when the operator changed something on the console.
 *
 * Spoken confirmation is SHORT and only names what moved — the card already shows
 * the new value, and reading back something the operator is looking at is how a
 * confirmation becomes an interruption.
 *
 * An override is called out, because contradicting a source is the one case where
 * they may want to know what they just displaced.
 */
export function mutationRemark(record: MutationRecord): string {
  const label = record.slotId.replace(/_/g, ' ');
  if (!record.to) return `Cleared ${label}.`;
  if (record.overrode === 'CONNECTED_DATA') return `Using yours for ${label} instead of what your connected data had.`;
  if (record.overrode === 'RESEARCH') return `Using yours for ${label} instead of what I looked up.`;
  return `Got it — ${label} updated.`;
}
