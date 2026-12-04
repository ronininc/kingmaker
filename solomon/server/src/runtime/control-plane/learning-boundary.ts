import type { LearningBoundaryRecord, LearningPromotionRecord } from '../../../../contracts/types.js';
import { appendMetaLearningBoundary } from '../../storage/meta-governance.js';
import { mapLearningBoundaryRecord } from './shared.js';

const BANNED_SOURCE_TYPES = new Set([
  'customer_private',
  'unreviewed_runtime_feedback',
  'unknown_scrape',
]);

export function recordLearningBoundary(params: {
  tenantId: string;
  sourceType: string;
  sourceLabel: string;
  recordType: string;
  confidence: number;
  payload: Record<string, unknown>;
}): LearningPromotionRecord {
  if (!Number.isFinite(params.confidence) || params.confidence < 0 || params.confidence > 1) {
    throw new Error('FAIL_CLOSED: Learning confidence must be a finite number between 0 and 1.');
  }
  const banned = BANNED_SOURCE_TYPES.has(params.sourceType);
  const status: LearningBoundaryRecord['status'] =
    banned ? 'BLOCKED'
      : params.confidence < 0.8 ? 'PENDING_REVIEW'
      : 'ACCEPTED';
  const record = mapLearningBoundaryRecord(
    appendMetaLearningBoundary({
      tenantId: params.tenantId,
      sourceType: params.sourceType,
      sourceLabel: params.sourceLabel,
      recordType: params.recordType,
      status,
      confidence: params.confidence,
      payload: params.payload,
      reversibleToken: status === 'ACCEPTED' ? `reversible:${Date.now()}` : null,
    }),
  );
  return {
    record,
    reversible: Boolean(record.reversibleToken),
  };
}

export function bannedLearningSources(): string[] {
  return [...BANNED_SOURCE_TYPES];
}
