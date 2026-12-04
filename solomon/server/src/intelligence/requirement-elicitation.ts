// REQUIREMENT ELICITATION — Solomon owns the checklist, because the operator
// should not have to know what to ask for.
//
// "We're building a website today" is a complete sentence and a useless brief. A
// website needs a purpose, an audience, a thing you want people to DO, contact
// details, hours, and something to look at. The operator knows all of that about
// their business and none of it as a specification, and asking them to produce
// one is asking them to do the job they came here to delegate.
//
// So Solomon holds the list and works through it.
//
// ── THE RULE THAT DECIDES WHETHER THIS IS HELPFUL OR EXHAUSTING ──────────────
//
// NEVER ASK FOR SOMETHING YOU CAN FIND OUT.
//
// If Clover is connected, the menu is already known — asking for it is asking the
// operator to read their own data back to a system that has it. If the answer is
// generic ("what pages does a restaurant site need"), that is research, not an
// interview question. What is left is the small set of things only they know:
// what they are trying to achieve, what makes them different, what they want a
// visitor to do.
//
// A checklist that asks everything is a form. A checklist that asks only the
// irreducible is a conversation.
//
// ── AND IT NEVER FILLS A GAP BY GUESSING ─────────────────────────────────────
//
// An unfilled slot stays UNKNOWN. It is not defaulted to something plausible and
// it is not inferred from an adjacent answer, because a specification the
// operator never agreed to is one they discover at the end, in the artifact.

export type SlotSource = 'OPERATOR' | 'CONNECTED_DATA' | 'RESEARCH';

export interface RequirementSlot {
  id: string;
  /** Asked aloud, so it has to sound like a person. */
  question: string;
  /** Why it is needed — the operator can push back on a question they understand. */
  why: string;
  /** Nothing can be built without this. */
  blocking: boolean;
  /**
   * Where this could come from, in preference order. OPERATOR-only slots are the
   * interview; everything else should be filled before a question is asked.
   */
  fillableBy: SlotSource[];
  value?: string;
  filledFrom?: SlotSource;
  /** How many other slots this one informs — asked earlier when it unlocks more. */
  unlocks?: number;
}

export interface Checklist {
  deliverable: string;
  slots: RequirementSlot[];
}

/**
 * What a website actually requires.
 *
 * Ordered by what a person would ask in that order: purpose before audience,
 * audience before content, content before contact details. An interview that
 * jumps around feels like a form even when the questions are good.
 */
export function websiteChecklist(): Checklist {
  return {
    deliverable: 'website',
    slots: [
      {
        id: 'purpose', blocking: true, fillableBy: ['OPERATOR'], unlocks: 3,
        question: 'What do you want this site to do for you — bring in bookings, sell online, or just make sure people can find you?',
        why: 'Everything else follows from this. A booking site and a menu site are different builds, not different colours.',
      },
      {
        id: 'primary_action', blocking: true, fillableBy: ['OPERATOR'], unlocks: 2,
        question: 'When someone lands on it, what is the one thing you want them to do?',
        why: 'A page with one clear action outperforms a page with five. Without this, the design has nothing to point at.',
      },
      {
        id: 'business_name', blocking: true, fillableBy: ['CONNECTED_DATA', 'OPERATOR'],
        question: 'What name should be on it?',
        why: 'It is the first thing anyone reads.',
      },
      {
        id: 'contact', blocking: true, fillableBy: ['CONNECTED_DATA', 'OPERATOR'],
        question: 'What is the best phone number and address to put on it?',
        why: 'A local site without contact details fails the one job most visitors came for.',
      },
      {
        id: 'hours', blocking: true, fillableBy: ['CONNECTED_DATA', 'OPERATOR'],
        question: 'What are your hours?',
        why: '"Are they open" is the most common question a local site is asked.',
      },
      {
        id: 'offering', blocking: true, fillableBy: ['CONNECTED_DATA', 'OPERATOR'],
        question: 'What are you selling — do you want the full menu on there, or just highlights?',
        why: 'The site needs something to actually show.',
      },
      {
        id: 'differentiator', blocking: false, fillableBy: ['OPERATOR'], unlocks: 1,
        question: 'What makes people choose you over the place down the street?',
        why: 'This is the copy nobody else can write, and it is what makes the site sound like you rather than a template.',
      },
      {
        id: 'pages', blocking: false, fillableBy: ['RESEARCH', 'OPERATOR'],
        question: 'Any particular pages you want beyond the basics?',
        why: 'The standard set can be researched; only the unusual ones need asking about.',
      },
      {
        id: 'imagery', blocking: false, fillableBy: ['OPERATOR', 'RESEARCH'],
        question: 'Do you have photos you want used, or should I source them?',
        why: 'Real photos of a real place beat stock every time, but only if they exist.',
      },
    ],
  };
}

/**
 * Human-authored direction for visual/media work. Connected sources may supply
 * factual context and references, but none of these fields may be invented by
 * a renderer or helper model: they describe what the operator means and likes.
 */
export function mediaChecklist(): Checklist {
  return {
    deliverable: 'media',
    slots: [
      { id: 'purposeAudience', blocking: true, fillableBy: ['OPERATOR'], unlocks: 5, question: 'Who is this for, what should they understand or do, and where will it be seen?', why: 'Purpose and audience decide what every visual choice is trying to accomplish.' },
      { id: 'meaningStory', blocking: true, fillableBy: ['OPERATOR'], unlocks: 4, question: 'What specific moment, story, or idea should it communicate? Give me the context a generic model would miss.', why: 'The operator supplies the meaning; an engine can only execute it.' },
      { id: 'visualTaste', blocking: true, fillableBy: ['OPERATOR'], unlocks: 3, question: 'Describe the visual taste in your own words. What should it feel like, and which references or contrasts capture that?', why: 'Taste is a human decision and must survive every engine handoff.' },
      { id: 'mustHave', blocking: true, fillableBy: ['OPERATOR'], unlocks: 2, question: 'Which details are non-negotiable: subjects, environment, wording, camera behavior, or continuity?', why: 'These are acceptance constraints, not suggestions.' },
      { id: 'mustAvoid', blocking: true, fillableBy: ['OPERATOR'], unlocks: 1, question: 'What would make the result feel generic, wrong, dishonest, or off-brand?', why: 'Explicit exclusions stop automated iteration from drifting.' },
      { id: 'successTest', blocking: true, fillableBy: ['OPERATOR'], question: 'What visible result would make you call it finished and exceptional?', why: 'Solomon needs the operator\'s definition of done to verify a draft.' },
    ],
  };
}

/**
 * The fabrication/Digital Twin version of the same contract. Research can
 * contribute material properties or standards later, but the intended use,
 * ingenuity, constraints, hazards and success thresholds remain the human's.
 */
export function fabricationChecklist(): Checklist {
  return {
    deliverable: 'fabrication',
    slots: [
      { id: 'purposeAudience', blocking: true, fillableBy: ['OPERATOR'], unlocks: 5, question: 'Who will use this, what must it accomplish, and in what real operating environment?', why: 'The Digital Twin cannot test the right behavior without a real use case and environment.' },
      { id: 'meaningStory', blocking: true, fillableBy: ['OPERATOR'], unlocks: 4, question: 'Describe the operating scenario and the ingenious principle you want the concept to explore. What context would an ordinary CAD model miss?', why: 'The operator supplies the concept and intended ingenuity; CAD engines implement it.' },
      { id: 'visualTaste', blocking: true, fillableBy: ['OPERATOR'], unlocks: 3, question: 'Describe the intended form, ergonomics, material character, and visual language in your own words.', why: 'Form and feel are design decisions, even when the result is mechanical.' },
      { id: 'mustHave', blocking: true, fillableBy: ['OPERATOR'], unlocks: 2, question: 'Which interfaces, dimensions, loads, tolerances, materials, motions, and compatibility requirements are non-negotiable?', why: 'These become the bounded engineering constraints supplied to every fabrication engine.' },
      { id: 'mustAvoid', blocking: true, fillableBy: ['OPERATOR'], unlocks: 1, question: 'Which hazards, failure modes, manufacturing problems, or unwanted compromises must the Digital Twin test against?', why: 'A useful concept test has to look for the failures the operator cares about.' },
      { id: 'successTest', blocking: true, fillableBy: ['OPERATOR'], question: 'What measurable Digital Twin tests and thresholds would prove this concept deserves a physical prototype?', why: 'A simulation is not a pass until it meets the operator\'s measurable threshold.' },
    ],
  };
}

// ── DERIVING THE CHECKLIST FROM EVIDENCE ─────────────────────────────────────
//
// websiteChecklist() below is one author's opinion compiled into code. That is a
// reasonable starting point and a bad ceiling: it only covers deliverables
// somebody anticipated, it cannot say WHY any slot is on the list, and it goes
// stale silently as practice moves.
//
// So the checklist is also RESEARCHED. Solomon looks up what the thing actually
// requires, derives slots from what it finds, and can then answer "why are you
// asking me that?" with a source instead of an assertion.
//
// This is the same discipline as every other claim in the runtime: a requirement
// I cannot point at is a requirement it made up.
//
// The lookup is generic by construction — "what a restaurant website needs" —
// so no operator data crosses the boundary to ask it.

/** Phrases that introduce a requirement in ordinary prose. */
const REQUIREMENT_CUE =
  /\b(?:must (?:have|include)|should (?:have|include)|needs? (?:to have |to include )?|essential(?:ly)?|make sure (?:you |to )?(?:have |include )?|don't forget|always include|every \w+ (?:site|page) needs)\b/gi;

/** Requirement subjects worth a slot, mapped to how Solomon would ask for them. */
const KNOWN_REQUIREMENTS: Array<{ match: RegExp; id: string; question: string; blocking: boolean; fillableBy: SlotSource[] }> = [
  { match: /\b(?:opening )?hours?\b|\bwhen you'?re open\b/i, id: 'hours', blocking: true, fillableBy: ['CONNECTED_DATA', 'OPERATOR'], question: 'What are your hours?' },
  { match: /\bphone|contact|address|location|directions?\b/i, id: 'contact', blocking: true, fillableBy: ['CONNECTED_DATA', 'OPERATOR'], question: 'What is the best phone number and address to put on it?' },
  { match: /\bmenu|products?|services?|offerings?|catalogue?\b/i, id: 'offering', blocking: true, fillableBy: ['CONNECTED_DATA', 'OPERATOR'], question: 'What are you selling — full list, or just highlights?' },
  { match: /\bphotos?|images?|imagery|gallery\b/i, id: 'imagery', blocking: false, fillableBy: ['OPERATOR', 'RESEARCH'], question: 'Do you have photos you want used, or should I source them?' },
  { match: /\breviews?|testimonials?|social proof\b/i, id: 'social_proof', blocking: false, fillableBy: ['CONNECTED_DATA', 'OPERATOR'], question: 'Do you want reviews on there? I can pull them if your profile is connected.' },
  { match: /\bcall[- ]to[- ]action|cta\b/i, id: 'primary_action', blocking: true, fillableBy: ['OPERATOR'], question: 'When someone lands on it, what is the one thing you want them to do?' },
  { match: /\bmobile|responsive\b/i, id: 'mobile', blocking: false, fillableBy: ['RESEARCH'], question: 'Should it be built mobile-first?' },
  { match: /\bonline order(?:ing)?|book(?:ing)?|reservations?\b/i, id: 'transaction', blocking: false, fillableBy: ['OPERATOR'], question: 'Do people need to order or book directly on the site?' },
  { match: /\baccessib\w+|wcag|alt text\b/i, id: 'accessibility', blocking: false, fillableBy: ['RESEARCH'], question: 'Any accessibility requirements beyond the standard ones?' },
  { match: /\bfaq\b|frequently asked\b/i, id: 'faq', blocking: false, fillableBy: ['OPERATOR'], question: 'Are there questions customers always ask that should be answered up front?' },
];

export interface DerivedSlot extends RequirementSlot {
  /** Why this slot is on the list — the sources that said so. */
  evidence: Array<{ url: string; phrase: string }>;
  /** How many independent sources called for it. */
  support: number;
}

export interface DerivationResult {
  slots: DerivedSlot[];
  /** Requirement language found that maps to no known slot. */
  unrecognised: string[];
  reason: string;
}

/**
 * The lookup that discovers what a deliverable requires.
 *
 * Generic on purpose: it asks what the WORLD says this kind of thing needs, never
 * anything about the operator, so it crosses the boundary with nothing of theirs.
 */
export function checklistResearchQuery(deliverable: string, forWhom?: string): string {
  const subject = [forWhom, deliverable].filter(Boolean).join(' ').trim();
  return `what a ${subject} needs essential elements`.replace(/\s+/g, ' ');
}

/**
 * Derive checklist slots from retrieved text.
 *
 * Deterministic — it looks for requirement language and maps the subject to a
 * known slot. No model is consulted, so it cannot invent a requirement nobody
 * wrote, and every slot it produces carries the phrase and URL that produced it.
 *
 * Requirement language that maps to nothing known is REPORTED rather than
 * dropped: it is the signal that the known-requirements table is behind, and
 * silently discarding it is how the table stays behind.
 */
export function deriveSlotsFromEvidence(sources: Array<{ url: string; extract: string }>): DerivationResult {
  const found = new Map<string, DerivedSlot>();
  const unrecognised: string[] = [];

  for (const source of sources ?? []) {
    const text = String(source?.extract ?? '');
    if (!source?.url || !text.trim()) continue;
    REQUIREMENT_CUE.lastIndex = 0;
    let cue: RegExpExecArray | null;
    while ((cue = REQUIREMENT_CUE.exec(text))) {
      // The requirement is what FOLLOWS the cue, bounded to one clause.
      const clause = text.slice(cue.index, cue.index + 120).split(/[.;!?]/)[0] ?? '';

      // ALL matching requirements, not the first. Guidance text lists them
      // together constantly — "must include your opening hours and a phone
      // number", "Essential: hours, contact details, and the menu" — and .find()
      // returned only `hours`, silently dropping every other requirement in the
      // same sentence. The commonest shape of the input was the one being lost.
      const matches = KNOWN_REQUIREMENTS.filter((k) => k.match.test(clause));
      if (matches.length === 0) {
        const trimmed = clause.trim();
        if (trimmed.length > 12 && !unrecognised.includes(trimmed)) unrecognised.push(trimmed);
        continue;
      }
      const evidence = { url: source.url, phrase: clause.trim().slice(0, 100) };
      for (const known of matches) {
        const existing = found.get(known.id);
        if (existing) {
          // One source saying a thing twice is not two sources saying it.
          if (!existing.evidence.some((e) => e.url === source.url)) {
            existing.evidence.push(evidence);
            existing.support += 1;
          }
          continue;
        }
        found.set(known.id, {
          id: known.id, question: known.question, blocking: known.blocking, fillableBy: known.fillableBy,
          why: 'Asked because retrieved guidance calls for it.',
          evidence: [evidence], support: 1,
        });
      }
    }
  }

  const slots = [...found.values()].sort((a, b) => b.support - a.support);
  for (const slot of slots) {
    // The WHY becomes citable, so "why are you asking me that?" has an answer.
    slot.why = `${slot.support} of the sources I read call for this — e.g. "${slot.evidence[0]!.phrase}".`;
  }
  return {
    slots,
    unrecognised,
    // THREE OUTCOMES, not two. "Found nothing" and "found requirements I could
    // not map" are different facts, and reporting the second as the first is
    // exactly what hides the known-requirements table falling behind — the
    // unmapped phrases are the signal that it needs extending.
    reason: slots.length === 0 && unrecognised.length === 0
      ? 'No requirement language was found in the retrieved text, so nothing could be derived.'
      : slots.length === 0
        ? `Found ${unrecognised.length} requirement phrase(s) but none matched a known slot, so they are reported rather than dropped — the known-requirements table needs extending.`
        : `Derived ${slots.length} requirement(s) from ${sources.length} source(s).${unrecognised.length > 0 ? ` ${unrecognised.length} requirement phrase(s) matched no known slot and are reported rather than dropped.` : ''}`,
  };
}

export interface ResearchedChecklist extends Checklist {
  /** TRUE when research contributed. FALSE means this is the preset alone. */
  grounded: boolean;
  derivation: string;
  unrecognised: string[];
}

/**
 * Build the checklist for a deliverable, using evidence where there is any.
 *
 * FAILS SOFT, not closed. If research returns nothing the preset still runs —
 * refusing to interview because a lookup failed would punish the operator for a
 * network problem. But `grounded` says which happened, so a preset-only checklist
 * is never presented as a researched one.
 *
 * Preset slots are KEPT even when research does not mention them. Absence of a
 * phrase in six snippets is not evidence that a website does not need a name, and
 * treating it as such would let a thin search result delete a real requirement.
 */
export function buildResearchedChecklist(
  preset: Checklist,
  sources: Array<{ url: string; extract: string }>,
): ResearchedChecklist {
  const derived = deriveSlotsFromEvidence(sources ?? []);
  const byId = new Map(preset.slots.map((s) => [s.id, s]));

  for (const slot of derived.slots) {
    const existing = byId.get(slot.id);
    if (existing) {
      // Research CONFIRMS an existing slot — upgrade its justification from an
      // assertion to a citation, but never weaken its blocking status on the
      // strength of a snippet.
      byId.set(slot.id, { ...existing, why: slot.why, blocking: existing.blocking || slot.blocking });
      continue;
    }
    byId.set(slot.id, slot);
  }

  return {
    deliverable: preset.deliverable,
    slots: [...byId.values()],
    grounded: derived.slots.length > 0,
    derivation: derived.reason,
    unrecognised: derived.unrecognised,
  };
}

export interface FillSources {
  /** Facts already known from a connected system. */
  connected?: Record<string, string>;
  /** Answers a generic lookup produced. */
  researched?: Record<string, string>;
  /** What the operator has told us so far. */
  answered?: Record<string, string>;
}

/**
 * Fill everything that does not need asking.
 *
 * Preference order is deliberate: what the operator SAID beats what a system
 * holds, which beats what research suggests. They are allowed to override their
 * own data — the Clover record may be out of date and they are the authority on
 * their own business.
 */
export function autoFill(checklist: Checklist, sources: FillSources): Checklist {
  const slots = checklist.slots.map((slot) => {
    const answered = sources.answered?.[slot.id];
    if (answered?.trim()) return { ...slot, value: answered.trim(), filledFrom: 'OPERATOR' as const };

    if (slot.fillableBy.includes('CONNECTED_DATA')) {
      const known = sources.connected?.[slot.id];
      if (known?.trim()) return { ...slot, value: known.trim(), filledFrom: 'CONNECTED_DATA' as const };
    }
    if (slot.fillableBy.includes('RESEARCH')) {
      const found = sources.researched?.[slot.id];
      if (found?.trim()) return { ...slot, value: found.trim(), filledFrom: 'RESEARCH' as const };
    }
    // Unfilled stays UNFILLED. Never defaulted to something plausible — a
    // specification the operator never agreed to is one they meet in the artifact.
    return { ...slot, value: undefined, filledFrom: undefined };
  });
  return { ...checklist, slots };
}

export interface NextQuestion {
  slotId: string;
  question: string;
  why: string;
  /** Where this sits, so the operator can see the end of it. */
  progress: { answered: number; remaining: number; blocking: number };
}

/**
 * The next thing to ask, or nothing when the checklist is satisfied.
 *
 * Blocking slots first, and within those the one that unlocks the most — asking
 * the purpose before the colour scheme means later questions can be skipped
 * entirely once the purpose rules them out.
 */
export function nextQuestion(checklist: Checklist): NextQuestion | null {
  const unfilled = checklist.slots.filter((s) => !s.value);
  // Only OPERATOR-answerable slots become questions. Anything still fillable from
  // data or research is a lookup Solomon owes, not a question the operator owes.
  const askable = unfilled.filter((s) => s.fillableBy.includes('OPERATOR'));
  if (askable.length === 0) return null;

  const ranked = [...askable].sort((a, b) => {
    if (a.blocking !== b.blocking) return a.blocking ? -1 : 1;
    return (b.unlocks ?? 0) - (a.unlocks ?? 0);
  });
  const pick = ranked[0]!;
  const answered = checklist.slots.filter((s) => s.value).length;
  return {
    slotId: pick.id,
    question: pick.question,
    why: pick.why,
    progress: {
      answered,
      remaining: checklist.slots.length - answered,
      blocking: unfilled.filter((s) => s.blocking).length,
    },
  };
}

export interface BuildReadiness {
  ready: boolean;
  missingBlocking: string[];
  /** Everything that WAS filled, and from where — the operator can audit it. */
  filled: Array<{ id: string; value: string; from: SlotSource }>;
  reason: string;
}

/**
 * May the build start? Blocking slots only — the optional ones make it better,
 * not possible, and holding a build hostage to "any particular pages?" is how an
 * assistant becomes something the operator works around.
 */
export function readyToBuild(checklist: Checklist): BuildReadiness {
  const missingBlocking = checklist.slots.filter((s) => s.blocking && !s.value).map((s) => s.id);
  const filled = checklist.slots
    .filter((s) => s.value && s.filledFrom)
    .map((s) => ({ id: s.id, value: s.value!, from: s.filledFrom! }));
  return {
    ready: missingBlocking.length === 0,
    missingBlocking,
    filled,
    reason: missingBlocking.length === 0
      ? `Every blocking requirement is answered — ${filled.filter((f) => f.from === 'OPERATOR').length} from the operator, ${filled.filter((f) => f.from === 'CONNECTED_DATA').length} from connected systems, ${filled.filter((f) => f.from === 'RESEARCH').length} researched.`
      // A build still STARTS (buildStartPlan) — the missing facts ride in it as marked placeholders,
      // never invented values. `ready` keeps meaning "complete", not "allowed to start".
      : `Still missing: ${missingBlocking.join(', ')}. The build carries marked placeholders for them until you tell me — nothing is invented.`,
  };
}

// ── BUILD FIRST, ASK AS YOU GO (operator decision 2026-09-27) ────────────────
//
// The checklist used to be a WALL: "I need 9 things from you that I can't look up,
// then I can build it" — and nothing was built until every blocking slot was
// answered. The operator's rule now: a build STARTS immediately on the local
// engines, and the open questions are asked ALONGSIDE the work ("I've started it;
// to finish I need X, Y"), not up front.
//
// The no-fabrication rule does not move an inch. A blocking fact nobody has given
// is NOT defaulted to something plausible — it goes into the build as a clearly
// marked, visible PLACEHOLDER ("[TO CONFIRM: hours]") that the operator can see
// and that the next answer replaces. A marker is the honest shape of "unknown";
// an invented phone number is not.

/** Short human label per slot, used in the visible placeholder and the spoken ask. */
const SLOT_LABEL: Record<string, string> = {
  purpose: 'what the site is for',
  primary_action: 'the main call to action',
  business_name: 'business name',
  contact: 'phone and address',
  hours: 'hours',
  offering: 'menu or offering',
  differentiator: 'what sets you apart',
  pages: 'extra pages',
  imagery: 'photos',
  social_proof: 'reviews',
  transaction: 'ordering or booking',
};

export function slotLabel(slot: Pick<RequirementSlot, 'id'>): string {
  return SLOT_LABEL[slot.id] ?? slot.id.replace(/[_-]+/g, ' ');
}

/** The exact visible marker a build renders where an unknown fact belongs. Never a guessed value. */
export function placeholderMarker(slot: Pick<RequirementSlot, 'id'>): string {
  return `[TO CONFIRM: ${slotLabel(slot)}]`;
}

/**
 * Facts the operator's OWN request states outright. Literal evidence only — the
 * value is the operator's words, never an inference. Today that is the name, when
 * it is explicitly marked ("a taco shop called Taco Loco", "named Sweet Spot", or
 * quoted). Everything else stays unknown and becomes a placeholder.
 */
export function factsFromRequest(text: string): Record<string, string> {
  const t = String(text ?? '');
  const facts: Record<string, string> = {};
  const quoted = /["“]([^"”]{2,60})["”]/.exec(t)?.[1];
  const marked = /\b(?:called|named)\s+([A-Za-z0-9][\w&'’.-]*(?:\s+[A-Za-z0-9&][\w&'’.-]*){0,4}?)(?=\s+(?:in|at|on|near|that|which|who|with|for|and)\b|[,.;!?]|$)/i.exec(t)?.[1];
  const name = (quoted ?? marked ?? '').trim();
  if (name) facts.business_name = name;
  return facts;
}

export interface BuildStartPlan {
  /** A build always starts now; completeness is reported, not required. */
  canStart: true;
  /** TRUE when every blocking fact is known (no placeholders left). */
  complete: boolean;
  /** Blocking facts still unknown, each with the visible marker the build uses for it. */
  placeholders: Array<{ id: string; label: string; marker: string; question: string }>;
  /** Facts that ARE known, with where they came from — auditable. */
  known: Array<{ id: string; label: string; value: string; from: SlotSource }>;
  /** The next single question to ask alongside the work (blocking first), or null. */
  next: NextQuestion | null;
  /** The instruction handed to the builder: use the known facts, render markers for the rest. */
  builderInstruction: string;
  /** "I've started it; to finish I need X, Y." — empty when nothing is missing. */
  ask: string;
}

/** Plan a build that starts now: known facts in, unknown blocking facts as visible placeholders. */
export function buildStartPlan(checklist: Checklist, sources: FillSources): BuildStartPlan {
  const filled = autoFill(checklist, sources);
  const missing = filled.slots.filter((s) => s.blocking && !s.value);
  const placeholders = missing.map((s) => ({ id: s.id, label: slotLabel(s), marker: placeholderMarker(s), question: s.question }));
  const known = filled.slots
    .filter((s) => s.value && s.filledFrom)
    .map((s) => ({ id: s.id, label: slotLabel(s), value: s.value!, from: s.filledFrom! }));
  const next = nextQuestion(filled);
  const knownLine = known.length
    ? `Facts the operator has confirmed (use exactly as given): ${known.map((k) => `${k.label}: ${k.value}`).join('; ')}.`
    : '';
  const markerLine = placeholders.length
    ? `These facts are NOT known yet. Do not invent them — wherever each belongs, render this exact visible placeholder text: ${placeholders.map((p) => `${p.label} → ${p.marker}`).join('; ')}.`
    : '';
  const builderInstruction = [knownLine, markerLine].filter(Boolean).join(' ');
  const ask = placeholders.length
    ? `I've started building it. Anything I don't know yet is a marked placeholder, never a guess. Still open (${placeholders.length}): ${joinLabels(placeholders.map((p) => p.label))}.${next ? ` First — ${next.question}` : ''}`
    : '';
  return { canStart: true, complete: placeholders.length === 0, placeholders, known, next, builderInstruction, ask };
}

function joinLabels(labels: string[]): string {
  if (labels.length <= 1) return labels.join('');
  return `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`;
}

/**
 * What Solomon says when a build begins. It STARTS the build and asks alongside —
 * never a "I need N things before I can build it" wall up front.
 */
export function openingRemark(checklist: Checklist, sources: FillSources, opts: { buildStarted?: boolean } = {}): string {
  const plan = buildStartPlan(checklist, sources);
  const connected = plan.known.filter((k) => k.from !== 'OPERATOR').length;
  const known = connected > 0 ? `I already have ${connected} of the details from what's connected. ` : '';
  // HONEST ABOUT WHETHER WORK IS RUNNING: "I've started" only when a build was actually dispatched.
  // A declaration with nothing to build yet ("we're building a website today") gets the same
  // no-wall framing without claiming work that is not happening.
  if (plan.complete) return `${known}${opts.buildStarted ? "I have everything I need and I'm building it now." : 'I have everything I need to build it.'}`.trim();
  // The first question is appended by the session's advance(); this names every open item once.
  const labels = joinLabels(plan.placeholders.map((p) => p.label));
  return opts.buildStarted
    ? `${known}I've started building it — anything I don't know yet goes in as a marked placeholder, never a guess. Still open: ${labels}.`
    : `${known}Let's build it as we go — anything you haven't told me yet goes in as a marked placeholder, never a guess. Still open: ${labels}.`;
}
