#!/usr/bin/env tsx
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { initDb } from '../../server/src/storage/db.js';
import { createTenant } from '../../server/src/storage/tenants.js';
import { ingestFile } from '../../server/src/ingestion/ingest-file.js';
import { getFileCatalogEntry, listFilesForTenant, updateFileCatalogStatus } from '../../server/src/storage/file-catalog.js';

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
  console.log('  SOLOMON INGESTION REGRESSION SUITE');
  console.log('============================================================\n');

  initDb();

  const tenantId = `ingest-tenant-${Date.now()}`;
  const userId = `ingest-user-${Date.now()}`;
  createTenant(tenantId, 'Ingestion Regression Tenant', 'standard');

  const runtimeRoot = process.env.SOLOMON_RUNTIME_ROOT ?? process.cwd();
  const uploadRoot = join(runtimeRoot, 'ingestion-fixtures');
  mkdirSync(uploadRoot, { recursive: true });

  const csvPath = join(uploadRoot, 'financials.csv');
  writeFileSync(csvPath, 'monthly_revenue,8000\nmonthly_spend,2000\ncash_runway_months,14\n', 'utf8');

  const csvResult = await ingestFile({
    filePath: csvPath,
    filename: 'financials.csv',
    sizeBytes: Buffer.byteLength('monthly_revenue,8000\nmonthly_spend,2000\ncash_runway_months,14\n'),
    tenantId,
    userId,
  });

  check(
    'ING-01 CSV is fully extracted',
    csvResult.entry.ingestionStatus === 'EXTRACTED'
      && typeof csvResult.entry.extractedText === 'string'
      && csvResult.entry.extractedText.includes('monthly_revenue')
      && csvResult.isDuplicate === false,
    `status=${csvResult.entry.ingestionStatus} duplicate=${csvResult.isDuplicate}`,
  );

  const xlsxPath = join(process.cwd(), '..', 'artifacts', 'digital-twin', 'twin.xlsx');

  const xlsxResult = await ingestFile({
    filePath: xlsxPath,
    filename: 'financials.xlsx',
    sizeBytes: statSync(xlsxPath).size,
    tenantId,
    userId,
  });

  check(
    'ING-02 XLSX is truthfully cataloged behind the safer-parser boundary',
    xlsxResult.entry.ingestionStatus === 'CATALOGED_ONLY'
      && /security|safer spreadsheet parser/i.test(xlsxResult.entry.parseNotes ?? ''),
    `status=${xlsxResult.entry.ingestionStatus} notes=${xlsxResult.entry.parseNotes ?? 'none'}`,
  );

  updateFileCatalogStatus(
    tenantId,
    csvResult.entry.id,
    'CATALOGED_ONLY',
    null,
    null,
    'Stale parser state',
    'v0-stale-proof',
    null,
  );

  const duplicateCsvPath = join(uploadRoot, 'financials-duplicate.csv');
  writeFileSync(duplicateCsvPath, 'monthly_revenue,8000\nmonthly_spend,2000\ncash_runway_months,14\n', 'utf8');

  const duplicateResult = await ingestFile({
    filePath: duplicateCsvPath,
    filename: 'financials.csv',
    sizeBytes: Buffer.byteLength('monthly_revenue,8000\nmonthly_spend,2000\ncash_runway_months,14\n'),
    tenantId,
    userId,
  });

  const refreshedEntry = getFileCatalogEntry(tenantId, csvResult.entry.id);
  check(
    'ING-03 same-hash re-upload refreshes the existing catalog record',
    duplicateResult.isDuplicate === true
      && refreshedEntry?.id === csvResult.entry.id
      && refreshedEntry.ingestionStatus === 'EXTRACTED'
      && refreshedEntry.parserVersion === duplicateResult.entry.parserVersion
      && typeof refreshedEntry.extractedText === 'string'
      && refreshedEntry.extractedText.includes('cash_runway_months'),
    `duplicate=${duplicateResult.isDuplicate} status=${refreshedEntry?.ingestionStatus ?? 'missing'} parser=${refreshedEntry?.parserVersion ?? 'missing'}`,
  );

  check(
    'ING-04 duplicate temp file is removed after refresh',
    !existsSync(duplicateCsvPath),
    `duplicateTempExists=${existsSync(duplicateCsvPath)}`,
  );

  const tenantFiles = listFilesForTenant(tenantId, 10);
  check(
    'ING-05 duplicate refresh does not create a second catalog row',
    tenantFiles.filter((entry) => entry.sha256 === csvResult.entry.sha256).length === 1,
    `matchingRows=${tenantFiles.filter((entry) => entry.sha256 === csvResult.entry.sha256).length}`,
  );

  const otherTenantId = `${tenantId}-other`;
  createTenant(otherTenantId, 'Other Ingestion Tenant', 'standard');
  updateFileCatalogStatus(
    otherTenantId,
    csvResult.entry.id,
    'FAILED',
    null,
    null,
    'Cross-tenant mutation attempt',
    'v0-cross-tenant',
    null,
  );
  const ownerEntryAfterCrossTenantUpdate = getFileCatalogEntry(tenantId, csvResult.entry.id);
  check(
    'ING-06 file catalog record reads and status updates are tenant-isolated',
    getFileCatalogEntry(otherTenantId, csvResult.entry.id) === null
      && ownerEntryAfterCrossTenantUpdate?.ingestionStatus === 'EXTRACTED'
      && ownerEntryAfterCrossTenantUpdate.parserVersion === duplicateResult.entry.parserVersion,
    `otherTenantRead=${getFileCatalogEntry(otherTenantId, csvResult.entry.id) ? 'visible' : 'hidden'} ownerStatus=${ownerEntryAfterCrossTenantUpdate?.ingestionStatus ?? 'missing'}`,
  );

  const passed = results.filter((result) => result.pass).length;
  const failed = results.length - passed;

  console.log('\n============================================================');
  console.log(`  INGESTION: ${passed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('============================================================');

  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
