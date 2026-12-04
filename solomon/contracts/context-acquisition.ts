// Ronin / Solomon — Context Acquisition Contract v1
// Defines what information Solomon may use, where it came from, and how it becomes evidence.

export type ContextSourceType =
  | 'CRM'
  | 'UPLOAD'
  | 'CONNECTOR'
  | 'INTERNET'
  | 'USER_PROVIDED'
  | 'OBJECTIVE_REGISTRY'
  | 'OUTCOME_HISTORY'
  | 'AUDIT_LOG'
  | 'LOCAL_CACHE';

export type ContextSensitivity = 'PUBLIC' | 'CUSTOMER_PRIVATE' | 'RONIN_INTERNAL' | 'SECRET';

export type ContextFreshness = 'LIVE' | 'RECENT' | 'STALE' | 'ARCHIVED' | 'UNKNOWN';

export type ContextUsePermission = 'ALLOWED' | 'ADVISORY_ONLY' | 'REQUIRES_APPROVAL' | 'BLOCKED';

export interface ContextSourceRecordV1 {
  schemaVersion: '1.0';
  sourceId: string;
  sourceType: ContextSourceType;
  displayName: string;
  sensitivity: ContextSensitivity;
  freshness: ContextFreshness;
  usePermission: ContextUsePermission;
  mayStore: boolean;
  mayCiteToCustomer: boolean;
  mayUseForRecommendation: boolean;
  collectedAt: string;
  reasonPlain: string;
}

export interface EvidenceItemV1 {
  schemaVersion: '1.0';
  evidenceId: string;
  sourceId: string;
  claimPlain: string;
  confidence: number;
  sensitivity: ContextSensitivity;
  freshness: ContextFreshness;
  citationPlain?: string;
  reasonPlain: string;
}

export interface EvidencePackageV1 {
  schemaVersion: '1.0';
  packageId: string;
  objectiveId?: string;
  recommendationId?: string;
  sources: ContextSourceRecordV1[];
  evidence: EvidenceItemV1[];
  generatedAt: string;
  summaryPlain: string;
}

export function canUseContextForRecommendation(source: ContextSourceRecordV1): boolean {
  return source.usePermission === 'ALLOWED' && source.mayUseForRecommendation === true;
}

export function canShowContextToCustomer(source: ContextSourceRecordV1): boolean {
  return source.mayCiteToCustomer === true && source.sensitivity !== 'RONIN_INTERNAL' && source.sensitivity !== 'SECRET';
}

export function createEvidencePackage(input: {
  packageId: string;
  objectiveId?: string;
  recommendationId?: string;
  sources: ContextSourceRecordV1[];
  evidence: EvidenceItemV1[];
  generatedAt: string;
  summaryPlain: string;
}): EvidencePackageV1 {
  return {
    schemaVersion: '1.0',
    packageId: input.packageId,
    objectiveId: input.objectiveId,
    recommendationId: input.recommendationId,
    sources: input.sources,
    evidence: input.evidence,
    generatedAt: input.generatedAt,
    summaryPlain: input.summaryPlain,
  };
}

export function evidencePackageIsUsable(pkg: EvidencePackageV1): boolean {
  const usableSources = pkg.sources.filter(canUseContextForRecommendation);
  return usableSources.length > 0 && pkg.evidence.length > 0;
}
