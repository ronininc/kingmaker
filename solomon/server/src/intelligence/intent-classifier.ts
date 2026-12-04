/**
 * Intent Classifier — Deterministic pre-governance routing.
 *
 * STRICT PRIORITY ORDER (must never be violated):
 *   0.   RETRIEVAL              → RETRIEVAL      (explicit history/export requests — checked first)
 *   1.   COMPARATIVE            → STRATEGY       (highest — stops all further evaluation)
 *   1.25 GOVERNANCE LOCK        → DECISION       (access/permission/authorization queries)
 *   1.3  CAPITAL/SCALE LOCK     → DECISION       (scale/spend/invest/capital intent — governance mandatory)
 *   1.5  EVIDENCE OVERRIDE      → STRATEGY       (confirmed data anchor forces strategic routing)
 *   1.75 INVESTMENT PREDICTION  → STRATEGY       (stock/market analysis — never a governance approval)
 *   2.   STRATEGY LOCK          → STRATEGY       (explicit action-seeking phrases)
 *   2.5  INFORMATIONAL LOCK   → INFORMATIONAL  (explicit definitional queries)
 *   3.   STRATEGY scoring     → STRATEGY
 *   4.   DIAGNOSTIC           → DIAGNOSTIC
 *   5.   DECISION             → DECISION
 *   6.   INFORMATIONAL        → INFORMATIONAL  (fallback)
 *
 * MANDATORY RULES:
 *   "show me decisions from..." → RETRIEVAL, always. Never DIAGNOSTIC/STRATEGY.
 *   "Should I/we/they X or Y"  → STRATEGY, always. Never DECISION.
 *   Confirmed evidence (exit interviews show, N% of customers) → STRATEGY.
 *   FAIL CONDITION: Any comparative prompt reaching the governance engine = INVALID.
 */

import { hasStructuredOptions } from './option-parser.js';

export type IntentType = 'DECISION' | 'STRATEGY' | 'DIAGNOSTIC' | 'INFORMATIONAL' | 'RETRIEVAL';

// ── Strategy lock phrases ─────────────────────────────────────────────────────
//
// When any of these phrases appear in a query, the intent MUST be STRATEGY.
// They indicate the user is actively seeking a recommendation or plan of action,
// NOT merely describing a problem.
//
// CRITICAL GUARD: hypothetical conditionals ("if our churn rises") are excluded —
// those are diagnostic questions about future scenarios, not present action requests.
// Example:
//   "What is the best move?" → STRATEGY (lock fires)
//   "What is the best move IF our churn rises?" → DIAGNOSTIC (guard excludes it)
const STRATEGY_LOCK_PATTERNS: RegExp[] = [
  // "what is the best move/approach/option" (direct, non-hypothetical)
  /\bwhat(?:'s|\s+is)\s+(?:the\s+)?(?:best|right|correct|optimal)\s+(?:move|approach|option|path|step|action|choice|play|bet|strategy)\b/i,
  // "best move/action/play" standalone
  /\bbest\s+(?:move|action|path|play)\b/i,
  // "choose between" (already caught by isComparative, but reinforce)
  /\bchoose\s+between\b/i,
  // "which is better/best/the right X" (already caught by isComparative)
  /\bwhich\s+is\s+(?:better|best|the\s+right)\b/i,
  // "scale vs / grow vs / expand vs" (already caught by isComparative via hasVs)
  /\b(?:scale|grow|expand|build)\s+(?:vs\.?|versus)\b/i,
  // "what should we/they do / focus on / prioritize"
  /\bwhat\s+should\s+(?:i|we|they|the\s+(?:team|company|business))\s+(?:do|focus\s+on|prioritize|tackle)\b/i,
  // "how can/should/do we/they address/solve/fix/handle/tackle/approach/respond"
  /\bhow\s+(?:can|should|do)\s+(?:i|we|they|the\s+(?:team|company|business))\s+(?:address|tackle|solve|fix|improve|handle|approach|respond)\b/i,
  // "what do you recommend" / "what would you suggest"
  /\bwhat\s+(?:do\s+you\s+|would\s+you\s+)?(?:recommend|suggest)\b/i,
  // "what are our best options/paths/choices"
  /\bwhat\s+(?:are|is)\s+(?:my|our)\s+(?:best\s+)?(?:option|options|path|paths|choice|choices)\b/i,
  // "what move/step/action should we/they make/take"
  /\bwhat\s+(?:move|step|action|decision)\s+should\s+(?:i|we|they)\s+(?:make|take)\b/i,
  // "should they do/invest/proceed/focus/choose/go..." (third-party action-seeking)
  /\bshould\s+they\s+(?:do|invest|proceed|focus|choose|go|expand|scale|build|hire|launch|prioritize|approach|tackle)\b/i,
  // "should we/I [action verb]" — asking for recommendation on a strategic action
  // EXCLUDED: hire/fire/approve/grant (those are governance/decision questions)
  /\bshould\s+(?:i|we)\s+(?:scale|expand|grow|build|ignore|focus|prioritize|address|tackle|push|accelerate|invest\s+in|commit\s+to|proceed\s+with|cut|reduce|double|triple|launch|drop|pause|stop|start|switch|pivot|defer|outsource|consolidate)\b/i,
];

/**
 * Returns true when the query contains an explicit action-seeking phrase that
 * MUST route to STRATEGY, regardless of how high diagnostic signals score.
 *
 * GUARD: hypothetical conditionals are excluded.
 * "What is the best move if our churn RISES?" describes a future scenario → DIAGNOSTIC.
 * "What is the best move?" / "Our churn is rising — best move?" → STRATEGY.
 */
function hasStrategyLock(query: string): boolean {
  // Exclude conditional hypotheticals: "if [something] rises/falls/happens"
  // These are forward-looking diagnostic questions, not current action requests
  const isHypotheticalConditional =
    /\bif\s+(?:our|the|a|this|we|they|it|you|there)\b/i.test(query) &&
    /\b(?:rises?|increases?|drops?|falls?|declines?|grows?|worsens?|happens?|occurs?|fails?)\b/i.test(query);
  if (isHypotheticalConditional) return false;

  return STRATEGY_LOCK_PATTERNS.some((re) => re.test(query));
}

// ── Investment prediction patterns ────────────────────────────────────────────
//
// Queries seeking stock picks, market analysis, or investment return optimisation
// contain dollar amounts and buy/invest verbs that otherwise score very high for
// DECISION. However these are PREDICTIVE / ANALYTICAL queries — not capital
// authorisation requests. Dollar amounts describe the available budget, not a
// deployment requiring governance sign-off.
//
// Routing to DECISION would produce APPROVED / BLOCKED verdicts for a question
// that is inherently probabilistic and uncertain. Routing to STRATEGY instead
// ensures the response:
//   - Acknowledges market uncertainty explicitly
//   - Provides structured evaluation criteria and diversification approach
//   - Never implies stock-specific certainty or generates a binary verdict
//
// GUARD: governance lock (Priority 1.25) already fires before this check, so any
// investment query that also contains access-control signals still routes to DECISION.
const INVESTMENT_PREDICTION_PATTERNS: RegExp[] = [
  // "what stocks / which stocks (should we / to buy / can we / are good)"
  /\b(?:what|which)\s+stocks?\b/i,
  // "what should we/I buy/invest in/purchase" — investment-seeking framing
  /\bwhat\s+should\s+(?:we|i|they)\s+(?:buy|invest\s+in|purchase)\b/i,
  // "best stocks to buy / best stocks to invest in"
  /\bbest\s+stocks?\s+(?:to\s+)?(?:buy|invest|purchase)\b/i,
  // "maximize profit / maximize returns / maximize gains / maximize yield"
  /\bmaximize\s+(?:profit|returns?|gains?|yield|performance|upside)\b/i,
  // "market conditions / market timing / market analysis / market outlook"
  /\bmarket\s+(?:conditions?|timing|analysis|outlook|performance|trends?)\b/i,
  // "invest in stocks / invest in the market / invest in equities"
  /\binvest(?:ing|ment)?\s+in\s+(?:stocks?|(?:the\s+)?(?:stock\s+)?market|equities?|equity)\b/i,
  // "stock portfolio / investment portfolio / equity portfolio"
  /\b(?:stock|investment|equity)\s+portfolio\b/i,
  // "short-term / long-term investment horizon / return / gains" (not project timelines)
  /\b(?:short[\s-]term|long[\s-]term)\s+(?:investment|return|horizon|gains?|profit|performance)\b/i,
  // "stock picks / investment picks / stock selection"
  /\b(?:stock|investment)\s+picks?\b/i,
];

/**
 * Returns true when the query is seeking investment recommendations, stock
 * analysis, or market-return optimisation — i.e. a PREDICTIVE query that
 * must route to STRATEGY, never to the governance DECISION engine.
 *
 * Governance lock (Priority 1.25) already ran before this check, so any
 * investment query that also carries access-control signals correctly stays
 * in the DECISION path.
 */
function hasInvestmentPredictionLock(query: string): boolean {
  return INVESTMENT_PREDICTION_PATTERNS.some((re) => re.test(query));
}

// ── Evidence override patterns ───────────────────────────────────────────────
//
// When a query contains CONFIRMED empirical evidence, the user has DATA about
// their business situation and needs strategic guidance — not a root-cause
// diagnostic. These patterns force STRATEGY routing regardless of how many
// diagnostic signals (churn, decline, drop) are present in the query.
//
// CONFIRMED evidence types (trigger override):
//   "N% of customers cite pricing"   — hard quantitative data, no qualifier
//   "exit interviews show pricing"   — qualitative confirmed research (strong verb)
//   "data/survey confirms"           — confirmed data anchor (strong verb)
//   "customers said/cited X"         — direct, attributed customer reporting
//
// GUARD 1: must have business context.
// GUARD 2: weak/partial evidence must NOT trigger override — see isWeakEvidence().
const EVIDENCE_OVERRIDE_PATTERNS: RegExp[] = [
  // "N% of customers/users/accounts/respondents cite/show pricing/cost"
  /\b\d+\s*%\s*(?:of\s+)?(?:customers?|users?|accounts?|respondents?|surveyed)\b/i,
  // "exit interviews/surveys show/confirm/indicate..." (strong confirmation verbs only)
  /\b(?:exit\s+(?:interviews?|surveys?|data|feedback))\s+(?:show|shows|confirm|confirms|indicate|indicates|reveal|reveals)\b/i,
  // "data/research/analytics/survey confirms/shows/indicates/reveals..." (strong verbs)
  /\b(?:data|research|analytics|surveys?|interviews?)\s+(?:confirms?|shows?|indicates?|reveals?)\b/i,
  // "customers said/cited/reported/mentioned/told us..."
  /\bcustomers?\s+(?:said|cited|reported|mentioned|told\s+us)\b/i,
];

// ── Weak / incomplete evidence patterns ──────────────────────────────────────
//
// These patterns indicate that the evidence in the query is partial, uncertain,
// preliminary, or statistically unreliable. When present, they BLOCK the
// evidence override — the query falls back to retention-first and
// investigation-first routing instead of jumping to STRATEGY.
//
// The presence of ANY weak evidence signal disqualifies the evidence override,
// even when a positive evidence pattern also matches. This enforces the rule:
// confirmed evidence only → strategy. Weak evidence → investigate first.
const WEAK_EVIDENCE_PATTERNS: RegExp[] = [
  // Explicit sample-size qualifiers
  /\bsmall\s+sample\b/i,
  /\ba\s+few\s+(?:customers?|users?|respondents?|interviews?|data\s+points?)\b/i,
  /\bonly\s+\d+\s+(?:customers?|users?|respondents?|interviews?|responses?)\b/i,
  /\bjust\s+\d+\s+(?:customers?|users?|respondents?|interviews?|responses?)\b/i,
  /\blimited\s+(?:data|responses?|sample|feedback|evidence|interviews?)\b/i,
  /\bnot\s+statistically\b/i,
  /\bstatistically\s+(?:unreliable|insignificant|weak|invalid|insufficient)\b/i,
  // Preliminary / unconfirmed status
  /\bearly\s+(?:data|feedback|results?|signals?|indicators?|evidence)\b/i,
  /\bpreliminary\s+(?:data|results?|feedback|evidence|findings?)\b/i,
  /\binitial\s+(?:data|feedback|results?|signals?|indicators?)\b/i,
  /\bunconfirmed\b/i,
  /\binconclusive\b/i,
  /\banecdotal\b/i,
  // Hedge / suspicion language (when paired with evidence patterns)
  /\bwe\s+suspect\b/i,
  /\bmight\s+be\b/i,
  /\bcould\s+be\b/i,
  /\bpossibly\b/i,
  /\bperhaps\b/i,
  /\bseems?\s+(?:like|to\s+be)\b/i,
  /\bsuggest(?:s|ing)?\s+(?:that|pricing|price|cost)\b/i,
  // Vague quantifiers on evidence statements
  /\bsome\s+(?:customers?|users?|respondents?|exit\s+interviews?|feedback|data)\b/i,
  /\bseveral\s+(?:customers?|users?|respondents?)\s+(?:said|mentioned|cited|reported)\b/i,
  // Explicit reliability caveats
  /\bnot\s+enough\s+data\b/i,
  /\binsufficient\s+data\b/i,
  /\bincomplete\s+(?:data|picture|evidence|feedback)\b/i,
];

/**
 * Returns true when weak, preliminary, or unreliable evidence signals are
 * present in the query. These block the evidence override — the system falls
 * back to investigation-first and retention-first routing.
 *
 * Governance + weak evidence → governance dominates (governance is checked
 * BEFORE evidence override in the priority chain).
 */
function isWeakEvidence(query: string): boolean {
  return WEAK_EVIDENCE_PATTERNS.some((re) => re.test(query));
}

/**
 * Returns true when the query contains CONFIRMED empirical evidence about a
 * business situation. Only CONFIRMED evidence triggers STRATEGY routing.
 * Weak/partial/preliminary evidence returns false — falls back to diagnostic.
 *
 * Two guards apply:
 *   1. Business context must be present (not general research statements).
 *   2. Weak evidence signals must be absent (see isWeakEvidence()).
 */
function hasEvidenceOverride(query: string): boolean {
  if (!EVIDENCE_OVERRIDE_PATTERNS.some((re) => re.test(query))) return false;
  // Require business context — this must be about the user's specific situation
  if (!/\b(?:churn|retention|pricing|price|cost|revenue|growth|customers?|acquisition|onboarding)\b/i.test(query)) return false;
  // Weak/incomplete evidence must not trigger the override
  // Fallback: retention-first and investigation-first routing
  if (isWeakEvidence(query)) return false;
  return true;
}

// ── Retrieval patterns ────────────────────────────────────────────────────────
//
// Explicit history / export requests. Checked at PRIORITY 0 — before any
// scoring or comparative detection — because these phrases are unambiguous and
// must never enter the governance, strategy, or diagnostic engines.
//
// Patterns require either:
//   (a) an explicit history/export noun ("decisions", "history", "logs", "audit")
//   (b) a specific data-retrieval verb with a date preposition ("data from", "export from")
//
// This avoids false positives on phrases like "show me the best approach" (STRATEGY)
// or "show me how churn works" (DIAGNOSTIC).
const RETRIEVAL_PATTERNS: RegExp[] = [
  // "show me (all|prior|past|previous|historical) decisions"
  /\bshow\s+(?:me\s+)?(?:all\s+)?(?:(?:prior|past|previous|historical?)\s+)?decisions?\b/i,
  // "show me data from..."
  /\bshow\s+(?:me\s+)?data\s+from\b/i,
  // "show (all) [type] decisions (for|from|between|since)"
  /\bshow\s+(?:all\s+)?(?:\w+\s+)?decisions?\s+(?:for|from|between|since)\b/i,
  // "export decisions from..." / "export all churn decisions"
  /\bexport\s+(?:all\s+)?(?:\w+\s+){0,3}decisions?\b/i,
  // "download logs/decisions/audit/history/records"
  /\bdownload\s+(?:logs?|decisions?|audit|history|records?)\b/i,
  // "pull history" / "pull session history" / "pull decision history"
  /\bpull\s+(?:session\s+|decision\s+|audit\s+)?history\b/i,
  // "session/decision/audit history"
  /\b(?:session|decision|audit)\s+history\b/i,
  // "audit log/export/record/trail"
  /\baudit\s+(?:log|export|record|trail)\b/i,
  // "get/retrieve/fetch decisions"
  /\b(?:get|retrieve|fetch)\s+(?:all\s+)?(?:\w+\s+){0,2}decisions?\b/i,
  // "list (all) (prior|past) decisions"
  /\blist\s+(?:all\s+)?(?:(?:prior|past|previous)\s+)?decisions?\b/i,
];

function isRetrievalQuery(query: string): boolean {
  return RETRIEVAL_PATTERNS.some((re) => re.test(query));
}

// ── Governance lock patterns ──────────────────────────────────────────────────
//
// Queries about access control, permissions, and authorization in an operational
// context MUST route to DECISION (governance engine), not INFORMATIONAL.
//
// Without this lock, "What are the risks of giving a contractor system access?"
// scores high on informational patterns (what-are-definition = 3.5) but has no
// DECISION signals, causing it to fall through to the knowledge-base engine.
//
// GUARD: pure definition queries ("What is authorization?") are excluded.
const GOVERNANCE_LOCK_PATTERNS: RegExp[] = [
  // system/data/admin/api access (word order: noun + "access")
  /\b(?:system|data|admin|root|database|api|server|network)\s+access\b/i,
  // contractor/vendor/external party access or permission request (directly adjacent)
  /\b(?:contractor|vendor|third[- ]?party|external\s+(?:user|team|developer|party))\s+(?:access|permission|request)\b/i,
  // contractor/vendor NEEDS/REQUIRES/WANTS/GETS access (indirect order: "contractor needs access")
  /\b(?:contractor|vendor|third[- ]?party|outsourc\w+|external\s+(?:user|team|developer|party|vendor|consultant))\s+(?:needs?|requires?|wants?|gets?|is\s+(?:getting|requesting)|requests?)\s+access\b/i,
  // "access to our/the [internal/production/customer/admin] [system/database/data/records]"
  /\baccess\s+to\s+(?:(?:our|the)\s+)?(?:internal|production|customer|backend|admin|company)\s+(?:database|system|data|records?|server|network|infrastructure)\b/i,
  // explicit grant/give/allow/deny/revoke of access or permission
  /\b(?:grant|give|allow|deny|revoke)\s+(?:\w+\s+)*(?:access|permission)\b/i,
  // access request/control/policy/rights/privileges
  /\b(?:access\s+(?:request|control|policy|level|rights?|privilege|management))\b/i,
  // authorization in operational context (for/to/of something)
  /\b(?:authorization|authoriz(?:e|ed|ing))\s+(?:for|to|of)\b/i,
  // "risks of [giving/granting/allowing] ... access" pattern
  /\brisks?\s+of\s+(?:giving|granting|allowing|providing)\b/i,
  // "third-party service" with access/integration context (PART 4 expansion)
  /\bthird[- ]?party\s+service\s+(?:access|integration|connection|credential|api|key|provider)\b/i,
  // "external platform" with access/connection context (PART 4 expansion)
  /\bexternal\s+platform\s+(?:access|credential|credentials?|integration|connection|api|key|login)\b/i,
  // trading account/platform/system access — financial governance (PART 4 expansion)
  /\btrading\s+(?:account|platform|system)\s+(?:access|credential|credentials?|connection|permission|rights?)\b/i,
];

/**
 * Returns true when the query is about access control or authorization in an
 * operational context, forcing DECISION routing (never INFORMATIONAL).
 *
 * GUARD: pure definitional queries of ≤ 7 words are excluded.
 * "What is authorization?" → INFORMATIONAL (definition, short query).
 * "What are the risks of giving contractors system access?" → DECISION (operational).
 */
function hasGovernanceLock(query: string): boolean {
  const q = query.trim();
  // Exclude pure definitions: "what is X" or "what are X" with ≤ 7 words
  // NOTE: case-insensitive flag required — queries may start with capital letters
  const isPureDefinition =
    /^(?:what\s+is|what\s+are|define|explain)\s+\w/i.test(q) &&
    q.split(/\s+/).length <= 7;
  if (isPureDefinition) return false;

  return GOVERNANCE_LOCK_PATTERNS.some((re) => re.test(q));
}

// ── Capital/scale governance lock patterns ────────────────────────────────────
//
// Any query that involves deploying, scaling, allocating, or committing capital
// MUST route to the governance engine (DECISION), regardless of its framing.
// "Should we scale aggressively?" is a capital deployment question, not a
// recommendation request — governance evaluation is mandatory, not optional.
//
// This gate fires AFTER governance lock (1.25) and BEFORE evidence override (1.5)
// and strategy lock (2), preventing capital/scale intent from bypassing governance.
//
// GUARD: stock/market investment queries are excluded — those route to STRATEGY
// via the investment prediction lock (1.75) and do not require governance sign-off.
//
// FAIL CONDITIONS prevented by this gate:
//   ✗ "Should we scale aggressively?" → STRATEGY (no governance evaluation)
//   ✗ "Should we increase ad spend?" → STRATEGY (no verdict)
//   ✗ "Should we invest in paid acquisition?" → STRATEGY (no policy check)
const CAPITAL_SCALE_GOVERNANCE_PATTERNS: RegExp[] = [
  // "should we/I/they [words] scale/scaling"
  /\bshould\s+(?:i|we|they|the\s+(?:company|business|team))\s+(?:\w+\s+){0,3}scal(?:e|ing)\b/i,
  // "should we/I/they [words] increase/raise/grow/boost/double/triple ... spend/budget/ad spend"
  /\bshould\s+(?:i|we|they|the\s+(?:company|business|team))\s+(?:\w+\s+){0,4}(?:increase|raise|grow|boost|double|triple)\s+(?:\w+\s+){0,2}(?:spend(?:ing)?|ad\s+spend|marketing\s+spend|budget|investment)\b/i,
  // "should we/I/they [words] invest/allocate/deploy capital/commit capital"
  /\bshould\s+(?:i|we|they|the\s+(?:company|business|team))\s+(?:\w+\s+){0,3}(?:allocat(?:e|ing)?|deploy\s+capital|commit\s+capital)\b/i,
  // "should we/I/they [words] invest" (not stock/market — guarded below)
  /\bshould\s+(?:i|we|they|the\s+(?:company|business|team))\s+(?:\w+\s+){0,3}invest\b/i,
  // "is it okay/safe/wise/right to scale/invest/spend/allocate"
  /\b(?:is\s+it\s+(?:okay|ok|safe|wise|right|a\s+good\s+idea)\s+to|can\s+(?:i|we)\s+afford\s+to)\s+(?:\w+\s+){0,2}(?:scal(?:e|ing)|invest|spend(?:ing)?|allocat(?:e|ing)?|deploy\s+capital)\b/i,
];

/**
 * Returns true when the query involves capital deployment or scaling intent,
 * forcing DECISION routing so governance evaluation is always applied.
 *
 * GUARD: pure stock/market investment queries are excluded because those are
 * predictive/analytical — the investment prediction lock (Priority 1.75) handles them.
 */
function hasCapitalScaleGovernanceLock(query: string): boolean {
  // Investment/market prediction queries still route to STRATEGY
  if (hasInvestmentPredictionLock(query)) return false;
  return CAPITAL_SCALE_GOVERNANCE_PATTERNS.some((re) => re.test(query));
}

// ── Informational lock patterns ───────────────────────────────────────────────
//
// Explicit definitional queries ("define X", "what is X?", "explain X",
// "why does X matter?") MUST route to INFORMATIONAL even when the topic (e.g.
// "churn") carries strong diagnostic signal weight. The user is asking for a
// definition or explanation, not a root-cause analysis.
//
// Guard: only fires for short queries (≤ 12 words) to avoid capturing
// operational questions that happen to start with "define", "explain", etc.
// Strategy lock runs first, so action-seeking phrases like "what is the best
// approach?" are caught before this check.
// Governance lock guard: access/permission queries are never captured here —
// "explain contractor access risks" in operational context must reach DECISION.
function hasInformationalLock(query: string): boolean {
  const q = query.trim();
  // Only fire for short, explicit definitional queries
  if (q.split(/\s+/).length > 12) return false;
  // Governance queries must never be captured as informational
  if (hasGovernanceLock(q)) return false;
  return (
    /^define\s+\w/i.test(q) ||                                                   // "define X"
    /^definition\s+of\s+\w/i.test(q) ||                                          // "definition of X"
    /^what\s+(?:is|are)\s+(?:a\s+|an\s+|the\s+)?[\w][\w\s]*\??\s*$/i.test(q) || // "what is/are X?"
    /^explain\s+(?:what\s+|how\s+|why\s+|the\s+)?[\w][\w\s]*\??\s*$/i.test(q) || // "explain X"
    /^why\s+does\s+[\w][\w\s]*\s+matter\??\s*$/i.test(q) ||                      // "why does X matter?"
    /^what\s+does\s+[\w][\w\s]*\s+mean\??\s*$/i.test(q) ||                       // "what does X mean?"
    /^how\s+does\s+[\w][\w\s]*\s+work\??\s*$/i.test(q)                           // "how does X work?"
  );
}

export interface IntentClassification {
  type:       IntentType;
  confidence: number;
  signals:    string[];
}

// ── Diagnostic patterns ───────────────────────────────────────────────────────
const DIAGNOSTIC_PATTERNS: Array<[RegExp, number, string]> = [
  [/\bchurn\b/i,                                         3,   'churn-signal'],
  [/\bchurn(?:ed|ing|rate|s)?\b/i,                       3,   'churn-variant'],
  [/\bwhy\s+(?:is|are|did|has|have|does|do)\b/i,         2.5, 'root-cause-why'],
  [/\bwhat\s+caused?\b/i,                                2.5, 'root-cause-what'],
  [/\bwhat'?s\s+(?:causing|behind|driving)\b/i,          2.5, 'causal-question'],
  [/\brevenue\s+(?:drop|decline|fell|down|loss)/i,        3,   'revenue-drop'],
  [/\bconversion\s+(?:drop|fell|down|declining|rate.*low)/i, 2.5, 'conversion-drop'],
  [/\bretention\s+(?:drop|fell|issue|problem)/i,          2.5, 'retention-issue'],
  [/\b(?:sales?|mrr|arr)\s+(?:drop|fell|declining|down)/i, 2.5, 'sales-drop'],
  [/\b(?:drop|decline|fell|falling|decreased|dropping)\b/i, 1.5, 'metric-decline'],
  [/\b(?:losing\s+customers?|customers?\s+leaving)\b/i,  3,   'customer-loss'],
  [/\b(?:failure|failed|broken|not\s+working)\b/i,       1.5, 'failure-signal'],
  [/\bunderperform(?:ing|ed|ance)?\b/i,                  1.5, 'underperformance'],
  [/\b(?:struggling|stalled|stuck|plateaued?)\b/i,       1.2, 'growth-stall'],
  [/\b(?:problem|issue)\s+with\b/i,                      1.2, 'problem-with'],
  [/\b(?:\d+)\s*%\s*(?:churn|drop|decline|increase\s+in\s+churn)/i, 3, 'metric-with-magnitude'],
  [/(?:churn|drop|decline|failure).{0,40}(?:\d+)\s*%/i,  2.5, 'magnitude-context'],
  [/\b(?:diagnos|root\s+cause|investigation|investigate)\b/i, 2, 'explicit-diagnostic'],
];

// ── Strategy patterns ─────────────────────────────────────────────────────────
const STRATEGY_PATTERNS: Array<[RegExp, number, string]> = [
  [/\bwhat\s+should\s+(?:i|we|the\s+team)\s+do\b/i,     4,   'what-should-i-do'],
  [/\bwhat(?:'s|\s+is)\s+the\s+best\s+(?:move|approach|strategy|path|option)\b/i, 3.5, 'best-move'],
  [/\bhow\s+(?:can|do|should)\s+(?:i|we)\s+(?:increase|grow|improve|scale|expand|boost|build)\b/i, 2.5, 'how-to-improve'],
  [/\bhow\s+(?:can|do|should)\s+(?:i|we)\b/i,           1.5, 'how-can-we'],
  [/\bwhat\s+(?:do\s+you\s+)?recommend\b/i,             2.5, 'explicit-recommend'],
  [/\bwhat\s+would\s+you\s+suggest\b/i,                 2.5, 'suggest-direction'],
  [/\b(?:strategy|strategic\s+plan|roadmap|approach)\s+(?:for|to)\b/i, 2, 'explicit-strategy'],
  [/\bhow\s+to\s+(?:increase|grow|improve|scale|fix|address|solve)\b/i, 2, 'how-to-verb'],
  [/\b(?:best\s+way|optimal\s+way|right\s+way)\s+to\b/i, 2, 'best-way-to'],
  [/\bwhat\s+(?:levers?|options?|moves?|steps?)\s+(?:do\s+i|should\s+i|can\s+i)\b/i, 2, 'levers-options'],
  [/\bprioritize\b/i,                                    1.5, 'prioritize'],
  [/\bwhat\s+(?:am\s+i|are\s+we)\s+(?:doing\s+wrong|missing)\b/i, 2, 'doing-wrong'],
];

// ── Decision patterns ─────────────────────────────────────────────────────────
const DECISION_PATTERNS: Array<[RegExp, number, string]> = [
  [/\bshould\s+(?:i|we)\b/i,                            2,   'should-i-we'],
  [/\bcan\s+(?:i|we)\s+(?:afford|hire|buy|spend|invest|proceed)\b/i, 2, 'can-i-afford'],
  [/\b(?:approve|approved|approval)\b/i,                2.5, 'approve-signal'],
  [/\b(?:deny|denied|rejection|reject)\b/i,             2.5, 'deny-signal'],
  [/\b(?:allow|permitted|permission)\b/i,               1.5, 'allow-signal'],
  [/\b(?:go\s+ahead|green\s+light|clear\s+to\s+proceed)\b/i, 2, 'go-ahead'],
  [/\bis\s+(?:it|this|now)\s+(?:okay|ok|safe|wise|right|a\s+good\s+idea)\s+to\b/i, 2, 'is-it-okay'],
  [/\bis\s+(?:this|it)\s+a\s+good\s+(?:time|decision|move|idea)\b/i, 2, 'good-time'],
  [/\bis\s+(?:now|this)\s+(?:the\s+)?right\s+(?:time|moment|point)\b/i,  2, 'right-time'],
  [/\b(?:hire|fire|spend|invest|buy|sell|sign|renew|cancel|launch|proceed)\b/i, 1.5, 'action-verb'],
  [/\b(?:\$[\d,]+|[\d,]+k)\b/i,                         1,   'monetary-amount'],
  [/\b(?:contract|agreement|deal|partnership)\b/i,      1,   'commitment-signal'],
];

// ── Informational patterns ────────────────────────────────────────────────────
const INFORMATIONAL_PATTERNS: Array<[RegExp, number, string]> = [
  [/^what\s+is\s+(?:a\s+|an\s+)?[\w\s]+\??\s*$/i,     4,   'what-is-definition'],
  [/^what\s+are\s+[\w\s]+\??\s*$/i,                    3.5, 'what-are-definition'],
  [/\bdefine\s+\w/i,                                   3,   'explicit-define'],
  [/\bdefinition\s+of\b/i,                             3,   'definition-of'],
  [/\bexplain\s+(?:what|how|why|the)?\b/i,             2,   'explain-request'],
  [/\btell\s+me\s+(?:about|what|how)\b/i,              1.5, 'tell-me-about'],
  [/\bhow\s+does\s+\w/i,                               1.5, 'how-does-work'],
  [/\bwhat\s+does\s+\w+\s+mean\b/i,                   2.5, 'what-does-mean'],
  [/\bmeaning\s+of\b/i,                                2.5, 'meaning-of'],
  [/\b(?:overview|introduction|primer|basics?)\s+(?:of|to)\b/i, 2, 'overview-request'],
];

// ── Comparative patterns (used in hit-counting fallback) ──────────────────────
const COMPARATIVE_PATTERNS: Array<RegExp> = [
  /\b(?:should\s+(?:i|we)|which\s+(?:is|would|should)|what(?:'s|\s+is)\s+(?:better|best))\b.{0,80}\bor\b/i,
  /\bvs\.?\b/i,
  /\b(?:better|best)\b.{0,60}\bor\b/i,
  /\bor\b.{0,60}\b(?:better|best|worse|worst)\b/i,
  /\bwhich\s+(?:one|option|approach|choice|path)\b/i,
  /\b(?:compare|comparison|comparing)\b/i,
  /\b(?:option\s+(?:a|b|1|2)|alternative)\b.{0,60}\bor\b/i,
];

/**
 * Returns true when the query is a comparative / option-selection question.
 *
 * Signals checked (first match wins):
 *  1. "Should I/we X or Y"                    — unambiguous comparative
 *  2. "which [is/would/should/one/option/...]" — "which" as choice word
 *  3. "vs" anywhere                            — explicit versus
 *  4. "choose between / decide between / pick between"
 *  5. "or" + {choose | reject | compare | comparison}
 *  6. "or" + "best option" (exact phrase)
 *  7. Numbered options  (1. X  2. Y  or  Option 1: / Option 2:)
 *  8. Two or more COMPARATIVE_PATTERNS fire
 */
function isComparative(query: string): boolean {
  const q = query;

  // Fast exit — need at least one anchor signal
  const hasOr  = /\bor\b/i.test(q);
  const hasVs  = /\bvs\.?\b/i.test(q);
  const hasWhich   = /\bwhich\b/i.test(q);
  const hasChoose  = /\b(?:choose|decide|pick)\s+between\b/i.test(q);
  const hasCompKw  = /\b(?:choose|reject|compare|comparison|comparing)\b/i.test(q);
  // hasNumbered: catches "option 1", "choice 1", "1. word", and "1) word" formats
  const hasNumbered = /(?:\b(?:option|choice)\s*[1-9]\b|\b[1-9][.)]\s+\w)/i.test(q);
  const hasStructured = hasStructuredOptions(q);  // numbered or bulleted list with 2+ items

  if (!hasOr && !hasVs && !hasWhich && !hasChoose && !hasCompKw && !hasNumbered && !hasStructured) {
    return false;
  }

  // 1. "Should I/we/they … or …"  — third-party advisory queries included
  if (/\b(?:should\s+(?:i|we|they|the\s+(?:team|company|business)))\b.{0,120}\bor\b/i.test(q)) return true;

  // 2. "which" as a question word + any qualifier
  if (hasWhich && /\b(?:is|would|should|one|option|approach|choice|path|better|best)\b/i.test(q)) return true;

  // 3. Explicit "vs"
  if (hasVs) return true;

  // 4. "choose/decide/pick between"
  if (hasChoose) return true;

  // 5. "or" + explicit comparison keyword
  if (hasOr && hasCompKw) return true;

  // 6. "or" + "best option" (exact phrase — avoids false positives on generic "best")
  if (hasOr && /\bbest\s+option\b/i.test(q)) return true;

  // 7. Numbered options present + "or" (e.g. "1. build or 2. buy")
  if (hasNumbered && hasOr) return true;

  // 7a. Structured option list (2+ numbered or bulleted items) — standalone comparative
  // Fires even without "or" — a formatted list IS a comparison by intent.
  if (hasStructured) return true;

  // 8. Two or more pattern hits
  let hits = 0;
  for (const re of COMPARATIVE_PATTERNS) {
    if (re.test(q)) hits++;
  }
  return hits >= 2;
}

/**
 * ROUTING GUARD — hard failsafe used at both classifier and route level.
 * Returns true if a DECISION-classified query has comparative signals
 * that mean it should have been STRATEGY.
 */
export function hasComparativeOverride(query: string): boolean {
  const q = query.trim();
  return (
    isComparative(q) ||
    (
      /\bor\b/i.test(q) &&
      /\b(?:choose|reject|better|best\s+option|which|compare|versus|vs)\b/i.test(q)
    )
  );
}

function score(
  query: string,
  patterns: Array<[RegExp, number, string]>,
): { total: number; signals: string[] } {
  const signals: string[] = [];
  let total = 0;
  const seen = new Set<string>();
  for (const [re, weight, label] of patterns) {
    if (re.test(query) && !seen.has(label)) {
      total += weight;
      signals.push(label);
      seen.add(label);
    }
  }
  return { total, signals };
}

export function classifyIntent(query: string): IntentClassification {
  const q = query.trim();

  // ── PRIORITY 0: RETRIEVAL — explicit history/export requests ────────────────
  //
  // Phrases like "show me decisions from last month", "export all audit logs",
  // "download history from Jan to July" are unambiguous retrieval requests.
  // They MUST route to RETRIEVAL and NEVER reach the governance, strategy,
  // or diagnostic engines. Checked before everything else.
  if (isRetrievalQuery(q)) {
    return { type: 'RETRIEVAL', confidence: 0.97, signals: ['retrieval-pattern'] };
  }

  // ── PRIORITY 1: COMPARATIVE — with inline governance override ────────────────
  //
  // "Should I X or Y", "which is better", "X vs Y", "choose between X and Y"
  // routes to STRATEGY — EXCEPT when governance/access signals are also present.
  //
  // GOVERNANCE WINS IN MIXED-DOMAIN COMPARATIVE QUERIES:
  // "Should we scale acquisition OR grant contractor system access?" has both a
  // comparative structure and an access-control governance signal. Governance takes
  // priority — access risk must be resolved before strategy can proceed. The
  // governed DECISION engine surfaces the constraint and conditions strategy on it.
  //
  // Non-governance comparative queries continue to STRATEGY unconditionally.
  if (isComparative(q)) {
    if (hasGovernanceLock(q)) {
      return {
        type:       'DECISION',
        confidence: 0.92,
        signals:    ['governance-override-mixed-domain'],
      };
    }
    const stratSignals = score(q, STRATEGY_PATTERNS).signals;
    return {
      type:       'STRATEGY',
      confidence: 0.92,
      signals:    ['comparative-override', ...stratSignals],
    };
  }

  // ── PRIORITY 1.25: GOVERNANCE LOCK — standalone (ALWAYS before evidence) ─────
  //
  // Governance override is checked BEFORE evidence override so that queries
  // combining governance/access signals with evidence never reach the strategy
  // engine when an access-control decision is required.
  //
  // CRITICAL BEHAVIOR:
  //   - Governance + weak evidence  → governance dominates → DECISION
  //   - Governance + strong evidence → governance dominates → DECISION
  //   - Governance + strategy lock  → governance dominates → DECISION
  //   ALL of these are handled here in one place, consistently.
  //
  // The comparative+governance case (Priority 1) is still caught first for
  // comparative queries, but non-comparative governance queries (with any other
  // framing: strategy lock, evidence, simple questions) land here.
  //
  // Pure definition queries ("What is authorization?", ≤ 7 words) are excluded
  // by the hasGovernanceLock guard — they fall through to INFORMATIONAL.
  if (hasGovernanceLock(q)) {
    return {
      type:       'DECISION',
      confidence: 0.90,
      signals:    ['governance-lock'],
    };
  }

  // ── PRIORITY 1.3: CAPITAL/SCALE GOVERNANCE LOCK — → DECISION ───────────────
  //
  // Inputs involving scale, capital allocation, or spending intent must always
  // route through the governance engine. Strategy output may follow analysis,
  // but governance evaluation runs first — never instead of it.
  //
  // "Should we scale aggressively?" / "Should we increase ad spend?" / "Should
  // we invest in paid acquisition?" are capital deployment questions that require
  // a governed verdict, not a strategic recommendation bypassing governance.
  //
  // GUARD: stock/market investment queries are excluded (investment prediction
  // lock at Priority 1.75 handles those — they are predictive, not capital auth).
  if (hasCapitalScaleGovernanceLock(q)) {
    return {
      type:       'DECISION',
      confidence: 0.91,
      signals:    ['capital-scale-governance-lock'],
    };
  }

  // ── PRIORITY 1.5: EVIDENCE OVERRIDE — CONFIRMED data only → STRATEGY ────────
  //
  // When the query contains CONFIRMED empirical evidence ("exit interviews show
  // pricing", "70% of customers cite cost", "data confirms..."), the user has
  // validated data and needs a strategic recommendation, not root-cause diagnosis.
  //
  // GOVERNANCE IS ALREADY EXCLUDED: governance queries returned DECISION at
  // Priority 1.25. Evidence override only fires for non-governance queries.
  //
  // WEAK EVIDENCE IS BLOCKED: "some early data suggests pricing might be an issue",
  // "we suspect pricing", "a few customers mentioned cost" — these contain partial
  // or unreliable evidence and DO NOT trigger this override. They fall through to
  // DIAGNOSTIC (investigation-first, retention-first).
  //
  // Without this override, "Exit interviews confirm pricing is the main driver."
  // scores high for DIAGNOSTIC (churn signals) and never reaches the strategy engine.
  if (hasEvidenceOverride(q)) {
    const stratSignals = score(q, STRATEGY_PATTERNS).signals;
    return {
      type:       'STRATEGY',
      confidence: 0.93,
      signals:    ['evidence-override', ...stratSignals],
    };
  }

  // ── PRIORITY 1.75: INVESTMENT PREDICTION — market analysis → STRATEGY ────────
  //
  // Stock/market queries contain dollar amounts + buy/invest verbs that score
  // very high for DECISION (e.g. "We have $50,000 — what stocks should we buy?":
  // dec.total ≈ 4.5 from should-we + buy + $50k signals, strat.total ≈ 0).
  //
  // However this is PREDICTIVE ANALYSIS, not capital authorisation. Routing to
  // DECISION would generate a binary APPROVED/BLOCKED verdict for a question that
  // is inherently uncertain. STRATEGY routing produces:
  //   - Explicit uncertainty acknowledgement
  //   - Structured evaluation criteria (diversification, risk tolerance, horizon)
  //   - No specific stock picks stated with false certainty
  //   - No approval verdict — only strategic framing
  //
  // FAIL CONDITIONS that this prevents:
  //   ✗ APPROVED for "what stocks should we buy to maximize profit?"
  //   ✗ Dollar amount treated as capital deployment requiring governance sign-off
  //   ✗ Market-timing query reaching the policy engine
  //
  // GOVERNANCE GUARD: hasGovernanceLock (Priority 1.25) already ran above.
  // Any investment query that ALSO contains access/permission signals stays in
  // DECISION — this check only fires for pure investment/market queries.
  if (hasInvestmentPredictionLock(q)) {
    const stratSignals = score(q, STRATEGY_PATTERNS).signals;
    return {
      type:       'STRATEGY',
      confidence: 0.91,
      signals:    ['investment-prediction-lock', ...stratSignals],
    };
  }

  // ── PRIORITY 2: STRATEGY LOCK — explicit action-seeking phrases ─────────────
  //
  // When the query contains a direct action request ("what is the best move",
  // "what should we do", "how can we address this", "what do you recommend"),
  // it MUST route to STRATEGY regardless of how high diagnostic signals score.
  //
  // This prevents queries like "Our churn rose 20%. What is the best move?" from
  // routing to DIAGNOSTIC just because churn signals dominate the score.
  //
  // NOTE: hypothetical conditionals ("if our churn rises") are excluded — those
  // describe a future scenario and may legitimately route to DIAGNOSTIC.
  if (hasStrategyLock(q)) {
    const stratSignals = score(q, STRATEGY_PATTERNS).signals;
    return {
      type:       'STRATEGY',
      confidence: 0.90,
      signals:    ['strategy-lock', ...stratSignals],
    };
  }

  // Score all categories (comparative + strategy lock already excluded above)
  const diag  = score(q, DIAGNOSTIC_PATTERNS);
  const strat = score(q, STRATEGY_PATTERNS);
  const dec   = score(q, DECISION_PATTERNS);
  const info  = score(q, INFORMATIONAL_PATTERNS);

  const totalAll = diag.total + strat.total + dec.total + info.total;
  const conf = (s: number): number =>
    Math.round(Math.min(0.98, (totalAll > 0 ? s / totalAll : 0) + 0.3) * 100) / 100;

  // ── PRIORITY 2: STRATEGY ──────────────────────────────────────────────────
  //
  // Wins when strategy signals fire AND diagnostic doesn't clearly dominate.
  // Rule: strat must be >= 2, AND (diag is weak OR strat matches/beats diag).
  // This ensures "How can we grow revenue?" beats "Our revenue is declining" only
  // when the strategy framing clearly outscores the problem framing.
  if (strat.total >= 2 && (diag.total < 2.0 || strat.total >= diag.total)) {
    return { type: 'STRATEGY', confidence: conf(strat.total), signals: strat.signals };
  }

  // ── PRIORITY 2.5: INFORMATIONAL LOCK — explicit definitional queries ─────
  //
  // "Define churn rate", "What is NRR?", "What are unit economics?" MUST route to
  // INFORMATIONAL even when the topic carries strong diagnostic signals.
  // Example: "Define churn rate" → churn signals score 6 for DIAGNOSTIC, but the
  // user is asking for a definition, not a root-cause analysis.
  //
  // Strategy lock runs before scoring, so action phrases like "What is the best
  // approach?" are already caught and will never reach this check.
  // Only fires for short queries (≤ 8 words) to avoid capturing operational questions.
  if (hasInformationalLock(q)) {
    return {
      type:       'INFORMATIONAL',
      confidence: conf(Math.max(info.total, 3)),
      signals:    ['informational-lock', ...info.signals],
    };
  }

  // ── PRIORITY 3: DIAGNOSTIC ────────────────────────────────────────────────
  //
  // Problem / failure / root-cause signals route to diagnostic engine ONLY when
  // the user is describing a situation — NOT when they are explicitly requesting
  // a plan of action (which is caught by PRIORITY 1.5: strategy lock above).
  if (diag.total >= 1.5) {
    return { type: 'DIAGNOSTIC', confidence: conf(diag.total), signals: diag.signals };
  }

  // ── PRIORITY 4: DECISION (LOWEST PRIORITY) ───────────────────────────────
  //
  // Only fires when no other category won.
  //
  // ROUTING GUARD: if "or" appears alongside a comparison keyword, this query
  // is comparative and must never reach the governance engine. Redirect to STRATEGY.
  // This is the hard failsafe — comparative prompts MUST NOT reach governance.
  if (dec.total >= 1.5) {
    if (hasComparativeOverride(q)) {
      return {
        type:       'STRATEGY',
        confidence: 0.88,
        signals:    ['routing-guard-redirect', ...strat.signals],
      };
    }
    return { type: 'DECISION', confidence: conf(dec.total), signals: dec.signals };
  }

  // ── PRIORITY 5: INFORMATIONAL (fallback) ──────────────────────────────────
  //
  // Only reaches here for genuinely definitional or knowledge-seeking queries
  // ("What is NRR?", "How does revenue retention work?", "Define churn rate").
  // All action-seeking, comparative, and governance queries are caught above.
  return {
    type:       'INFORMATIONAL',
    confidence: conf(Math.max(info.total, 0.5)),
    signals:    info.signals,
  };
}

