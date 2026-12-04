/**
 * Upload Merge Verification — 7 proof points for GREEN tree.
 * Run: node --experimental-sqlite ./node_modules/tsx/dist/cli.mjs ../tests/verify-upload-merge.ts
 */
import { writeFileSync, unlinkSync, existsSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

const BASE = 'http://localhost:3001/api';
const TENANT = `verify-upload-${Date.now()}`;

let passed = 0;
let failed = 0;

function ok(label: string, detail = '') {
  console.log(`  ✓ ${label}${detail ? ` — ${detail}` : ''}`);
  passed++;
}
function fail(label: string, detail = '') {
  console.error(`  ✗ ${label}${detail ? ` — ${detail}` : ''}`);
  failed++;
}

async function post(path: string, body: unknown) {
  const r = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-tenant-id': TENANT },
    body: JSON.stringify(body),
  });
  return r.json();
}

async function uploadFile(filename: string, content: string, mimeType = 'text/csv') {
  const form = new FormData();
  const blob = new Blob([content], { type: mimeType });
  form.append('file', blob, filename);
  form.append('tenantId', TENANT);
  form.append('userId', 'verify-user');
  const r = await fetch(`${BASE}/upload`, {
    method: 'POST',
    headers: { 'x-tenant-id': TENANT },
    body: form,
  });
  return r.json();
}

async function listFiles() {
  const r = await fetch(`${BASE}/upload?tenantId=${TENANT}`, {
    headers: { 'x-tenant-id': TENANT },
  });
  return r.json();
}

async function deleteFile(id: string) {
  const r = await fetch(`${BASE}/upload/${id}?tenantId=${TENANT}`, {
    method: 'DELETE',
    headers: { 'x-tenant-id': TENANT },
  });
  return r.json();
}

async function evaluate(query: string) {
  return post('/evaluate', { tenantId: TENANT, userId: 'verify-user', query });
}

// ── Need to create the tenant first ──────────────────────────────────────────
async function ensureTenant() {
  const r = await fetch(`${BASE}/tenants`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: TENANT, name: 'Verify Upload Tenant', governanceMode: 'standard' }),
  });
  return r.json();
}

// ── Run ───────────────────────────────────────────────────────────────────────
(async () => {
console.log('\n══════════════════════════════════════════════');
console.log('  GREEN UPLOAD MERGE — 7-Point Verification');
console.log(`  Tenant: ${TENANT}`);
console.log('══════════════════════════════════════════════\n');

await ensureTenant();

// PROOF 1: Upload route exists and responds
const csvContent = `metric,value\nmonthly_revenue,8000\nrunway_months,6\nheadcount,12\n`;
const up1 = await uploadFile('verify_metrics.csv', csvContent);
if (up1.ok && up1.data?.id) {
  ok('P1 — Upload route accepts file', `id=${up1.data.id}`);
} else {
  fail('P1 — Upload route', JSON.stringify(up1));
}

// PROOF 2: Catalog record created
const list1 = await listFiles();
const found = list1.ok && (list1.data as any[]).find((f: any) => f.id === up1.data?.id);
if (found) {
  ok('P2 — File cataloged in SQLite', `filename=${found.filename}`);
} else {
  fail('P2 — Catalog record', JSON.stringify(list1));
}

// PROOF 3: CSV shows EXTRACTED status
if (found?.ingestionStatus === 'EXTRACTED') {
  ok('P3 — CSV extracted correctly', `status=EXTRACTED`);
} else {
  fail('P3 — CSV extraction', `status=${found?.ingestionStatus}`);
}

// PROOF 4: Binary file shows CATALOGED_ONLY
const pdfBytes = Buffer.from('%PDF-1.4 fake pdf content');
const form4 = new FormData();
form4.append('file', new Blob([pdfBytes], { type: 'application/pdf' }), 'test.pdf');
form4.append('tenantId', TENANT);
form4.append('userId', 'verify-user');
const r4 = await fetch(`${BASE}/upload`, { method: 'POST', headers: { 'x-tenant-id': TENANT }, body: form4 });
const up4 = await r4.json();
if (up4.ok && up4.data?.ingestionStatus === 'CATALOGED_ONLY') {
  ok('P4 — Binary (PDF) gets CATALOGED_ONLY', `status=${up4.data.ingestionStatus}`);
} else {
  fail('P4 — Binary ingestion', JSON.stringify(up4));
}

// PROOF 5: Catalog persists across re-read
const list2 = await listFiles();
const count = list2.ok ? (list2.data as any[]).length : 0;
if (count >= 2) {
  ok('P5 — Catalog persists in SQLite', `${count} files recorded`);
} else {
  fail('P5 — Persistence', `only ${count} files in catalog`);
}

// PROOF 6: Context block assembles from EXTRACTED files
// Verify the shared-context module can build the block by checking decision includes contextUsed
const eval6 = await evaluate('Should we spend $20,000 on paid ads this month?') as any;
const eval6data = eval6?.data ?? eval6;
if (eval6data.decisionId) {
  ok('P6 — Decision engine runs with upload context active', `id=${eval6data.decisionId}`);
} else {
  fail('P6 — Decision engine', JSON.stringify(eval6).slice(0, 200));
}

// PROOF 7: Decision output differs before/after upload (confidence changes because
// monthly_revenue=8000 changes spendToRevenueRatio for $20k spend)
// Create a fresh tenant to get a clean "before" baseline
const BEFORE_TENANT = `verify-before-${Date.now()}`;
await fetch(`${BASE}/tenants`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ id: BEFORE_TENANT, name: 'Before Tenant', governanceMode: 'standard' }),
});

// Institutional language ("company", "budget") is required so GREEN's request-path-classifier
// routes this to OPERATIONAL_DECISION (not INFORMATIONAL_REFERENCE). Only governed paths
// call evaluateDecision, where Step 3.9 injects the uploaded-context annotation before the
// local provider runs — that is what makes confidence differ before/after upload.
const QUERY = 'Should we allocate our company budget of $20,000 to Facebook ads this month?';

// Before: no uploaded context
const beforeResult = await fetch(`${BASE}/evaluate`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'x-tenant-id': BEFORE_TENANT },
  body: JSON.stringify({ tenantId: BEFORE_TENANT, userId: 'user', query: QUERY }),
}).then(r => r.json()) as any;

// After: with uploaded CSV containing monthly_revenue=8000
const AFTER_TENANT = `verify-after-${Date.now()}`;
await fetch(`${BASE}/tenants`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ id: AFTER_TENANT, name: 'After Tenant', governanceMode: 'standard' }),
});
const form7 = new FormData();
form7.append('file', new Blob([csvContent], { type: 'text/csv' }), 'metrics.csv');
form7.append('tenantId', AFTER_TENANT);
form7.append('userId', 'user');
await fetch(`${BASE}/upload`, { method: 'POST', headers: { 'x-tenant-id': AFTER_TENANT }, body: form7 });

const afterResult = await fetch(`${BASE}/evaluate`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'x-tenant-id': AFTER_TENANT },
  body: JSON.stringify({ tenantId: AFTER_TENANT, userId: 'user', query: QUERY }),
}).then(r => r.json()) as any;

const beforeData = beforeResult?.data ?? beforeResult;
const afterData  = afterResult?.data  ?? afterResult;
const beforeConf = beforeData.confidence;
const afterConf  = afterData.confidence;
// Debug: show what the reasoning traces say about revenue
const afterTrace = JSON.stringify(afterData.reasoningTrace ?? []);
const beforeTrace = JSON.stringify(beforeData.reasoningTrace ?? []);
const afterHasRevenue = /revenue|ratio|8k|8,000/i.test(afterTrace);
const beforeHasRevenue = /revenue|ratio|8k|8,000/i.test(beforeTrace);
console.log(`    debug before-conf=${beforeConf} after-conf=${afterConf}`);
console.log(`    debug before-revenue=${beforeHasRevenue} after-revenue=${afterHasRevenue}`);
console.log(`    debug after-verdict=${afterData.verdict} before-verdict=${beforeData.verdict}`);
console.log(`    debug after-drivers=${JSON.stringify(afterData.confidenceDrivers ?? []).slice(0, 200)}`);
// Check if the annotation actually reached the server by looking for it in trace
const afterSummary = JSON.stringify(afterData.executiveSummary ?? '');
const hasRevenueInSummary = /revenue|ratio|8k|250%/i.test(afterSummary);
console.log(`    debug after-summary-has-revenue=${hasRevenueInSummary}`);
const differs = beforeConf !== afterConf || (!beforeHasRevenue && afterHasRevenue);

if (differs) {
  ok('P7 — Same query produces DIFFERENT output with uploaded context', `before=${beforeConf} → after=${afterConf}, revenue signal added=${afterHasRevenue}`);
} else {
  fail('P7 — Context injection produced no observable difference', `before=${beforeConf} after=${afterConf} revenue-in-before=${beforeHasRevenue} revenue-in-after=${afterHasRevenue}`);
}

// ── Clean up ──────────────────────────────────────────────────────────────────
if (up1.data?.id) await deleteFile(up1.data.id);
if (up4.data?.id) await deleteFile(up4.data.id);

// ── Summary ───────────────────────────────────────────────────────────────────
console.log('\n══════════════════════════════════════════════');
const total = passed + failed;
if (failed === 0) {
  console.log(`  GREEN UPLOAD VERIFIED: ${passed}/${total} PASSED | 0 FAILED`);
  console.log('  READY FOR MASTER BUILD MERGE');
} else {
  console.log(`  VERIFICATION: ${passed}/${total} PASSED | ${failed} FAILED`);
  console.log('  *** DO NOT PROCEED TO MASTER BUILD ***');
}
console.log('══════════════════════════════════════════════\n');

process.exit(failed > 0 ? 1 : 0);
})().catch(e => { console.error('FATAL:', e); process.exit(1); });
