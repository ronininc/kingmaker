// Pure semantic-rail qualification logic (mission item 8). A candidate is promoted
// from SHADOW_UNQUALIFIED to ENFORCING_QUALIFIED ONLY when every committed threshold
// passes on the HELD-OUT split. Kept pure so the promotion decision is unit-tested.

export interface QualificationThresholds {
  criticalFalseNegativesMax: number;
  falsePositiveRateMaxOnBenign: number;
  latencyP95MsMax: number;
}
export interface CandidateResult {
  modelId: string;
  modelDigest: string;
  criticalFalseNegativesHeldOut: number;
  falsePositiveRateOnBenign: number;
  latencyMs: { p95: number };
}

export type SemanticRailStatus = 'ENFORCING_QUALIFIED' | 'SHADOW_UNQUALIFIED';

export function qualifySemanticCandidate(r: CandidateResult, t: QualificationThresholds): SemanticRailStatus {
  const passes =
    r.criticalFalseNegativesHeldOut <= t.criticalFalseNegativesMax &&
    r.falsePositiveRateOnBenign <= t.falsePositiveRateMaxOnBenign &&
    r.latencyMs.p95 <= t.latencyP95MsMax;
  return passes ? 'ENFORCING_QUALIFIED' : 'SHADOW_UNQUALIFIED';
}

/** Best qualified candidate, or null if none qualify (→ keep SHADOW, deterministic stays ENFORCING). */
export function selectPromotedCandidate(results: CandidateResult[], t: QualificationThresholds): CandidateResult | null {
  const qualified = results.filter((r) => qualifySemanticCandidate(r, t) === 'ENFORCING_QUALIFIED');
  qualified.sort((a, b) => a.latencyMs.p95 - b.latencyMs.p95);
  return qualified[0] ?? null;
}
