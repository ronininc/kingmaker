#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { initMetaGovernanceTestRuntime, bootstrapMetaGovernanceStorage } from '../meta-governance/setup.js';

async function main(): Promise<void> {
  initMetaGovernanceTestRuntime('solomon-connector-storage-governance-');
  await bootstrapMetaGovernanceStorage();
  const storageModule = await import('../../server/src/storage/db.js');
  const connector = await import('../../server/src/connectors/connector-runtime.js');
  const policy = await import('../../server/src/policy/policy-runtime.js');
  const workspace = await import('../../server/src/live_workspace/workspace-stream.js');
  const { ConnectorOAuthRuntime } = await import('../../server/src/runtime/connector-oauth-runtime.js');
  const storage = storageModule.getGovernanceStorage();
  const tenantA = 'connector-governance-a';
  const tenantB = 'connector-governance-b';

  workspace.initWorkspaceStreamStorage();
  policy.initPolicyRuntimeStorage();
  connector.initConnectorRuntimeStorage();
  connector.installReferenceConnectors();
  connector.configureConnector({ tenantId: tenantA, connectorId: 'filesystem', auth_type: 'None', settings: { paths: ['/tmp/a'] } });
  connector.configureConnector({ tenantId: tenantB, connectorId: 'filesystem', auth_type: 'None', settings: { paths: ['/tmp/b'] } });
  const configureEvents = storage.read('connectorStorageProof.configureEvents', (database) => database.prepare(`
    SELECT tenantId, operation, entityId FROM governed_mutation_events
    WHERE operation = 'connectorRuntime.configure' AND tenantId IN (?, ?)
    ORDER BY tenantId
  `).all(tenantA, tenantB)) as Array<{ tenantId: string; operation: string; entityId: string }>;
  assert.deepEqual(configureEvents.map((event) => event.tenantId), [tenantA, tenantB]);
  assert.deepEqual((connector.getConnectorConfiguration(tenantA, 'filesystem').settings as any).paths, ['/tmp/a']);
  assert.deepEqual((connector.getConnectorConfiguration(tenantB, 'filesystem').settings as any).paths, ['/tmp/b']);
  console.log('PASS CSG-01 connector configuration writes are governed, tenant-attributed, and tenant-isolated');

  const credentialReference = 'sealed:connector-governance-a/filesystem:credential';
  connector.storeConnectorCredential({ tenantId: tenantA, connectorId: 'filesystem', credentialRef: credentialReference, authType: 'LocalCredentials' });
  const credentialAudit = storage.read('connectorStorageProof.credentialAudit', (database) => database.prepare(`
    SELECT payloadJson FROM governed_mutation_events
    WHERE tenantId = ? AND operation = 'connectorRuntime.storeCredentialReference'
    ORDER BY sequence DESC LIMIT 1
  `).get(tenantA)) as { payloadJson: string } | undefined;
  assert.ok(credentialAudit);
  assert.equal(credentialAudit.payloadJson.includes(credentialReference), false);
  assert.equal(storageModule.verifyAuditChain(tenantA).valid, true);
  console.log('PASS CSG-02 connector audit payloads omit credential references and retain a valid hash/Merkle chain');

  const rollbackTenant = 'connector-governance-rollback';
  policy.assignRole({ tenantId: rollbackTenant, userId: 'operator', role: 'Operator' });
  storage.write('connectorStorageProof.installRollbackTrigger', (database) => {
    database.exec(`CREATE TRIGGER connector_audit_rollback_proof BEFORE INSERT ON connector_audits
      WHEN NEW.tenantId = 'connector-governance-rollback'
      BEGIN SELECT RAISE(ABORT, 'forced connector audit failure'); END;`);
  });
  try {
    await assert.rejects(
      connector.executeConnectorOperation({ tenantId: rollbackTenant, userId: 'operator', connectorId: 'filesystem', operationId: 'filesystem_execute', approvalState: 'pending' }),
      /FAIL_CLOSED: Governed mutation "connectorRuntime\.persistExecution" failed/,
    );
  } finally {
    storage.write('connectorStorageProof.removeRollbackTrigger', (database) => {
      database.exec('DROP TRIGGER IF EXISTS connector_audit_rollback_proof');
    });
  }
  const rolledBack = storage.read('connectorStorageProof.rollbackRows', (database) => ({
    executions: Number((database.prepare('SELECT COUNT(*) AS count FROM connector_executions WHERE tenantId = ?').get(rollbackTenant) as { count: number }).count),
    audits: Number((database.prepare('SELECT COUNT(*) AS count FROM connector_audits WHERE tenantId = ?').get(rollbackTenant) as { count: number }).count),
    mutationEvents: Number((database.prepare("SELECT COUNT(*) AS count FROM governed_mutation_events WHERE tenantId = ? AND operation = 'connectorRuntime.persistExecution'").get(rollbackTenant) as { count: number }).count),
  }));
  assert.deepEqual(rolledBack, { executions: 0, audits: 0, mutationEvents: 0 });
  console.log('PASS CSG-03 connector execution, audit row, and governance receipt roll back atomically on persistence failure');

  const oauth = new ConnectorOAuthRuntime(async () => { throw new Error('transport must not run'); });
  oauth.status(tenantA);
  oauth.status(tenantA);
  const oauthInitializations = storage.read('connectorStorageProof.oauthInitialization', (database) => Number((database.prepare(`
    SELECT COUNT(*) AS count FROM governed_mutation_events WHERE operation = 'connectorOAuth.initialize'
  `).get() as { count: number }).count));
  assert.equal(oauthInitializations, 1);
  console.log('PASS CSG-04 OAuth schema initialization is governed and idempotent per runtime instance');

  const scan = spawnSync(process.execPath, ['scripts/solomon-storage-governance-scan.mjs'], { cwd: process.cwd(), encoding: 'utf8' });
  assert.equal(scan.status, 0, scan.stderr);
  const scanReport = JSON.parse(scan.stdout) as { unauthorizedDirectMutationFiles: string[] };
  const connectorSlice = [
    'server/src/connectors/connector-runtime.ts',
    'server/src/runtime/connector-oauth-runtime.ts',
    'server/src/runtime/capability-skill-registry.ts',
    'server/src/runtime/capability-skill-executor.ts',
  ];
  assert.equal(connectorSlice.some((file) => scanReport.unauthorizedDirectMutationFiles.includes(file)), false);
  assert.ok(scanReport.unauthorizedDirectMutationFiles.length <= 17);
  console.log(`PASS CSG-05 connector storage slice has zero unauthorized mutation paths and total storage debt is reduced to ${scanReport.unauthorizedDirectMutationFiles.length}`);

  const proofPath = join(process.cwd(), '.test-runtime', 'proofs', 'connector-storage-governance-proof.json');
  mkdirSync(dirname(proofPath), { recursive: true });
  writeFileSync(proofPath, `${JSON.stringify({
    status: 'CONNECTOR_STORAGE_GOVERNANCE_PASS',
    passed: 5,
    connectorSliceUnauthorizedMutationFiles: [],
    remainingUnauthorizedDirectMutationFiles: scanReport.unauthorizedDirectMutationFiles,
    remainingUnauthorizedDirectMutationFileCount: scanReport.unauthorizedDirectMutationFiles.length,
    executionAuditAtomicRollbackVerified: true,
    credentialReferenceExcludedFromGovernancePayload: true,
  }, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({ status: 'CONNECTOR_STORAGE_GOVERNANCE_PASS', passed: 5, remaining: scanReport.unauthorizedDirectMutationFiles.length }));
}

main().catch((error) => { console.error(error); process.exit(1); });
