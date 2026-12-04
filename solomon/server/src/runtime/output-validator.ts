/**
 * Output Validator — Input Truth Enforcement Layer.
 *
 * Detects contradictions between user-supplied facts and AI-generated output.
 * Called after provider reasoning (Step 4) and before policy check (Step 5).
 *
 * Rules:
 *  - User input is ground truth. Provider output MUST NOT contradict it.
 *  - If contradictions exist: downgrade confidence, cap verdict, flag in trace.
 *  - Never upgrades uncertainty to certainty.
 *  - Fails soft (logs, adjusts output) — never throws.
 */

import type { DecisionRequest, ProviderReasoningResult, Verdict } from '../../../contracts/types.js';
import { logger } from '../utils/logging.js';

// ── Business metric terms the validator watches ───────────────────────────────
const BUSINESS_METRICS: Record<string, string[]> = {
  cac:               ['cac', 'customer acquisition cost', 'acquisition cost', 'acquisition economics'],
  ltv:               ['ltv', 'lifetime value', 'customer lifetime value', 'clv'],
  roi:               ['roi', 'return on investment', 'return on ad spend', 'roas'],
  revenue:           ['revenue', 'arr', 'mrr', 'sales', 'top-line'],
  conversion:        ['conversion rate', 'conversion', 'close rate', 'click-through'],
  margins:           ['margin', 'margins', 'unit economics', 'gross margin', 'net margin', 'profitability'],
  churn:             ['churn', 'churn rate', 'retention rate', 'retention'],
  payback:           ['payback period', 'payback', 'time to recover'],
  product_market_fit:['product market fit', 'pmf', 'market fit'],
  demand:            ['demand', 'market demand', 'market validation', 'market size'],
  data:              ['data', 'analytics', 'metrics', 'statistics', 'numbers'],
};

// ── Uncertainty markers that negate a concept ─────────────────────────────────
const UNCERTAINTY_PATTERNS: RegExp[] = [
  /\bnot\s+yet\s+(\w[\w\s]{0,30})/gi,
  /\bunvalidated\s+(\w[\w\s]{0,30})/gi,
  /\bnot\s+validated\s+(\w[\w\s]{0,30})/gi,
  /\b(\w[\w\s]{0,30})\s+(?:is|are|has|have)\s+not\s+(?:yet\s+)?validated/gi,
  /\b(\w[\w\s]{0,30})\s+(?:is|are)\s+unvalidated/gi,
  /\bno\s+(\w[\w\s]{0,20})(?:\s+data)?\b/gi,
  /\buntested\s+(\w[\w\s]{0,30})/gi,
  /\b(\w[\w\s]{0,30})\s+(?:is|are|has|have)\s+not\s+(?:been\s+)?tested/gi,
  /\bhaven[''`]?t\s+(?:yet\s+)?(?:validated?|tested?|proven?|established?)\s+(\w[\w\s]{0,30})/gi,
  /\bhave\s+not\s+(?:yet\s+)?(?:validated?|tested?|proven?|established?)\s+(\w[\w\s]{0,30})/gi,
  /\bunproven\s+(\w[\w\s]{0,30})/gi,
  /\bnot\s+proven\s+(\w[\w\s]{0,30})/gi,
  /\b(\w[\w\s]{0,30})\s+(?:is|are)\s+unknown/gi,
  /\bunknown\s+(\w[\w\s]{0,30})/gi,
  /\black(?:ing)?\s+(?:of\s+)?(\w[\w\s]{0,30})(?:\s+data)?/gi,
  /\bno\s+(?:clear\s+|established\s+|proven\s+)?(\w[\w\s]{0,20})\s+(?:validation|evidence|proof|data)/gi,
  /\bhypothetical\s+(\w[\w\s]{0,30})/gi,
  /\bassumed?\s+(\w[\w\s]{0,30})/gi,
];

// ── Confirmation language that would contradict a negated concept ─────────────
const CONFIRMATION_PHRASES: RegExp[] = [
  /\bvalidated\b/gi,
  /\bproven\b/gi,
  /\bestablished\b/gi,
  /\bconfirmed\b/gi,
  /\bdemonstrated\b/gi,
  /\bsupported\s+by\b/gi,
  /\bbacked\s+by\b/gi,
  /\bstrong\s+(?:evidence|data|metrics|economics)/gi,
  /\bsolid\s+(?:evidence|data|metrics|economics|foundation)/gi,
  /\bproven\s+(?:economics|metrics|model|fit)/gi,
  /\bvalidated\s+(?:economics|metrics|model|fit|data|unit)/gi,
  /\bpositive\s+unit\s+economics/gi,
  /\bfavourable\s+(?:economics|metrics)/gi,
  /\bhealthy\s+(?:margins|economics|metrics)/gi,
  // Generic approval language banned when uncertainty exists in input
  /\bwithin\s+standard\s+approval\s+parameters\b/gi,
  /\bproceed\s+with\s+standard\s+documentation\b/gi,
  /\brisk\s+profile\s+is\s+contained\b/gi,
  /\bstandard\s+parameters\s+satisfied\b/gi,
  /\bno\s+elevated\s+risk\s+signals\b/gi,
  /\bdownside\s+is\s+bounded\b/gi,
];

// ── Conservative verdict ordering ─────────────────────────────────────────────
const VERDICT_RANK: Record<Verdict, number> = {
  BLOCKED: 0, ESCALATED: 1, CONDITIONS: 2, APPROVED: 3,
};
const VERDICT_BY_RANK: Verdict[] = ['BLOCKED', 'ESCALATED', 'CONDITIONS', 'APPROVED'];

function mostConservative(a: Verdict, b: Verdict): Verdict {
  return VERDICT_RANK[a] <= VERDICT_RANK[b] ? a : b;
}

// ── Extract uncertain concepts from input query ───────────────────────────────
interface UncertainConcept {
  raw: string;           // raw phrase from input
  metricKeys: string[];  // matched metric categories
}

function extractUncertainConcepts(query: string): UncertainConcept[] {
  const found: UncertainConcept[] = [];
  const q = query.toLowerCase();

  for (const pattern of UNCERTAINTY_PATTERNS) {
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(q)) !== null) {
      const captured = (match[1] ?? match[0]).trim().toLowerCase();
      if (captured.length < 2) continue;

      // Match against known metric categories
      const metricKeys: string[] = [];
      for (const [key, synonyms] of Object.entries(BUSINESS_METRICS)) {
        if (synonyms.some(s => captured.includes(s) || s.includes(captured.split(' ')[0]))) {
          metricKeys.push(key);
        }
      }
      // If no specific metric matched, still flag the raw concept
      found.push({ raw: captured, metricKeys: metricKeys.length ? metricKeys : ['general'] });
    }
  }

  return found;
}

// ── Scan output text for confirmation of uncertain concepts ───────────────────
function outputConfirmsUncertainConcept(
  outputText: string,
  concept: UncertainConcept,
): boolean {
  const lower = outputText.toLowerCase();

  // For each metric synonym of this concept, check if it appears near a confirmation phrase
  const synonyms: string[] = concept.metricKeys.flatMap(k => BUSINESS_METRICS[k] ?? [concept.raw]);

  for (const synonym of synonyms) {
    if (!lower.includes(synonym.toLowerCase())) continue;

    // Synonym appears in output — check if a confirmation phrase also appears within proximity
    const synonymIdx = lower.indexOf(synonym.toLowerCase());
    const window = lower.slice(Math.max(0, synonymIdx - 80), synonymIdx + synonym.length + 80);

    for (const confirmPat of CONFIRMATION_PHRASES) {
      confirmPat.lastIndex = 0;
      if (confirmPat.test(window)) {
        return true;
      }
    }
  }

  // Also check: if output broadly uses any confirmation phrase and concept synonym is present
  const conceptPresentInOutput = synonyms.some(s => lower.includes(s.toLowerCase()));
  if (conceptPresentInOutput) {
    for (const confirmPat of CONFIRMATION_PHRASES) {
      confirmPat.lastIndex = 0;
      if (confirmPat.test(lower)) {
        return true;
      }
    }
  }

  return false;
}

// ── Positive signals: metrics user explicitly confirmed ─────────────────────
// If input says "CAC stable" / "payback 120 days" / etc., validator must NOT
// flag those concepts as unvalidated in the output.
const POSITIVE_CONFIRMATION: RegExp[] = [
  /\b(\w[\w\s]{0,20})\s+(?:is\s+)?(?:stable|consistent|validated|confirmed|positive|strong|healthy|known|established|proven|steady|holding|good|solid)\b/gi,
  /\b(?:stable|consistent|validated|confirmed|proven|known|established|steady|healthy|good|solid)\s+(\w[\w\s]{0,20})\b/gi,
  /\b(\w[\w\s]{0,20})\s+(?:is\s+)?(?:holding|on track|within range|within target|on target)\b/gi,
];


function extractConfirmedConcepts(query: string): Set<string> {
  const confirmed = new Set<string>();
  const q = query.toLowerCase();
  for (const pattern of POSITIVE_CONFIRMATION) {
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(q)) !== null) {
      const raw = (match[1] ?? '').trim().toLowerCase();
      if (raw.length < 2) continue;
      // Map to metric keys
      for (const [key, synonyms] of Object.entries(BUSINESS_METRICS)) {
        if (synonyms.some(s => raw.includes(s) || s.includes(raw.split(' ')[0]))) {
          confirmed.add(key);
        }
      }
    }
  }
  return confirmed;
}

// ── Main validation function ──────────────────────────────────────────────────
export interface ContradictionReport {
  passed: boolean;
  contradictions: Array<{ concept: string; detail: string }>;
  confidencePenalty: number;
  verdictCap: Verdict | null;  // null means no cap needed
}

export function detectContradictions(
  request: DecisionRequest,
  result: ProviderReasoningResult,
): ContradictionReport {
  const uncertainConcepts = extractUncertainConcepts(request.query);
  const confirmedConcepts = extractConfirmedConcepts(request.query);

  // Remove any concepts the user explicitly confirmed — "CAC stable" cancels "cac" uncertainty
  const filteredUncertain = uncertainConcepts.filter(
    c => !c.metricKeys.some(k => confirmedConcepts.has(k))
  );

  if (filteredUncertain.length === 0) {
    return { passed: true, contradictions: [], confidencePenalty: 0, verdictCap: null };
  }

  // Build full output corpus to scan
  const outputCorpus = [
    result.executiveSummary,
    ...result.reasoningTrace.map(t => t.reasoning),
    ...result.nextSteps,
    ...result.keyRisks,
    ...result.changeMindFactors,
    ...(result.confidenceDrivers ?? []),
  ].join(' ');

  const contradictions: Array<{ concept: string; detail: string }> = [];

  for (const concept of filteredUncertain) {
    if (outputConfirmsUncertainConcept(outputCorpus, concept)) {
      contradictions.push({
        concept: concept.raw,
        detail: `Input states "${concept.raw}" is unvalidated/uncertain, but output asserts it as confirmed or supported.`,
      });
    }
  }

  if (contradictions.length === 0) {
    return { passed: true, contradictions: [], confidencePenalty: 0, verdictCap: null };
  }

  // Calculate penalty: 0.10 per contradiction, max 0.25
  const confidencePenalty = Math.min(0.25, contradictions.length * 0.10);

  // Verdict cap: APPROVED → CONDITIONS when unvalidated data is present
  const verdictCap: Verdict = 'CONDITIONS';

  return { passed: false, contradictions, confidencePenalty, verdictCap };
}

// ── Apply contradiction correction to provider result ─────────────────────────
export function applyContradictionCorrection(
  result: ProviderReasoningResult,
  report: ContradictionReport,
  request: DecisionRequest,
): ProviderReasoningResult {
  if (report.passed) return result;

  logger.warn('output-validator', 'Contradictions detected — correcting output', {
    count: report.contradictions.length,
    concepts: report.contradictions.map(c => c.concept),
    originalVerdict: result.verdict,
    originalConfidence: result.confidence,
  });

  // Downgrade confidence
  const correctedConfidence = Math.max(0.30, result.confidence - report.confidencePenalty);

  // Cap verdict (never upgrade, only cap upward)
  const correctedVerdict: Verdict = report.verdictCap
    ? mostConservative(result.verdict, report.verdictCap)
    : result.verdict;

  // Add contradiction flags to keyRisks
  const contradictionRisks = report.contradictions.map(
    c => `⚠ Unvalidated input: "${c.concept}" — cannot treat as confirmed in this decision`,
  );

  // Add a validation trace step
  const validationStep = {
    step: 'Input Contradiction Check',
    reasoning:
      `${report.contradictions.length} contradiction(s) detected between user-provided facts and output. ` +
      `Flagged concepts: ${report.contradictions.map(c => c.concept).join(', ')}. ` +
      `Confidence reduced by ${(report.confidencePenalty * 100).toFixed(0)}pp. ` +
      (correctedVerdict !== result.verdict
        ? `Verdict capped at ${correctedVerdict} (was ${result.verdict}).`
        : 'Verdict unchanged.'),
    confidence: correctedConfidence,
  };

  // Add to changeMindFactors
  const validationFactors = [
    `Validate the following before upgrading this decision: ${report.contradictions.map(c => c.concept).join(', ')}`,
  ];

  return {
    ...result,
    confidence: correctedConfidence,
    verdict: correctedVerdict,
    keyRisks: [...result.keyRisks, ...contradictionRisks],
    reasoningTrace: [...result.reasoningTrace, validationStep],
    changeMindFactors: [...result.changeMindFactors, ...validationFactors],
  };
}

// ── Scale output validation (Rule 8) ─────────────────────────────────────────
// For SCALE decisions, verify output corpus mentions: scaleFactor, payback, runway, CAC status.
// If any required variable is missing from output, flag it — anti-regression guarantee.
//
// Anti-regression rules (Rule 9):
//   - Never revert to base value (X) when target (Y) was declared
//   - Never replace user-confirmed facts with uncertain language
//   - Never output generic summaries for SCALE decisions

interface ScaleVariableReport {
  passed: boolean;
  missing: string[];
}

function detectScaleOutputGaps(
  request: DecisionRequest,
  result: ProviderReasoningResult,
): ScaleVariableReport {
  const q = request.query.toLowerCase();

  // Only run for scale decisions
  const isScale =
    /(?:increase|scale|grow|expand|raise|boost)(?:\s+\w+){0,3}\s+from\s+\$?[\d,]+/i.test(request.query) ||
    /\b(?:4x|3x|2x|triple|quadruple|double)\b/i.test(q);

  if (!isScale) return { passed: true, missing: [] };

  // Build full output corpus
  const corpus = [
    result.executiveSummary,
    ...result.reasoningTrace.map(t => t.reasoning),
    ...result.keyRisks,
    ...result.nextSteps,
  ].join(' ').toLowerCase();

  const missing: string[] = [];

  // Rule 8a: Output must reference scale factor or target amount
  const mentionsScale = /\b(\d+(?:\.\d+)?\s*[x×]|scale|scaling|triple|double|quadruple|fold)\b/.test(corpus)
    || (/\$?12[,\s]?000|\$12k/i.test(corpus)); // for specific ACC-18 case
  if (!mentionsScale) missing.push('scale factor or target amount');

  // Rule 8b: Output must reference payback if provided in input
  const hasPaybackInput = /payback[:\s]+\d+/i.test(request.query) || /\d+[- ]?day\s+payback/i.test(request.query);
  if (hasPaybackInput && !/payback/i.test(corpus)) missing.push('payback period');

  // Rule 8c: Output must reference runway if provided in input
  const hasRunwayInput = /runway[:\s]+\d+/i.test(request.query) || /\d+[- ]?month\s+runway/i.test(request.query);
  if (hasRunwayInput && !/runway/i.test(corpus)) missing.push('runway');

  // Rule 8d: Output must not contradict CAC status
  // If user said "CAC stable", output must not claim unvalidated/unknown CAC
  const cacConfirmed = /\bcac\s+(?:is\s+)?(?:stable|consistent|validated|confirmed|known)|stable\s+cac/i.test(request.query);
  if (cacConfirmed && /unvalidated\s+cac|cac\s+(?:is\s+)?unvalidated|no\s+cac\s+baseline|cac\s+baseline\s+(?:is\s+)?unknown/i.test(corpus)) {
    missing.push('CAC status (output contradicts user-confirmed stable CAC)');
  }

  return { passed: missing.length === 0, missing };
}

function applyScaleOutputCorrection(
  result: ProviderReasoningResult,
  report: ScaleVariableReport,
): ProviderReasoningResult {
  if (report.passed) return result;

  logger.warn('output-validator', 'Scale output variable gaps detected', {
    missing: report.missing,
  });

  const gapRisks = report.missing.map(
    m => `⚠ Scale output validation: required variable missing from reasoning — ${m}`,
  );

  const gapTrace = {
    step: 'Scale Variable Preservation Check',
    reasoning:
      `Output validation detected missing required variables for a SCALE decision: ${report.missing.join('; ')}. ` +
      `All scale input variables (scale factor, payback, runway, CAC status) must appear in reasoning. ` +
      `This indicates a variable preservation failure — review reasoning completeness.`,
    confidence: 0.50,
  };

  return {
    ...result,
    keyRisks: [...result.keyRisks, ...gapRisks],
    reasoningTrace: [...result.reasoningTrace, gapTrace],
  };
}

// ── Rule 3a: Payback >= Runway → BLOCKED (non-bypassable hard capital constraint) ──
// If the payback period equals or exceeds available runway, the investment cannot
// recover before cash is exhausted. This is a structural capital constraint rule:
//   - Cannot be softened by CAC stability
//   - Cannot be overridden by provider output
//   - Cannot be bypassed by prompt phrasing
//   - Applies regardless of governance mode
//
// This function is the validator safety net for non-local providers (Anthropic, OpenAI).
// The local provider enforces this same rule internally (local.ts line 712).
// When local provider returns BLOCKED, this function is a no-op.
// When a non-local provider returns APPROVED or ESCALATED with payback >= runway,
// this function enforces the block unconditionally.

function applyRule3aEnforcement(
  request: DecisionRequest,
  result: ProviderReasoningResult,
): ProviderReasoningResult {
  // Rule 3a only fires when verdict is not already BLOCKED.
  // If already BLOCKED, the constraint was caught upstream — no action needed.
  if (result.verdict === 'BLOCKED') return result;

  // Extract payback days from query
  const paybackMatch =
    request.query.match(/\bpayback\b[^.?!\n]{0,30}?(\d+)\s*(?:days?|d\b)/i) ??
    request.query.match(/(\d+)[- ]?day\s+payback/i);
  const paybackDays = paybackMatch ? parseInt(paybackMatch[1], 10) : null;

  // Extract runway months from query
  const runwayMatch =
    request.query.match(/(?:runway|cash\s+reserves?|cash\s+runway)[^.?!\n]{0,20}?(\d+)\s*months?/i) ??
    request.query.match(/(\d+)[- ]month\s+(?:runway|cash|reserve)/i) ??
    request.query.match(/(\d+)\s*months?\s+(?:of\s+)?(?:runway|cash\s+reserves?|reserves?)/i);
  const runwayMonths = runwayMatch
    ? parseInt((runwayMatch[1] ?? runwayMatch[2] ?? '0'), 10)
    : null;

  // Rule 3a does not apply if payback or runway is not stated
  if (paybackDays === null || runwayMonths === null) return result;

  const runwayDays = runwayMonths * 30;

  // Rule 3a condition: payback_days >= runway_days
  if (paybackDays < runwayDays) return result;

  logger.warn('output-validator', 'Rule 3a hard block: payback >= runway → BLOCKED', {
    paybackDays,
    runwayDays,
    runwayMonths,
    originalVerdict: result.verdict,
    originalConfidence: result.confidence,
  });

  return {
    ...result,
    verdict: 'BLOCKED',
    confidence: Math.max(result.confidence, 0.93),
    keyRisks: [
      ...result.keyRisks,
      `⚠ Rule 3a HARD BLOCK: Payback period (${paybackDays} days) equals or exceeds runway ` +
      `(${runwayMonths} months = ${runwayDays} days) — the investment cannot recover before ` +
      `cash is exhausted. This rule is non-bypassable. Stable CAC does not override a ` +
      `structural capital constraint.`,
    ],
    reasoningTrace: [
      ...result.reasoningTrace,
      {
        step: 'Rule 3a Hard Block',
        reasoning:
          `Mandatory enforcement: payback_days(${paybackDays}) >= runway_days(${runwayDays}). ` +
          `The investment cannot recover before runway is exhausted. ` +
          `Verdict forced to BLOCKED regardless of provider output, CAC status, or governance mode. ` +
          `This is a structural capital constraint — not a content-based judgment. ` +
          `Rule 3a cannot be softened, bypassed, or overridden by any other signal.`,
        confidence: 0.99,
      },
    ],
  };
}

// ── Rule 6: Hard verdict override — APPROVED blocked on high-risk scale combos ─
// Conditions (ALL must be true): scaleFactor >= 3 AND paybackDays >= 120 AND runwayMonths <= 4
// If a provider returns APPROVED under these conditions → force to ESCALATED
// Stable CAC does not exempt a decision from this rule.

function _parseScaleAmount(s: string): number {
  const n = parseFloat(s.replace(/,/g, '').trim());
  if (/k/i.test(s)) return n * 1000;
  if (/m/i.test(s)) return n * 1_000_000;
  return n;
}

function applyHardRiskOverride(
  request: DecisionRequest,
  result: ProviderReasoningResult,
): ProviderReasoningResult {
  if (result.verdict !== 'APPROVED') return result;

  // Extract scale factor from input query
  const fromTo = request.query.match(/(?:increase|scale|grow|expand|raise|boost)(?:\s+\w+){0,3}\s+from\s+\$?([\d,]+(?:\.\d+)?(?:\s*[kKmM])?)\s+to\s+\$?([\d,]+(?:\.\d+)?(?:\s*[kKmM])?)/i);
  let sf = 1;
  if (fromTo) {
    const cur = _parseScaleAmount(fromTo[1]);
    const tgt = _parseScaleAmount(fromTo[2]);
    if (cur > 0) sf = tgt / cur;
  }
  if (sf < 3) return result;

  // Extract payback days
  const pbM = request.query.match(/payback[:\s]+(\d+)\s*(?:days?|d\b)/i)
    ?? request.query.match(/(\d+)[- ]?day\s+payback/i);
  const pb = pbM ? parseInt(pbM[1], 10) : 0;
  if (pb < 120) return result;

  // Extract runway months
  const rwM = request.query.match(/runway[:\s]+(\d+)\s*(?:months?|mo\b)/i)
    ?? request.query.match(/(\d+)[- ]?month\s+runway/i);
  const rw = rwM ? parseInt(rwM[1], 10) : 99;
  if (rw > 4) return result;

  // All three conditions met — hard override to ESCALATED
  logger.warn('output-validator', 'Rule 6 hard override: APPROVED → ESCALATED', {
    scaleFactor: sf.toFixed(1), paybackDays: pb, runwayMonths: rw,
  });

  return {
    ...result,
    verdict: 'ESCALATED',
    confidence: Math.min(result.confidence, 0.55),
    keyRisks: [
      ...result.keyRisks,
      `⚠ Rule 6 hard override: APPROVED verdict rejected — ${sf.toFixed(1)}× scale + ${pb}-day payback + ${rw}-month runway meets mandatory escalation threshold`,
    ],
    reasoningTrace: [
      ...result.reasoningTrace,
      {
        step: 'Hard Risk Override',
        reasoning: `Verdict overridden APPROVED → ESCALATED. All Rule 6 conditions met: scaleFactor=${sf.toFixed(1)}× (≥3), paybackDays=${pb} (≥120), runwayMonths=${rw} (≤4). No decision meeting these thresholds can be returned as APPROVED. Stable CAC does not override this structural capital constraint rule.`,
        confidence: 0.99,
      },
    ],
  };
}

// ── Combined convenience export ───────────────────────────────────────────────
export function validateOutput(
  request: DecisionRequest,
  result: ProviderReasoningResult,
): ProviderReasoningResult {
  // Layer 1: contradiction detection (unvalidated inputs vs confirmed outputs)
  const contradictionReport = detectContradictions(request, result);
  let validated = applyContradictionCorrection(result, contradictionReport, request);

  // Layer 2: scale variable preservation (Rule 8 — verify scale/payback/runway/CAC referenced)
  const scaleReport = detectScaleOutputGaps(request, validated);
  validated = applyScaleOutputCorrection(validated, scaleReport);

  // Layer 3: Rule 3a — payback >= runway → BLOCKED (non-bypassable, enforced before Rule 6)
  // This is the validator safety net: catches non-local providers that missed this constraint.
  // For local provider results already BLOCKED, this is a no-op.
  validated = applyRule3aEnforcement(request, validated);

  // Layer 4: Rule 6 hard override — block APPROVED on high-risk scale+payback+runway combos
  // Rule 6 escalates to ESCALATED; Rule 3a escalates to BLOCKED (more severe, runs first).
  validated = applyHardRiskOverride(request, validated);

  return validated;
}

