// OPERATOR STAKE — is the person asking about THEIR OWN business?
//
// This is the signal the classifier was missing, and its absence is the single
// worst failure this runtime has. Measured on the live classifier:
//
//   "should I raise my prices?"                -> OPERATIONAL_DECISION   correct
//   "should I raise prices on my lunch menu?"  -> CASUAL_ADVISORY        wrong
//   "my food costs are up 8%, what do I do?"   -> CASUAL_ADVISORY        wrong
//   "should I switch from Clover to Toast?"    -> INFORMATIONAL_REFERENCE wrong
//   "is it worth opening on Mondays?"          -> INFORMATIONAL_REFERENCE wrong
//
// Adding MORE business specificity made the first question LESS likely to be
// treated as a business decision. That is backwards, and the cause is that the
// classifier scores vocabulary while a restaurant operator's business vocabulary
// — menu, lunch, food, prices — is identical to lifestyle vocabulary. The
// casual scorer eats their livelihood and answers as if they asked what to have
// for dinner.
//
// ── WHAT ACTUALLY SEPARATES THE TWO ──────────────────────────────────────────
//
// Not the nouns. The nouns are the same. What separates them is STAKE:
//
//   "what should I have for lunch"        no stake — a preference
//   "should I raise prices on my lunch menu"  stake — money, theirs, consequential
//
// Three signals carry it, and they are about grammar rather than topic, which is
// exactly why they survive the vocabulary collision:
//
//   POSSESSION   "my prices", "our margins", "my staff" — they own the thing
//   DECISION FORM "should I", "is it worth", "do I need to" — a choice is pending
//   CONSEQUENCE  "costs are up", "sales are down" — something already went wrong
//
// ── WHY THIS DOMINATES RATHER THAN ADDS ──────────────────────────────────────
//
// It is not another score in the pile. A question carrying operator stake is a
// business decision REGARDLESS of how much lifestyle vocabulary it contains,
// because the vocabulary is the operator's job. Treating it as one more weighted
// signal would reproduce the same bug the moment a question mentioned enough
// food.
//
// The asymmetry is deliberate. Answering a genuine lifestyle question with a
// business framework is mildly annoying. Answering a livelihood question with
// dinner suggestions destroys trust in the whole runtime, and it is the specific
// thing this operator has already experienced.

/** Things a business owner refers to as theirs. */
const OWNED_BUSINESS_NOUN =
  /\b(?:price|prices|pricing|menu|menus|margin|margins|cost|costs|revenue|sales|profit|profits|staff|team|crew|server|servers|shift|shifts|hours|payroll|rent|lease|supplier|suppliers|vendor|vendors|inventory|stock|customers?|clients?|orders?|covers?|bookings?|takings?|store|shop|restaurant|kitchen|business|location|branch|register|pos|books|overhead|labou?r)\b/i;

/** First-person possession of it. "my", "our", "we", "I". */
const POSSESSION =
  /\b(?:my|our|mine|ours)\b/i;

/**
 * A pending choice, phrased in the first person. This is the strongest single
 * signal — nobody says "should I" about a fact.
 */
const DECISION_FORM =
  /\b(?:should (?:i|we)|do (?:i|we) (?:need|have) to|is it worth|would it (?:be )?(?:better|make sense)|can (?:i|we) afford|(?:i|we) (?:should|need to) (?:decide|choose)|worth (?:it|doing)|better to|or should (?:i|we))\b/i;

/**
 * "WHAT should we eat" is not "SHOULD we eat". The interrogative turns a verdict
 * into an open request for a suggestion, and that is the difference between a
 * decision and a preference:
 *
 *   "should I switch from Clover to Toast?"   a yes/no verdict on one action
 *   "what should we eat for dinner tonight?"  pick something from everything
 *
 * Treating decision form as sufficient regressed exactly this case — the
 * canonical casual question started routing as a business decision. The
 * interrogative is the reliable separator, and it is still grammar rather than
 * topic, so it does not reintroduce the vocabulary collision.
 *
 * An open-ended ask about the operator's OWN business ("what should I do about
 * my food costs?") still qualifies, via the possession branch below.
 */
const OPEN_ENDED_ASK =
  /\b(?:what|which|where|when|who)\s+(?:should|shall|do|would|could)\s+(?:i|we)\b/i;

/** An either/or, which is a decision even without "should". */
const ALTERNATIVES =
  /\b(?:\w+)\s+or\s+(?:\w+)\b.*\?|\bswitch (?:from|to)\b|\binstead of\b|\bversus\b|\bvs\.?\b/i;

/** Something has already happened and needs a response. */
const CONSEQUENCE =
  /\b(?:are|is|went|going|has been|have been)\s+(?:up|down|rising|falling|climbing|dropping|slipping|through the roof)\b|\b(?:losing|lost|bleeding|down)\s+(?:money|customers?|staff|sales)\b|\b(?:up|down)\s+\d+\s*%/i;

/** They are asking what to DO, not what something IS. */
const ASKS_FOR_ACTION =
  /\b(?:what (?:do|should) (?:i|we) do|what now|how do (?:i|we) (?:fix|handle|deal with|stop)|help me (?:decide|figure)|what are my options)\b/i;

/**
 * Does this text concern something the operator OWNS, regardless of whether a
 * decision is pending?
 *
 * A separate question from detectOperatorStake, which asks "is a choice being
 * made?". Proactive surfacing needs the ownership test on its own: "my supplier
 * pricing" is squarely the operator's business and contains no pending decision
 * at all, so the stake detector correctly returns NONE for it and would have
 * silenced every unprompted remark.
 *
 * Exported so "the operator's own business" means ONE thing across the runtime
 * rather than being re-derived per caller — which is the failure that produced
 * three different keyword lists on the retrieval path.
 */
export function concernsOperatorBusiness(text: string): boolean {
  const t = String(text ?? '');
  return POSSESSION.test(t) && OWNED_BUSINESS_NOUN.test(t);
}

export type StakeLevel = 'NONE' | 'POSSIBLE' | 'CLEAR';

export interface OperatorStake {
  level: StakeLevel;
  /** Named so the operator can see WHY it was read this way and disagree. */
  signals: string[];
  /**
   * TRUE when this must be handled as a business decision no matter how much
   * lifestyle vocabulary it contains.
   */
  dominatesCasual: boolean;
  reason: string;
}

/**
 * Read the stake in a question. Deliberately grammar-driven rather than
 * topic-driven: the topic is exactly what collides.
 */
export function detectOperatorStake(query: string): OperatorStake {
  const text = String(query ?? '').trim();
  if (!text) {
    return { level: 'NONE', signals: [], dominatesCasual: false, reason: 'Empty question.' };
  }

  const signals: string[] = [];
  const ownsBusinessNoun = POSSESSION.test(text) && OWNED_BUSINESS_NOUN.test(text);
  if (ownsBusinessNoun) signals.push('possession of a business thing');
  const decisionForm = DECISION_FORM.test(text);
  if (decisionForm) signals.push('a pending first-person choice');
  const alternatives = ALTERNATIVES.test(text);
  if (alternatives) signals.push('weighing alternatives');
  const consequence = CONSEQUENCE.test(text);
  if (consequence) signals.push('something already moved');
  const asksAction = ASKS_FOR_ACTION.test(text);
  if (asksAction) signals.push('asking what to do');
  const businessNoun = OWNED_BUSINESS_NOUN.test(text);

  // CLEAR. A first-person decision form is sufficient ON ITS OWN.
  //
  // Requiring a recognised business noun alongside it was the obvious rule and it
  // was wrong: "is it worth opening on Mondays?" and "should I switch from Clover
  // to Toast?" both stayed misrouted, because "Mondays", "Clover" and "Toast" are
  // not in any noun list, and no list could be finished — every operator's
  // vocabulary is their own suppliers, days, products and tools.
  //
  // The grammar is the reliable part: NOBODY ASKS "should I" ABOUT A FACT. A
  // question in that form is a pending choice by definition, whatever it is about.
  // The only cost is that "should I get a haircut" now takes a decision path,
  // which produces a considered answer to a small question — while the failure it
  // prevents is answering a livelihood question with a definition.
  const openEnded = OPEN_ENDED_ASK.test(text);
  if (openEnded) signals.push('an open-ended ask rather than a verdict');

  const clear =
    (decisionForm && !openEnded) ||
    (ownsBusinessNoun && (alternatives || consequence || asksAction)) ||
    (consequence && businessNoun && asksAction);

  if (clear) {
    return {
      level: 'CLEAR',
      signals,
      dominatesCasual: true,
      reason: ownsBusinessNoun
        ? `This is the operator asking about their own business: ${signals.join(', ')}. It must be handled as a decision regardless of how much everyday vocabulary it contains, because that vocabulary IS their trade.`
        : `A choice is pending (${signals.join(', ')}). Nobody phrases a question this way about a fact, so it is answered as a decision rather than looked up.`,
    };
  }

  // POSSIBLE: a decision is pending but nothing marks it as operational. Not
  // forced down the business path, but not treated as chat either.
  if (decisionForm || (businessNoun && (alternatives || consequence))) {
    return {
      level: 'POSSIBLE',
      signals,
      dominatesCasual: false,
      reason: `A choice is being weighed (${signals.join(', ')}) but nothing marks it as the operator's own business. Handled on its merits.`,
    };
  }

  return {
    level: 'NONE',
    signals,
    dominatesCasual: false,
    reason: 'No pending decision and no ownership of a business thing. This reads as a question about the world rather than about their business.',
  };
}
