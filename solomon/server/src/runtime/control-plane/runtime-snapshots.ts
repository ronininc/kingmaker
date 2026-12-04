import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { RuntimeRestoreResult, RuntimeSnapshotRecord } from '../../../../contracts/types.js';
import { getGovernanceStorage } from '../../storage/db.js';
import {
  createMetaRuntimeSnapshot,
  markMetaRuntimeSnapshotRestored,
  verifyMetaRuntimeSnapshotIntegrity,
} from '../../storage/meta-governance.js';
import { getRuntimeEditionProfile } from '../edition-profile.js';
import { currentRuntimePayloadStatus, resolveCurrentRuntimePayloadRoot } from '../runtime-update-payload.js';
import { getUpdatesDir } from '../../utils/runtime-paths.js';
import { mapRuntimeSnapshotRecord } from './shared.js';

export function createRuntimeSnapshot(params: {
  tenantScope: string;
  snapshotType: string;
  sourcePath?: string;
  snapshotPath?: string;
}): RuntimeSnapshotRecord {
  const runtimeStatus = currentRuntimePayloadStatus();
  const snapshotPath = params.snapshotPath ?? join(getUpdatesDir(), 'meta-snapshots', `${params.snapshotType}-${Date.now()}`);
  return mapRuntimeSnapshotRecord(
    createMetaRuntimeSnapshot({
      tenantScope: params.tenantScope,
      snapshotType: params.snapshotType,
      runtimeEdition: getRuntimeEditionProfile().editionId,
      buildId: runtimeStatus.currentBuildId,
      runtimeHash: runtimeStatus.currentRuntimeHash,
      schemaVersion: '1',
      sourcePath: params.sourcePath ?? resolveCurrentRuntimePayloadRoot(),
      snapshotPath,
    }),
  );
}

export function restoreRuntimeSnapshot(params: {
  snapshotId: string;
  targetPath?: string;
}): RuntimeRestoreResult {
  const snapshot = getGovernanceStorage().read('getMetaRuntimeSnapshotById', (db) => {
    const row = db.prepare('SELECT * FROM meta_runtime_snapshots WHERE id = ? LIMIT 1').get(params.snapshotId) as unknown as RuntimeSnapshotRecord | undefined;
    if (!row) {
      throw new Error(`FAIL_CLOSED: Runtime snapshot not found: ${params.snapshotId}`);
    }
    return mapRuntimeSnapshotRecord(row);
  });

  const targetPath = params.targetPath ?? resolveCurrentRuntimePayloadRoot();
  if (!existsSync(snapshot.snapshotPath)) {
    throw new Error(`FAIL_CLOSED: Snapshot path is missing: ${snapshot.snapshotPath}`);
  }
  // Integrity must be established before any bytes can overwrite the target.
  // markMetaRuntimeSnapshotRestored verifies again after the copy, but doing
  // only that would detect corruption after the damage was already applied.
  verifyMetaRuntimeSnapshotIntegrity(snapshot.id);
  mkdirSync(dirname(targetPath), { recursive: true });
  cpSync(snapshot.snapshotPath, targetPath, { recursive: true, force: true });
  const restored = markMetaRuntimeSnapshotRestored(snapshot.id);
  return {
    snapshot: mapRuntimeSnapshotRecord(restored),
    restored: true,
  };
}

export function listRuntimeSnapshots(): RuntimeSnapshotRecord[] {
  return getGovernanceStorage().read('listMetaRuntimeSnapshots', (db) => (
    db.prepare('SELECT * FROM meta_runtime_snapshots ORDER BY createdAt DESC, id DESC').all() as unknown as RuntimeSnapshotRecord[]
  )).map(mapRuntimeSnapshotRecord);
}
