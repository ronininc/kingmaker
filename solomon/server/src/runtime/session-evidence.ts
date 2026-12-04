// SESSION EVIDENCE — what Solomon currently believes, on screen, as it changes.
//
// The evidence console is not a place answers go. It is the surface where the
// operator WATCHES THEIR WORDS TAKE EFFECT: every slot filled, every value and
// where it came from, every correction that moved the goal. Speaking to Solomon
// should look like manipulating something, because that is what it is.
//
// ── THIS IS WHAT MAKES PERSISTENCE SAFE ──────────────────────────────────────
//
// Restoring a session silently is the failure this runtime keeps finding: a
// system holding a belief the operator cannot see. The forged approvedBy, the
// ownership flag re-derived from sanitised text, the audit that recorded an
// approval nobody gave — all the same shape.
//
// Rendering the session AS EVIDENCE removes the objection rather than mitigating
// it. There is no hidden state to resume into, because the state is the screen.
// A spoken recap confirms once and is forgotten; this is visible for as long as
// the work is open, and it is the thing being edited.
//
// ── EVERY VALUE CARRIES ITS PROVENANCE ───────────────────────────────────────
//
// "You told me", "from Clover", "I looked this up" are different claims with
// different reliability, and an operator correcting a wrong value needs to know
// which they are arguing with. A value with no visible source is one they cannot
// audit — the same rule as every other surface here.

import type { ElicitationSession } from './elicitation-session.js';
import { autoFill, readyToBuild, type SlotSource } from '../intelligence/requirement-elicitation.js';

export type CardState = 'ANSWERED' | 'FROM_DATA' | 'RESEARCHED' | 'NEEDED' | 'ASKING';

export interface SessionEvidenceCard {
  slotId: string;
  label: string;
  value: string;
  state: CardState;
  /** Plain words. The operator reads this, not an enum. */
  sourceLabel: string;
  /** Nothing can be built without it. */
  blocking: boolean;
  /** TRUE when the operator may change this from the console. */
  editable: boolean;
}

export interface SessionEvidence {
  sessionId: string;
  goal: string;
  deliverable: string;
  forWhom?: string;
  cards: SessionEvidenceCard[];
  progress: { answered: number; total: number; blockingLeft: number };
  readyToBuild: boolean;
  /** How the goal has moved, so a correction is visible rather than implied. */
  corrections: Array<{ at: string; from: string; to: string; dropped: string[] }>;
  /** Every parameter change, spoken or touched — the project's own history. */
  edits: ElicitationSession['edits'];
  /** One line for the top of the surface. */
  headline: string;
}

const SOURCE_LABEL: Record<SlotSource, string> = {
  OPERATOR: 'you told me',
  CONNECTED_DATA: 'from your connected data',
  RESEARCH: 'I looked this up',
};

const STATE_FOR: Record<SlotSource, CardState> = {
  OPERATOR: 'ANSWERED',
  CONNECTED_DATA: 'FROM_DATA',
  RESEARCH: 'RESEARCHED',
};

/** A slot id rendered as something a person would read. */
function labelFor(slotId: string): string {
  return slotId.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
}

/**
 * Project the session onto the evidence surface.
 *
 * Called on EVERY turn, not only on resume — the point is that the operator
 * watches it change as they speak, so a value appearing is the feedback that
 * their words landed.
 */
export function sessionAsEvidence(session: ElicitationSession): SessionEvidence {
  const filled = autoFill(session.checklist, {
    connected: session.connected, researched: session.researched, answered: session.answers,
  });
  const ready = readyToBuild(filled);

  const cards: SessionEvidenceCard[] = filled.slots.map((slot) => {
    const asking = session.askedSlotId === slot.id;
    if (!slot.value) {
      return {
        slotId: slot.id, label: labelFor(slot.id), value: '',
        state: asking ? 'ASKING' : 'NEEDED',
        sourceLabel: asking ? 'asking you now' : 'still needed',
        blocking: slot.blocking,
        // An unanswered slot is editable so the operator can jump ahead rather
        // than being marched through in Solomon's order.
        editable: true,
      };
    }
    const from = slot.filledFrom ?? 'OPERATOR';
    return {
      slotId: slot.id, label: labelFor(slot.id), value: slot.value,
      state: STATE_FOR[from], sourceLabel: SOURCE_LABEL[from],
      blocking: slot.blocking,
      // EVERYTHING is editable, including what came from Clover and what was
      // researched. The operator is the authority on their own business, and a
      // value they cannot change is one they have to work around.
      editable: true,
    };
  });

  const answered = cards.filter((c) => c.value).length;
  return {
    sessionId: session.sessionId,
    goal: session.goal,
    deliverable: session.deliverable,
    forWhom: session.forWhom,
    cards,
    progress: { answered, total: cards.length, blockingLeft: ready.missingBlocking.length },
    readyToBuild: ready.ready,
    corrections: session.corrections,
    edits: session.edits ?? [],
    headline: ready.ready
      ? `Ready to build: ${session.deliverable}${session.forWhom ? ` for the ${session.forWhom}` : ''}.`
      : `Building a ${session.deliverable}${session.forWhom ? ` for the ${session.forWhom}` : ''} — ${answered} of ${cards.length} known, ${ready.missingBlocking.length} still needed.`,
  };
}

/**
 * What Solomon says when it picks a session back up.
 *
 * ONE SENTENCE. The detail is already on screen, and reading nine answers aloud
 * to someone who can see them is how a helpful recap becomes a thing people talk
 * over. The screen carries the state; the voice carries only what changed.
 */
export function resumeRemark(evidence: SessionEvidence, ageMs: number): string {
  const mins = Math.round(ageMs / 60_000);
  const when = mins < 1 ? 'a moment ago' : mins < 60 ? `${mins} minutes ago` : `${Math.round(mins / 60)} hours ago`;
  return `Picking up the ${evidence.deliverable} we started ${when} — it is on screen. ${
    evidence.readyToBuild
      ? 'Everything I need is there; say build when you want it.'
      : `${evidence.progress.blockingLeft} thing${evidence.progress.blockingLeft === 1 ? '' : 's'} still to settle.`
  }`;
}
