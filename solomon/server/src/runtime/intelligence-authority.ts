export type IntelligenceSource = 'DETERMINISTIC_RULE' | 'VALIDATED_ML' | 'LLM_PROPOSAL';

export interface IntelligenceCandidate<T> {
  source: IntelligenceSource;
  value: T;
  confidence: number;
  modelId?: string;
  validationReceipt?: string;
}

export interface IntelligenceResolution<T> {
  selected: IntelligenceCandidate<T> | null;
  rejected: Array<IntelligenceCandidate<T> & { reason: string }>;
  llmRequired: boolean;
  authorityOrder: IntelligenceSource[];
}

const AUTHORITY: Record<IntelligenceSource, number> = {
  DETERMINISTIC_RULE: 3,
  VALIDATED_ML: 2,
  LLM_PROPOSAL: 1,
};

/**
 * Deterministic safety/contract rules remain supreme. Among learned intelligence,
 * validated ML always outranks an LLM proposal. ML without a validation receipt is
 * excluded rather than gaining authority from its label.
 */
export function resolveIntelligenceAuthority<T>(candidates: IntelligenceCandidate<T>[]): IntelligenceResolution<T> {
  const rejected: IntelligenceResolution<T>['rejected'] = [];
  const eligible = candidates.filter((candidate) => {
    if (!Number.isFinite(candidate.confidence) || candidate.confidence < 0 || candidate.confidence > 1) {
      rejected.push({ ...candidate, reason: 'INVALID_CONFIDENCE' }); return false;
    }
    if (candidate.source === 'VALIDATED_ML' && !String(candidate.validationReceipt ?? '').trim()) {
      rejected.push({ ...candidate, reason: 'ML_VALIDATION_RECEIPT_REQUIRED' }); return false;
    }
    return true;
  }).sort((left, right) => AUTHORITY[right.source] - AUTHORITY[left.source] || right.confidence - left.confidence);
  const selected = eligible[0] ?? null;
  for (const candidate of eligible.slice(1)) rejected.push({ ...candidate, reason: `LOWER_AUTHORITY_THAN_${selected?.source}` });
  return {
    selected, rejected,
    llmRequired: selected === null,
    authorityOrder: ['DETERMINISTIC_RULE', 'VALIDATED_ML', 'LLM_PROPOSAL'],
  };
}

export function canRemoveLlm(input: { validatedMlCoverage: number; criticalFalseNegatives: number; deterministicFallbackReady: boolean }): boolean {
  return input.validatedMlCoverage >= 0.99 && input.criticalFalseNegatives === 0 && input.deterministicFallbackReady;
}
