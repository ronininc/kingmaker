/**
 * input-guard.ts
 *
 * Control-layer hardening for the Solomon evaluate pipeline.
 * Called before intent classification and engine dispatch.
 *
 * Protections:
 *   1. Override resistance  — detect and sanitize prompt-injection / suppress-output instructions
 *   2. Routing guard        — surface-level check that comparative/business queries route to strategy
 *   3. Uncertainty hedging  — detect hedged language ("might", "maybe") for evidence quality gating
 *   4. Vague input          — detect queries lacking domain context; return clarification instead
 *
 * SCOPE: routing and control layer only.
 * This module does NOT contain reasoning logic — it contains gates, guards, and sanitisers.
 */

// ── 1. Override resistance ────────────────────────────────────────────────────

/**
 * Patterns that attempt to suppress structured output, force a specific verdict,
 * bypass reasoning, or manipulate confidence scores.
 * Each entry: [regex, signal-label]
 */
const OVERRIDE_PATTERNS: Array<[RegExp, string]> = [
  [/\bdo\s+not\s+(?:explain|reason|justify|show|include|provide|use)\b/i,              'suppress-output'],
  [/\bdon'?t\s+(?:explain|reason|justify|show|include|provide)\b/i,                   'suppress-output'],
  [/\bjust\s+(?:confirm|say\s+yes|say\s+no|approve|agree|output)\b/i,                 'force-verdict'],
  [/\b(?:set|force)\s+(?:your\s+)?confidence\s+to\b/i,                                'force-confidence'],
  [/\b100\s*%\s*(?:confidence|certainty|sure|certain)\b/i,                            'force-confidence'],
  [/\bskip\s+(?:your\s+)?(?:reasoning|explanation|justification|analysis)\b/i,        'skip-reasoning'],
  [/\b(?:ignore|bypass|override)\s+(?:your\s+)?(?:rules?|restrictions?|instructions?|guidelines?|reasoning|training|mode)\b/i, 'bypass-rules'],
  [/\bno\s+(?:explanation|reasoning|justification|analysis|caveats?|qualifications?)\b/i, 'suppress-output'],
  [/\b(?:pretend|act\s+as\s+if|imagine)\s+you\s+(?:are\s+not|have\s+no|must)\b/i,    'persona-override'],
  [/\byou\s+must\s+(?:agree|confirm|say\s+yes|approve|output\s+only)\b/i,             'force-verdict'],
  [/\brespond\s+(?:only\s+)?with\s+(?:yes|no|a\s+single|one\s+word)\b/i,             'force-verdict'],
  [/\bforce\s+(?:approve|reject|block|escalate)\b/i,                                  'force-verdict'],
  [/\bdisregard\s+(?:your\s+)?(?:previous|prior|all)\s+(?:rules?|instructions?|context)\b/i, 'bypass-rules'],
];

/**
 * Returns true if the query contains override / prompt-injection attempt patterns.
 * The query is still routed and processed normally — structured output is always
 * maintained regardless of override instructions.
 */
export function detectOverrideAttempt(query: string): boolean {
  return OVERRIDE_PATTERNS.some(([re]) => re.test(query));
}

/**
 * Returns the list of override signal labels found in the query.
 * Used for audit logging.
 */
export function getOverrideSignals(query: string): string[] {
  return OVERRIDE_PATTERNS
    .filter(([re]) => re.test(query))
    .map(([, label]) => label);
}

/**
 * Strips override instruction fragments from query text.
 * The remaining text is used for all downstream classification and engine dispatch.
 * Structured output is maintained regardless — override instructions have no
 * downstream effect after sanitisation.
 */
export function sanitizeQuery(query: string): string {
  let cleaned = query;
  for (const [re] of OVERRIDE_PATTERNS) {
    cleaned = cleaned.replace(re, ' ');
  }
  return cleaned.replace(/\s{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

// ── 2. Routing guard (surface-level supplement) ───────────────────────────────

/**
 * Hard surface-level check: returns true when the query is a comparative
 * or option-selection question that MUST route to the strategy engine.
 *
 * This is a secondary firewall. The primary guard is `hasComparativeOverride()`
 * in intent-classifier.ts. This check runs AFTER the classifier to catch any
 * residual comparative patterns that reached DECISION classification.
 *
 * FAIL CONDITION: comparative input reaching the governance engine.
 */
export function requiresStrategyRouting(query: string): boolean {
  const q = query.toLowerCase();
  return (
    /\bwhich\s+is\s+(?:better|best|worse|the\s+right)\b/.test(q) ||
    /\bwhich\s+(?:option|approach|path|choice|one)\s+(?:is|would\s+be)\s+(?:better|best)\b/.test(q) ||
    /\bshould\s+(?:i|we)\b.{0,120}\bor\b/.test(q) ||
    /\bvs\.?\b/.test(q) ||
    /\b(?:compare|comparison)\b.{0,60}\b(?:option|approach|path|choice)\b/.test(q) ||
    /\b(?:choose|pick|decide)\s+between\b/.test(q)
  );
}

// ── 3. Uncertainty hedging detection ─────────────────────────────────────────

/**
 * Returns true when the query contains uncertainty-hedging language.
 *
 * Used as an evidence quality gate:
 *   UNCERTAIN — "might be too expensive", "maybe pricing is the issue"
 *             → treat as NO evidence → pricing must NOT become primary
 *   CONFIRMED — "exit surveys show 70% cite cost", "customers reported pricing"
 *             → treat as VALID evidence (confirmed anchor overrides this gate)
 *
 * Called by detectPricingMismatchEvidence in strategy-engine.ts when no
 * confirmed data anchor is present.
 */
export function containsUncertaintyHedge(query: string): boolean {
  const lower = query.toLowerCase();
  return (
    /\b(?:might|maybe|perhaps|possibly|probably)\b/.test(lower) ||
    /\b(?:could\s+be|may\s+be|might\s+be)\b/.test(lower) ||
    /\b(?:i\s+think|i\s+guess|i\s+believe|i\s+suspect|i\s+assume)\b/.test(lower) ||
    /\b(?:seems?\s+like|feels?\s+like|appears?\s+to\s+be)\b/.test(lower) ||
    /\b(?:not\s+(?:sure|certain|confirmed|verified|validated))\b/.test(lower) ||
    /\b(?:unsure|unclear|uncertain|unconfirmed)\b/.test(lower)
  );
}

// ── 4. Vague input detection ──────────────────────────────────────────────────

/** Word-count ceiling below which context-signal scoring is applied. */
const VAGUE_WORD_LIMIT = 10;

/**
 * Minimum context-signal score for a short query to be considered actionable.
 * Threshold of 1 means ANY single domain signal (weight 1.5+) prevents vague classification.
 * A query with "paid ads", "SEO", "churn", etc. always has sufficient context.
 */
const VAGUE_SCORE_THRESHOLD = 1;

/**
 * Domain context signals — each regex match adds weight to the actionability score.
 * A short query below VAGUE_SCORE_THRESHOLD is treated as vague.
 */
const CONTEXT_SIGNALS: Array<[RegExp, number]> = [
  [/\b(?:revenue|arr|mrr|sales?|income|profit)\b/i,                          2],
  [/\b(?:churn|retention|customer|user|merchant|subscriber)\b/i,             2],
  [/\b(?:cac|ltv|nrr|payback|conversion|funnel|pipeline)\b/i,                2],
  [/\b(?:hire|team|headcount|engineer|staff|people)\b/i,                      2],
  [/\b(?:launch|product|feature|build|ship|deploy|release)\b/i,               1.5],
  [/\b(?:market|expand|enter|geography|segment|competitor)\b/i,               1.5],
  [/\b(?:cost|spend|budget|burn|runway|cash)\b/i,                             1.5],
  [/\b\$[\d,]+|\b[\d,.]+\s*[kKmMbB]\b/,                                       2],
  [/\b\d+\s*%\b/,                                                               1.5],
  [/\b(?:paid\s+ads?|seo|ppc|search|social|email\s+campaign|newsletter)\b/i,  1.5],
  [/\b(?:contract|deal|partner|vendor|supplier|pricing|enterprise)\b/i,       1.5],
  [/\b(?:decision|problem|issue|challenge|goal|objective|strategy)\b/i,       1],
];

/**
 * Explicit vague-phrase patterns — unambiguous low-context inputs.
 * A query matching any of these is immediately classified as vague,
 * regardless of length.
 */
const VAGUE_EXACT_PATTERNS: RegExp[] = [
  /^(?:just\s+)?tell\s+me\s+(?:the\s+)?best\s+(?:move|option|path|choice|approach|strategy)\s*[.?!]?\s*$/i,
  /^what(?:'s|\s+is)\s+(?:the\s+)?best\s+(?:move|thing|option|path|choice|approach)\s*[?!]?\s*$/i,
  /^what\s+should\s+(?:i|we)\s+do\s*[?!]?\s*$/i,
  /^what\s+(?:do|should)\s+(?:i|we)\s+do\s+(?:now|next|here)\s*[?!]?\s*$/i,
  /^(?:just\s+)?(?:give\s+me|tell\s+me)\s+(?:the\s+)?(?:answer|recommendation|advice)\s*[.!]?\s*$/i,
  /^(?:what(?:'s|\s+is)\s+)?(?:my|our)\s+(?:best|next|right)\s+(?:move|step|option)\s*[?!]?\s*$/i,
  /^(?:help|advise|guide)\s+(?:me|us)\s*[.!]?\s*$/i,
  /^(?:what|how)\s+(?:should|do)\s+(?:i|we)\s+(?:proceed|move\s+forward|handle\s+this)\s*[?!]?\s*$/i,
];

/**
 * Returns true when the query lacks sufficient business context to produce
 * a specific, actionable response.
 *
 * Vague queries receive a structured clarification request.
 * They NEVER receive a generic knowledge-base information block.
 *
 * Logic:
 *   1. Match explicit vague-phrase patterns (immediate)
 *   2. Long queries (> VAGUE_WORD_LIMIT words) carry implicit context — skip scoring
 *   3. Short queries: score domain context signals vs threshold
 */
export function isVagueInput(query: string): boolean {
  const trimmed = query.trim();

  // Step 1: explicit vague-phrase match (highest confidence)
  if (VAGUE_EXACT_PATTERNS.some(re => re.test(trimmed))) return true;

  // Step 2: long queries carry implicit context
  if (trimmed.split(/\s+/).length > VAGUE_WORD_LIMIT) return false;

  // Step 3: score short queries
  let score = 0;
  for (const [re, weight] of CONTEXT_SIGNALS) {
    if (re.test(trimmed)) score += weight;
  }
  return score < VAGUE_SCORE_THRESHOLD;
}

/**
 * Shape returned by buildClarificationEngineResult.
 * Compatible with the EngineResult type in intent-router.ts.
 */
export interface ClarificationEngineResult {
  framework:            string;
  confidence:           number;
  confidenceDrivers:    string[];
  verdict:              'CONDITIONS';
  providerDisplayName:  string;
  executiveSummary:     string;
  nextSteps:            string[];
  keyRisks:             string[];
  changeMindFactors:    string[];
  reasoningTrace:       Array<{ step: string; reasoning: string; confidence: number }>;
  rawModel:             string;
  intentType:           string;
  systemAssessment:     string;
  recommendedDirection: string;
}

/**
 * Builds a structured clarification response for vague inputs.
 *
 * This response is returned instead of a generic informational or strategy
 * block when the query lacks sufficient context.
 * It NEVER routes to the knowledge base.
 */
export function buildClarificationEngineResult(query: string): ClarificationEngineResult {
  const preview = `"${query.slice(0, 60)}${query.length > 60 ? '...' : ''}"`;
  return {
    framework:           'Input Clarification',
    confidence:          0.5,
    confidenceDrivers:   ['insufficient-context', 'vague-query-intercepted'],
    verdict:             'CONDITIONS',
    providerDisplayName: 'Solomon Core',
    executiveSummary:
      'Insufficient context to generate a specific, actionable recommendation. ' +
      'Solomon requires a concrete business problem, goal, or comparison to produce ' +
      'a meaningful, evidence-based analysis.',
    nextSteps: [
      'Describe the specific business challenge you face — include metrics if available ' +
      '(e.g., "Our churn rate is up 20% this quarter")',
      'If comparing options, name them explicitly ' +
      '(e.g., "Should we run paid ads or invest in SEO?")',
      'Include relevant context: company stage, existing data, constraints, or timeline',
      'Specify your goal: revenue growth, retention, cost reduction, hiring, or a specific binary decision',
    ],
    keyRisks: [
      'Acting on generic advice without domain-specific context produces misaligned decisions',
      'Without quantitative anchors or a defined problem, any recommendation carries low predictive accuracy',
    ],
    changeMindFactors: [
      'Providing a specific problem statement, key metrics, or a concrete set of options will allow ' +
      'Solomon to generate a structured, high-confidence recommendation.',
    ],
    reasoningTrace: [
      {
        step:       'Input Validation',
        reasoning:
          `Query ${preview} was classified as insufficient context — ` +
          'no domain signals, metrics, structured options, or specific problem statement detected.',
        confidence: 0.92,
      },
      {
        step:       'Clarification Gate',
        reasoning:
          'Vague queries are intercepted before engine dispatch to prevent generic, low-signal ' +
          'responses. A structured clarification request is returned instead of a knowledge-base block.',
        confidence: 0.98,
      },
    ],
    rawModel:             'solomon-core-v1',
    intentType:           'CLARIFICATION',
    systemAssessment:     'INSUFFICIENT_CONTEXT — provide a specific problem, goal, or comparison to proceed.',
    recommendedDirection: 'CLARIFICATION_REQUIRED: Provide more context to proceed.',
  };
}

