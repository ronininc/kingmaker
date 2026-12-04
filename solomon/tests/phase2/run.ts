#!/usr/bin/env tsx
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { initDb } from '../../server/src/storage/db.js';
import { createTenant } from '../../server/src/storage/tenants.js';
import { ingestFile } from '../../server/src/ingestion/ingest-file.js';
import { recordInternetSourceRecord } from '../../server/src/storage/network-proof.js';
import {
  getKnowledgeEntity,
  normalizeKnowledgeSources,
  recordKnowledgeFromInternetSource,
  searchKnowledge,
} from '../../server/src/runtime/knowledge-engine.js';
import { buildBootBriefing } from '../../server/src/runtime/boot-briefing.js';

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
  console.log('  SOLOMON PHASE II KNOWLEDGE CONTINUITY SUITE');
  console.log('============================================================\n');

  initDb();
  const tenantId = `phase2-${Date.now()}`;
  const userId = `phase2-user-${Date.now()}`;
  createTenant(tenantId, 'Phase II Knowledge Tenant', 'standard');

  const uploadRoot = join(process.cwd(), '.test-runtime', 'phase2');
  mkdirSync(uploadRoot, { recursive: true });
  const csv = [
    'merchant,monthly_revenue,leads,no_shows,repeat_rate,next_action',
    'Ronin Cafe,16000,40,12,18%,Call no-shows and tighten CRM follow-up',
  ].join('\n');
  const csvPath = join(uploadRoot, 'phase2-merchant-context.csv');
  writeFileSync(csvPath, csv, 'utf8');

  const ingest = await ingestFile({
    filePath: csvPath,
    filename: 'phase2-merchant-context.csv',
    sizeBytes: Buffer.byteLength(csv),
    tenantId,
    userId,
  });

  const sourceRecord = recordInternetSourceRecord({
    networkProofId: 'phase2-proof-source-001',
    tenantId,
    userId,
    url: 'https://example.com/restaurant-ad-benchmark',
    purpose: 'Phase II source normalization test',
    statusCode: 200,
    contentType: 'text/html',
    contentLength: 1024,
    extractionStatus: 'SOURCE_EXTRACTED',
    extractedTextSample: 'Restaurant advertising benchmark: track CAC, show rate, and repeat customers before scaling ad spend.',
    state: ['INTERNET_APPROVED', 'INTERNET_FETCH_ATTEMPTED', 'SOURCE_EXTRACTED'],
  });
  const sourceMemory = recordKnowledgeFromInternetSource(sourceRecord);

  const search = searchKnowledge({
    tenantId,
    query: 'restaurant revenue leaks no-shows CRM follow-up ad benchmark',
    limit: 8,
  });
  const sources = normalizeKnowledgeSources({ tenantId, limit: 20, includeMemory: true });
  const entity = getKnowledgeEntity({ tenantId, entity: 'Ronin Cafe', limit: 8 });
  const briefing = await buildBootBriefing({ tenantId, userId });

  check(
    'P2-01 upload ingestion creates governed knowledge memory',
    ingest.entry.ingestionStatus === 'EXTRACTED'
      && sources.some((source) => source.sourceKind === 'MEMORY' && source.title.includes('uploaded_context_memory')),
    `status=${ingest.entry.ingestionStatus} memorySources=${sources.filter((source) => source.sourceKind === 'MEMORY').length}`,
  );
  check(
    'P2-02 knowledge search returns uploaded and internet source disclosures',
    search.uploadedSourcesUsed.includes(ingest.entry.id)
      && search.internetSourcesUsed.includes(sourceRecord.id)
      && search.hits.every((hit) => typeof hit.disclosure === 'string' && hit.disclosure.length > 0),
    `uploads=${search.uploadedSourcesUsed.join(',')} internet=${search.internetSourcesUsed.join(',')}`,
  );
  check(
    'P2-03 normalized internet source becomes source memory with proof',
    sourceMemory != null
      && sourceMemory.source === `internet:${sourceRecord.id}`
      && sourceMemory.auditEventId.length > 0,
    `sourceMemory=${sourceMemory?.memoryId ?? 'missing'} audit=${sourceMemory?.auditEventId ?? 'missing'}`,
  );
  check(
    'P2-04 entity lookup can connect source relationships',
    entity.sources.length > 0
      && entity.sources.some((hit) => hit.source.entities.some((item) => item.entity.toLowerCase().includes('ronin'))),
    `entitySources=${entity.sources.length} relationships=${entity.relationships.length}`,
  );
  check(
    'P2-05 boot briefing exposes project continuity and recent uploads',
    briefing.recentUploads.some((upload) => upload.id === ingest.entry.id)
      && briefing.knowledgeDisclosure.sourceCount > 0
      && Array.isArray(briefing.unresolvedRisks),
    `uploads=${briefing.recentUploads.length} sources=${briefing.knowledgeDisclosure.sourceCount}`,
  );

  const failed = results.filter((result) => !result.pass).length;
  console.log('\n============================================================');
  console.log(`  PHASE II KNOWLEDGE: ${results.length - failed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('============================================================');
  if (failed > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
