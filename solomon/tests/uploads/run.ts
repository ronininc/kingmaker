#!/usr/bin/env tsx
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { initDb } from '../../server/src/storage/db.js';
import { createTenant } from '../../server/src/storage/tenants.js';
import { ingestFile } from '../../server/src/ingestion/ingest-file.js';
import { updateFileCatalogStatus } from '../../server/src/storage/file-catalog.js';
import { buildSharedContext } from '../../server/src/intelligence/shared-context.js';
import { extractContextFieldSummary } from '../../server/src/intelligence/context-signals.js';
import { classifyRequestPath } from '../../server/src/intelligence/request-path-classifier.js';
import { routeRequestPath } from '../../server/src/intelligence/request-path-router.js';
import type { DecisionRequest } from '../../contracts/types.js';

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

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  SOLOMON UPLOAD REASONING REGRESSION SUITE');
  console.log('============================================================\n');

  initDb();
  const tenantId = `upload-hotfix-${Date.now()}`;
  const userId = `upload-user-${Date.now()}`;
  createTenant(tenantId, 'Upload Hotfix Tenant', 'standard');

  const uploadRoot = join(process.cwd(), '.test-runtime', 'upload-hotfix');
  mkdirSync(uploadRoot, { recursive: true });
  const csv = [
    'lead_count,no_shows,monthly_revenue,crm_status,follow_up_status',
    '40,12,16000,needs_follow_up,stale',
  ].join('\n');
  const csvPath = join(uploadRoot, 'merchant-leaks.csv');
  writeFileSync(csvPath, csv, 'utf8');

  const ingest = await ingestFile({
    filePath: csvPath,
    filename: 'merchant-leaks.csv',
    sizeBytes: Buffer.byteLength(csv),
    tenantId,
    userId,
  });

  const query = 'Using the uploaded data, identify revenue leaks and CRM next actions.';
  const request = {
    tenantId,
    userId,
    query,
    useUploadedContext: true,
  } as DecisionRequest & { useUploadedContext: boolean };
  const context = buildSharedContext(tenantId);
  const fieldSummary = extractContextFieldSummary(context.contextText, context.files);
  const classification = classifyRequestPath(request);
  const routed = await routeRequestPath(request, classification, context);

  check(
    'UPL-01 uploaded CSV extracts field-level business context',
    ingest.entry.ingestionStatus === 'EXTRACTED' && fieldSummary.extractedFields.length >= 3,
    `status=${ingest.entry.ingestionStatus} fields=${fieldSummary.extractedFields.length}`,
  );
  check(
    'UPL-02 upload intent routes to uploaded-context analysis',
    classification.path === 'UPLOADED_CONTEXT_ANALYSIS' && routed.requestPath === 'UPLOADED_CONTEXT_ANALYSIS',
    `classified=${classification.path} response=${routed.requestPath}`,
  );
  check(
    'UPL-03 uploaded context is disclosed and used in reasoning',
    routed.uploadedContext?.usedInReasoning === true
      && routed.uploadedContextUsed === true
      && Array.isArray(routed.uploadedSourceIds)
      && routed.uploadedSourceIds.includes(ingest.entry.id),
    `used=${routed.uploadedContext?.usedInReasoning} sourceIds=${(routed.uploadedSourceIds ?? []).join(',')}`,
  );
  check(
    'UPL-04 answer references revenue leaks and CRM next actions',
    /revenue leaks?/i.test(routed.answer ?? '')
      && /crm next actions?/i.test(routed.answer ?? '')
      && /merchant-leaks\.csv/i.test(routed.answer ?? ''),
    'answer includes uploaded filename, revenue leak section, and CRM action section',
  );

  updateFileCatalogStatus(
    tenantId,
    ingest.entry.id,
    'PARTIALLY_EXTRACTED',
    ingest.entry.extractedText,
    ingest.entry.extractedSummary,
    'Partial extraction used for hotfix regression.',
    ingest.entry.parserVersion,
    ingest.entry.structuredMetadata,
  );
  const partialContext = buildSharedContext(tenantId);
  const partial = await routeRequestPath(request, classification, partialContext);
  check(
    'UPL-05 partial extraction disclosure is carried into response metadata and answer',
    partial.partialExtractionUsed === true
      && partial.uploadedContext?.partialExtractionUsed === true
      && /Partial extraction used/i.test(`${partial.answer ?? ''}\n${partial.uploadedContext?.note ?? ''}`),
    `partial=${partial.partialExtractionUsed} note=${partial.uploadedContext?.note ?? ''}`,
  );

  const failed = results.filter((result) => !result.pass).length;
  console.log('\n============================================================');
  console.log(`  UPLOAD REASONING: ${results.length - failed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('============================================================');
  if (failed > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
