/**
 * Upload Routing Live E2E Test
 *
 * Tests the full routing pipeline directly (no HTTP server) by calling:
 *   classifyRequestPath → detectUploadAnalysisIntent → buildSharedContext → routeRequestPath
 *
 * Proves:
 *   T1 — No uploaded files: override does NOT fire (no hallucination)
 *   T2 — With uploaded files + financial signals: routed to UPLOADED_CONTEXT_ANALYSIS
 *   T3 — Response contains data-grounded metrics (not informational boilerplate)
 *   T4 — Generic question NOT overridden
 *   T5 — Missing-data path: when files exist but no signals, says exactly what's missing
 */
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// ── Isolated runtime ───────────────────────────────────────────────────────────
const testRoot = join(tmpdir(), `upload-routing-${Date.now()}`);
mkdirSync(join(testRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = testRoot;
process.env.SOLOMON_DATA_DIR     = join(testRoot, 'data');
process.env.NODE_ENV             = 'test';

// ── Imports ────────────────────────────────────────────────────────────────────
import { classifyRequestPath, detectUploadAnalysisIntent } from '../server/src/intelligence/request-path-classifier.js';
import { routeRequestPath } from '../server/src/intelligence/request-path-router.js';
import { buildSharedContext } from '../server/src/intelligence/shared-context.js';
import { initDb, getDb } from '../server/src/storage/db.js';
import { assertTenantExists, createTenant } from '../server/src/storage/tenants.js';

// ── Initialize DB ─────────────────────────────────────────────────────────────
initDb();

// ── Helpers ────────────────────────────────────────────────────────────────────

let passed = 0;
let failed = 0;

function check(label: string, condition: boolean, detail = '') {
  if (condition) {
    console.log(`  ✓ ${label}`);
    passed++;
  } else {
    console.log(`  ✗ ${label}${detail ? '\n    → ' + detail : ''}`);
    failed++;
  }
}

function section(title: string) { console.log(`\n[${title}]`); }

const TENANT_ID = 'live-test-tenant';
try { createTenant(TENANT_ID, 'Live Test Tenant'); } catch { /* already exists */ }
const TENANT_NOSIG = 'nosignal-tenant';
try { createTenant(TENANT_NOSIG, 'No Signal Tenant'); } catch { /* already exists */ }

const BASE_REQUEST = {
  tenantId: TENANT_ID,
  userId:   'live-test-user',
  query:    '',
};

const TARGET_PROMPT =
  'Analyze the uploaded spreadsheet only. This is not a general reference question. ' +
  'This is a business analysis request using the uploaded file as the primary source of truth. ' +
  'Read the uploaded file, extract the real business metrics from it, and answer this question: ' +
  'How should this business increase revenue over the next 6 months? ' +
  'Return: 1. Key metrics you found in the uploaded spreadsheet ' +
  '2. Main revenue constraints visible in the data ' +
  '3. 3 strategies based on the actual spreadsheet ' +
  '4. Revenue estimate at month 6 for each strategy ' +
  '5. Missing data, if any ' +
  'If you cannot read enough from the uploaded file, say exactly what is missing from the file. ' +
  'Do not give a generic answer.';

async function runTest() {
  const db = getDb();

  // ── T1: No files — override must NOT fire ─────────────────────────────────
  section('T1: No uploaded files — override must NOT fire');

  const req1 = { ...BASE_REQUEST, query: TARGET_PROMPT };
  const cls1 = classifyRequestPath(req1);
  const ctx1 = buildSharedContext(TENANT_ID);

  console.log(`  classifyRequestPath result: ${cls1.path}`);
  console.log(`  files in context: ${ctx1.files.length}`);

  const wouldOverride1 = detectUploadAnalysisIntent(TARGET_PROMPT) && ctx1.files.length > 0;
  check('Override does NOT fire when no files exist', !wouldOverride1,
    `files.length=${ctx1.files.length}, intent=${detectUploadAnalysisIntent(TARGET_PROMPT)}`);
  check('detectUploadAnalysisIntent still returns true for the prompt',
    detectUploadAnalysisIntent(TARGET_PROMPT));
  check('classifyRequestPath falls to INFORMATIONAL_REFERENCE (no context)',
    cls1.path === 'INFORMATIONAL_REFERENCE', `got: ${cls1.path}`);

  // ── T2: Upload file with financial signals ─────────────────────────────────
  section('T2: File with financial signals — override fires, routes to UPLOADED_CONTEXT_ANALYSIS');

  const fileId = `fc_live_${Date.now()}`;
  db.prepare(`
    INSERT INTO file_catalog
    (id, tenantId, userId, filename, storedPath, extension, mimeType, sizeBytes, sha256,
     uploadedAt, updatedAt, ingestionStatus, extractedText, extractedSummary, parseNotes,
     structuredMetadata, tags)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    fileId, TENANT_ID, 'live-test-user', 'business-metrics.csv',
    '/tmp/biz.csv', '.csv', 'text/csv', 1024, 'testhash1',
    new Date().toISOString(), new Date().toISOString(),
    'EXTRACTED',
    // Extracted text with financial signals context-signals can parse
    'monthly_revenue 85000\nrunway 14 months\nheadcount 22',
    'Monthly revenue: $85k, runway: 14mo, headcount: 22',
    'CSV: 3 signals extracted',
    null, '[]',
  );

  const ctx2 = buildSharedContext(TENANT_ID);
  const wouldOverride2 = detectUploadAnalysisIntent(TARGET_PROMPT) && ctx2.files.length > 0;

  check('Context block now has files', ctx2.files.length > 0, `files=${ctx2.files.length}`);
  check('Override FIRES when files present + upload intent detected', wouldOverride2);

  // Simulate the override from evaluate.ts
  let cls2 = classifyRequestPath(req1);
  console.log(`  Before override: ${cls2.path}`);
  if (wouldOverride2) {
    cls2 = { ...cls2, path: 'UPLOADED_CONTEXT_ANALYSIS', subtype: 'upload-context',
              actionControlsEligible: false, doctrineEligible: false };
  }
  console.log(`  After override:  ${cls2.path}`);

  check('Classification overridden to UPLOADED_CONTEXT_ANALYSIS',
    cls2.path === 'UPLOADED_CONTEXT_ANALYSIS', `got: ${cls2.path}`);

  // Call routeRequestPath with the overridden classification
  const response2 = await routeRequestPath(req1, cls2, ctx2);
  const ans2       = (response2.executiveSummary ?? response2.answer ?? '') as string;
  const path2      = response2.requestPath;
  const frame2     = response2.framework;
  const rat2       = (response2.rationale ?? '') as string;

  console.log(`  requestPath:     ${path2}`);
  console.log(`  framework:       ${frame2}`);
  console.log(`  answer (first 400):\n    ${ans2.slice(0, 400).replace(/\n/g, '\n    ')}`);

  check('Response requestPath is UPLOADED_CONTEXT_ANALYSIS',
    path2 === 'UPLOADED_CONTEXT_ANALYSIS', `got: ${path2}`);
  check('Framework is uploaded-context-analysis',
    frame2 === 'uploaded-context-analysis', `got: ${frame2}`);
  check('Answer NOT informational boilerplate',
    !ans2.toLowerCase().includes('general reference question') &&
    !ans2.toLowerCase().includes('this is a reference request'),
    ans2.slice(0, 200));
  check('Answer contains KEY METRICS section',
    ans2.includes('KEY METRICS') || ans2.includes('Key metrics'),
    ans2.slice(0, 300));
  check('Answer length > 300 chars',
    ans2.length > 300, `length=${ans2.length}`);
  check('Rationale says grounded / extracted / uploaded',
    rat2.includes('grounded') || rat2.includes('extracted') || rat2.includes('uploaded'),
    rat2.slice(0, 200));

  // ── T3: Missing-data path (file with no parseable signals) ─────────────────
  section('T3: File exists but no financial signals — honest missing-data response');

  const fileId2 = `fc_live2_${Date.now()}`;
  db.prepare(`
    INSERT INTO file_catalog
    (id, tenantId, userId, filename, storedPath, extension, mimeType, sizeBytes, sha256,
     uploadedAt, updatedAt, ingestionStatus, extractedText, extractedSummary, parseNotes,
     structuredMetadata, tags)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    fileId2, TENANT_NOSIG, 'live-test-user', 'notes.txt',
    '/tmp/notes.txt', '.txt', 'text/plain', 512, 'testhash2',
    new Date().toISOString(), new Date().toISOString(),
    'EXTRACTED',
    'Meeting notes: discussed Q2 planning. Team is aligned. No specific numbers agreed.',
    'General meeting notes',
    'Plain text extraction',
    null, '[]',
  );

  const ctx3  = buildSharedContext(TENANT_NOSIG);
  const cls3  = { ...classifyRequestPath({ ...req1, tenantId: TENANT_NOSIG }),
    path: 'UPLOADED_CONTEXT_ANALYSIS' as const, subtype: 'upload-context',
    actionControlsEligible: false, doctrineEligible: false,
  };
  const resp3 = await routeRequestPath({ ...req1, tenantId: TENANT_NOSIG }, cls3, ctx3);
  const ans3  = (resp3.executiveSummary ?? resp3.answer ?? '') as string;
  console.log(`  answer (first 300):\n    ${ans3.slice(0, 300).replace(/\n/g, '\n    ')}`);

  check('No-signal response says files are present',
    ans3.includes('file') || ans3.includes('uploaded') || ans3.includes('catalog'),
    ans3.slice(0, 200));
  check('No-signal response says signals were NOT found',
    ans3.toLowerCase().includes('insufficient') || ans3.toLowerCase().includes('not found') ||
    ans3.toLowerCase().includes('missing'),
    ans3.slice(0, 300));
  check('No-signal response does NOT fabricate a revenue figure',
    !ans3.includes('monthly revenue is $') && !ans3.includes('Strategy 1 —') || ans3.includes('INSUFFICIENT'),
    ans3.slice(0, 300));

  // ── T4: Generic question NOT overridden ────────────────────────────────────
  section('T4: Generic question — NOT overridden');
  const genericQ   = 'What is monthly recurring revenue?';
  const genericCtx = buildSharedContext(TENANT_ID);
  const wouldOverrideGeneric = detectUploadAnalysisIntent(genericQ) && genericCtx.files.length > 0;
  check('Generic question does NOT trigger upload intent', !detectUploadAnalysisIntent(genericQ));
  check('Generic question override does NOT fire', !wouldOverrideGeneric,
    `intent=${detectUploadAnalysisIntent(genericQ)}`);

  // ── T5: Pattern spot-checks ────────────────────────────────────────────────
  section('T5: Intent detection spot-checks (exact phrases from the spec)');
  check('"analyze the uploaded spreadsheet only"',
    detectUploadAnalysisIntent('analyze the uploaded spreadsheet only'));
  check('"primary source of truth"',
    detectUploadAnalysisIntent('use the uploaded file as the primary source of truth'));
  check('"not a general reference question"',
    detectUploadAnalysisIntent('this is not a general reference question'));
  check('"based on uploaded business data"',
    detectUploadAnalysisIntent('based on uploaded business data'));
  check('"extract the real business metrics from it"',
    detectUploadAnalysisIntent('extract the real business metrics from it'));
  check('"what is revenue growth" NOT matched',
    !detectUploadAnalysisIntent('what is revenue growth?'));
}

// ── Run + cleanup ──────────────────────────────────────────────────────────────

runTest()
  .then(() => {
    rmSync(testRoot, { recursive: true, force: true });
    console.log(`\n${'─'.repeat(60)}`);
    console.log(`UPLOAD ROUTING LIVE: ${passed} passed, ${failed} failed`);
    console.log(`${'─'.repeat(60)}`);
    if (failed > 0) process.exit(1);
  })
  .catch((err) => {
    rmSync(testRoot, { recursive: true, force: true });
    console.error('FATAL:', err);
    process.exit(1);
  });
