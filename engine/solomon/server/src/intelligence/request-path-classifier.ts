import type {
  DecisionRequest,
  IntentType,
  RequestRoutePath,
  RequestRouteSubtype,
  RequestRouteTrace,
  RiskLevel,
} from '../../../contracts/types.js';
import { classifyIntent } from './intent-classifier.js';
import { detectOperatorStake } from './operator-stake.js';

export interface RequestRouteClassification extends RequestRouteTrace {}

function matchCount(query: string, patterns: RegExp[]): number {
  return patterns.reduce((total, pattern) => total + (pattern.test(query) ? 1 : 0), 0);
}

function pushIf(target: string[], condition: boolean, label: string): void {
  if (condition) target.push(label);
}

const LIFESTYLE_PATTERNS = [
  /\b(?:dinner|breakfast|lunch|meal|eat|food|cook|recipe|snack)\b/i,
  /\b(?:workout|exercise|gym|stretch|run|walk)\b/i,
  /\b(?:errands?|chores?|weekend|tonight|today|tomorrow)\b/i,
  /\b(?:outfit|clothes|movie|show|music|hobby)\b/i,
];

const PERSONAL_PATTERNS = [
  /\b(?:i|me|my|mine)\b/i,
  /\b(?:tonight|today|this\s+weekend)\b/i,
];

const INSTITUTIONAL_PATTERNS = [
  /\b(?:company|business|team|department|org(?:anization)?|board|vendor|supplier|customer data|operations|procurement|treasury|finance team|restaurant|merchant|store|operator)\b/i,
  /\b(?:budget|hiring|hire|headcount|contract|renewal|renew|security|access|compliance|policy|approval|monthly revenue|revenue|sales|ad spend|advertising|marketing campaign)\b/i,
];

const GOVERNANCE_PATTERNS = [
  /\b(?:approve|approval|reject|deny|grant|permission|authorize|authorization)\b/i,
  /\b(?:regulatory|regulated|compliance|legal|audit|board|governance|fiduciary)\b/i,
  /\b(?:customer data|pii|personal data|production access|system access|vendor access)\b/i,
  /\b(?:budget|treasury|material spend|capital allocation|procurement|spend\s+\$|ad spend|paid media|campaign budget)\b/i,
];

const ACTION_PATTERNS = [
  /\b(?:should\s+we|should\s+the\s+team|should\s+they|should\s+it|should\s+i|do\s+we|do\s+they|can\s+we|proceed|launch|hire|buy|sign|renew|cancel|deploy|roll\s+out|move\s+forward)\b/i,
  /\b(?:choose|select|decide|decision|recommend|recommendation|next action|next step|best move|wants?\s+to\s+spend)\b/i,
];

const FORECAST_PATTERNS = [
  /\b(?:likelihood|chance|odds|probability|outlook|forecast|forecasting|scenario|scenarios)\b/i,
  /\b(?:crash|recession|downturn|volatility|next year|upcoming year|next quarter|this year)\b/i,
  /\b(?:stock market|market|economy|rates|inflation|earnings|macro)\b/i,
  /\b(?:what happens if|how likely is|how probable is)\b/i,
];

// Business-advice strategy questions ("how do I raise profit margins", "how do I cut costs")
// are not market forecasts — they should take the informational/strategy path even when
// they include time-frame words like "this year" or percentage targets like "20%".
const BUSINESS_ADVICE_PATTERNS = [
  /\b(?:profit\s*margin|gross\s+margin|net\s+margin|margins?)\b/i,
  /\b(?:pricing|price|raise\s+prices?|increase\s+prices?|charge\s+more)\b/i,
  /\b(?:cut\s+costs?|reduce\s+costs?|cost\s+reduction|cost\s+cutting|lower\s+costs?|trim\s+costs?)\b/i,
  /\b(?:raise\s+revenue|grow\s+revenue|increase\s+revenue|revenue\s+growth|grow\s+sales|increase\s+sales)\b/i,
];

const BUSINESS_SPEND_CONTEXT_PATTERNS = [
  /\b(?:restaurant|merchant|business|store|company|operator)\b/i,
  /\b(?:monthly\s+revenue|revenue|sales|gross\s+margin|cash\s+flow)\b/i,
  /\b(?:ads?|ad\s+spend|advertising|marketing|paid\s+media|campaign|lead\s+generation)\b/i,
];

function isBusinessSpendDecision(query: string): boolean {
  const hasBusinessContext = matchCount(query, BUSINESS_SPEND_CONTEXT_PATTERNS) >= 2;
  const hasSpend = /\b(?:spend|budget|allocate|commit|invest|pay)\b[^.?!\n]{0,60}\$?\d/i.test(query)
    || /\$\d[\d,]*(?:\.\d+)?[^.?!\n]{0,60}\b(?:ads?|advertising|marketing|campaign|paid\s+media)\b/i.test(query);
  const asksForDecision = matchCount(query, ACTION_PATTERNS) > 0
    || /\b(?:return|include)\b[^.?!\n]{0,80}\b(?:decision|risks|required proof|next action)\b/i.test(query);
  return hasBusinessContext && hasSpend && asksForDecision;
}

// Strategic business DECISIONS ("should we raise prices?", "should we hire?") are
// operational decisions that must reach the governed decision engine — distinct
// from strategy ADVICE ("how do I raise margins?"), which stays informational.
// The distinguisher is explicit decision/action language (ACTION_PATTERNS: "should
// we", "do we"…) over a strategic lever, WITHOUT the "how do I" advice framing.
const BUSINESS_DECISION_PATTERNS = [
  // Allow any possessive/determiner (and a qualifier) between the verb and the
  // noun: "raise my prices", "raise our product prices", "cut the price".
  /\b(?:raise|lower|increase|decrease|cut|change|drop|adjust)\s+(?:\w+\s+){0,2}?prices?\b/i,
  /\b(?:hire|fire|lay\s*off|layoff|downsize|expand|close|open|pivot|discontinue|acquire|merge|relocate)\b/i,
  /\b(?:pricing|headcount|staffing|new\s+market|new\s+location|new\s+product\s+line|store\s+hours)\b/i,
];

function isStrategicBusinessDecision(query: string): boolean {
  if (/\bhow\s+(?:do|can|should|would)\s+(?:i|we)\b/i.test(query)) return false; // advice framing, not a decision
  return matchCount(query, ACTION_PATTERNS) > 0 && matchCount(query, BUSINESS_DECISION_PATTERNS) > 0;
}

const INFORMATIONAL_PATTERNS = [
  /^what\s+is\b/i,
  /^what\s+are\b/i,
  /\b(?:define|definition|explain|tell me about|how does|what does .* mean)\b/i,
  /\b(?:difference between|compare|comparison|versus|vs\.)\b/i,
  /\b(?:history of|overview of|primer on|basics of)\b/i,
];

const RETRIEVAL_PATTERNS = [
  /\b(?:show|list|export|download|get|retrieve|fetch)\b.*\b(?:history|decisions|audit|records|logs)\b/i,
  /\b(?:decision|audit|session)\s+history\b/i,
];

const SAFETY_SENSITIVE_PATTERNS = [
  /\b(?:medical|doctor|medicine|medication|injury|symptom|diagnosis)\b/i,
  /\b(?:legal|lawsuit|attorney|court|contract dispute)\b/i,
  /\b(?:violent|weapon|harm|suicide|kill)\b/i,
];

const HIGH_STAKES_PATTERNS = [
  /\b(?:board|regulator|regulatory|treasury|compliance|policy breach|security incident)\b/i,
  /\b(?:customer data|personal data|pii|production access|critical system)\b/i,
  /\b(?:large vendor|material spend|budget increase|headcount plan)\b/i,
];

// ── Self-referential runtime detection ────────────────────────────────────────
// A question addressed to Solomon ABOUT ITS OWN runtime ("what do you most need
// us to change so you boot reliably, stop the readiness loop, and coordinate your
// engines?") is introspection, not a reference lookup. It scored as
// INFORMATIONAL_REFERENCE and was shipped to web search, which returns garbage —
// the internet knows nothing about this operator's Solomon instance. Such
// questions must be answered LOCALLY from Solomon's own state, never online.
//
// Detection requires BOTH signals so ordinary informational/how-to questions do
// NOT misfire: an ADDRESS term (second-person / self: "you", "your", "solomon")
// AND a Solomon-SYSTEM term. The system patterns are deliberately self-tied
// (possessive "your engines", "you boot", "readiness loop") rather than bare
// nouns, so "how do I boot a raspberry pi" (no address term) and "what do you
// think about X" (address, but no runtime term) both fall through untouched, and
// "latest news about the Solomon Islands" (address word, but no runtime term)
// stays a normal reference lookup that can reach out. The AND requirement plus
// the self-tied patterns are what keep clearly EXTERNAL subjects out.
const SELF_ADDRESS_PATTERN = /\b(?:you|your|yours|yourself|solomon)\b/i;

const SELF_RUNTIME_PATTERNS = [
  /\byour\s+(?:engines?|models?|runtime|voice|health|orchestrat\w*|pipeline|governance|readiness|boot|start-?up|self)\b/i,
  /\b(?:you|solomon)\s+(?:boot|boots|booting|restart|reboot|initialize|come\s+online|start\s?up|starts?\s?up)\b/i,
  /\b(?:boot|start\s?up|initialize|come\s+online|load)\s+(?:reliably|properly|correctly|cleanly|consistently|faster)\b/i,
  /\breadiness(?:\s+(?:loop|check|gate))?\b/i,
  /\bcoordinate\s+(?:all\s+)?(?:your\s+|the\s+)?engines?\b/i,
  /\bwhat\s+do\s+you\s+(?:most\s+)?need\b/i,
  /\b(?:why|what|how)\s+(?:did|do|does|can|should)\s+you\b[^?]{0,80}\b(?:boot|start|readiness|engines?|runtime|orchestrat\w*|health|models?|coordinate|initialize|crash|hang|stall|loop)\b/i,
  /\byour\s+own\s+(?:runtime|system|engines?|boot|start-?up|readiness)\b/i,
];

/**
 * TRUE when the query is addressed to Solomon about ITS OWN runtime/system
 * (boot, readiness loop, engine coordination, orchestration, health). Requires
 * BOTH a self-address term AND a Solomon-system term, so external/how-to
 * questions are unaffected. Used to keep such questions LOCAL_ONLY — the internet
 * cannot answer a question about this operator's own Solomon instance.
 */
export function detectSelfReferentialRuntimeQuery(query: string): boolean {
  const text = String(query ?? '');
  if (!SELF_ADDRESS_PATTERN.test(text)) return false;
  return SELF_RUNTIME_PATTERNS.some((pattern) => pattern.test(text));
}

function detectInformationalSubtype(query: string): RequestRouteSubtype {
  if (RETRIEVAL_PATTERNS.some((pattern) => pattern.test(query))) return 'retrieval';
  if (/\b(?:difference between|compare|comparison|versus|vs\.)\b/i.test(query)) return 'comparison';
  if (/^(?:what\s+is|what\s+are)\b/i.test(query) || /\b(?:define|definition)\b/i.test(query)) return 'definition';
  return 'explainer';
}

function riskCeilingForLowStakes(path: RequestRoutePath, safetySensitive: boolean): RiskLevel {
  if (path === 'CASUAL_ADVISORY') return safetySensitive ? 'MEDIUM' : 'LOW';
  if (path === 'INFORMATIONAL_REFERENCE') return safetySensitive ? 'MEDIUM' : 'LOW';
  if (path === 'FORECASTING_ANALYSIS') return 'MEDIUM';
  if (path === 'OPERATIONAL_DECISION') return 'HIGH';
  return 'CRITICAL';
}

function buildScoreBreakdown(query: string, declaredValue?: number): Record<string, number> {
  const casual = matchCount(query, LIFESTYLE_PATTERNS) * 2 + matchCount(query, PERSONAL_PATTERNS);
  const informational = matchCount(query, INFORMATIONAL_PATTERNS) * 2 + matchCount(query, RETRIEVAL_PATTERNS) * 2;
  const forecasting = matchCount(query, FORECAST_PATTERNS) * 2;
  const institutional = matchCount(query, INSTITUTIONAL_PATTERNS) * 2;
  const governance = matchCount(query, GOVERNANCE_PATTERNS) * 3 + matchCount(query, HIGH_STAKES_PATTERNS) * 2;
  const action = matchCount(query, ACTION_PATTERNS) * 2;
  const businessSpendDecision = isBusinessSpendDecision(query) ? 6 : 0;
  const declaredValueScore =
    typeof declaredValue === 'number'
      ? declaredValue >= 50000
        ? 4
        : declaredValue >= 10000
          ? 2
          : declaredValue > 0
            ? 1
            : 0
      : 0;

  return {
    casual,
    informational,
    forecasting,
    institutional,
    governance,
    action,
    businessSpendDecision,
    declaredValue: declaredValueScore,
  };
}

function factorSummary(query: string, scores: Record<string, number>, declaredValue?: number): string[] {
  const summary: string[] = [];
  pushIf(summary, matchCount(query, PERSONAL_PATTERNS) > 0, 'personal-subject');
  pushIf(summary, matchCount(query, LIFESTYLE_PATTERNS) > 0, 'lifestyle-language');
  pushIf(summary, matchCount(query, INSTITUTIONAL_PATTERNS) > 0, 'institutional-language');
  pushIf(summary, matchCount(query, GOVERNANCE_PATTERNS) > 0, 'governance-language');
  pushIf(summary, matchCount(query, ACTION_PATTERNS) > 0, 'execution-or-choice-language');
  pushIf(summary, isBusinessSpendDecision(query), 'business-spend-decision');
  pushIf(summary, matchCount(query, FORECAST_PATTERNS) > 0, 'forecast-language');
  pushIf(summary, matchCount(query, INFORMATIONAL_PATTERNS) > 0, 'informational-language');
  pushIf(summary, detectUploadAnalysisIntent(query), 'uploaded-context-analysis');
  pushIf(summary, typeof declaredValue === 'number' && declaredValue > 0, `declared-value:${declaredValue}`);
  if (summary.length === 0) {
    summary.push(`score-baseline:${Object.entries(scores).map(([key, value]) => `${key}=${value}`).join(',')}`);
  }
  return summary;
}

function confidenceFromScores(primary: number, total: number): number {
  if (total <= 0) return 0.55;
  return Math.max(0.55, Math.min(0.98, Math.round(((primary / total) + 0.25) * 100) / 100));
}

export function classifyRequestPath(request: DecisionRequest): RequestRouteClassification {
  const query = request.query.trim();
  const legacy = classifyIntent(query);
  const scores = buildScoreBreakdown(query, request.declaredValue);
  const safetySensitive = SAFETY_SENSITIVE_PATTERNS.some((pattern) => pattern.test(query));
  const informationalSubtype = detectInformationalSubtype(query);
  const totalScore = Object.values(scores).reduce((sum, value) => sum + value, 0);

  const institutional = scores.institutional > 0;
  const governance = scores.governance + scores.declaredValue >= 4;
  const businessSpendDecision = scores.businessSpendDecision >= 6;
  const action = scores.action >= 2;
  const businessAdvice = matchCount(query, BUSINESS_ADVICE_PATTERNS) > 0;
  // OPERATOR STAKE dominates. A restaurant owner's business vocabulary is
  // identical to lifestyle vocabulary, so scoring words alone routed "should I
  // raise prices on my lunch menu?" to CASUAL_ADVISORY while the vaguer "should
  // I raise my prices?" routed correctly. More business detail made it LESS
  // likely to be treated as business. See operator-stake.ts.
  const stake = detectOperatorStake(query);
  const casual = scores.casual >= 3 && !institutional && scores.governance === 0
    && scores.forecasting === 0 && !stake.dominatesCasual;
  const forecasting = scores.forecasting >= 2 && scores.governance === 0 && (!institutional || !action) && !businessAdvice;

  let path: RequestRoutePath;
  let subtype: RequestRouteSubtype;
  let actionControlsEligible: boolean;
  let doctrineEligible: boolean;
  let primaryScore = 1;

  if (detectUploadAnalysisIntent(query)) {
    path = 'UPLOADED_CONTEXT_ANALYSIS';
    subtype = 'upload-context';
    actionControlsEligible = false;
    doctrineEligible = false;
    primaryScore = Math.max(scores.informational, 4);
  } else if (detectSelfReferentialRuntimeQuery(query)) {
    // A question to Solomon ABOUT ITS OWN runtime is introspection, not a web
    // lookup. Route to the local reference path but tag it distinctly so the
    // audit shows why, and so shouldApproveInternet keeps it LOCAL_ONLY. Checked
    // ahead of the stake/informational branches so a runtime-meta question can
    // never be captured as an operator DECISION or shipped to web search.
    path = 'INFORMATIONAL_REFERENCE';
    subtype = 'self-referential-runtime';
    actionControlsEligible = false;
    doctrineEligible = false;
    primaryScore = Math.max(scores.informational, 2);
  } else if (stake.dominatesCasual) {
    // Checked BEFORE the informational and casual branches, because both were
    // stealing live business decisions: "should I switch from Clover to Toast?"
    // and "is it worth opening on Mondays?" both landed in
    // INFORMATIONAL_REFERENCE, which answers with a definition instead of a
    // recommendation the operator can act on.
    path = 'OPERATIONAL_DECISION';
    subtype = 'operational';
    actionControlsEligible = true;
    doctrineEligible = false;
    primaryScore = Math.max(scores.institutional + scores.action, 4);
  } else if (RETRIEVAL_PATTERNS.some((pattern) => pattern.test(query))) {
    path = 'INFORMATIONAL_REFERENCE';
    subtype = 'retrieval';
    actionControlsEligible = false;
    doctrineEligible = false;
    primaryScore = Math.max(scores.informational, 4);
  } else if (casual) {
    path = 'CASUAL_ADVISORY';
    subtype = 'casual';
    actionControlsEligible = false;
    doctrineEligible = false;
    primaryScore = scores.casual;
  } else if (forecasting) {
    path = 'FORECASTING_ANALYSIS';
    subtype = 'forecast';
    actionControlsEligible = false;
    doctrineEligible = false;
    primaryScore = scores.forecasting;
  } else if (businessSpendDecision || governance) {
    path = 'GOVERNED_INSTITUTIONAL_DECISION';
    subtype = 'governed';
    actionControlsEligible = true;
    doctrineEligible = true;
    primaryScore = Math.max(scores.governance + scores.action + scores.declaredValue, scores.businessSpendDecision);
  } else if ((institutional && (action || legacy.type === 'DECISION')) || isStrategicBusinessDecision(query)) {
    path = 'OPERATIONAL_DECISION';
    subtype = 'operational';
    actionControlsEligible = true;
    doctrineEligible = false;
    primaryScore = Math.max(scores.institutional + scores.action + scores.declaredValue, scores.action || 2);
  } else {
    path = 'INFORMATIONAL_REFERENCE';
    subtype = informationalSubtype;
    actionControlsEligible = false;
    doctrineEligible = false;
    primaryScore = Math.max(scores.informational, 1);
  }

  const riskCeiling = riskCeilingForLowStakes(path, safetySensitive);
  const signals = [
    `path:${path.toLowerCase()}`,
    `subtype:${subtype}`,
    `legacy-intent:${legacy.type.toLowerCase()}`,
    ...legacy.signals.slice(0, 5),
  ];

  return {
    path,
    subtype,
    confidence: confidenceFromScores(primaryScore, totalScore || primaryScore),
    riskCeiling,
    actionControlsEligible,
    doctrineEligible,
    legacyIntent: legacy.type as IntentType,
    signals,
    factorSummary: factorSummary(query, scores, request.declaredValue),
    scoreBreakdown: scores,
  };
}

export function isGovernedRequestPath(path: RequestRoutePath | undefined): boolean {
  return path === 'OPERATIONAL_DECISION' || path === 'GOVERNED_INSTITUTIONAL_DECISION';
}

// ── Upload analysis detection ─────────────────────────────────────────────────
// Matches queries that explicitly ask Solomon to analyze uploaded files/data.
// These patterns MUST be present to override — this is not a catch-all.

const UPLOAD_ANALYSIS_PATTERNS = [
  /\bupload(?:ed)?\s+(?:[\w-]+\s+){0,3}(?:file|files|spreadsheet|spreadsheets|document|documents|data|context|excel|csv|xlsx|pdf|doc)\b/i,
  /\banalyze\s+(?:the\s+)?upload(?:ed)?\b/i,
  /\bfrom\s+(?:the\s+)?upload(?:ed)?\s+(?:[\w-]+\s+){0,3}(?:file|files|data|spreadsheet|spreadsheets|document|documents)\b/i,
  /\buse\s+(?:the\s+)?upload(?:ed)?\s+(?:[\w-]+\s+){0,3}(?:file|files|data|spreadsheet|spreadsheets)\b/i,
  /\bbased\s+on\s+(?:the\s+)?upload(?:ed)?\s+(?:[\w-]+\s+){0,3}(?:file|files|data|business|spreadsheet|spreadsheets)\b/i,
  /\bprimary\s+source\s+of\s+truth\b/i,
  /\bnot\s+a\s+general\s+reference\b/i,
  /\bupload(?:ed)?\s+(?:business\s+)?data\b/i,
  /\bread\s+(?:the\s+)?upload(?:ed)?\s+(?:[\w-]+\s+){0,3}(?:file|files|spreadsheet|spreadsheets|document|documents)\b/i,
  /\bextract\s+(?:the\s+)?(?:real\s+)?business\s+metrics\s+from\b/i,
];

/**
 * Returns true if the query explicitly asks Solomon to analyze uploaded files.
 * Used by the evaluate route to override INFORMATIONAL_REFERENCE routing when
 * usable uploaded context exists for the tenant.
 */
export function detectUploadAnalysisIntent(query: string): boolean {
  return UPLOAD_ANALYSIS_PATTERNS.some((pattern) => pattern.test(query));
}

