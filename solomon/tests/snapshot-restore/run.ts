#!/usr/bin/env tsx
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createResultsHarness, initMetaGovernanceTestRuntime, bootstrapMetaGovernanceStorage } from '../meta-governance/setup.js';

const runtimeRoot = initMetaGovernanceTestRuntime('solomon-snapshot-restore-');

async function main(): Promise<void> {
  const harness = createResultsHarness('SOLOMON SNAPSHOT / RESTORE VALIDATION');
  harness.start();
  await bootstrapMetaGovernanceStorage();

  const sourceRoot = join(runtimeRoot, 'runtime-payload-source');
  const restoreRoot = join(runtimeRoot, 'runtime-payload-restore');
  mkdirSync(sourceRoot, { recursive: true });
  mkdirSync(restoreRoot, { recursive: true });
  writeFileSync(join(sourceRoot, 'state.txt'), 'before', 'utf8');

  const { createRuntimeSnapshot, restoreRuntimeSnapshot } = await import('../../server/src/runtime/control-plane/runtime-snapshots.js');

  const snapshot = createRuntimeSnapshot({
    tenantScope: 'runtime',
    snapshotType: 'pre_update',
    sourcePath: sourceRoot,
  });
  writeFileSync(join(restoreRoot, 'state.txt'), 'after', 'utf8');
  const restored = restoreRuntimeSnapshot({
    snapshotId: snapshot.id,
    targetPath: restoreRoot,
  });

  harness.check(
    'SNP-01 runtime snapshots create and restore deterministically',
    restored.restored === true && readFileSync(join(restoreRoot, 'state.txt'), 'utf8') === 'before',
    `${restored.snapshot.status}/${readFileSync(join(restoreRoot, 'state.txt'), 'utf8')}`,
  );

  writeFileSync(join(snapshot.snapshotPath, 'state.txt'), 'tampered', 'utf8');
  let corruptionBlocked = false;
  try {
    restoreRuntimeSnapshot({
      snapshotId: snapshot.id,
      targetPath: restoreRoot,
    });
  } catch (error) {
    corruptionBlocked = `${error}`.includes('FAIL_CLOSED');
  }
  harness.check(
    'SNP-02 corrupted snapshots fail closed before restore',
    corruptionBlocked && readFileSync(join(restoreRoot, 'state.txt'), 'utf8') === 'before',
    `tampered snapshot was rejected; target=${readFileSync(join(restoreRoot, 'state.txt'), 'utf8')}`,
  );

  harness.finish();
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
