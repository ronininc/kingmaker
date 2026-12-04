#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function main(): Promise<void> {
const root = await mkdtemp(join(tmpdir(), 'solomon-workers-'));
process.env.SOLOMON_DATA_DIR = root;

const { initDb } = await import('../../server/src/storage/db.js');
const runtime = await import('../../server/src/runtime/distributed-worker-runtime.js');
initDb();
runtime.initDistributedWorkerRuntime();

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const issuedAt = new Date(Date.now() - 1000).toISOString();
const expiresAt = new Date(Date.now() + 60_000).toISOString();
const attestation = { nodeId: 'gpu-worker-1', issuedAt, expiresAt, runtimeHash: 'a'.repeat(64), publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString() };
const canonical = JSON.stringify(attestation, Object.keys(attestation).sort());
const signatureBase64 = sign(null, Buffer.from(canonical), privateKey).toString('base64');

runtime.registerDistributedWorker({
  nodeId: 'gpu-worker-1', endpoint: 'http://127.0.0.1:9010', platform: 'linux', architecture: 'x64',
  cpuCores: 32, memoryGb: 128, gpuKind: 'CUDA', gpuMemoryGb: 48,
  capabilities: ['video-generation'], installedAdapters: ['COGVIDEOX_FUN', 'LTX_VIDEO'], cachedModels: ['ltx-video'],
  maxConcurrentJobs: 2, currentJobs: 0, latencyMs: 15, runtimeHash: attestation.runtimeHash,
  attestation, signatureBase64, local: true,
});
const remoteAttestation = { ...attestation, nodeId: 'untrusted-remote' };
const remoteSignature = sign(null, Buffer.from(JSON.stringify(remoteAttestation, Object.keys(remoteAttestation).sort())), privateKey).toString('base64');
assert.throws(() => runtime.registerDistributedWorker({
  nodeId: 'untrusted-remote', endpoint: 'https://remote-worker.local:9010', platform: 'linux', architecture: 'x64', cpuCores: 4, memoryGb: 8, gpuKind: 'NONE', gpuMemoryGb: 0,
  capabilities: ['probe'], installedAdapters: ['PROBE'], cachedModels: [], maxConcurrentJobs: 1, currentJobs: 0, latencyMs: 20, runtimeHash: attestation.runtimeHash,
  attestation: remoteAttestation, signatureBase64: remoteSignature,
}), /DEVICE_KEYED_NO_REMOTE_WORKERS/);

const target = runtime.scheduleDistributedJob({ tenantId: 'tenant-a', capability: 'video-generation', adapterCandidates: ['COGVIDEOX_FUN','LTX_VIDEO'], requiredModel: 'cogvideox-fun', minimumGpuMemoryGb: 16, allowedGpuKinds: ['CUDA'], payload: { prompt: 'proof' } });
assert.equal(target.nodeId, 'gpu-worker-1');
assert.equal(target.adapterId, 'COGVIDEOX_FUN');
assert.equal(target.modelAcquisitionRequired, true);

let attempts = 0;
let acquired = '';
const job = await runtime.executeDistributedJob({ tenantId: 'tenant-a', capability: 'video-generation', adapterCandidates: ['COGVIDEOX_FUN'], requiredModel: 'cogvideox-fun', minimumGpuMemoryGb: 16, allowedGpuKinds: ['CUDA'], maxAttempts: 2, payload: { prompt: 'proof' } }, {
  acquireModel: async (_worker, model) => { acquired = model; },
  execute: async () => { attempts += 1; if (attempts === 1) throw new Error('TRANSIENT'); return { artifact: 'video://proof' }; },
});
assert.equal(acquired, 'cogvideox-fun');
assert.equal(attempts, 2);
assert.equal(job.state, 'COMPLETED');
assert.equal(job.outputHash?.length, 64);
assert.equal(runtime.listDistributedWorkers()[0]?.currentJobs, 0);
assert.ok(runtime.listDistributedWorkers()[0]?.cachedModels.includes('cogvideox-fun'));
const heartbeatAt = new Date().toISOString();
const heartbeatPayload = { at: heartbeatAt, nodeId: 'gpu-worker-1', runtimeHash: attestation.runtimeHash };
const heartbeatSignature = sign(null, Buffer.from(JSON.stringify(heartbeatPayload, Object.keys(heartbeatPayload).sort())), privateKey).toString('base64');
assert.equal(runtime.heartbeatDistributedWorker({ ...heartbeatPayload, signatureBase64: heartbeatSignature }).state, 'ONLINE');

// ── Worker RAM budget report on the signed heartbeat (8 GB leftover: the worker's own ledger) ──────────
const admission = await import('../../server/src/runtime/heavy-job-admission.js');
const report = await import('../../server/src/worker/worker-budget-report.js');
const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
assert.equal(admission.heavyJobAdmissionState().external.length, 0, 'a legacy heartbeat (no admittedJobsJson) reports nothing');
// The worker admits a Blender render through its own ledger; the helper snapshots exactly that ledger.
const lease = await admission.admitHeavyJob({ kind: 'render', estimatedMb: 2900, owner: 'sovereign-worker:blender', lane: 'background', waitDeadlineMs: 2000 });
assert.ok(lease.admitted, 'the worker admitted its render');
const workerJson = report.workerAdmittedJobsJson();
if (lease.admitted) lease.release();
assert.deepEqual(JSON.parse(workerJson), [{ kind: 'render', estimatedMb: 2900, owner: 'sovereign-worker:blender' }], 'the heartbeat snapshot is the worker ledger');
const beat = report.buildSignedWorkerHeartbeat({ nodeId: 'gpu-worker-1', runtimeHash: attestation.runtimeHash, privateKeyPem, admittedJobsJson: workerJson });
runtime.heartbeatDistributedWorker(beat);
const external = admission.heavyJobAdmissionState().external;
assert.equal(external.length, 1, 'the coordinator now counts the worker job in its own budget');
assert.equal(external[0]?.owner, 'external:worker:gpu-worker-1:sovereign-worker:blender');
assert.equal(external[0]?.estimatedMb, 2900);
// Tampering with the report after signing is refused and changes nothing.
assert.throws(() => runtime.heartbeatDistributedWorker({ ...beat, admittedJobsJson: '[]' }), /WORKER_HEARTBEAT_SIGNATURE_INVALID/);
assert.equal(admission.heavyJobAdmissionState().external.length, 1, 'a forged report never clears the budget');
// A correctly signed but malformed report is refused before touching the budget.
const junk = report.buildSignedWorkerHeartbeat({ nodeId: 'gpu-worker-1', runtimeHash: attestation.runtimeHash, privateKeyPem, admittedJobsJson: '[{"kind":"quantum-render","estimatedMb":1}]' });
assert.throws(() => runtime.heartbeatDistributedWorker(junk), /WORKER_BUDGET_REPORT_INVALID/);
assert.equal(admission.heavyJobAdmissionState().external[0]?.estimatedMb, 2900, 'a malformed report changes nothing');
// A plain legacy heartbeat leaves the report in place; the next real report (empty) clears it.
const legacyAt = new Date().toISOString();
const legacy = { at: legacyAt, nodeId: 'gpu-worker-1', runtimeHash: attestation.runtimeHash };
runtime.heartbeatDistributedWorker({ ...legacy, signatureBase64: sign(null, Buffer.from(JSON.stringify(legacy, Object.keys(legacy).sort())), privateKey).toString('base64') });
assert.equal(admission.heavyJobAdmissionState().external.length, 1, 'a legacy heartbeat does not clear an existing report');
runtime.heartbeatDistributedWorker(report.buildSignedWorkerHeartbeat({ nodeId: 'gpu-worker-1', runtimeHash: attestation.runtimeHash, privateKeyPem, admittedJobsJson: '[]' }));
assert.equal(admission.heavyJobAdmissionState().external.length, 0, 'an empty report clears the worker from the budget');
// A report is dropped the moment the worker is recovered as OFFLINE.
runtime.heartbeatDistributedWorker(report.buildSignedWorkerHeartbeat({ nodeId: 'gpu-worker-1', runtimeHash: attestation.runtimeHash, privateKeyPem, admittedJobsJson: workerJson }));
assert.equal(admission.heavyJobAdmissionState().external.length, 1);
// The worker reports on every ledger change (debounced), not only on the 30s beat.
let sends = 0;
const stop = report.reportOnWorkerLedgerChange(() => { sends += 1; }, 20);
const lease2 = await admission.admitHeavyJob({ kind: 'render', estimatedMb: 100, owner: 'sovereign-worker:godot', lane: 'background', waitDeadlineMs: 2000 });
if (lease2.admitted) lease2.release();
await new Promise((r) => setTimeout(r, 60));
stop();
assert.equal(sends, 1, 'admit + release inside the debounce window produce one prompt report');

assert.equal(runtime.recoverDistributedWorkers(-1).offlineWorkers, 1);
assert.equal(admission.heavyJobAdmissionState().external.length, 0, 'an OFFLINE worker leaves the budget immediately');
assert.equal(runtime.listDistributedWorkers()[0]?.state, 'OFFLINE');
assert.equal(runtime.listDistributedJobs('tenant-a').length, 1);
assert.equal(runtime.listDistributedJobs('tenant-b').find((entry) => entry.jobId === job.jobId), undefined);
console.log('DISTRIBUTED_WORKER_RUNTIME PASS · device-keyed (no remote workers), signed heartbeat, worker RAM budget report (signed, validated, cleared, offline-dropped, pushed on ledger change), scheduling, capacity, model acquisition, retry, recovery, tenant ledger, and output hash proven');
}

main().catch((error) => { console.error(error); process.exit(1); });
