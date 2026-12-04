import type { DecisionResponse, InquirySourcePath } from '../../../contracts/types.js';

export type PrimaryAuthoritativeSource = 'uploaded files' | 'internet' | 'local reasoning';

export interface EvidencePrioritySummary {
  uploadedFilesUsed: boolean;
  internetAugmentationUsed: boolean;
  conflictDetected: boolean;
  primaryAuthoritativeSource: PrimaryAuthoritativeSource;
  conflictWarnings: string[];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function numericValue(value: unknown): number | null {
  const text = String(value ?? '').replace(/[$,]/g, '').trim();
  const match = text.match(/^(-?\d+(?:\.\d+)?)\s*([kKmMbB]?)$/);
  if (!match) return null;
  const base = Number(match[1]);
  if (!Number.isFinite(base)) return null;
  const suffix = match[2].toLowerCase();
  if (suffix === 'k') return base * 1_000;
  if (suffix === 'm') return base * 1_000_000;
  if (suffix === 'b') return base * 1_000_000_000;
  return base;
}

function fieldVariants(field: string): string[] {
  const normalized = field.replace(/[_-]+/g, ' ').trim().toLowerCase();
  const variants = new Set([normalized]);
  if (normalized === 'monthly revenue') variants.add('mrr');
  if (normalized === 'annual revenue') variants.add('arr');
  if (normalized === 'lead count') variants.add('leads');
  if (normalized === 'no shows' || normalized === 'no show') {
    variants.add('no-shows');
    variants.add('missed appointments');
  }
  return [...variants].filter(Boolean);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function findInternetNumericForField(field: string, internetText: string): number | null {
  for (const variant of fieldVariants(field)) {
    const flexible = escapeRegExp(variant).replace(/\\\s+/g, '[\\s_-]+');
    const patterns = [
      new RegExp(`\\b${flexible}\\b[^\\n.]{0,100}?\\$?(-?\\d[\\d,]*(?:\\.\\d+)?\\s*[kKmMbB]?)`, 'i'),
      new RegExp(`\\$?(-?\\d[\\d,]*(?:\\.\\d+)?\\s*[kKmMbB]?)\\s+[^\\n.]{0,40}\\b${flexible}\\b`, 'i'),
    ];
    for (const pattern of patterns) {
      const match = internetText.match(pattern);
      const parsed = numericValue(match?.[1]);
      if (parsed !== null) return parsed;
    }
  }
  return null;
}

function materiallyDiffers(left: number, right: number): boolean {
  if (left === right) return false;
  const denominator = Math.max(Math.abs(left), Math.abs(right), 1);
  return Math.abs(left - right) / denominator >= 0.05;
}

export function uploadedContextIsUsable(response: Partial<DecisionResponse> | Record<string, unknown>): boolean {
  const record = response as Record<string, unknown>;
  const uploadedContext = isObject(record.uploadedContext) ? record.uploadedContext : undefined;
  const inquiryPipeline = isObject(record.inquiryPipeline) ? record.inquiryPipeline : undefined;
  const files = Array.isArray(uploadedContext?.files) ? uploadedContext.files : [];
  return record.uploadedContextUsed === true
    || record.usedUploadedContext === true
    || inquiryPipeline?.uploadContextUsed === true
    || uploadedContext?.usedInReasoning === true
    || (files.length > 0 && Array.isArray(uploadedContext?.extractedFields) && uploadedContext.extractedFields.length > 0);
}

export function detectUploadedInternetConflicts(
  uploadedContext: unknown,
  internetEvidenceText: string,
): string[] {
  if (!isObject(uploadedContext) || !internetEvidenceText.trim()) return [];
  const extractedFields = Array.isArray(uploadedContext.extractedFields) ? uploadedContext.extractedFields : [];
  const warnings: string[] = [];

  for (const fieldRecord of extractedFields) {
    if (!isObject(fieldRecord) || typeof fieldRecord.field !== 'string') continue;
    const uploadedNumber = numericValue(fieldRecord.value);
    if (uploadedNumber === null) continue;
    const internetNumber = findInternetNumericForField(fieldRecord.field, internetEvidenceText);
    if (internetNumber === null) continue;
    if (!materiallyDiffers(uploadedNumber, internetNumber)) continue;
    const sourceName = typeof fieldRecord.sourceName === 'string' ? fieldRecord.sourceName : 'uploaded file';
    warnings.push(
      `DISCLOSE CONFLICT: uploaded ${sourceName} reports ${fieldRecord.field}=${String(fieldRecord.value)}, while internet material indicates ${internetNumber}. Uploaded tenant files remain authoritative until the operator verifies the external figure.`,
    );
  }

  return [...new Set(warnings)];
}

export function resolveEvidencePriority(
  response: Partial<DecisionResponse> | Record<string, unknown>,
  internetAugmentationUsed: boolean,
  internetEvidenceText = '',
): EvidencePrioritySummary {
  const record = response as Record<string, unknown>;
  const uploadedFilesUsed = uploadedContextIsUsable(record);
  const conflictWarnings = detectUploadedInternetConflicts(record.uploadedContext, internetEvidenceText);
  const primaryAuthoritativeSource: PrimaryAuthoritativeSource = uploadedFilesUsed
    ? 'uploaded files'
    : internetAugmentationUsed
      ? 'internet'
      : 'local reasoning';

  return {
    uploadedFilesUsed,
    internetAugmentationUsed,
    conflictDetected: conflictWarnings.length > 0,
    primaryAuthoritativeSource,
    conflictWarnings,
  };
}

export function sourcePathForEvidence(summary: EvidencePrioritySummary): InquirySourcePath {
  if (summary.uploadedFilesUsed && summary.internetAugmentationUsed) return 'LOCAL_UPLOAD_PLUS_ONLINE';
  if (summary.uploadedFilesUsed) return 'LOCAL_PLUS_UPLOAD';
  if (summary.internetAugmentationUsed) return 'GOVERNED_ONLINE';
  return 'LOCAL_ONLY';
}

export function applyEvidencePriorityMetadata<T extends Record<string, unknown>>(
  response: T,
  summary: EvidencePrioritySummary,
): T & {
  internetAugmentationUsed: boolean;
  conflictDetected: boolean;
  primaryAuthoritativeSource: PrimaryAuthoritativeSource;
  conflictWarnings: string[];
  evidencePriority: EvidencePrioritySummary;
} {
  return {
    ...response,
    uploadedContextUsed: summary.uploadedFilesUsed,
    usedUploadedContext: summary.uploadedFilesUsed,
    internetAugmentationUsed: summary.internetAugmentationUsed,
    conflictDetected: summary.conflictDetected,
    primaryAuthoritativeSource: summary.primaryAuthoritativeSource,
    conflictWarnings: summary.conflictWarnings,
    evidencePriority: summary,
    inquiryPipeline: isObject(response.inquiryPipeline)
      ? {
          ...response.inquiryPipeline,
          internetUsed: summary.internetAugmentationUsed,
          uploadContextUsed: summary.uploadedFilesUsed,
          sourcePath: sourcePathForEvidence(summary),
        }
      : response.inquiryPipeline,
    inquirySourcePath: sourcePathForEvidence(summary),
  };
}

export function evidencePriorityLines(summary: EvidencePrioritySummary): string[] {
  return [
    `Uploaded files used: ${summary.uploadedFilesUsed ? 'yes' : 'no'}`,
    `Internet augmentation used: ${summary.internetAugmentationUsed ? 'yes' : 'no'}`,
    `Conflict detected: ${summary.conflictDetected ? 'yes' : 'no'}`,
    `Primary authoritative source: ${summary.primaryAuthoritativeSource}`,
  ];
}
