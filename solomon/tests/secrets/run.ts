#!/usr/bin/env tsx
import { createResultsHarness, initMetaGovernanceTestRuntime, bootstrapMetaGovernanceStorage } from '../meta-governance/setup.js';

initMetaGovernanceTestRuntime('solomon-secrets-');

async function main(): Promise<void> {
  const harness = createResultsHarness('SOLOMON SECRETS LAYER VALIDATION');
  harness.start();
  await bootstrapMetaGovernanceStorage();

  const {
    storeManagedSecret,
    readManagedSecret,
    rotateManagedSecret,
    listManagedSecretMetadata,
  } = await import('../../server/src/runtime/control-plane/secrets-layer.js');

  const stored = storeManagedSecret({
    scope: 'providers',
    secretType: 'api_key',
    clearText: 'secret-value-1',
    actorId: 'tester',
  });
  const readBack = readManagedSecret({
    scope: 'providers',
    secretType: 'api_key',
    actorId: 'tester',
  });

  harness.check(
    'SEC-01 managed secrets store and read through a controlled access path',
    stored.record.id === readBack.record.id && readBack.clearText === 'secret-value-1',
    `${stored.record.id}/${readBack.access.outcome}`,
  );

  const rotated = rotateManagedSecret({
    scope: 'providers',
    secretType: 'api_key',
    nextClearText: 'secret-value-2',
    actorId: 'tester',
  });
  harness.check(
    'SEC-02 secret rotation is recorded and does not expose cleartext in access summaries',
    rotated.previousSecretId !== null
      && rotated.nextSecretId !== rotated.previousSecretId
      && !rotated.accessRecord.summaryPlain.includes('secret-value-2'),
    `${rotated.previousSecretId ?? 'none'}->${rotated.nextSecretId}`,
  );

  const metadata = listManagedSecretMetadata('providers');
  harness.check(
    'SEC-03 secret metadata remains queryable without leaking secret material',
    metadata.length >= 2
      && metadata.some((record) => record.id === rotated.previousSecretId && record.revokedAt !== null)
      && metadata.some((record) => record.id === rotated.nextSecretId && record.revokedAt === null)
      && !JSON.stringify(metadata).includes('secret-value-2'),
    `metadata=${metadata.length}`,
  );

  let metadataLeakRejected = false;
  try {
    storeManagedSecret({
      scope: 'providers',
      secretType: 'leaky_key',
      clearText: 'never-list-this-secret',
      actorId: 'tester',
      metadata: { note: 'copied value: never-list-this-secret' },
    });
  } catch (error) {
    metadataLeakRejected = error instanceof Error && error.message.includes('metadata must not contain secret material');
  }
  const metadataAfterRejectedWrite = listManagedSecretMetadata('providers');
  harness.check(
    'SEC-04 managed secret writes reject cleartext copied into listable metadata',
    metadataLeakRejected && !JSON.stringify(metadataAfterRejectedWrite).includes('never-list-this-secret'),
    `rejected=${metadataLeakRejected}`,
  );

  let invalidSecretInputsRejected = 0;
  for (const invalid of [
    { scope: ' ' },
    { secretType: '\t' },
    { clearText: '' },
    { actorId: '   ' },
  ]) {
    try {
      storeManagedSecret({
        scope: 'providers',
        secretType: 'candidate_key',
        clearText: 'candidate-secret',
        actorId: 'tester',
        ...invalid,
      });
    } catch (error) {
      if (`${error}`.includes('FAIL_CLOSED')) invalidSecretInputsRejected += 1;
    }
  }
  let blankRotationRejected = false;
  try {
    rotateManagedSecret({
      scope: 'providers',
      secretType: 'api_key',
      nextClearText: '   ',
      actorId: 'tester',
    });
  } catch (error) {
    blankRotationRejected = `${error}`.includes('non-empty nextClearText');
  }
  harness.check(
    'SEC-05 blank secret material and audit identifiers fail before storage',
    invalidSecretInputsRejected === 4 && blankRotationRejected,
    `writes=${invalidSecretInputsRejected}/4 rotation=${blankRotationRejected}`,
  );

  const whitespaceSecret = '  whitespace-is-significant  ';
  storeManagedSecret({
    scope: 'providers',
    secretType: 'whitespace_key',
    clearText: whitespaceSecret,
    actorId: 'tester',
  });
  const whitespaceRead = readManagedSecret({
    scope: 'providers',
    secretType: 'whitespace_key',
    actorId: 'tester',
  });
  harness.check(
    'SEC-06 sealed storage preserves secret material byte-for-byte',
    whitespaceRead.clearText === whitespaceSecret,
    `length=${whitespaceRead.clearText.length}/${whitespaceSecret.length}`,
  );

  harness.finish();
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
