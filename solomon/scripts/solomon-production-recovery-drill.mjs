import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const baseUrl = String(process.env.SOLOMON_RECOVERY_BASE_URL ?? 'http://127.0.0.1:3001');
const tenantId = 'primary';
const clientId = 'primary-private-runtime';

async function api(path, body) {
  const response = await fetch(`${baseUrl}${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.ok === false) throw new Error(`${path}:${response.status}:${result.error ?? result.message ?? 'request failed'}`);
  return result.data ?? result;
}

async function waitForHealth(url, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try { const response = await fetch(`${url}/api/health`); const body = await response.json(); if (response.ok && body.ok === true) return body; } catch { /* retry */ }
    await new Promise((resolve) => setTimeout(resolve, 350));
  }
  throw new Error('RESTORED_RUNTIME_HEALTH_TIMEOUT');
}

await api('/api/distribution/client-configs', { clientId, displayName: 'Primary Private Solomon Runtime', tenantId, integrations: {}, settings: { deployment: 'PRIVATE_GROUP' }, attachedNodeIds: [] });
const policy = await api('/api/distribution/recovery/objectives', {
  tenantId, clientId, environment: 'PRODUCTION', rpoSeconds: 600, rtoSeconds: 180,
  rationale: 'Approve the private Solomon installation for a confined production recovery qualification drill.',
  expiresAt: new Date(Date.now() + 365 * 24 * 60 * 60_000).toISOString(),
});
if (!policy.signatureVerified) throw new Error('PRODUCTION_RECOVERY_POLICY_SIGNATURE_INVALID');

const markerPath = join(root, 'server', 'data', 'production-recovery-marker.txt');
writeFileSync(markerPath, `production-marker:${new Date().toISOString()}\n`);
const corruptBackup = await api('/api/distribution/backup', { clientId, backupType: 'FULL_SYSTEM' });
const copiedMarker = join(corruptBackup.backupPath, 'data', 'production-recovery-marker.txt');
if (!existsSync(copiedMarker)) throw new Error('RECOVERY_MARKER_NOT_INCLUDED_IN_BACKUP');
writeFileSync(copiedMarker, 'intentionally-corrupted-for-drill\n');
const corruptDrill = await api('/api/distribution/recovery/drills', { tenantId, clientId, environment: 'PRODUCTION', backupId: corruptBackup.backupId });
if (corruptDrill.status !== 'BLOCKED' || !corruptDrill.blockerCodes.includes('BACKUP_INTEGRITY_INVALID')) throw new Error('CORRUPT_BACKUP_DID_NOT_FAIL_CLOSED');

const backup = await api('/api/distribution/backup', { clientId, backupType: 'FULL_SYSTEM' });
const drill = await api('/api/distribution/recovery/drills', { tenantId, clientId, environment: 'PRODUCTION', backupId: backup.backupId });
if (drill.status !== 'QUALIFIED' || !drill.integrityVerified || !drill.restoreTargetPath) throw new Error(`PRODUCTION_RESTORE_NOT_QUALIFIED:${drill.status}`);
const restoredMarker = readFileSync(join(drill.restoreTargetPath, 'data', 'production-recovery-marker.txt'), 'utf8');
if (!restoredMarker.startsWith('production-marker:')) throw new Error('RESTORED_MARKER_MISMATCH');

const restoredPort = 3198;
const serverEntry = join(root, 'desktop', 'build', 'runtime', 'server', 'index.mjs');
if (!existsSync(serverEntry)) throw new Error('PACKAGED_SERVER_ENTRY_MISSING');
const restoredRuntime = spawn(process.execPath, ['--experimental-sqlite', serverEntry], {
  cwd: drill.restoreTargetPath,
  env: {
    ...process.env,
    PORT: String(restoredPort),
    SOLOMON_PACKAGED_RUNTIME: '1',
    SOLOMON_MODE: 'local',
    SOLOMON_RUNTIME_ROOT: drill.restoreTargetPath,
    SOLOMON_DATA_DIR: join(drill.restoreTargetPath, 'data'),
    SOLOMON_FRONTEND_DIST: join(root, 'desktop', 'build', 'runtime', 'app', 'dist'),
    SOLOMON_OPENALEPH_URL: 'http://127.0.0.1:8080',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let restoredLog = '';
restoredRuntime.stdout.on('data', (chunk) => { if (restoredLog.length < 20_000) restoredLog += chunk; });
restoredRuntime.stderr.on('data', (chunk) => { if (restoredLog.length < 20_000) restoredLog += chunk; });
let restoredHealth;
try { restoredHealth = await waitForHealth(`http://127.0.0.1:${restoredPort}`); }
finally { restoredRuntime.kill('SIGTERM'); }
if (!restoredHealth?.ok) throw new Error(`RESTORED_RUNTIME_NOT_HEALTHY:${restoredLog.slice(-500)}`);

const status = await api(`/api/distribution/recovery/status?tenantId=${tenantId}&clientId=${clientId}&environment=PRODUCTION`);
if (!status.productionRecoveryQualified) throw new Error(`PRODUCTION_RECOVERY_STATUS_BLOCKED:${status.blockers.join(',')}`);

const proof = {
  status: 'PRODUCTION_RECOVERY_DRILL_PASS',
  tenantId, clientId,
  policyId: policy.id,
  policySignatureVerified: policy.signatureVerified,
  corruptBackupRejected: true,
  qualifiedBackupId: backup.backupId,
  integrityVerified: drill.integrityVerified,
  restoreDurationMs: drill.restoreDurationMs,
  rpoSeconds: policy.rpoSeconds,
  rtoSeconds: policy.rtoSeconds,
  restoredRuntimeRestarted: true,
  restoredRuntimeEdition: restoredHealth.runtimeEdition,
  productionRecoveryQualified: status.productionRecoveryQualified,
  disclosure: status.disclosure,
  completedAt: new Date().toISOString(),
};
const proofDir = join(root, '.test-runtime', 'proofs');
mkdirSync(proofDir, { recursive: true });
writeFileSync(join(proofDir, 'production-recovery-drill.json'), `${JSON.stringify(proof, null, 2)}\n`);
console.log(JSON.stringify(proof));
