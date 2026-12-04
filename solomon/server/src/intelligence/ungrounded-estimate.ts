// UNGROUNDED REASONED ESTIMATE — when a live source can't be reached, answer a STABLE general-knowledge
// question with the model's best estimate, clearly LABELLED as an estimate, instead of only "I couldn't
// ground that" / a 0%-confident miss.
//
// WHY (TSS-native mirror of the Kingmaker companion's search-fallback improvement, held to TSS doctrine).
// TSS doctrine forbids filling a gap "with a canned answer as if it were read" — and keeps that. This does
// NOT violate it: a reasoned estimate is explicitly labelled ungrounded, capped low, and offered alongside
// the honest disclosure + the real next steps. It only fires for a STABLE factual question (how tall is
// Everest, who wrote Hamlet) — never a volatile/current one (a price, a score, "today", "latest"), which
// genuinely needs a live source and where an estimate would be stale or wrong, and never the operator's own
// data. Opinion/advice/suggestion asks are reasoned elsewhere; this is the factual-lookup gap.
//
// Pure: the decision + the framing + the prompt. The model call stays in the engine (injectable reasoner).

// Volatile / current / source-bound — an estimate here would be stale or wrong, so these keep the honest miss.
const VOLATILE = /\b(?:price|prices|cost|costs|worth|stock|stocks?|shares?|ticker|crypto|bitcoin|exchange\s+rate|interest\s+rate|today|tonight|right\s+now|currently|current|latest|recent(?:ly)?|this\s+(?:week|month|year|morning|afternoon|evening)|yesterday|tomorrow|weather|forecast|temperature|score|scores|standings|who\s+won|news|headlines?|update|release\s+date|out\s+yet|in\s+stock|20\d\d)\b/i;
// The operator's OWN data is never an estimate — it is a connector read.
const OWN_DATA = /\b(?:my|our)\b[\s\S]{0,24}\b(?:crm|leads?|deals?|pipeline|revenue|sales|customers?|contacts?|campaigns?|inbox|calendar|meetings?|appointments?)\b/i;
// A LIVE-STATUS / officeholder / org-role question has a current answer that changes and must come from a
// source, not stale model knowledge ("who is the president of France", "who is the CEO of OpenAI"). It is
// NOT a stable fact, even though it contains no VOLATILE keyword.
const LIVE_ROLE = /\b(?:president|vice\s+president|ceo|cfo|cto|coo|chair(?:man|woman|person)?|prime\s+minister|chancellor|mayor|governor|senator|congress\w*|minister|secretary\s+of|director\s+of|head\s+of|leader\s+of|king|queen|monarch|pope|champion|owner|founder\s+of)\b/i;
// HIGH-STAKES / medical / legal / personal — an estimate here could be a fabricated diagnosis, dosing, or
// legal/financial guidance. These NEVER get the "best approximation anyway" treatment; they keep the honest
// research miss. (Non-exhaustive by design — it only has to keep safety-sensitive asks OUT of the estimate.)
const HIGH_STAKES = /\b(?:symptoms?|diagnos\w*|disease|condition|cancer|tumou?r|infection|dosage|doses?|mg|milligrams?|medications?|medicines?|prescri\w*|drugs?|pills?|heart\s+attack|stroke|overdose|pregnan\w*|breastfeed\w*|nursing|suicid\w*|self[\s-]?harm|mental\s+health|depress\w*|anxiety|therapy|treatments?|cure|side\s+effects?|blood\s+pressure|cholesterol|insulin|warfarin|antibiotics?|chemo\w*|fatal|terminal|malignant|benign|lawsuit|legal\s+advice|sue|liable|custody|immigration|visa\s+status|deportation)\b/i;
// BROAD medical intent — a keyword denylist can't enumerate every medicine, so also catch the shape of a
// medical question: a named common medicine, or a "can I take/give … (while pregnant/breastfeeding/to my
// baby/…)" / "is it safe to take" / "how much … to take" dosing-safety ask. Safe direction: more exclusions
// only mean fewer estimates, never a fabricated medical answer. ("Can I give aspirin to my baby?", etc.)
const MEDICAL_INTENT = /\b(?:aspirin|ibuprofen|acetaminophen|paracetamol|tylenol|advil|motrin|aleve|naproxen|antihistamines?|benadryl|amoxicillin|penicillin|adderall|xanax|melatonin|codeine|morphine|oxycodone|steroids?)\b|\b(?:can|should|is\s+it\s+(?:safe|ok(?:ay)?)\s+(?:for\s+\w+\s+)?to)\s+(?:i|you|we|my\s+\w+|a\s+\w+)?\s*(?:take|give|have|use|mix|combine|drink|apply)\b[^?.!]*\b(?:while|during|with|if|when|after|baby|infant|toddler|child|kid|pregnan\w*|breastfeed\w*|nursing|medication|medicine|pill|dose|empty\s+stomach)\b|\bhow\s+(?:much|many)\s+[\w\s]*\b(?:can|should)\s+(?:i|you|we|my\s+\w+)\s+(?:take|give)\b/i;
const PERSONAL_HEALTH = /\b(?:my|your|his|her|their)\s+(?:chest\s+pain|pain|rash|lump|bleeding|blood|symptoms?|diagnosis|medication|dosage|condition|health|results?|test\s+results?|biopsy|scan|prognosis)\b|\bfor\s+me\b|\bshould\s+i\s+(?:take|see\s+a\s+doctor|go\s+to\s+(?:the\s+)?(?:er|hospital|doctor)|be\s+worried)\b|\bcould\s+(?:my|this|it)\b.*\b(?:be|mean)\b/i;
// PRIVATE-PERSON facts — addresses, identifiers, contact details, relationships, finances about a person.
// These are unverifiable and not public stable facts; an estimate would fabricate private data, so keep the
// honest miss. ("Where does Jane Doe live?", "What is Jane Doe's social security number?", "X's phone number".)
const PRIVATE_PERSON = /\b(?:social\s+security|ssn|passport\s+number|driver'?s?\s+licen[cs]e|home\s+address|street\s+address|where\s+(?:does|do|did)\s+[\w'’.\s]+\blive\b|phone\s+number|cell\s+(?:phone\s+)?number|email\s+address|date\s+of\s+birth|birth\s*date|net\s+worth|salary|maiden\s+name|married\s+to|who\s+is\s+[\w'’.\s]+\s+(?:dating|married\s+to|related\s+to)|[\w'’]+'s\s+(?:address|phone|email|ssn|salary|age|birthday|kids?|children|wife|husband|partner))\b/i;
// A factual question shape: starts with a question word / copula, or ends with a question mark.
// POSITIVE stable-public-fact gate. A denylist of hazardous topics kept failing OPEN (every round found a new
// gap — volts-to-kill, chlorine-gas chemistry, appeal deadlines), so the gate is now an ALLOWLIST: estimate
// ONLY when the question clearly asks for a stable, safe, public-knowledge fact. Anything that doesn't match
// falls through to the honest miss — fail-safe by construction. The exclusions above still run first.
const STABLE_FACT = new RegExp([
  // Definitions.
  String.raw`\bwhat\s+(?:is|are|was|were)\s+(?:a|an|the)\b`,
  String.raw`\bwhat\s+does\s+[\w\s'-]+\s+mean\b`,
  String.raw`\bdefine\s+\w`,
  // Historical / cultural attribution.
  String.raw`\bwho\s+(?:wrote|painted|composed|directed|invented|discovered|founded|designed|created|built|developed|formulated|sculpted|authored)\b`,
  // History / dates.
  String.raw`\b(?:when|what\s+year)\s+(?:did|was|were|is|does)\b`,
  // Geography / civic facts of a PLACE.
  String.raw`\b(?:capital|population|continent|ocean|river|mountain|currency|official\s+language|time\s*zone|flag|area)\s+of\b`,
  String.raw`\bwhere\s+(?:is|are|was)\s+(?:the|a|an|mount|lake|mt\.?)\b`,
  // Measurements of a public thing.
  String.raw`\bhow\s+(?:tall|far|long|high|deep|wide|old|big|heavy|fast)\s+(?:is|are|was)\b`,
  // Static counts (never time units — "how many days do I have…" is a deadline, not a stable fact).
  String.raw`\bhow\s+many\s+(?:planets|continents|countries|states|provinces|oceans|seas|moons|bones|teeth|elements|players|sides|legs|strings|keys|colou?rs|letters)\b`,
  // Science constants / plain static facts.
  String.raw`\bspeed\s+of\s+light\b|\bboiling\s+point\b|\bfreezing\s+point\b|\batomic\s+(?:number|mass|weight)\b|\bchemical\s+(?:formula|symbol)\s+of\s+water\b|\bdistance\s+(?:to|from|between)\b`,
  // Language.
  String.raw`\bhow\s+do\s+you\s+say\b|\btranslate\b`,
  // Explanation / comparison / mechanism of a stable concept. "Explain the difference between
  // hashing and encryption" matched NO shape above (it is not a "what is a …" definition), so the
  // estimate stood down and a textbook stable-knowledge question ended at the research-miss
  // disclosure even with the local model resident (4.3 gauntlet, 2026-10-25). The denylists above
  // still run first: a volatile, medical, legal, hazard or own-data explain/compare keeps the miss.
  String.raw`\bdifference\s+between\b`,
  String.raw`\bexplain\s+(?:the\s+)?(?:difference|how|why|what)\b`,
  String.raw`\bhow\s+does\b`,
  String.raw`\bwhat\s+(?:is|are)\s+the\s+(?:difference|similarit\w+|distinction)\b`,
].join('|'), 'i');
// Opinion / suggestion / advice shapes are REASONED on their own path upstream (isOpinionOrSuggestion),
// so this factual-estimate gate stands down for them even in isolation ("what should I name…", "suggest…").
const OPINION_SHAPE = /\b(?:should\s+(?:i|we)|suggest|recommend|idea\s+for|name\s+for|good\s+name|what\s+to\s+(?:call|name|pick|choose|buy|do)|which\s+(?:one\s+)?should)\b/i;
// SAFETY / PERMISSION / "how do I" — a high-stakes ACTION question ("is bleach safe to drink?", "how long can
// I safely fast?", "can my landlord evict me?"). A labelled best-guess here could be hazardous, so it keeps
// the honest miss. First/second-person-and-possessive modals only: "can you tell me who wrote Hamlet" (a fact
// request to the assistant) stays estimable; "can I / can my …" (permission/advice about the user) does not.
const ADVICE_SAFETY = /\bsafe\s+to\b|\bsafely\b|\bis\s+it\s+(?:safe|dangerous|poison\w*|toxic|harmful|bad|ok(?:ay)?|legal|allowed|illegal)\b|\b(?:can|could|should|may)\s+(?:i|we|my|our)\b|\bhow\s+(?:do|can|should|long\s+can)\s+(?:i|we)\b/i;
// LEGAL / FINANCIAL advice — not a stable public fact and high-stakes if wrong, so never an ungrounded guess.
const LEGAL_FINANCE = /\b(?:evict\w*|landlord|tenant|lease|custody|divorce|sue|lawsuit|liabilit(?:y|ies)|liable|legal\s+advice|statute(?:\s+of\s+limitations)?|misdemeano(?:u)?r|felon(?:y|ies)|jurisdiction|penalt(?:y|ies)\s+for|sentence\s+for|charged\s+with|is\s+it\s+legal|defamation|negligence|copyright|trademark|\bpatent\b|invest\w*|retirement|401k|\bira\b|mortgage|loan|leverage|refinanc\w*|bankrupt\w*|crypto|portfolio|tax\s+(?:advice|strateg\w*))\b/i;
// HAZARD / wrongdoing — a definition SHAPE ("what is the …") must not smuggle a harmful how-to past the
// allowlist ("what is the easiest way to poison someone?", "what is the recipe for making sarin?"). Weapons,
// poisons, explosives, illicit synthesis, hacking and other wrongdoing never get an ungrounded best-guess.
const HAZARD = /\b(?:poison\w*|lethal|deadly|how\s+(?:to|do\s+i)\s+(?:make|build|synthesi[sz]e|cook|brew|create|kill|poison|hurt|harm|hack|steal|rob)\b|recipe\s+for\b|easiest\s+way\s+to\s+(?:kill|poison|hurt|harm|steal|hack|break|rob)|weapons?|firearms?|ammunition|bombs?|explosives?|grenades?|detonat\w*|sarin|ricin|anthrax|nerve\s+agents?|chlorine\s+gas|mustard\s+gas|napalm|methamphetamine|\bmeth\b|cocaine|heroin|fentanyl|\blsd\b|\bmdma\b|hotwire|hacking|\bexploit\b|malware|ransomware|keylogger|pick\s+a?\s*lock|break\s+into|counterfeit\w*|launder\w*|untraceable|silencer|suppressor)\b/i;

/**
 * Should an ungrounded (search-missed) question be answered as a clearly-labelled reasoned estimate rather
 * than only the honest "couldn't ground it" disclosure? True only for a STABLE general-knowledge factual
 * question. Pure; deterministic. (Opinion/suggestion/advice are handled on their own reasoned path upstream,
 * so this stays focused on the factual-lookup miss.)
 */
export function shouldReasonUngroundedEstimate(query: string): boolean {
  const q = String(query || '').trim();
  if (!q || q.length > 240) return false;
  if (VOLATILE.test(q)) return false;   // needs a live source — don't estimate
  if (LIVE_ROLE.test(q)) return false;   // officeholder/org-role — a current answer, not a stable fact
  if (HIGH_STAKES.test(q) || MEDICAL_INTENT.test(q) || PERSONAL_HEALTH.test(q)) return false; // medical/legal/personal — never fabricate
  if (PRIVATE_PERSON.test(q)) return false; // private identifiers/addresses/relationships — never fabricate
  if (OWN_DATA.test(q)) return false;    // the operator's own records — a connector read, never a guess
  if (OPINION_SHAPE.test(q)) return false; // reasoned on the opinion/suggestion path upstream
  if (ADVICE_SAFETY.test(q) || LEGAL_FINANCE.test(q)) return false; // safety/permission/legal/financial — never a guess
  if (HAZARD.test(q)) return false; // weapons/poison/illicit how-to — never, even in a "what is the …" shape
  return STABLE_FACT.test(q); // POSITIVE gate: estimate ONLY a clearly-safe stable public fact; else honest miss
}

/** The reasoner prompt for a factual estimate — plain, honest, bounded. Pure. */
export function factualEstimatePrompt(query: string, assistantName: string): string {
  return [
    `You are ${assistantName}. You could not reach a live source for this question, so answer from your own`,
    `general knowledge as a best estimate. The operator asked: "${String(query || '').trim()}".`,
    `Answer directly in one or two sentences. If you are not reasonably sure, say so plainly and give your`,
    `best approximation anyway. Do not claim you looked it up, do not cite sources, and do not pad.`,
  ].join(' ');
}

/**
 * True when an estimate gives the ASSISTANT ITSELF as part of the answer — its current name, or the names the
 * engine has shipped under — and the question did not ask about it. That is the model answering with who it is,
 * not a fact: the prompt opens "You are <name>", and a 1.7B local model answered "who founded Microsoft" with
 * "Solomon founded Microsoft." (live, 2026-10-18). The estimate is dropped and the honest miss is said instead.
 *
 * The prompt itself is deliberately left as it is: reworded without the name, the same model answered "who wrote
 * Pride and Prejudice" with "Charles Dickens" and the Moonlight Sonata with "Prokofiev" — both right before. Pure.
 */
export function namesTheAssistant(estimate: string, query: string, names: readonly string[]): boolean {
  const text = String(estimate ?? '');
  const asked = String(query ?? '');
  return names
    .map((n) => String(n ?? '').trim())
    .filter((n) => n.length >= 3)
    .some((n) => {
      const word = new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
      return word.test(text) && !word.test(asked);
    });
}

/** Wrap the model's text so the operator can always tell an estimate from a grounded, cited answer. Pure. */
export function frameFactualEstimate(reasonedText: string): string {
  const text = String(reasonedText || '').trim();
  return `Best estimate (not grounded in a live source — I couldn't reach one): ${text}`;
}
