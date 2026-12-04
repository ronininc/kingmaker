/**
 * Escalation Engine — Deterministic rule-based PASS / REVIEW / HOLD posture.
 * Rules are bounded, consistent, and not random.
 * Threshold values are intentionally not exposed in reason strings — moat hardening.
 */
import type {
  Verdict,
  PolicyStatus,
  GovernanceMode,
  DivergenceInfo,
  EscalationResult,
  EscalationPosture,
} from '../../../contracts/types.js';
import {
  HOLD_CONFIDENCE_THRESHOLD,
  REVIEW_CONFIDENCE_THRESHOLD,
  STRICT_REVIEW_THRESHOLD,
  RESTRICTED_HOLD_THRESHOLD,
} from '../config/constants.js';

// ── Rule definitions ──────────────────────────────────────────────────────────

interface EscalationRule {
  id:      string;
  posture: EscalationPosture;
  reason:  string;
  test:    (args: EscalationArgs) => boolean;
}

interface EscalationArgs {
  confidence:    number;
  verdict:       Verdict;
  policyStatus:  PolicyStatus;
  divergenceInfo?: DivergenceInfo;
  governanceMode?: GovernanceMode;
}

const RULES: EscalationRule[] = [
  // ── HOLD rules (evaluated first — highest severity) ────────────────────────
  {
    id:      'HOLD-BLOCKED-VERDICT',
    posture: 'HOLD',
    reason:  'HOLD — verdict is BLOCKED',
    test:    ({ verdict }) => verdict === 'BLOCKED',
  },
  {
    id:      'HOLD-BLOCKED-POLICY',
    posture: 'HOLD',
    reason:  'HOLD — policy engine blocked this decision',
    test:    ({ policyStatus }) => policyStatus === 'BLOCKED',
  },
  {
    id:      'HOLD-LOW-CONFIDENCE',
    posture: 'HOLD',
    reason:  'HOLD — confidence threshold breached',
    test:    ({ confidence }) => confidence < HOLD_CONFIDENCE_THRESHOLD,
  },
  {
    id:      'HOLD-PROVIDER-DISAGREEMENT',
    posture: 'HOLD',
    reason:  'HOLD — provider disagreement detected, conservative verdict applied',
    test:    ({ divergenceInfo }) => divergenceInfo?.outcome === 'DISAGREEMENT',
  },
  {
    id:      'HOLD-RESTRICTED-CONFIDENCE',
    posture: 'HOLD',
    reason:  'HOLD — restricted governance mode: confidence threshold not met',
    test:    ({ confidence, governanceMode }) =>
               governanceMode === 'restricted' && confidence < RESTRICTED_HOLD_THRESHOLD,
  },
  {
    // Medium confidence = ambiguous / insufficient signal — risk containment, not conflicting signals.
    // Moved from REVIEW: uncertainty and risk containment always produce HOLD, not REVIEW.
    id:      'HOLD-MEDIUM-CONFIDENCE',
    posture: 'HOLD',
    reason:  'HOLD — confidence below risk-containment threshold',
    test:    ({ confidence }) => confidence < REVIEW_CONFIDENCE_THRESHOLD,
  },

  // ── REVIEW rules — contradictions and conflicting signals only ─────────────
  // REVIEW is reserved for cases where signals genuinely conflict and human
  // review can resolve the ambiguity. Pure uncertainty or risk containment
  // (insufficient data, low confidence, blocked verdicts) belongs in HOLD.
  {
    id:      'REVIEW-ESCALATED-VERDICT',
    posture: 'REVIEW',
    reason:  'REVIEW — verdict requires human review',
    test:    ({ verdict }) => verdict === 'ESCALATED',
  },
  {
    id:      'REVIEW-ESCALATED-POLICY',
    posture: 'REVIEW',
    reason:  'REVIEW — policy engine flagged this decision for escalation',
    test:    ({ policyStatus }) => policyStatus === 'ESCALATED',
  },
  {
    // CONSENSUS_LOW = providers produced conflicting signals — genuine ambiguity → REVIEW
    id:      'REVIEW-CONSENSUS-LOW',
    posture: 'REVIEW',
    reason:  'REVIEW — provider confidence spread exceeded threshold (consensus low)',
    test:    ({ divergenceInfo }) => divergenceInfo?.outcome === 'CONSENSUS_LOW',
  },
  {
    // SINGLE_PROVIDER removed: a single provider is a technical constraint, not a conflicting
    // signal. It cannot cause REVIEW on its own — no contradiction exists to resolve.
    // Strict governance mode confidence gap = ambiguous signal quality → REVIEW
    id:      'REVIEW-STRICT-CONFIDENCE',
    posture: 'REVIEW',
    reason:  'REVIEW — strict governance mode: confidence threshold not met',
    test:    ({ confidence, governanceMode }) =>
               governanceMode === 'strict' && confidence < STRICT_REVIEW_THRESHOLD,
  },
];

// ── Engine ────────────────────────────────────────────────────────────────────

export function computeEscalation(
  confidence: number,
  verdict: Verdict,
  policyStatus: PolicyStatus,
  divergenceInfo?: DivergenceInfo,
  governanceMode?: GovernanceMode,
): EscalationResult {
  const args: EscalationArgs = { confidence, verdict, policyStatus, divergenceInfo, governanceMode };

  const firedHold   = RULES.filter((r) => r.posture === 'HOLD'   && r.test(args));
  const firedReview = RULES.filter((r) => r.posture === 'REVIEW' && r.test(args));

  if (firedHold.length > 0) {
    return {
      posture:  'HOLD',
      reason:   firedHold[0].reason,
      triggers: firedHold.map((r) => r.id),
    };
  }

  if (firedReview.length > 0) {
    return {
      posture:  'REVIEW',
      reason:   firedReview[0].reason,
      triggers: firedReview.map((r) => r.id),
    };
  }

  return {
    posture:  'PASS',
    reason:   'PASS — all governance thresholds met',
    triggers: [],
  };
}

