#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { initMetaGovernanceTestRuntime, bootstrapMetaGovernanceStorage } from '../meta-governance/setup.js';

const sha = (value: string) => createHash('sha256').update(value).digest('hex');

async function main(): Promise<void> {
  initMetaGovernanceTestRuntime('solomon-financial-mission-storage-governance-');
  await bootstrapMetaGovernanceStorage();
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  for (const [id, name] of [
    ['processor-governance', 'Processor Governance'],
    ['processor-rollback', 'Processor Rollback'],
    ['workflow-governance', 'Workflow Governance'],
    ['workflow-target', 'Workflow Collision Target'],
    ['workflow-other', 'Workflow Collision Owner'],
  ]) createTenant(id, name);
  const { getGovernanceStorage } = await import('../../server/src/storage/db.js');
  const storage = getGovernanceStorage();
  const processor = await import('../../server/src/runtime/processor-sandbox.js');
  const workflow = await import('../../server/src/runtime/merchant-workflow.js');
  const twin = await import('../../server/src/runtime/merchant-twin.js');

  const rollbackSecret = 'processor-rollback-secret-material-at-least-32-bytes';
  storage.write('financialMissionProof.installProcessorRegistrationRollback', (db) => db.exec(`
    CREATE TRIGGER financial_mission_processor_registration_rollback
    BEFORE INSERT ON processor_sandbox_contracts
    WHEN NEW.tenantId = 'processor-rollback'
    BEGIN SELECT RAISE(ABORT, 'forced processor contract failure'); END;
  `));
  try {
    assert.throws(() => processor.registerProcessorSandboxContract('processor-rollback', {
      provider: 'testing-company', allowedEvents: ['payment.authorized'], allowedCurrencies: ['USD'],
      maxAmountMinor: 50_000, webhookSecret: rollbackSecret,
    }), /FAIL_CLOSED: Governed mutation "processorSandbox\.registerContract" failed/);
  } finally {
    storage.write('financialMissionProof.removeProcessorRegistrationRollback', (db) => db.exec('DROP TRIGGER IF EXISTS financial_mission_processor_registration_rollback'));
  }
  const registrationRollback = storage.read('financialMissionProof.processorRegistrationRollback', (db) => ({
    contracts: Number((db.prepare('SELECT COUNT(*) AS count FROM processor_sandbox_contracts WHERE tenantId = ?').get('processor-rollback') as { count: number }).count),
    secrets: Number((db.prepare('SELECT COUNT(*) AS count FROM sealed_secrets WHERE scope = ?').get('processor-sandbox/processor-rollback/testing-company') as { count: number }).count),
    accessEvents: Number((db.prepare('SELECT COUNT(*) AS count FROM meta_secret_access_events WHERE secretPath = ?').get('processor-sandbox/processor-rollback/testing-company/webhook') as { count: number }).count),
    receipts: Number((db.prepare("SELECT COUNT(*) AS count FROM governed_mutation_events WHERE tenantId = ? AND operation = 'processorSandbox.registerContract'").get('processor-rollback') as { count: number }).count),
  }));
  assert.deepEqual(registrationRollback, { contracts: 0, secrets: 0, accessEvents: 0, receipts: 0 });
  console.log('PASS FMSG-01 processor contract, sealed authority, access audit, and governance receipt roll back together');

  const processorSecret = 'processor-private-secret-material-at-least-32-bytes';
  processor.registerProcessorSandboxContract('processor-governance', {
    provider: 'testing-company', allowedEvents: ['payment.authorized'], allowedCurrencies: ['USD'],
    maxAmountMinor: 100_000, webhookSecret: processorSecret,
  });
  const processorReceipt = storage.read('financialMissionProof.processorReceipt', (db) => db.prepare(`SELECT payloadJson
    FROM governed_mutation_events WHERE tenantId = ? AND operation = 'processorSandbox.registerContract'
    ORDER BY sequence DESC LIMIT 1`).get('processor-governance') as { payloadJson: string });
  assert.equal(processorReceipt.payloadJson.includes(processorSecret), false);
  storage.write('financialMissionProof.installProcessorSuspensionRollback', (db) => db.exec(`
    CREATE TRIGGER financial_mission_processor_suspension_rollback
    BEFORE UPDATE OF status ON processor_sandbox_contracts
    WHEN OLD.tenantId = 'processor-governance'
    BEGIN SELECT RAISE(ABORT, 'forced processor suspension failure'); END;
  `));
  try {
    assert.throws(() => processor.suspendProcessorSandboxContract('processor-governance', 'testing-company', 'private outage reason'), /FAIL_CLOSED: Governed mutation "processorSandbox\.suspendContract" failed/);
  } finally {
    storage.write('financialMissionProof.removeProcessorSuspensionRollback', (db) => db.exec('DROP TRIGGER IF EXISTS financial_mission_processor_suspension_rollback'));
  }
  const suspensionRollback = storage.read('financialMissionProof.processorSuspensionRollback', (db) => ({
    status: (db.prepare('SELECT status FROM processor_sandbox_contracts WHERE tenantId = ? AND provider = ?').get('processor-governance', 'testing-company') as { status: string }).status,
    activeSecrets: Number((db.prepare('SELECT COUNT(*) AS count FROM sealed_secrets WHERE scope = ? AND revokedAt IS NULL').get('processor-sandbox/processor-governance/testing-company') as { count: number }).count),
    receipts: Number((db.prepare("SELECT COUNT(*) AS count FROM governed_mutation_events WHERE tenantId = ? AND operation = 'processorSandbox.suspendContract'").get('processor-governance') as { count: number }).count),
  }));
  assert.deepEqual(suspensionRollback, { status: 'ACTIVE_SANDBOX', activeSecrets: 1, receipts: 0 });
  console.log('PASS FMSG-02 processor registration receipts omit secret material and failed suspension cannot revoke authority');

  twin.saveMerchantTwin('workflow-governance', { merchantName: 'Governed Merchant', businessType: 'payments', operationalGoal: 'prove governed workflow persistence', decisionOwner: 'operator', successMetric: 'atomic checkpoints' });
  const privateObjective = 'private merchant qualification objective';
  const created = workflow.createMerchantWorkflow({
    tenantId: 'workflow-governance', idempotencyKey: 'workflow-proof', objective: privateObjective,
    steps: [{ stepId: 'verify', label: 'Verify private evidence', engine: 'truth-envelope', approvalRequired: false }],
  });
  const workflowReceipt = storage.read('financialMissionProof.workflowReceipt', (db) => db.prepare(`SELECT payloadJson
    FROM governed_mutation_events WHERE tenantId = ? AND operation = 'merchantWorkflow.create'
    ORDER BY sequence DESC LIMIT 1`).get('workflow-governance') as { payloadJson: string });
  assert.equal(workflowReceipt.payloadJson.includes(privateObjective), false);
  storage.write('financialMissionProof.installWorkflowRollback', (db) => db.exec(`
    CREATE TRIGGER financial_mission_workflow_rollback
    BEFORE INSERT ON merchant_workflow_checkpoints
    WHEN NEW.tenantId = 'workflow-governance'
    BEGIN SELECT RAISE(ABORT, 'forced merchant checkpoint failure'); END;
  `));
  try {
    assert.throws(() => workflow.checkpointMerchantWorkflow({
      tenantId: 'workflow-governance', workflowId: created.workflowId, stepId: 'verify', status: 'COMPLETED',
      evidenceRef: 'private-evidence://proof', summary: 'private checkpoint summary',
    }), /FAIL_CLOSED: Governed mutation "merchantWorkflow\.checkpoint" failed/);
  } finally {
    storage.write('financialMissionProof.removeWorkflowRollback', (db) => db.exec('DROP TRIGGER IF EXISTS financial_mission_workflow_rollback'));
  }
  const workflowRollback = storage.read('financialMissionProof.workflowRollback', (db) => {
    const row = db.prepare('SELECT state, currentStepIndex FROM merchant_workflows WHERE tenantId = ? AND id = ?').get('workflow-governance', created.workflowId) as { state: string; currentStepIndex: number };
    return {
      row: { state: row.state, currentStepIndex: row.currentStepIndex },
      checkpoints: Number((db.prepare('SELECT COUNT(*) AS count FROM merchant_workflow_checkpoints WHERE tenantId = ? AND workflowId = ?').get('workflow-governance', created.workflowId) as { count: number }).count),
      checkpointReceipts: Number((db.prepare("SELECT COUNT(*) AS count FROM governed_mutation_events WHERE tenantId = ? AND operation = 'merchantWorkflow.checkpoint'").get('workflow-governance') as { count: number }).count),
    };
  });
  assert.deepEqual(workflowRollback, { row: { state: 'IN_PROGRESS', currentStepIndex: 0 }, checkpoints: 0, checkpointReceipts: 0 });
  console.log('PASS FMSG-03 merchant checkpoint, workflow state, and governance receipt are one atomic mutation');

  twin.saveMerchantTwin('workflow-target', { merchantName: 'Collision Target', businessType: 'payments', operationalGoal: 'reject id takeover', decisionOwner: 'operator', successMetric: 'tenant binding' });
  const collisionKey = 'collision-key';
  const collisionId = `mwf_${sha(`workflow-target:${collisionKey}`).slice(0, 24)}`;
  storage.write('financialMissionProof.seedWorkflowCollision', (db) => db.prepare(`INSERT INTO merchant_workflows
    (id, tenantId, idempotencyKey, objective, state, stepsJson, currentStepIndex, createdAt, updatedAt)
    VALUES (?, ?, ?, ?, 'IN_PROGRESS', ?, 0, ?, ?)`).run(
      collisionId, 'workflow-other', 'other-key', 'other objective', JSON.stringify([{ stepId: 'other', label: 'Other', engine: 'other', approvalRequired: false }]), new Date().toISOString(), new Date().toISOString(),
    ));
  assert.throws(() => workflow.createMerchantWorkflow({
    tenantId: 'workflow-target', idempotencyKey: collisionKey, objective: 'target objective',
    steps: [{ stepId: 'target', label: 'Target', engine: 'truth-envelope', approvalRequired: false }],
  }), /TENANT_ENTITY_ID_COLLISION/);
  console.log('PASS FMSG-04 merchant workflow identities cannot be claimed across tenants');

  const missionRoot = mkdtempSync(join(tmpdir(), 'solomon-financial-mission-proof-'));
  const missionPath = join(missionRoot, 'mission-runtime.db');
  const { MissionRuntimeSessionStore } = await import('../../server/src/runtime/mission-runtime-session-store.js');
  const mission = new MissionRuntimeSessionStore(missionPath, 'financial-mission-process');
  const privateGoal = 'private mission goal that must not enter governance receipts';
  const createdAt = new Date().toISOString();
  mission.create({ tenantId: 'mission-a', sessionId: 'mission-shared-id', createdAt, updatedAt: createdAt, state: { currentPhase: 'planning', goal: privateGoal }, eventLog: [], narrationQueue: [] });
  assert.throws(() => mission.create({ tenantId: 'mission-b', sessionId: 'mission-shared-id', createdAt, updatedAt: createdAt, state: { currentPhase: 'planning' }, eventLog: [], narrationQueue: [] }), /TENANT_ENTITY_ID_COLLISION/);
  const privateOperation = 'terminal:private-financial-reconciliation';
  assert.equal(mission.reserveApproval({ tenantId: 'mission-a', sessionId: 'mission-shared-id', approvalId: 'approval-private', approvalEpoch: 0, operation: privateOperation, requestDigest: 'private-request-digest' }).allowed, true);
  const missionInspector = new DatabaseSync(missionPath);
  missionInspector.exec(`CREATE TRIGGER financial_mission_session_rollback
    BEFORE UPDATE OF snapshotJson ON mission_runtime_sessions
    WHEN NEW.tenantId = 'mission-a'
    BEGIN SELECT RAISE(ABORT, 'forced mission update failure'); END;`);
  try {
    assert.throws(() => mission.update('mission-a', 'mission-shared-id', (session) => ({ ...session, state: { ...session.state, currentPhase: 'executing' } })), /FAIL_CLOSED: Isolated governed mutation "missionRuntime\.updateSession" failed/);
  } finally {
    missionInspector.exec('DROP TRIGGER IF EXISTS financial_mission_session_rollback');
  }
  const missionRows = missionInspector.prepare(`SELECT tenantId, operation, payloadJson, prevHash, newHash, merkleRoot
    FROM governed_mutation_events ORDER BY sequence`).all() as Array<{ tenantId: string; operation: string; payloadJson: string; prevHash: string; newHash: string; merkleRoot: string }>;
  const missionTenantRows = missionRows.filter((row) => row.tenantId === 'mission-a');
  assert.ok(missionTenantRows.length >= 2);
  assert.equal(missionRows.some((row) => row.payloadJson.includes(privateGoal) || row.payloadJson.includes(privateOperation)), false);
  assert.equal(missionRows.some((row) => row.tenantId === 'mission-b' && row.operation === 'missionRuntime.createSession'), false);
  assert.equal(missionRows.some((row) => row.tenantId === 'mission-a' && row.operation === 'missionRuntime.updateSession'), false);
  for (let index = 0; index < missionTenantRows.length; index += 1) assert.equal(missionTenantRows[index]!.prevHash, index ? missionTenantRows[index - 1]!.newHash : '0'.repeat(64));
  const missionState = missionInspector.prepare('SELECT revision, snapshotJson FROM mission_runtime_sessions WHERE tenantId = ? AND sessionId = ?').get('mission-a', 'mission-shared-id') as { revision: number; snapshotJson: string };
  assert.equal(missionState.revision, 1);
  assert.equal(JSON.parse(missionState.snapshotJson).state.currentPhase, 'planning');
  const merkleState = missionInspector.prepare('SELECT merkleRoot, eventCount FROM governed_merkle_state WHERE tenantId = ?').get('mission-a') as { merkleRoot: string; eventCount: number };
  assert.equal(merkleState.merkleRoot, missionTenantRows.at(-1)!.merkleRoot);
  assert.equal(merkleState.eventCount, missionTenantRows.length);
  missionInspector.close();
  mission.close();
  rmSync(missionRoot, { recursive: true, force: true });
  console.log('PASS FMSG-05 isolated mission persistence rejects tenant takeover, omits raw inputs, chains receipts, and rolls back atomically');

  const scan = spawnSync(process.execPath, ['scripts/solomon-storage-governance-scan.mjs'], { cwd: process.cwd(), encoding: 'utf8' });
  assert.equal(scan.status, 0, scan.stderr);
  const scanReport = JSON.parse(scan.stdout) as { unauthorizedDirectMutationFiles: string[] };
  const slice = [
    'server/src/runtime/processor-sandbox.ts',
    'server/src/runtime/merchant-workflow.ts',
    'server/src/runtime/mission-runtime-session-store.ts',
  ];
  assert.equal(slice.some((file) => scanReport.unauthorizedDirectMutationFiles.includes(file)), false);
  assert.ok(scanReport.unauthorizedDirectMutationFiles.length <= 6);
  console.log(`PASS FMSG-06 financial/mission storage slice has zero unauthorized mutation paths and total storage debt is reduced to ${scanReport.unauthorizedDirectMutationFiles.length}`);

  const proofPath = join(process.cwd(), '.test-runtime', 'proofs', 'financial-mission-storage-governance-proof.json');
  mkdirSync(dirname(proofPath), { recursive: true });
  writeFileSync(proofPath, `${JSON.stringify({
    status: 'FINANCIAL_MISSION_STORAGE_GOVERNANCE_PASS', passed: 6,
    sliceUnauthorizedMutationFiles: [],
    remainingUnauthorizedDirectMutationFiles: scanReport.unauthorizedDirectMutationFiles,
    remainingUnauthorizedDirectMutationFileCount: scanReport.unauthorizedDirectMutationFiles.length,
    processorAuthorityAtomicRollbackVerified: true,
    merchantCheckpointAtomicRollbackVerified: true,
    missionTenantIdentityCollisionRejected: true,
    missionAtomicRollbackVerified: true,
    rawSecretObjectiveMissionAndOperationReceiptExclusionVerified: true,
  }, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({ status: 'FINANCIAL_MISSION_STORAGE_GOVERNANCE_PASS', passed: 6, remaining: scanReport.unauthorizedDirectMutationFiles.length }));
}

main().catch((error) => { console.error(error); process.exit(1); });
