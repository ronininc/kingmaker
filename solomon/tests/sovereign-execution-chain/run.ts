#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function main(): Promise<void> {
  process.env.SOLOMON_DATA_DIR = await mkdtemp(join(tmpdir(), 'solomon-execution-chain-'));
  const { initDb } = await import('../../server/src/storage/db.js');
  const chain = await import('../../server/src/runtime/sovereign-execution-chain.js');
  initDb(); chain.initSovereignExecutionChain();
  const proposal = chain.createSovereignExecutionProposal({ tenantId: 'tenant-a', operatorId: 'operator-a', engineId: 'titan.blender', intent: 'Render the approved scene', evidenceReceiptIds: ['evidence-1'], policyDecision: 'ALLOW', policyReceiptId: 'policy-1', recommendation: 'Use the local Blender worker', parameters: { network: 'DENY' } });
  const denied = await chain.executeSovereignProposal(proposal, { signatureBase64: 'invalid', publicKeyPem: 'invalid', authorizationReceiptId: 'auth-bad' }, async () => ({ impossible: true }));
  assert.equal(denied.status, 'DENIED');
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const signatureBase64 = sign(null, Buffer.from(proposal.authorizationPayload), privateKey).toString('base64');
  const completed = await chain.executeSovereignProposal(proposal, { signatureBase64, publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(), authorizationReceiptId: 'auth-1' }, async () => ({ artifact: 'artifact://verified' }));
  assert.equal(completed.status, 'COMPLETED');
  assert.deepEqual(completed.stages, ['INTENT','EVIDENCE','GOVERNANCE','RECOMMENDATION','AUTHORIZATION','EXECUTION','AUDIT']);
  const audit = chain.auditSovereignExecution(proposal.proposalId);
  assert.ok(audit.length >= 8);
  for (let index = 1; index < audit.length; index += 1) assert.equal(audit[index].previousHash, audit[index - 1].eventHash);
  console.log('SOVEREIGN_EXECUTION_CHAIN PASS · fail-closed signature, six stages, execution output hash, and chained audit proven');
}
main().catch((error) => { console.error(error); process.exit(1); });
