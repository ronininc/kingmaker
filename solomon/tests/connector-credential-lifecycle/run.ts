#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { initMetaGovernanceTestRuntime, bootstrapMetaGovernanceStorage } from '../meta-governance/setup.js';

async function main(): Promise<void> {
  initMetaGovernanceTestRuntime('solomon-connector-credential-');
  await bootstrapMetaGovernanceStorage();
  const secrets = await import('../../server/src/runtime/control-plane/secrets-layer.js');
  const transports = await import('../../server/src/runtime/connector-transports.js');
  const { ConnectorOrchestrationRuntime } = await import('../../server/src/runtime/connector-orchestration-runtime.js');
  const runtime = new ConnectorOrchestrationRuntime(`${process.env.SOLOMON_DATA_DIR}/connector-store.json`);
  const scope = 'connector/primary/gmail'; const reference = `sealed:${scope}:credential`;

  const stored = secrets.storeManagedSecret({ scope, secretType: 'credential', clearText: 'credential-secret-v1', actorId: 'test-operator', metadata: { tenantId: 'primary', adapterId: 'gmail' } });
  const credential = runtime.registerCredential({ tenantId: 'primary', adapterId: 'gmail', scopes: ['gmail.send'], secretReference: reference, tokenRefreshReady: true });
  assert.equal(credential.secretStored, true); assert.equal(transports.isSecretReferenceResolvable(reference), true);
  assert.ok(!JSON.stringify(credential).includes('credential-secret-v1'));
  console.log('PASS CRED-01 connector status stores only an opaque sealed reference');

  const firstId = stored.record.id;
  const rotated = secrets.rotateManagedSecret({ scope, secretType: 'credential', nextClearText: 'credential-secret-v2', actorId: 'test-operator', metadata: { tenantId: 'primary', adapterId: 'gmail' } });
  const metadata = secrets.listManagedSecretMetadata(scope);
  assert.equal(rotated.previousSecretId, firstId); assert.ok(metadata.some((item) => item.id === firstId && item.revokedAt));
  assert.equal(transports.isSecretReferenceResolvable(reference), true);
  console.log('PASS CRED-02 rotation revokes the previous version while preserving readiness');

  const revealed = secrets.readManagedSecret({ scope, secretType: 'credential', actorId: 'connector-transport:test' });
  assert.equal(revealed.clearText, 'credential-secret-v2'); assert.ok(!revealed.access.summaryPlain.includes(revealed.clearText));
  console.log('PASS CRED-03 governed transport access is audited without leaking material');

  secrets.revokeManagedSecret({ scope, secretType: 'credential', actorId: 'test-operator', reason: 'test revocation' });
  runtime.revokeCredential({ tenantId: 'primary', adapterId: 'gmail', reason: 'test revocation' });
  assert.equal(transports.isSecretReferenceResolvable(reference), false);
  assert.equal(runtime.listAdapters('primary').find((item) => item.adapterId === 'gmail')?.configured, false);
  console.log('PASS CRED-04 revocation immediately removes connector readiness');

  assert.equal(runtime.listAdapters('other-tenant').find((item) => item.adapterId === 'gmail')?.configured, false);
  assert.ok(!secrets.listManagedSecretMetadata('connector/other-tenant/gmail').length);
  console.log('PASS CRED-05 credential metadata and readiness remain tenant-isolated');
}

main().catch((error) => { console.error(error); process.exit(1); });
