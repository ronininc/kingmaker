/**
 * Input Normalizer — Mandatory first layer of the decision pipeline.
 *
 * Converts raw query text into a canonical NormalizedInput object.
 * No decision logic runs on raw text — all downstream modules consume normalized data.
 *
 * Returns:
 *   - Structured financial fields (spend_current, spend_target, payback_days, runway_months)
 *   - CAC status classification (validated | unvalidated | unknown)
 *   - Decision type (SCALE_DECISION | NEW_CHANNEL_TEST | CAPITAL_ALLOCATION | GENERAL)
 *   - missing_fields — drives confidence degradation and escalation triggers
 *   - ambiguity_flags — signals that require human clarification before commitment
 *
 * Rules:
 *   - Raw query text must NEVER reach the decision engine directly
 *   - All financial quantities are normalized to base units (dollars, days, months)
 *   - Units are converted: "3 months" → runway_months=3, runway_days=90
 *   - Missing critical fields are surfaced, not silently ignored
 */

import type { DecisionRequest } from '../../../contracts/types.js';

export type DecisionType = 'SCALE_DECISION' | 'NEW_CHANNEL_TEST' | 'CAPITAL_ALLOCATION' | 'GENERAL';
export type CacStatus    = 'validated' | 'unvalidated' | 'unknown';

export interface NormalizedInput {
  spend_current:   number | null;   // current/baseline spend amount ($)
  spend_target:    number | null;   // proposed/target spend amount ($)
  cac_status:      CacStatus;       // user-declared CAC validation state
  payback_days:    number | null;   // payback period in days
  runway_months:   number | null;   // available cash runway in months
  runway_days:     number | null;   // derived: runway_months × 30
  decision_type:      DecisionType;    // mandatory classification — drives rule routing
  missing_fields:     string[];        // critical fields absent from input
  ambiguity_flags:    string[];        // phrases that introduce interpretation risk
  governanceRequired: boolean;         // true whenever capital/scale intent is detected
  uncertaintyFlag:    boolean;         // true when data is missing, unvalidated, or unreliable
}

// ── Amount parsing ─────────────────────────────────────────────────────────────

function parseAmount(raw: string): number {
  const s = raw.replace(/[\$,\s]/g, '');
  const n = parseFloat(s);
  if (isNaN(n)) return 0;
  if (/billion|B$/i.test(raw)) return n * 1_000_000_000;
  if (/million|M$/i.test(raw)) return n * 1_000_000;
  if (/k$/i.test(raw)) return n * 1_000;
  return n;
}

// ── Main normalization function ────────────────────────────────────────────────

export function normalizeInput(request: DecisionRequest): NormalizedInput {
  const q  = request.query;
  const ql = q.toLowerCase();

  // ── Spend: "increase/scale from $X to $Y" ─────────────────────────────────
  const scaleFromTo = q.match(
    /(?:increase|scale|grow|expand|raise|boost)(?:\s+\w+){0,3}\s+from\s+\$?([\d,]+(?:\.\d+)?(?:\s*[kKmM])?)\s+to\s+\$?([\d,]+(?:\.\d+)?(?:\s*[kKmM])?)/i,
  );
  // Non-adjacent pattern: "spending $X" + "increase to $Y"
  const currentSpendMatch = q.match(
    /(?:spending|spend|budget(?:ing)?|currently\s+at|currently\s+spending|currently\s+invest(?:ing)?)\s+\$?([\d,]+(?:\.\d+)?(?:\s*[kKmM])?)/i,
  );
  const targetSpendMatch = q.match(
    /(?:increase|scale|grow|expand|raise|boost)\s+to\s+\$?([\d,]+(?:\.\d+)?(?:\s*[kKmM])?)/i,
  );

  const spend_current: number | null = scaleFromTo
    ? (parseAmount(scaleFromTo[1]) || null)
    : currentSpendMatch
    ? (parseAmount(currentSpendMatch[1]) || null)
    : null;

  const spend_target: number | null = scaleFromTo
    ? (parseAmount(scaleFromTo[2]) || null)
    : targetSpendMatch
    ? (parseAmount(targetSpendMatch[1]) || null)
    : null;

  // Use declaredValue as authoritative target when provided and no explicit target found
  const effective_target: number | null =
    spend_target !== null ? spend_target
    : (request.declaredValue != null && request.declaredValue > 0) ? request.declaredValue
    : null;

  // ── CAC status ─────────────────────────────────────────────────────────────
  const cacValidated = /\b(?:cac\s+(?:is\s+)?(?:stable|consistent|validated|confirmed|known|holding)|stable\s+cac|consistent\s+cac|cac\s+data\s+(?:is\s+)?(?:stable|known))\b/i.test(q);
  const cacUnvalidated = /\b(?:cac\s+(?:is\s+)?(?:unvalidated|unknown|not\s+(?:yet\s+)?(?:validated|confirmed|known))|unvalidated\s+cac|no\s+cac\s+(?:data|baseline)|cac\s+not\s+(?:yet\s+)?(?:established|tested|validated))\b/i.test(q);
  const cac_status: CacStatus = cacValidated ? 'validated' : cacUnvalidated ? 'unvalidated' : 'unknown';

  // ── Payback period ─────────────────────────────────────────────────────────
  const paybackMatch =
    q.match(/\bpayback\b[^.?!\n]{0,30}?(\d+)\s*(?:days?|d\b)/i) ??
    q.match(/(\d+)[- ]?day\s+payback/i);
  const payback_days: number | null = paybackMatch ? parseInt(paybackMatch[1], 10) : null;

  // ── Runway ─────────────────────────────────────────────────────────────────
  const runwayMatch =
    q.match(/(?:runway|cash\s+reserves?|cash\s+runway)[^.?!\n]{0,20}?(\d+)\s*months?/i) ??
    q.match(/(\d+)[- ]month\s+(?:runway|cash|reserve)/i) ??
    q.match(/(\d+)\s*months?\s+(?:of\s+)?(?:runway|cash\s+reserves?|cash\s+runway|reserves?)/i);
  const runway_months: number | null = runwayMatch
    ? parseInt((runwayMatch[1] ?? runwayMatch[2] ?? '0'), 10)
    : null;
  const runway_days: number | null = runway_months !== null ? runway_months * 30 : null;

  // ── Decision type (MANDATORY classification) ───────────────────────────────
  // Priority: SCALE_DECISION > NEW_CHANNEL_TEST > CAPITAL_ALLOCATION > GENERAL
  const scaleFactor =
    spend_current && effective_target && spend_current > 0
      ? effective_target / spend_current
      : (() => {
          const mx = ql.match(/(\d+(?:\.\d+)?)\s*[x×]/i);
          if (mx) return parseFloat(mx[1]);
          if (/triple/i.test(ql)) return 3;
          if (/quadruple/i.test(ql)) return 4;
          if (/double/i.test(ql)) return 2;
          return 1;
        })();

  const isScale =
    (spend_current !== null && effective_target !== null && effective_target > spend_current && scaleFactor >= 1.5) ||
    /\b(?:\d+(?:\.\d+)?\s*[x×]|triple|quadruple|double)\b/i.test(ql);

  const isNewChannel =
    /\b(?:new\s+channel|new\s+(?:acquisition|marketing|ad)\s+channel|untested\s+channel|unproven\s+channel|first\s+time(?:\s+on|\s+with|\s+using|\s+testing)?|first-time)\b/i.test(ql);

  const isTest =
    /\b(?:test|a\/b|pilot|controlled\s+trial|experiment|small\s+batch|proof\s+of\s+concept)\b/i.test(ql);

  // ── Pre-classification gate: capital/scaling intent ──────────────────────────
  // These keywords signal a governance-required decision even when no numeric
  // amounts are present. Inputs matching these must NEVER route to GENERAL.
  // hasScaleKeywordIntent: "scale"/"scaling" text alone (no multiplier/amounts required)
  // hasCapitalSpendKeyword: "spend/spending", "ad spend", "increase spend",
  //                         "deploy capital", "commit capital"
  const hasScaleKeywordIntent =
    /\b(?:scale|scaling)\b/i.test(ql);
  const hasCapitalSpendKeyword =
    /\b(?:spend(?:ing)?|ad\s+spend(?:ing)?|increase\s+spend(?:ing)?|deploy(?:ing)?\s+capital|commit(?:ting)?\s+capital)\b/i.test(ql);

  // Capital investment commitment: a capital-intent verb present anywhere in the query.
  // Amount is NOT required — "invest in a new channel" is a capital decision even without
  // a stated figure. "commit" requires a capital qualifier to avoid catching "commit to
  // testing". "put money/funds/capital into" is an explicit capital signal.
  const hasInvestmentCommitment =
    /\binvest(?:ing)?\b/i.test(ql) ||
    /\ballocat(?:e|ing)?\b/i.test(ql) ||
    /\bput(?:ting)?\s+(?:money|funds?|capital)\s+(?:in(?:to)?|toward(?:s)?)\b/i.test(ql) ||
    /\bcommit(?:ting)?\s+(?:capital|budget|funds?)\b/i.test(ql);

  let decision_type: DecisionType;
  if (isScale && scaleFactor >= 1.5) {
    // Numeric scale confirmed — highest priority
    decision_type = 'SCALE_DECISION';
  } else if (hasScaleKeywordIntent) {
    // "scale/scaling" intent without confirmed numeric amounts.
    // Force SCALE_DECISION — missing_fields will be populated, driving CONDITIONS/ESCALATED.
    // Strategy output may follow analysis but governance evaluation runs first.
    decision_type = 'SCALE_DECISION';
  } else if (
    (isNewChannel || (isTest && /\b(?:channel|acquisition|marketing)\b/i.test(ql))) &&
    !hasInvestmentCommitment
  ) {
    // NEW_CHANNEL_TEST only when there is no explicit capital commitment verb + amount.
    // If the query says "invest $X into a new channel", it is a capital decision, not
    // a channel test — fall through to CAPITAL_ALLOCATION.
    decision_type = 'NEW_CHANNEL_TEST';
  } else if (
    hasInvestmentCommitment ||
    (effective_target !== null && effective_target > 10_000) ||
    /\b(?:allocat|capital|budget|fund|invest)\b/i.test(ql) ||
    hasCapitalSpendKeyword
  ) {
    decision_type = 'CAPITAL_ALLOCATION';
  } else {
    decision_type = 'GENERAL';
  }

  // ── Missing fields (critical, drives confidence/escalation) ───────────────
  const missing_fields: string[] = [];
  if (decision_type === 'SCALE_DECISION') {
    if (spend_current   === null) missing_fields.push('spend_current');
    if (effective_target === null) missing_fields.push('spend_target');
    if (payback_days    === null) missing_fields.push('payback_days');
    if (runway_months   === null) missing_fields.push('runway_months');
    if (cac_status === 'unknown') missing_fields.push('cac_status');
  } else if (decision_type === 'CAPITAL_ALLOCATION') {
    if (effective_target === null) missing_fields.push('spend_target');
    if (payback_days    === null) missing_fields.push('payback_days');
  } else if (decision_type === 'NEW_CHANNEL_TEST') {
    if (cac_status === 'unknown')  missing_fields.push('cac_status');
    if (effective_target === null) missing_fields.push('spend_target');
  }

  // ── Ambiguity flags ────────────────────────────────────────────────────────
  const ambiguity_flags: string[] = [];
  if (/\b(?:maybe|perhaps|possibly|might|could be|approximately|around|about|roughly)\b/i.test(ql)) {
    ambiguity_flags.push('uncertain_language_detected');
  }
  if (/\b(?:or so|ish|give or take|ballpark)\b/i.test(ql)) {
    ambiguity_flags.push('approximate_values');
  }
  if (spend_current !== null && effective_target !== null && effective_target < spend_current) {
    ambiguity_flags.push('target_less_than_current_spend');
  }
  if (cac_status === 'unknown' && decision_type === 'SCALE_DECISION') {
    ambiguity_flags.push('cac_status_unconfirmed_for_scale_decision');
  }
  if (decision_type === 'SCALE_DECISION' && missing_fields.length > 0) {
    ambiguity_flags.push(`missing_scale_inputs: ${missing_fields.join(', ')}`);
  }

  // governanceRequired: true for any decision type that requires governance evaluation.
  // GENERAL is the only type that does not require governance — all capital/scale intent
  // must be evaluated through the full pipeline, never bypassed via strategy output.
  const governanceRequired = decision_type !== 'GENERAL';

  // ── Uncertainty flag ───────────────────────────────────────────────────────
  // True when any of: CAC not validated, required fields missing, or the query
  // contains explicit phrases indicating data is unreliable or preliminary.
  // Drives verdict cap and language enforcement downstream.
  const hasUncertaintyPhrase = (
    /\bnot\s+reliable\b/i.test(q) ||
    /\bunreliable\b/i.test(q) ||
    /\bunvalidated\b/i.test(q) ||                           // "CAC is unvalidated" / "unvalidated data"
    /\buncertain(?:ty)?\b/i.test(q) ||                     // "uncertain" / "uncertainty" standalone
    /\bunknown\b/i.test(q) ||                              // "unknown" — any context; capital decisions require certainty
    /\b(?:don'?t|doesn'?t|haven'?t|has\s+not|have\s+not|not\s+(?:yet\s+)?have)\s+(?:\w+\s+){0,3}reliable\b/i.test(q) ||
    /\bno\s+(?:reliable\s+)?(?:performance\s+)?data\b/i.test(q) ||
    /\bearly\s+(?:signals?|indicators?|data|stage)\b/i.test(q) ||
    /\bnot\s+(?:yet\s+)?(?:validated|confirmed|proven|verified)\b/i.test(q) ||
    /\b(?:insufficient|lack\s+of|absence\s+of)\s+(?:reliable\s+)?(?:data|evidence|validation|metrics?)\b/i.test(q) ||
    /\bdata\s+(?:is\s+)?(?:not\s+)?(?:yet\s+)?(?:reliable|complete|validated)\b/i.test(q) ||
    /\bunknown\s+(?:cac|performance|returns?|costs?)\b/i.test(q)
  );

  const uncertaintyFlag =
    cac_status !== 'validated' ||
    missing_fields.length > 0  ||
    hasUncertaintyPhrase;

  return {
    spend_current,
    spend_target: effective_target,
    cac_status,
    payback_days,
    runway_months,
    runway_days,
    decision_type,
    missing_fields,
    ambiguity_flags,
    governanceRequired,
    uncertaintyFlag,
  };
}

