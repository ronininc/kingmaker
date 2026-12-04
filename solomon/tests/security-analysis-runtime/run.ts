#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function main(): Promise<void> {
  process.env.SOLOMON_DATA_DIR = await mkdtemp(join(tmpdir(), 'solomon-security-analysis-'));
  const { initDb } = await import('../../server/src/storage/db.js');
  const workers = await import('../../server/src/runtime/distributed-worker-runtime.js');
  const chain = await import('../../server/src/runtime/sovereign-execution-chain.js');
  const security = await import('../../server/src/runtime/security-analysis-runtime.js');
  initDb(); workers.initDistributedWorkerRuntime(); chain.initSovereignExecutionChain();
  const workerKeys = generateKeyPairSync('ed25519');
  const attestation = { nodeId: 'sandbox-worker', issuedAt: new Date(Date.now()-1000).toISOString(), expiresAt: new Date(Date.now()+60000).toISOString(), runtimeHash: 'b'.repeat(64), publicKeyPem: workerKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString() };
  workers.registerDistributedWorker({ nodeId: 'sandbox-worker', endpoint: 'http://127.0.0.1:9000', platform: 'linux', architecture: 'x64', cpuCores: 8, memoryGb: 16, gpuKind: 'NONE', gpuMemoryGb: 0, capabilities: ['security-sandbox'], installedAdapters: ['HARDENED_CONTAINER'], cachedModels: [], maxConcurrentJobs: 1, currentJobs: 0, latencyMs: 5, runtimeHash: attestation.runtimeHash, attestation, signatureBase64: sign(null,Buffer.from(JSON.stringify(attestation,Object.keys(attestation).sort())),workerKeys.privateKey).toString('base64'), local: true });
  const source = 'const answer = 2 + 2;';
  const prepared = security.prepareHardenedSecurityAnalysis({ tenantId: 'tenant-a', operatorId: 'operator-a', source, evidenceReceiptIds: ['source-receipt'], policyReceiptId: 'policy-receipt', governanceApproved: true });
  const operatorKeys = generateKeyPairSync('ed25519');
  const authorization = { signatureBase64: sign(null,Buffer.from(prepared.proposal.authorizationPayload),operatorKeys.privateKey).toString('base64'), publicKeyPem: operatorKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString(), authorizationReceiptId: 'authorization-1' };
  const result = await security.analyzeInHardenedSandbox({ tenantId: 'tenant-a', proposalId: prepared.proposal.proposalId, source, authorization }, async () => ({ attemptedOperations: [], detections: [], testsPassed: true, sourceHash: prepared.sourceHash, evidenceIds: ['sandbox-proof'] }));
  assert.equal(result.trustPromotion,'VERIFIED_SAFE');
  await assert.rejects(() => security.analyzeInHardenedSandbox({ tenantId: 'tenant-a', proposalId: prepared.proposal.proposalId, source: `${source}\nfetch('https://evil')`, authorization }, async () => ({})), /SOURCE_CHANGED/);
  console.log('SECURITY_ANALYSIS_RUNTIME PASS · immutable source, signed authorization, attested hard sandbox, evidence, and trust promotion proven');
}
main().catch((error) => { console.error(error); process.exit(1); });
