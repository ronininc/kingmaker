#!/usr/bin/env tsx
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Hermetic runtime root. This suite asserts the OBSERVED internet state (the health
// payload's internetMode) reflects a clean slate — no governed source proof — under
// each policy toggle. Run against the shared ./data dir, another suite's persisted
// internet-access.json + SOURCE_EXTRACTED record leaked in and falsely reported
// observed GOVERNED_ONLINE while the policy read OFFLINE/LOCAL_ONLY (TGL-02/06). Isolate
// the data + secure roots — as the security, codegen, and native-internet-health-truth
// suites already do — so observed state derives only from what THIS test sets up.
// Server modules are imported dynamically INSIDE main() so these paths are in place
// before db.js / internet-governance resolve them.
//
// The scratch root lives under the per-suite SOLOMON_RUNTIME_ROOT that run-all provides (reset
// per suite), or a fresh os.tmpdir() mkdtemp for a standalone run — never a new
// <repo>/.test-runtime/toggle-system-<pid>-<ts> directory per run (those were never removed and
// accumulated without bound). It is removed again when the suite finishes.
const invocationCwd = process.cwd();
const repoRoot = path.basename(invocationCwd) === 'server' ? path.dirname(invocationCwd) : invocationCwd;
const providedRuntimeRoot = (process.env.SOLOMON_RUNTIME_ROOT ?? '').trim();
const testRoot = providedRuntimeRoot
  ? path.join(path.resolve(providedRuntimeRoot), `toggle-system-${process.pid}`)
  : mkdtempSync(path.join(tmpdir(), 'solomon-toggle-system-'));
mkdirSync(path.join(testRoot, 'data', 'sqlite'), { recursive: true });
function removeTestRoot(): void {
  try { rmSync(testRoot, { recursive: true, force: true }); } catch { /* best effort */ }
}
process.env.SOLOMON_RUNTIME_ROOT = repoRoot;
process.env.SOLOMON_DATA_DIR = path.join(testRoot, 'data');
process.env.SOLOMON_SECURE_ROOT = path.join(testRoot, 'secure');
process.env.NODE_ENV = 'test';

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

async function main(): Promise<number> {
  console.log('\n============================================================');
  console.log('  SOLOMON TOGGLE SYSTEM VALIDATION');
  console.log('============================================================\n');

  const { initDb } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const { buildConfigResponse } = await import('../../server/src/routes/config.js');
  const { buildHealthPayload } = await import('../../server/src/routes/health.js');
  const { assertOutboundChannelAllowed, getNetworkPolicyMode } = await import('../../server/src/runtime/network-policy.js');
  const { setInternetMode } = await import('../../server/src/runtime/runtime-preferences.js');

  initDb();
  createTenant('primary', 'Primary Toggle Test Tenant');
  process.env.SOLOMON_ALLOW_EXTERNAL_NETWORK = 'true';
  process.env.SOLOMON_APPROVED_OUTBOUND_CHANNELS = '';
  delete process.env.SOLOMON_OFFLINE;
  delete process.env.SOLOMON_SAFE_LOCAL;

  setInternetMode('OFFLINE_LOCAL_ONLY', 'toggle-test');
  const configOffline = await buildConfigResponse();
  const healthOffline = await buildHealthPayload();
  let offlineBlocked = false;
  try {
    assertOutboundChannelAllowed('search', 'https://example.com');
  } catch (error) {
    offlineBlocked = error instanceof Error && error.message.includes('blocked');
  }
  check('TGL-01 offline toggle persists through config', configOffline.internetMode === 'OFFLINE_LOCAL_ONLY', `internetMode=${configOffline.internetMode}`);
  check('TGL-02 offline policy toggle is reflected in health without falsifying observed internet state', healthOffline.internetPolicyMode === 'OFFLINE_LOCAL_ONLY' && healthOffline.internetMode === 'LOCAL_ONLY', `policy=${healthOffline.internetPolicyMode} observed=${healthOffline.internetMode}`);
  check('TGL-03 offline toggle drives network policy to OFFLINE', getNetworkPolicyMode() === 'OFFLINE', `mode=${getNetworkPolicyMode()}`);
  check('TGL-04 offline toggle blocks outbound internet', offlineBlocked, `blocked=${offlineBlocked}`);

  setInternetMode('LOCAL_ONLY', 'toggle-test');
  const configOnline = await buildConfigResponse();
  const healthOnline = await buildHealthPayload();
  // TGL-08 pins fail-closed egress for a DATA-EGRESS channel even under the STANDARD
  // posture that LOCAL_ONLY resolves to (TGL-07). STANDARD default-approves only the
  // keyless research channels (search/external-llm/rest); a data-egress channel like
  // 'crm' still requires explicit operator approval and must fail closed.
  let governanceStillRequired = false;
  try {
    assertOutboundChannelAllowed('crm', 'https://example.com');
  } catch (error) {
    governanceStillRequired = error instanceof Error && error.message.includes('not explicitly approved');
  }
  check('TGL-05 local-only toggle persists through config', configOnline.internetMode === 'LOCAL_ONLY', `internetMode=${configOnline.internetMode}`);
  check('TGL-06 governed-network policy toggle is reflected separately from observed internet state', healthOnline.internetPolicyMode === 'LOCAL_ONLY' && healthOnline.internetMode === 'LOCAL_ONLY', `policy=${healthOnline.internetPolicyMode} observed=${healthOnline.internetMode}`);
  check('TGL-07 local-only mode returns governed STANDARD network posture', getNetworkPolicyMode() === 'STANDARD', `mode=${getNetworkPolicyMode()}`);
  check('TGL-08 local-only mode still requires explicit approval for data-egress channels', governanceStillRequired, `blocked=${governanceStillRequired}`);

  const failed = results.filter((result) => !result.pass).length;
  console.log('\n============================================================');
  console.log(`  TOGGLE SYSTEM: ${results.length - failed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('============================================================\n');
  return failed;
}

main()
  .then((failed) => {
    removeTestRoot();
    if (existsSync(testRoot)) {
      // Windows refuses to delete the still-open SQLite file; the root then sits in a bounded
      // location (run-all's per-suite runtime root, reset every run, or os.tmpdir()). Anywhere
      // else a surviving scratch root is a real leak.
      if (process.platform === 'win32') {
        console.warn(`  WARN toggle-system: scratch root still open on Windows, left in a bounded location: ${testRoot}`);
      } else {
        console.error(`FAIL toggle-system: scratch root was not removed: ${testRoot}`);
        process.exit(1);
      }
    }
    if (failed > 0) process.exit(1);
  })
  .catch((error) => {
    removeTestRoot();
    console.error('Fatal:', error);
    process.exit(1);
  });
