#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { bootstrapMetaGovernanceStorage, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

async function main(): Promise<void> {
  initMetaGovernanceTestRuntime('solomon-recovery-qualification-');
  await bootstrapMetaGovernanceStorage();
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  createTenant('recovery-tenant', 'Recovery Tenant');
  createTenant('other-tenant', 'Other Tenant');

  const distribution = await import('../../server/src/runtime/distribution-layer.js');
  const recovery = await import('../../server/src/runtime/operational-recovery.js');
  const { getGovernanceStorage } = await import('../../server/src/storage/db.js');
  const storage = getGovernanceStorage();
  distribution.upsertClientConfiguration({
    clientId: 'recovery-client',
    displayName: 'Recovery Client',
    tenantId: 'recovery-tenant',
  });

  const privateRationale = 'Private operator rationale for the bounded recovery objectives.';
  const policy = recovery.approveRecoveryObjectives({
    tenantId: 'recovery-tenant',
    clientId: 'recovery-client',
    environment: 'TEST',
    rpoSeconds: 1,
    rtoSeconds: 60,
    approvedBy: 'root-recovery-operator',
    authorityRole: 'ROOT',
    rationale: privateRationale,
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1_000).toISOString(),
  });
  assert.equal(policy.signatureVerified, true);
  const policyPersistence = storage.read('recoveryQualification.policyPrivacy', (db) => ({
    policy: db.prepare('SELECT * FROM recovery_objective_policies WHERE id=?').get(policy.id) as Record<string, unknown>,
    receipt: db.prepare(`SELECT payloadJson FROM governed_mutation_events
      WHERE eventId=?`).get(policy.auditEventId) as { payloadJson: string },
  }));
  assert.equal(JSON.stringify(policyPersistence).includes(privateRationale), false);
  assert.equal(policyPersistence.receipt.payloadJson.includes(policy.approvalReasonDigest), true);
  console.log('PASS RQ-01 recovery objectives are ROOT-signed, tenant/client scoped, and persist without raw rationale');

  await assert.rejects(async () => recovery.approveRecoveryObjectives({
    tenantId: 'other-tenant',
    clientId: 'recovery-client',
    environment: 'TEST',
    rpoSeconds: 60,
    rtoSeconds: 60,
    approvedBy: 'root-recovery-operator',
    authorityRole: 'ROOT',
    rationale: 'Attempt to approve a client owned by another tenant.',
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1_000).toISOString(),
  }), /client is not bound to this tenant/);
  assert.throws(() => recovery.approveRecoveryObjectives({
    tenantId: 'recovery-tenant',
    clientId: 'recovery-client',
    environment: 'TEST',
    rpoSeconds: 60,
    rtoSeconds: 60,
    approvedBy: 'non-root-operator',
    authorityRole: 'OPERATOR',
    rationale: 'A non-root role must not approve recovery objectives.',
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1_000).toISOString(),
  }), /require ROOT authority/);
  console.log('PASS RQ-02 cross-tenant and non-ROOT recovery objective approvals fail closed before signing or persistence');

  const signatureBeforeTamper = storage.read('recoveryQualification.signatureBeforeTamper', (db) => (
    db.prepare('SELECT approvalSignature FROM recovery_objective_policies WHERE id=?').get(policy.id) as { approvalSignature: string }
  )).approvalSignature;
  storage.write('recoveryQualification.tamperSignature', (db) => {
    db.prepare('UPDATE recovery_objective_policies SET approvalSignature=? WHERE id=?').run('forged-signature', policy.id);
  });
  const preTamperDrills = storage.read('recoveryQualification.preTamperDrills', (db) => (
    Number((db.prepare('SELECT COUNT(*) AS count FROM recovery_qualification_drills').get() as { count: number }).count)
  ));
  assert.throws(() => recovery.runRecoveryQualificationDrill({
    tenantId: 'recovery-tenant', clientId: 'recovery-client', environment: 'TEST',
    backupId: 'not-reached', requestedBy: 'root-recovery-operator', authorityRole: 'ROOT',
  }), /approval signature is invalid/);
  assert.equal(storage.read('recoveryQualification.noTamperedDrill', (db) => (
    Number((db.prepare('SELECT COUNT(*) AS count FROM recovery_qualification_drills').get() as { count: number }).count)
  )), preTamperDrills);
  storage.write('recoveryQualification.restoreSignature', (db) => {
    db.prepare('UPDATE recovery_objective_policies SET approvalSignature=? WHERE id=?').run(signatureBeforeTamper, policy.id);
  });
  console.log('PASS RQ-03 forged or altered objective approvals cannot authorize a restore drill');

  const markerPath = join(process.env.SOLOMON_DATA_DIR as string, 'recovery-objective-marker.txt');
  writeFileSync(markerPath, 'captured-before-backup', 'utf8');
  const backup = distribution.createClientSafeBackup({ clientId: 'recovery-client' });
  writeFileSync(markerPath, 'changed-after-backup', 'utf8');
  const qualified = recovery.runRecoveryQualificationDrill({
    tenantId: 'recovery-tenant', clientId: 'recovery-client', environment: 'TEST',
    backupId: backup.backupId, requestedBy: 'root-recovery-operator', authorityRole: 'ROOT',
  });
  assert.equal(qualified.status, 'QUALIFIED');
  assert.equal(qualified.integrityVerified, true);
  assert.ok(qualified.restoreTargetPath);
  assert.equal(readFileSync(join(qualified.restoreTargetPath, 'data', 'recovery-objective-marker.txt'), 'utf8'), 'captured-before-backup');
  const qualifiedPersistence = storage.read('recoveryQualification.qualifiedPrivacy', (db) => ({
    row: db.prepare('SELECT * FROM recovery_qualification_drills WHERE id=?').get(qualified.id) as Record<string, unknown>,
    receipt: db.prepare('SELECT payloadJson FROM governed_mutation_events WHERE eventId=?').get(qualified.auditEventId) as { payloadJson: string },
  }));
  assert.equal(JSON.stringify(qualifiedPersistence).includes(qualified.restoreTargetPath), false);
  assert.equal(qualified.restoreDurationMs <= policy.rtoSeconds * 1_000, true);
  assert.equal(qualified.backupAgeMs <= policy.rpoSeconds * 1_000, true);
  console.log('PASS RQ-04 a real confined restore must meet signed RPO/RTO objectives and stores only path digests');

  const corruptBackup = distribution.createClientSafeBackup({ clientId: 'recovery-client' });
  writeFileSync(join(corruptBackup.backupPath, 'data', 'recovery-objective-marker.txt'), 'tampered-backup', 'utf8');
  const corruptResult = recovery.runRecoveryQualificationDrill({
    tenantId: 'recovery-tenant', clientId: 'recovery-client', environment: 'TEST',
    backupId: corruptBackup.backupId, requestedBy: 'root-recovery-operator', authorityRole: 'ROOT',
  });
  assert.equal(corruptResult.status, 'BLOCKED');
  assert.deepEqual(corruptResult.blockerCodes, ['BACKUP_INTEGRITY_INVALID']);
  assert.equal(corruptResult.integrityVerified, false);
  assert.equal(corruptResult.restoreTargetPath, null);
  const manifestTamperBackup = distribution.createClientSafeBackup({ clientId: 'recovery-client' });
  const tamperedManifest = JSON.parse(readFileSync(manifestTamperBackup.manifestPath, 'utf8')) as Record<string, unknown>;
  tamperedManifest.createdAt = new Date(Date.now() - 24 * 60 * 60 * 1_000).toISOString();
  writeFileSync(manifestTamperBackup.manifestPath, `${JSON.stringify(tamperedManifest, null, 2)}\n`, 'utf8');
  const manifestTamperResult = recovery.runRecoveryQualificationDrill({
    tenantId: 'recovery-tenant', clientId: 'recovery-client', environment: 'TEST',
    backupId: manifestTamperBackup.backupId, requestedBy: 'root-recovery-operator', authorityRole: 'ROOT',
  });
  assert.equal(manifestTamperResult.status, 'BLOCKED');
  assert.deepEqual(manifestTamperResult.blockerCodes, ['BACKUP_INTEGRITY_INVALID']);
  console.log('PASS RQ-05 corrupt backup content or manifest metadata fails integrity verification and persists a truthful blocked drill');

  const staleBackup = distribution.createClientSafeBackup({ clientId: 'recovery-client' });
  await new Promise((resolve) => setTimeout(resolve, 1_100));
  const targetsBeforeStale = readdirSync(distribution.getDistributionRestoreRoot()).length;
  const staleResult = recovery.runRecoveryQualificationDrill({
    tenantId: 'recovery-tenant', clientId: 'recovery-client', environment: 'TEST',
    backupId: staleBackup.backupId, requestedBy: 'root-recovery-operator', authorityRole: 'ROOT',
  });
  assert.equal(staleResult.status, 'BLOCKED');
  assert.deepEqual(staleResult.blockerCodes, ['RPO_OBJECTIVE_MISSED']);
  assert.equal(staleResult.restoreDurationMs, 0);
  assert.equal(readdirSync(distribution.getDistributionRestoreRoot()).length, targetsBeforeStale);
  console.log('PASS RQ-06 stale backups miss RPO before filesystem restore work begins');

  const rollbackBackup = distribution.createClientSafeBackup({ clientId: 'recovery-client' });
  const escapedBackupId = rollbackBackup.backupId.replaceAll("'", "''");
  storage.write('recoveryQualification.installRollbackProof', (db) => db.exec(`CREATE TRIGGER recovery_qualification_rollback_proof
    BEFORE INSERT ON recovery_qualification_drills WHEN NEW.backupId='${escapedBackupId}'
    BEGIN SELECT RAISE(ABORT, 'forced recovery qualification persistence failure'); END;`));
  const restoreTargetsBeforeRollback = readdirSync(distribution.getDistributionRestoreRoot()).sort();
  const receiptCountBeforeRollback = storage.read('recoveryQualification.receiptBeforeRollback', (db) => (
    Number((db.prepare("SELECT COUNT(*) AS count FROM governed_mutation_events WHERE operation='operationalRecovery.recordDrill'").get() as { count: number }).count)
  ));
  try {
    assert.throws(() => recovery.runRecoveryQualificationDrill({
      tenantId: 'recovery-tenant', clientId: 'recovery-client', environment: 'TEST',
      backupId: rollbackBackup.backupId, requestedBy: 'root-recovery-operator', authorityRole: 'ROOT',
    }), /forced recovery qualification persistence failure/);
  } finally {
    storage.write('recoveryQualification.removeRollbackProof', (db) => db.exec('DROP TRIGGER IF EXISTS recovery_qualification_rollback_proof'));
  }
  assert.deepEqual(readdirSync(distribution.getDistributionRestoreRoot()).sort(), restoreTargetsBeforeRollback);
  assert.equal(storage.read('recoveryQualification.receiptAfterRollback', (db) => (
    Number((db.prepare("SELECT COUNT(*) AS count FROM governed_mutation_events WHERE operation='operationalRecovery.recordDrill'").get() as { count: number }).count)
  )), receiptCountBeforeRollback);
  assert.equal(storage.read('recoveryQualification.rowAfterRollback', (db) => (
    Number((db.prepare('SELECT COUNT(*) AS count FROM recovery_qualification_drills WHERE backupId=?').get(rollbackBackup.backupId) as { count: number }).count)
  )), 0);
  console.log('PASS RQ-07 failed qualification persistence rolls back its receipt and removes the unreceipted restore target');

  const testStatus = recovery.getRecoveryQualificationStatus({
    tenantId: 'recovery-tenant', clientId: 'recovery-client', environment: 'TEST',
  });
  assert.equal(testStatus.productionRecoveryObjectivesApproved, false);
  assert.equal(testStatus.productionRecoveryQualified, false);
  assert.equal(testStatus.disclosure.includes('cannot approve production'), true);
  const proofPath = join(process.cwd(), '.test-runtime', 'proofs', 'recovery-qualification-proof.json');
  mkdirSync(dirname(proofPath), { recursive: true });
  writeFileSync(proofPath, `${JSON.stringify({
    status: 'RECOVERY_QUALIFICATION_PROOF_PASS',
    signedObjectiveMechanismProven: true,
    tenantClientBindingProven: true,
    realRestoreIntegrityProven: true,
    rpoEnforcementProven: true,
    rtoMeasurementProven: true,
    atomicQualificationReceiptProven: true,
    productionRecoveryObjectivesApproved: false,
    productionRecoveryQualified: false,
    disclosure: 'A bounded TEST policy proves the qualification mechanism only. No production recovery objective has been approved by the operator.',
  }, null, 2)}\n`, 'utf8');
  assert.equal(existsSync(proofPath), true);
  console.log('PASS RQ-08 bounded proof remains non-production and cannot self-approve production recovery objectives');
  console.log(JSON.stringify({ status: 'RECOVERY_QUALIFICATION_PROOF_PASS', passed: 8, productionRecoveryQualified: false }));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
