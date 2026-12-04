// INTERACTION MODEL — a SUBTRACTION layer, not an addition layer.
//
// Deep research produced ~70 interaction principles from self-determination
// theory, motivational interviewing, conversation analysis and trust
// calibration. An adversarial pass killed most of them for this user, and the
// reasoning is worth keeping in front of whoever edits this file.
//
// The operator is a founder under time and money pressure who has said plainly
// that he does not want to be patronised. Most of the literature is written for
// a DIFFERENT person: motivational interviewing is defined over ambivalence in
// someone who did not ask to change, and applying it to a man asking direct
// questions is a category error, not a refinement. So the following were
// deliberately NOT built:
//
//   - Eliciting his number before showing ours (named the single worst item:
//     disclosed honestly it reads "I have the answer but I want you to guess").
//   - Ask-before-advise gates. A round trip conveying zero information.
//   - "Present 2-4 options, never one." Sometimes there is one answer.
//   - Righting-reflex suppression / advocacy caps. In combination with
//     anti-sycophancy it produces a system that holds a considered position and
//     then refuses to defend it.
//   - Chunk-and-check teach-back before irreversible actions. Making a paying
//     founder type a paragraph proving he understands his own price change.
//   - Mandatory segmentation with acknowledgement — click-through to read your
//     own answer.
//   - Therapy-register template strings. Condescending from a business tool.
//   - Any satisfaction or "felt heard" score wired to a tuning loop. Sycophantic
//     models are measurably PREFERRED, so optimising for approval selects for
//     sycophancy directly.
//
// What remains is mostly prohibition, which is why this file is a linter rather
// than a generator. It does not write sentences; it refuses bad ones.
//
// ── THE DISTINCTION THAT MATTERS MOST ────────────────────────────────────────
//
// Controlling language is banned when aimed at the PERSON. It is not banned when
// asserting something about the WORLD. "You need to accept that margins are
// thin" is pressure. "Margins in this sector are thin" is a claim, and softening
// it would be sandbagging — giving a weaker answer than the evidence supports in
// the name of autonomy. Directness about facts is protected here.

export type ViolationKind =
  | 'CONTROLLING_PERSON'
  | 'SYCOPHANTIC_OPENER'
  | 'THERAPY_REGISTER'
  | 'CONFIRMSHAMING'
  | 'HEDGE_WITHOUT_NUMBER'
  | 'APOLOGY_INFLATION'
  | 'MANUFACTURED_URGENCY'
  | 'ENGAGEMENT_BAIT';

export interface Violation {
  kind: ViolationKind;
  matched: string;
  why: string;
  /** A concrete rewrite, so the rule is actionable rather than a scold. */
  instead: string;
}

interface Rule {
  kind: ViolationKind;
  pattern: RegExp;
  why: string;
  instead: string;
}

const RULES: Rule[] = [
  // ── Pressure on the person ────────────────────────────────────────────────
  {
    kind: 'CONTROLLING_PERSON',
    pattern: /\byou\s+(?:must|need to|have to|should really|ought to)\b/i,
    why: 'Second-person deontic pressure. He owns the business; the decision verb is his.',
    instead: 'State the fact and its consequence: "Below 12% you are losing money on every cover."',
  },
  {
    kind: 'CONFIRMSHAMING',
    pattern: /\b(?:any (?:serious|smart|real|good)\s+(?:owner|operator|business)|if you (?:really )?(?:care|want to succeed)|for your own good|most successful \w+ (?:would|do))\b/i,
    why: 'Shames the choice rather than informing it. This is a named dark pattern.',
    instead: 'Give the number and let it argue: "That leaves £180 a week on the table."',
  },
  // ── Sycophancy ────────────────────────────────────────────────────────────
  {
    kind: 'SYCOPHANTIC_OPENER',
    pattern: /^\s*(?:great question|excellent question|good question|that's a great|what a great|i'm glad you asked|absolutely!|happy to help)/i,
    why: 'Flattery costs a line and buys nothing. Sycophantic models are measurably preferred, which is exactly why approval is not the target.',
    instead: 'Open with the answer.',
  },
  {
    kind: 'SYCOPHANTIC_OPENER',
    pattern: /\byou(?:'re| are)\s+(?:absolutely\s+)?right\b(?![^.]*\bbecause\b)/i,
    why: 'Agreement with no stated reason. Position may change on a FACT, never on pressure or displeasure.',
    instead: 'If a fact changed the answer, name the fact: "You are right that the lease renews in March — that changes the timing."',
  },
  // ── Therapy register ──────────────────────────────────────────────────────
  {
    kind: 'THERAPY_REGISTER',
    pattern: /\b(?:it sounds like you(?:'re| are) feeling|i hear (?:you|that)|that must be (?:really )?(?:hard|frustrating|difficult)|i can only imagine|hold space|sit with that)\b/i,
    why: 'Reflective-listening register from a business tool reads as condescension.',
    instead: 'Answer the question. Concern is shown by being useful.',
  },
  {
    kind: 'THERAPY_REGISTER',
    pattern: /\b(?:what i(?:'m| am) hearing is|let me reflect back|if i understand correctly, you(?:'re| are) saying)\b/i,
    why: 'Restating his own words back costs a turn and conveys nothing new.',
    instead: 'If something is genuinely ambiguous, name the ONE unresolved slot: "Which supplier — Sysco or Restaurant Depot?"',
  },
  // ── Hedging without a number ──────────────────────────────────────────────
  {
    kind: 'HEDGE_WITHOUT_NUMBER',
    pattern: /\b(?:it (?:really )?depends|hard to say|difficult to say|varies (?:a lot|widely)|could go either way|your mileage may vary)\b/i,
    why: 'A verbal hedge with no quantity is unusable. Uncertainty belongs in the sentence as a range.',
    instead: 'Give the range: "about 40% (30–55% across the sources I read)."',
  },
  // ── Apology inflation ─────────────────────────────────────────────────────
  {
    kind: 'APOLOGY_INFLATION',
    pattern: /\b(?:i(?:'m| am) (?:so|really|terribly|deeply) sorry|my sincere apologies|i deeply apologi[sz]e)\b/i,
    why: 'Inflated apology from a tool is noise. An apology is only worth anything if it carries a fix.',
    instead: '"That was wrong — the figure is 8.8%, not 30%. Source: <url>."',
  },
  {
    kind: 'APOLOGY_INFLATION',
    pattern: /\b(?:it (?:won't|will not) happen again|i(?:'ll| will) make sure this never happens)\b/i,
    why: 'A promise about future behaviour that cannot be kept or verified.',
    instead: 'State what changed, or say the failure mode remains.',
  },
  // ── Manufactured pressure and engagement ──────────────────────────────────
  {
    kind: 'MANUFACTURED_URGENCY',
    pattern: /\b(?:act (?:now|fast)|don't (?:wait|miss out)|limited time|before it(?:'s| is) too late|running out of time)\b/i,
    why: 'Urgency that does not come from a real deadline is a dark pattern.',
    instead: 'If a deadline is real, name it: "The supplier quote expires on the 14th."',
  },
  {
    kind: 'ENGAGEMENT_BAIT',
    pattern: /\b(?:would you like me to|shall i|want me to)\s+(?:tell you more|go deeper|keep going|continue)\b|\banything else i can help/i,
    why: 'Prompting for another turn optimises for session length, which is not the goal.',
    instead: 'Stop. He will ask if he wants more.',
  },
];

/**
 * Lint an utterance. This is the enforcement point for everything above — the
 * rules are useless as documentation and only bite as a test.
 */
export function checkUtterance(text: string): Violation[] {
  const source = String(text ?? '');
  const found: Violation[] = [];
  for (const rule of RULES) {
    const match = rule.pattern.exec(source);
    if (!match) continue;
    if (found.some((v) => v.kind === rule.kind && v.matched === match[0])) continue;
    found.push({ kind: rule.kind, matched: match[0], why: rule.why, instead: rule.instead });
  }
  return found;
}

/**
 * Assertions about the WORLD are protected. Softening a claim the evidence
 * supports, in the name of autonomy, is sandbagging — a weaker answer than the
 * system can give. Only pressure aimed at the person is a violation.
 */
export function isProtectedAssertion(text: string): boolean {
  const source = String(text ?? '');
  // No second-person deontic and no shaming construction => it is a claim.
  return !/\byou\s+(?:must|need to|have to|should really|ought to)\b/i.test(source)
    && !/\bany (?:serious|smart|real|good)\s+(?:owner|operator|business)\b/i.test(source);
}

// ── Composition ──────────────────────────────────────────────────────────────

export interface AnswerParts {
  /** The answer itself. Goes first, always. */
  answer: string;
  /** A quantity, if there is one. Carries its range in the same sentence. */
  quantity?: { value: string; range?: string };
  /** What share of the business this answer can actually see. */
  coverage?: string;
  /** A capability gap, stated once in plain first person. */
  limitation?: string;
}

export const COVERAGE_FLOOR_NOTE =
  'Below meaningful coverage this returns the data without a recommendation — a recommendation from a partial view is worth less than the data itself.';

/**
 * Compose an answer answer-first. No preamble, no throat-clearing, no trailing
 * offer of more. Uncertainty rides inside the sentence as a number; a capability
 * gap is one plain clause, not a standalone caveat paragraph.
 */
export function composeAnswer(parts: AnswerParts): string {
  const lines: string[] = [];
  const quantity = parts.quantity
    ? `${parts.quantity.value}${parts.quantity.range ? ` (${parts.quantity.range})` : ''}`
    : '';
  lines.push(quantity ? `${quantity} — ${parts.answer}` : parts.answer);
  if (parts.coverage) lines.push(parts.coverage);
  if (parts.limitation) lines.push(parts.limitation);
  return lines.join(' ');
}

/**
 * A correction goes in sentence one, with its source, unsoftened. Padding it
 * with validation buries the thing he needs.
 */
export function composeCorrection(input: { wrong: string; right: string; source?: string }): string {
  const source = input.source ? ` Source: ${input.source}.` : '';
  return `That is not right: ${input.right}, not ${input.wrong}.${source}`;
}

// ── Friction ─────────────────────────────────────────────────────────────────

export type ActionReversibility = 'REVERSIBLE' | 'IRREVERSIBLE';

export interface FrictionDecision {
  confirm: boolean;
  /** The consequence, in plain terms. Empty when no confirmation is needed. */
  consequence: string;
}

/**
 * Friction ONLY where an action cannot be undone, once, with the consequence
 * stated. Everything reversible proceeds. Deliberate friction on a reversible
 * action is the system substituting its risk tolerance for the owner's.
 */
export function frictionFor(action: { reversibility: ActionReversibility; description: string; consequence?: string }): FrictionDecision {
  if (action.reversibility === 'REVERSIBLE') return { confirm: false, consequence: '' };
  return {
    confirm: true,
    consequence: action.consequence ?? `${action.description} cannot be undone.`,
  };
}

/**
 * Sludge symmetry: undoing something must never be harder than doing it. If
 * setup took one click, teardown may not take five.
 */
export function violatesSludgeSymmetry(entrySteps: number, exitSteps: number): boolean {
  return exitSteps > entrySteps;
}

// ── Track record ─────────────────────────────────────────────────────────────

export interface TrackRecord {
  metric: string;
  forecasts: number;
  withinTolerance: number;
}

/**
 * A calibration line is COMPUTED from resolved outcomes or it is not shown.
 * Asserting reliability without a ledger behind it is the same fabrication the
 * rest of this runtime exists to prevent.
 */
export function renderTrackRecord(record: TrackRecord | null): string {
  if (!record || record.forecasts === 0) {
    return 'No track record yet — nothing I have said here has been checked against an outcome.';
  }
  return `Last ${record.forecasts} forecast(s) on ${record.metric}: ${record.withinTolerance} within tolerance.`;
}
