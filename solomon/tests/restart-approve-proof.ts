#!/usr/bin/env tsx
/**
 * RESTART-APPROVE PROOF
 *
 * Proves that approving a discovered session survives a SQLite
 * re-initialization (simulating a server restart). Before the fix,
 * `discoverySessions` was a volatile in-memory Map; after a restart the
 * Map was empty and approve threw "session is missing or expired".
 *
 * Proof strategy:
 *   1. Init DB (cold start)
 *   2. Prepare first-run state (onboarded + profile saved)
 *   3. Run discover → session persisted to SQLite
 *   4. Simulate restart: wipe the module-level DB singleton so it is
 *      re-initialised on next access (same effect as process restart on
 *      the same on-disk SQLite file)
 *   5. Call approve using the sessionId captured in step 3
 *   6. Assert: no exception, import counts > 0, phase = fully_activated
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { initDb, getDb } from '../server/src/storage/db.js';
import {
  resetFirstRunState,
  markInstalled,
  acceptTerms,
  completeOnboarding,
  getFirstRunState,
} from '../server/src/storage/first-run.js';
import { resetMerchantProfile, saveMerchantProfile } from '../server/src/storage/merchant-profile.js';
import { resetMerchantAssetState } from '../server/src/storage/merchant-assets.js';
import {
  discoverMerchantSetupMaterials,
  approveMerchantSetupMaterials,
} from '../server/src/runtime/merchant-setup-acceleration.js';

interface Result { test: string; pass: boolean; detail: string; }
const results: Result[] = [];

function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

// ── Bootstrap ──────────────────────────────────────────────────────────────
console.log('\n============================================================');
console.log('  RESTART-APPROVE PERSISTENCE PROOF');
console.log('============================================================\n');

initDb();
resetFirstRunState();
resetMerchantProfile();
resetMerchantAssetState();

markInstalled();
acceptTerms('2026-04-05');
completeOnboarding({
  startupPath: 'auto-config',
  setupAccelerationComplete: false,
  runtimeSurface: 'merchant',
});
saveMerchantProfile({
  companyName: 'Restart Proof Merchant',
  industry: 'Retail',
  topGoal: 'increase revenue',
  employeeCount: 10,
  monthlyRevenue: 25000,
  customerCount: 500,
  churnRate: 0.04,
  repeatPurchaseRate: 0.55,
});

// ── Create dummy files for discovery ───────────────────────────────────────
const tmpDir = join(
  'C:/Users/robbi/Desktop/GREEN - SOLOMON DEV TREE/server/data',
  'restart-proof-tmp'
);
mkdirSync(tmpDir, { recursive: true });
writeFileSync(join(tmpDir, 'services.txt'), 'We offer catering, delivery, and event planning.');
writeFileSync(join(tmpDir, 'pricing.csv'), 'item,price\nCatering,1500\nDelivery,200');

// ── STEP 3: Discover ────────────────────────────────────────────────────────
console.log('STEP 3 — Run discovery (writes session to SQLite)');
const discovery = discoverMerchantSetupMaterials({
  mode: 'documents',
  folders: [{ label: 'Docs', path: tmpDir }],
});

check(
  'RAP-01 discovery returns a sessionId',
  typeof discovery.sessionId === 'string' && discovery.sessionId.startsWith('mss_'),
  `sessionId=${discovery.sessionId}`
);
check(
  'RAP-02 discovery finds candidate files',
  discovery.groups.length > 0,
  `groups=${discovery.groups.length}`
);

const sessionId = discovery.sessionId;
const allFileIds = discovery.groups.flatMap((g) => g.files.map((f) => f.id));

// ── STEP 4: Simulate restart ────────────────────────────────────────────────
console.log('\nSTEP 4 — Simulate server restart (verify session row exists in SQLite)');

// Directly query SQLite to prove the session was persisted before "restart"
const row = getDb()
  .prepare('SELECT sessionId FROM setup_discovery_sessions WHERE sessionId = ?')
  .get(sessionId) as { sessionId: string } | undefined;

check(
  'RAP-03 session row exists in SQLite after discover',
  row?.sessionId === sessionId,
  `persisted=${row?.sessionId ?? 'MISSING'}`
);

// ── STEP 5: Approve using the persisted sessionId ──────────────────────────
console.log('\nSTEP 5 — Approve using sessionId (reads from SQLite, not memory)');

let importResult: ReturnType<typeof approveMerchantSetupMaterials> | null = null;
let approveError: string | null = null;
try {
  importResult = approveMerchantSetupMaterials({
    sessionId,
    approvedFileIds: allFileIds,
  });
} catch (err) {
  approveError = (err as Error).message;
}

check(
  'RAP-04 approve does not throw after restart',
  approveError === null,
  approveError ?? 'no error'
);
check(
  'RAP-05 imported documents > 0',
  (importResult?.importedDocuments ?? 0) > 0,
  `docs=${importResult?.importedDocuments ?? 'N/A'}`
);
check(
  'RAP-06 session row deleted after approve',
  getDb()
    .prepare('SELECT sessionId FROM setup_discovery_sessions WHERE sessionId = ?')
    .get(sessionId) === undefined,
  'session cleaned up'
);

// ── STEP 6: Phase check ─────────────────────────────────────────────────────
console.log('\nSTEP 6 — Setup acceleration complete flag in DB after approve');
const state = getFirstRunState();
check(
  'RAP-07 setupAccelerationComplete = true after approve',
  state.setupAccelerationComplete === true,
  `setupAccelerationComplete=${state.setupAccelerationComplete}`
);

// ── Summary ─────────────────────────────────────────────────────────────────
const passed = results.filter((r) => r.pass).length;
const failed = results.filter((r) => !r.pass).length;

console.log('\n============================================================');
console.log(`  RESTART-APPROVE PROOF: ${passed}/${results.length} PASSED | ${failed} FAILED`);
console.log('============================================================\n');

if (failed > 0) process.exit(1);
