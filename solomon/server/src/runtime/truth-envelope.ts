import type { DecisionRequest, DecisionResponse } from '../../../contracts/types.js';
import { sha256 } from '../utils/hashing.js';

export interface TruthEnvelope {
  [key: string]: unknown;
schemaVersion: 'truth-envelope-v1';
  generatedAt: string;
  traceId: string;
  tenantId: string;
  userId: string;
  queryHash: string;
  sourceMode: 'GOVERNED_ONLINE' | 'LOCAL_ONLY';
  internetUsed: boolean;
  evidenceHash: string;
  acceptedSourceCount: number;
  rejectedSourceCount: number;
  confidence: number;
  recommendation: string;
  governanceState: string;
  auditHash?: string;
  changeMindClause?: string;
  failClosed: boolean;
  languageMetadataHash?: string;
  detectedInputLanguage?: string;
  responseLanguage?: string;
  translationState?: string;
  translationPerformed?: boolean;
  languageGovernancePreserved?: boolean;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

function countArray(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

function stringValue(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : fallback;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function recommendationFrom(response: DecisionResponse & Record<string, unknown>): string {
  return stringValue(
    response.decisionHighlight,
    stringValue(response.verdict, stringValue(response.answer, stringValue(response.executiveSummary, 'No governed recommendation produced.'))),
  );
}

export function attachTruthEnvelopeToEvaluation(
  request: DecisionRequest,
  response: DecisionResponse,
  traceId: string,
): DecisionResponse & { truthEnvelope: TruthEnvelope; truthEnvelopeHash: string } {
  const responseRecord = response as DecisionResponse & Record<string, unknown>;
  const sourceTriage = asRecord(responseRecord.sourceTriage);
  const acceptedSourceCount = typeof sourceTriage.acceptedCount === 'number'
    ? sourceTriage.acceptedCount
    : countArray(responseRecord.acceptedSources ?? responseRecord.sourceMaterials);
  const rejectedSourceCount = typeof sourceTriage.rejectedCount === 'number'
    ? sourceTriage.rejectedCount
    : countArray(responseRecord.rejectedSources);
  const evidencePayload = {
    sourceMaterials: responseRecord.sourceMaterials ?? [],
    acceptedSources: responseRecord.acceptedSources ?? [],
    rejectedSources: responseRecord.rejectedSources ?? [],
    sourceTriage: responseRecord.sourceTriage ?? null,
  };
  const internetUsed = response.internetUsed === true || response.inquiryPipeline?.internetUsed === true;
  const languageMetadata = asRecord(responseRecord.languageMetadata);
  const languageMetadataHash = Object.keys(languageMetadata).length > 0
    ? sha256(languageMetadata)
    : undefined;
  const truthEnvelope: TruthEnvelope = {
    schemaVersion: 'truth-envelope-v1',
    generatedAt: new Date().toISOString(),
    traceId,
    tenantId: request.tenantId,
    userId: String(request.userId ?? 'local-user'),
    queryHash: sha256(String(request.query ?? '')),
    sourceMode: internetUsed ? 'GOVERNED_ONLINE' : 'LOCAL_ONLY',
    internetUsed,
    evidenceHash: sha256(evidencePayload),
    acceptedSourceCount,
    rejectedSourceCount,
    confidence: typeof response.confidence === 'number' ? response.confidence : 0,
    recommendation: recommendationFrom(responseRecord),
    governanceState: stringValue(responseRecord.policyStatus, stringValue(responseRecord.verdict, 'UNKNOWN')),
    auditHash: optionalString(responseRecord.auditHash),
    changeMindClause: optionalString(responseRecord.changeMindClause),
    failClosed: responseRecord.policyStatus === 'BLOCKED' || responseRecord.verdict === 'BLOCKED' || (internetUsed && acceptedSourceCount === 0),
    languageMetadataHash,
    detectedInputLanguage: optionalString(languageMetadata.detectedInputLanguage),
    responseLanguage: optionalString(languageMetadata.responseLanguage),
    translationState: optionalString(languageMetadata.translationState),
    translationPerformed: languageMetadata.translationPerformed === true,
    languageGovernancePreserved: languageMetadata.governancePreserved === true
      && languageMetadata.evidencePreserved === true
      && languageMetadata.citationsPreserved === true
      && languageMetadata.connectorBehaviorPreserved === true,
  };

  return {
    ...response,
    truthEnvelope,
    truthEnvelopeHash: sha256(truthEnvelope),
  };
}
