// Ronin / Solomon — Evidence Engine Contract v1
// Converts live/contextual data into bounded evidence packages for governed recommendations.
// Raw internet/current-state acquisition should not be treated as permanent private memory.

export type EvidenceSourceClass =
  | 'LIVE_CONTEXT'
  | 'CRM'
  | 'CONNECTOR'
  | 'UPLOAD'
  | 'OUTCOME_HISTORY'
  | 'AUDIT_LOG'
  | 'USER_PROVIDED'
  | 'RONIN_INTERNAL'
  | 'LOCAL_CACHE';

export type EvidenceFreshnessClass = 'LIVE' | 'RECENT' | 'STALE' | 'ARCHIVED' | 'UNKNOWN';

export type EvidenceSensitivityClass = 'PUBLIC' | 'CUSTOMER_PRIVATE' | 'RONIN_INTERNAL' | 'SECRET';

export type EvidenceQualityClass = 'STRONG' | 'MODERATE' | 'WEAK' | 'INSUFFICIENT';

export type EvidenceRetentionClass = 'CITATION_ONLY' | 'SUMMARY_ONLY' | 'EVIDENCE_ITEM' | 'INTERNAL_RECORD';

export interface EvidenceSourceV1 {
  schemaVersion: '1.0';
  sourceId: string;
  sourceClass: EvidenceSourceClass;
  displayName: string;
  freshness: EvidenceFreshnessClass;
  sensitivity: EvidenceSensitivityClass;
  retention: EvidenceRetentionClass;
  sourceUrlPlain?: string;
  collectedAt: string;
  reasonPlain: string;
}

export interface EvidenceClaimV1 {
  schemaVersion: '1.0';
  claimId: string;
  sourceId: string;
  claimPlain: string;
  relevancePlain: string;
  confidence: number;
  contradictsGoal: boolean;
  supportsGoal: boolean;
  createdAt: string;
}

export interface EvidenceChallengeV1 {
  schemaVersion: '1.0';
  challengeId: string;
  claimId: string;
  internalGoalPlain: string;
  internalConstraintPlain: string;
  challengePlain: string;
  resultPlain: string;
  createdAt: string;
}

export interface EvidencePackageV1 {
  schemaVersion: '1.0';
  evidencePackageId: string;
  organizationId: string;
  objectiveId?: string;
  recommendationId?: string;
  sources: EvidenceSourceV1[];
  claims: EvidenceClaimV1[];
  challenges: EvidenceChallengeV1[];
  evidenceQuality: EvidenceQualityClass;
  evidenceQualityScore: number;
  confidence: number;
  summaryPlain: string;
  createdAt: string;
}

export function boundedScore(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function classifyEvidenceQuality(score: number): EvidenceQualityClass {
  const bounded = boundedScore(score);
  if (bounded >= 80) return 'STRONG';
  if (bounded >= 60) return 'MODERATE';
  if (bounded >= 35) return 'WEAK';
  return 'INSUFFICIENT';
}

export function createEvidencePackage(input: {
  evidencePackageId: string;
  organizationId: string;
  objectiveId?: string;
  recommendationId?: string;
  sources: EvidenceSourceV1[];
  claims: EvidenceClaimV1[];
  challenges?: EvidenceChallengeV1[];
  evidenceQualityScore: number;
  confidence: number;
  summaryPlain: string;
  createdAt: string;
}): EvidencePackageV1 {
  const qualityScore = boundedScore(input.evidenceQualityScore);

  return {
    schemaVersion: '1.0',
    evidencePackageId: input.evidencePackageId,
    organizationId: input.organizationId,
    objectiveId: input.objectiveId,
    recommendationId: input.recommendationId,
    sources: input.sources,
    claims: input.claims,
    challenges: input.challenges ?? [],
    evidenceQuality: classifyEvidenceQuality(qualityScore),
    evidenceQualityScore: qualityScore,
    confidence: boundedScore(input.confidence),
    summaryPlain: input.summaryPlain,
    createdAt: input.createdAt,
  };
}

export function evidencePackageCanSupportRecommendation(pkg: EvidencePackageV1): boolean {
  return pkg.evidenceQuality !== 'INSUFFICIENT' && pkg.claims.length > 0 && pkg.sources.length > 0;
}

export function evidencePackageNeedsMoreContext(pkg: EvidencePackageV1): boolean {
  return pkg.evidenceQuality === 'INSUFFICIENT' || pkg.evidenceQuality === 'WEAK';
}
