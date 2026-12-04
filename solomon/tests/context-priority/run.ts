#!/usr/bin/env tsx
import {
  applyEvidencePriorityMetadata,
  resolveEvidencePriority,
  sourcePathForEvidence,
} from '../../server/src/runtime/evidence-priority.js';

interface Result {
  test: string;
  pass: boolean;
  detail: string;
}

const results: Result[] = [];

function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

function baseResponse(uploaded: boolean): Record<string, unknown> {
  return {
    answer: uploaded ? 'Uploaded tenant data says monthly revenue is 16000.' : 'Local deterministic answer.',
    uploadedContextUsed: uploaded,
    usedUploadedContext: uploaded,
    uploadedContext: uploaded
      ? {
          hasFiles: true,
          usedInReasoning: true,
          signalCount: 1,
          note: 'Used uploaded context from 1 file in this answer.',
          files: [
            {
              id: 'upload-tenant-financials',
              filename: 'tenant-financials.csv',
              status: 'EXTRACTED',
              summary: 'monthly_revenue=16000',
            },
          ],
          uploadedSourceIds: ['upload-tenant-financials'],
          extractedFields: [
            {
              sourceId: 'upload-tenant-financials',
              sourceName: 'tenant-financials.csv',
              field: 'monthly_revenue',
              value: '16000',
              confidence: 0.9,
              extractionState: 'EXTRACTED',
            },
          ],
          ignoredFields: [],
          partialExtractionUsed: false,
        }
      : {
          hasFiles: false,
          usedInReasoning: false,
          signalCount: 0,
          note: 'No uploaded files were available.',
          files: [],
        },
    inquiryPipeline: {
      sourcePath: uploaded ? 'LOCAL_PLUS_UPLOAD' : 'LOCAL_ONLY',
      stages: [],
      internetMode: 'LOCAL_ONLY',
      onlineRequested: false,
      onlineApproved: false,
      internetUsed: false,
      uploadContextValidated: uploaded,
      uploadContextUsed: uploaded,
    },
  };
}

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  SOLOMON CONTEXT PRIORITY REGRESSION SUITE');
  console.log('============================================================\n');

  const onlineUploads = resolveEvidencePriority(
    baseResponse(true),
    true,
    'External benchmark says monthly revenue is 16000 and market demand is rising.',
  );
  check(
    'CTX-01 online plus uploads uses both evidence lanes',
    onlineUploads.uploadedFilesUsed === true
      && onlineUploads.internetAugmentationUsed === true
      && onlineUploads.primaryAuthoritativeSource === 'uploaded files'
      && sourcePathForEvidence(onlineUploads) === 'LOCAL_UPLOAD_PLUS_ONLINE',
    JSON.stringify(onlineUploads),
  );

  const offlineUploads = resolveEvidencePriority(baseResponse(true), false);
  check(
    'CTX-02 offline plus uploads makes uploads primary sovereign context',
    offlineUploads.uploadedFilesUsed === true
      && offlineUploads.internetAugmentationUsed === false
      && offlineUploads.primaryAuthoritativeSource === 'uploaded files'
      && sourcePathForEvidence(offlineUploads) === 'LOCAL_PLUS_UPLOAD',
    JSON.stringify(offlineUploads),
  );

  const onlineNoUploads = resolveEvidencePriority(baseResponse(false), true, 'Source content extracted from public page.');
  check(
    'CTX-03 online without uploads uses internet-backed reasoning',
    onlineNoUploads.uploadedFilesUsed === false
      && onlineNoUploads.internetAugmentationUsed === true
      && onlineNoUploads.primaryAuthoritativeSource === 'internet'
      && sourcePathForEvidence(onlineNoUploads) === 'GOVERNED_ONLINE',
    JSON.stringify(onlineNoUploads),
  );

  const offlineNoUploads = resolveEvidencePriority(baseResponse(false), false);
  check(
    'CTX-04 offline without uploads uses local reasoning only',
    offlineNoUploads.uploadedFilesUsed === false
      && offlineNoUploads.internetAugmentationUsed === false
      && offlineNoUploads.primaryAuthoritativeSource === 'local reasoning'
      && sourcePathForEvidence(offlineNoUploads) === 'LOCAL_ONLY',
    JSON.stringify(offlineNoUploads),
  );

  const conflict = resolveEvidencePriority(
    baseResponse(true),
    true,
    'External directory says monthly revenue is 25000, which conflicts with tenant records.',
  );
  const conflictResponse = applyEvidencePriorityMetadata(baseResponse(true), conflict);
  check(
    'CTX-05 conflict between upload and internet is disclosed without overriding upload truth',
    conflict.conflictDetected === true
      && conflict.primaryAuthoritativeSource === 'uploaded files'
      && conflict.conflictWarnings.some((warning) => /DISCLOSE CONFLICT/i.test(warning))
      && conflictResponse.primaryAuthoritativeSource === 'uploaded files'
      && conflictResponse.inquiryPipeline?.sourcePath === 'LOCAL_UPLOAD_PLUS_ONLINE',
    JSON.stringify(conflict),
  );

  const failed = results.filter((result) => !result.pass).length;
  console.log('\n============================================================');
  console.log(`  CONTEXT PRIORITY: ${results.length - failed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('============================================================');
  if (failed > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
