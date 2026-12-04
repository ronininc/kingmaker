#!/usr/bin/env tsx
/**
 * XLSX EXTRACTION + DECISION IMPACT PROOF
 *
 * Creates a real XLSX workbook using the xlsx package itself, then runs it
 * through the exact ingest pipeline (detectType → extractText → updateCatalog).
 * Also proves that the extracted text feeds into context-signals, which
 * influences the query annotation that the local provider acts on.
 *
 * Checks:
 *   XP-01  detectType marks .xlsx as TEXT_EXTRACTABLE
 *   XP-02  extractText returns extracted=true for XLSX buffer
 *   XP-03  Parsed text contains column headers
 *   XP-04  Parsed text contains row data values
 *   XP-05  Summary reflects sheet / row / column counts
 *   XP-06  Full ingest pipeline sets status = EXTRACTED
 *   XP-07  Extracted text flows into shared context
 *   XP-08  Context signals find revenue figure from XLSX data
 *   XP-09  Query annotation is non-empty (signal found → local provider annotated)
 *   XP-10  Multi-sheet XLSX extracts data from all sheets
 *   XP-11  CSV still extracts correctly (regression)
 */

import * as XLSX from 'xlsx';
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { initDb } from '../server/src/storage/db.js';
import { detectType } from '../server/src/ingestion/type-detector.js';
import { extractText } from '../server/src/ingestion/text-extractor.js';
import { ingestFile } from '../server/src/ingestion/ingest-file.js';
import { buildSharedContext } from '../server/src/intelligence/shared-context.js';
import { extractContextSignals } from '../server/src/intelligence/context-signals.js';
import { resetFirstRunState, markInstalled, acceptTerms, completeOnboarding } from '../server/src/storage/first-run.js';

interface Result { test: string; pass: boolean; detail: string; }
const results: Result[] = [];

function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

console.log('\n============================================================');
console.log('  XLSX EXTRACTION + DECISION IMPACT PROOF');
console.log('============================================================\n');

// Bootstrap DB
initDb();
resetFirstRunState();
markInstalled();
acceptTerms('2026-04-05');
completeOnboarding({ startupPath: 'manual', setupAccelerationComplete: true, runtimeSurface: 'operator' });

// ── Build a real XLSX file ────────────────────────────────────────────────────
const wb = XLSX.utils.book_new();

// Sheet 1: financials with recognizable revenue signal
const sheet1Data = [
  ['Metric', 'Value', 'Period'],
  ['monthly_revenue', 42000, 'April 2026'],
  ['headcount', 18, 'current'],
  ['runway', 14, 'months'],
  ['churn_rate', 0.03, 'monthly'],
  ['customer_count', 320, 'active'],
];
const ws1 = XLSX.utils.aoa_to_sheet(sheet1Data);
XLSX.utils.book_append_sheet(wb, ws1, 'Financials');

// Sheet 2: product catalog
const sheet2Data = [
  ['Product', 'Price', 'Units Sold', 'Revenue'],
  ['Plan A', 99, 150, 14850],
  ['Plan B', 199, 100, 19900],
  ['Plan C', 499, 15, 7485],
];
const ws2 = XLSX.utils.aoa_to_sheet(sheet2Data);
XLSX.utils.book_append_sheet(wb, ws2, 'Products');

// Write to temp dir
const tmpDir = join(
  'C:/Users/robbi/Desktop/GREEN - SOLOMON DEV TREE/server/data',
  'xlsx-proof-tmp'
);
mkdirSync(tmpDir, { recursive: true });
const xlsxPath = join(tmpDir, 'financials.xlsx');
XLSX.writeFile(wb, xlsxPath);
console.log(`Created test XLSX at: ${xlsxPath}\n`);

// ── XP-01: type detection ─────────────────────────────────────────────────────
const detection = detectType('financials.xlsx');
check('XP-01 detectType marks .xlsx as TEXT_EXTRACTABLE',
  detection.capability === 'TEXT_EXTRACTABLE',
  `capability=${detection.capability}`
);

// ── XP-02: extraction returns extracted=true ──────────────────────────────────
const buffer = readFileSync(xlsxPath);
const extracted = extractText(buffer, detection.mimeType, 'financials.xlsx');

check('XP-02 extractText returns extracted=true',
  extracted.extracted === true,
  `extracted=${extracted.extracted} notes=${extracted.parseNotes}`
);

// ── XP-03: column headers present in text ────────────────────────────────────
const text = extracted.text ?? '';
check('XP-03 extracted text contains column headers',
  text.includes('Metric') && text.includes('Value'),
  `headerCheck: Metric=${text.includes('Metric')} Value=${text.includes('Value')}`
);

// ── XP-04: row data values present ───────────────────────────────────────────
check('XP-04 extracted text contains row data',
  text.includes('42000') && text.includes('monthly_revenue'),
  `monthly_revenue=${text.includes('monthly_revenue')} 42000=${text.includes('42000')}`
);

// ── XP-05: summary reflects structure ────────────────────────────────────────
const summary = extracted.summary ?? '';
check('XP-05 summary reflects sheet/row/column structure',
  summary.includes('sheet') && summary.includes('rows'),
  `summary="${summary.slice(0, 120)}"`
);

// ── XP-06: full ingest pipeline → status = EXTRACTED ─────────────────────────
const ingestResult = ingestFile({
  filePath:  xlsxPath,
  filename:  'financials.xlsx',
  sizeBytes: buffer.length,
  tenantId:  'meeting',
  userId:    'operator-1',
});
check('XP-06 ingest pipeline produces status=EXTRACTED',
  ingestResult.entry.ingestionStatus === 'EXTRACTED',
  `status=${ingestResult.entry.ingestionStatus} notes=${ingestResult.entry.parseNotes}`
);

// ── XP-07: shared context includes XLSX data ─────────────────────────────────
const ctx = buildSharedContext('meeting');
check('XP-07 shared context hasContent=true after XLSX ingest',
  ctx.hasContent === true,
  `hasContent=${ctx.hasContent} files=${ctx.files.length}`
);
check('XP-07b context text includes XLSX column headers',
  ctx.contextText.includes('Metric') || ctx.contextText.includes('monthly_revenue'),
  `contextText length=${ctx.contextText.length}`
);

// ── XP-08: context signals find revenue from XLSX data ───────────────────────
const signals = extractContextSignals(ctx.contextText);
check('XP-08 context signals extract revenue from XLSX',
  signals.monthlyRevenue !== null && signals.monthlyRevenue > 0,
  `monthlyRevenue=${signals.monthlyRevenue}`
);

// ── XP-09: query annotation is non-empty ─────────────────────────────────────
check('XP-09 query annotation non-empty (local provider will see it)',
  signals.queryAnnotation.length > 0,
  `annotation="${signals.queryAnnotation}"`
);

// ── XP-10: multi-sheet data present ──────────────────────────────────────────
check('XP-10 multi-sheet: Products sheet data extracted',
  text.includes('Products') || text.includes('Plan A') || text.includes('Plan B'),
  `Products=${text.includes('Products')} PlanA=${text.includes('Plan A')}`
);

// ── XP-11: CSV regression check ──────────────────────────────────────────────
const csvContent = Buffer.from('metric,value\nmonthly_revenue,55000\nheadcount,12\n');
const csvResult = extractText(csvContent, 'text/csv', 'metrics.csv');
check('XP-11 CSV extraction still works (regression)',
  csvResult.extracted === true && (csvResult.text ?? '').includes('monthly_revenue'),
  `extracted=${csvResult.extracted} hasData=${(csvResult.text ?? '').includes('monthly_revenue')}`
);

// ── Summary ───────────────────────────────────────────────────────────────────
const passed = results.filter(r => r.pass).length;
const failed = results.filter(r => !r.pass).length;

console.log('\n--- Extracted text preview (first 400 chars) ---');
console.log(text.slice(0, 400));
console.log('\n--- Query annotation ---');
console.log(signals.queryAnnotation || '(empty)');

console.log('\n============================================================');
console.log(`  XLSX PROOF: ${passed}/${results.length} PASSED | ${failed} FAILED`);
console.log('============================================================\n');

if (failed > 0) process.exit(1);
