#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const invocationCwd = process.cwd();
const repoRoot = path.basename(invocationCwd) === 'server' ? path.dirname(invocationCwd) : invocationCwd;
const testRoot = path.join(repoRoot, '.test-runtime', `native-internet-health-truth-${process.pid}-${Date.now()}`);
mkdirSync(testRoot, { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = repoRoot;
process.env.SOLOMON_DATA_DIR = path.join(testRoot, 'data');
process.env.SOLOMON_SECURE_ROOT = path.join(testRoot, 'secure');
process.env.SOLOMON_OFFLINE = 'true';
process.env.SOLOMON_MODE = 'offline';

function assertNativeTruth(payload: any, expectedMode: 'LOCAL_ONLY' | 'GOVERNED_ONLINE'): void {
  assert.equal(payload.internetMode, expectedMode);
  assert.equal(payload.nativeInternetMode, expectedMode);
  assert.equal(payload.nativeInternet.runtimeMode, expectedMode);
  assert.equal(payload.onlineRuntimeValidation.connectivity.runtimeMode, expectedMode);
  assert.equal(payload.nativeInternet.connectorStatus, payload.onlineRuntimeValidation.connectivity.connectorStatus);
  assert.equal(payload.nativeInternet.internetActuallyUsed, payload.onlineRuntimeValidation.connectivity.internetActuallyUsed);
  assert.equal(payload.nativeInternet.truthConsistent, true);
}

async function main(): Promise<void> {
  const { initDb } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const { recordInternetSourceRecord } = await import('../../server/src/storage/network-proof.js');
  const { setInternetAccessEnabled } = await import('../../server/src/runtime/internet-governance.js');
  const { setInternetMode } = await import('../../server/src/runtime/runtime-preferences.js');
  const {
    buildHealthPayload,
    buildHealthStatusPayload,
    buildIntegrityPayload,
  } = await import('../../server/src/routes/health.js');

  initDb();
  createTenant('primary', 'Native Internet Truth Test', 'standard');
  setInternetMode('OFFLINE_LOCAL_ONLY', 'native-internet-truth-test');
  setInternetAccessEnabled({ enabled: false, actor: 'native-internet-truth-test', reason: 'Prove local-only health truth.' });

  const localHealth = await buildHealthPayload();
  assertNativeTruth(localHealth, 'LOCAL_ONLY');
  assert.equal(localHealth.internetPolicyMode, 'OFFLINE_LOCAL_ONLY');
  assert.equal(localHealth.onlinePermission, 'OFF');
  assert.equal(localHealth.connectorStatus, 'LOCAL_ONLY');

  recordInternetSourceRecord({
    tenantId: 'primary',
    userId: 'native-internet-truth-test',
    url: 'https://www.rfc-editor.org/rfc/rfc9110.txt',
    purpose: 'Deterministic native internet health truth proof.',
    statusCode: 200,
    contentType: 'text/plain',
    contentLength: 512,
    extractionStatus: 'SOURCE_EXTRACTED',
    extractedTextSample: 'HTTP Semantics deterministic test evidence.',
    state: ['OPERATOR_APPROVED', 'INTERNET_USED', 'SOURCE_EXTRACTED'],
  });
  setInternetMode('LOCAL_ONLY', 'native-internet-truth-test');
  setInternetAccessEnabled({ enabled: true, actor: 'native-internet-truth-test', reason: 'Prove governed-online health truth.' });

  const [onlineHealth, onlineStatus, onlineIntegrity] = await Promise.all([
    buildHealthPayload(),
    buildHealthStatusPayload(),
    buildIntegrityPayload(),
  ]);
  for (const payload of [onlineHealth, onlineStatus, onlineIntegrity]) {
    assertNativeTruth(payload, 'GOVERNED_ONLINE');
    assert.equal(payload.internetPolicyMode, 'LOCAL_ONLY');
    assert.equal(payload.onlinePermission, 'ON');
  }
  assert.equal(onlineHealth.connectorStatus, 'ONLINE_READY');
  assert.equal(onlineStatus.connectorStatus, 'ONLINE_READY');
  assert.equal(onlineIntegrity.connectorStatus, 'ONLINE_READY');
  assert.equal(onlineHealth.onlineRuntimeValidation.proofState, 'PROVED');

  const serverEntry = readFileSync(path.join(repoRoot, 'server', 'src', 'index.ts'), 'utf8');
  assert.doesNotMatch(serverEntry, /SOLOMON_HEALTH_TRUTH_PATCH|d\.internetMode\s*=|d\.runtimeMode\s*=/);

  setInternetAccessEnabled({ enabled: false, actor: 'native-internet-truth-test', reason: 'Restore fail-closed local-only state.' });
  console.log('NATIVE INTERNET HEALTH TRUTH: PASS');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
