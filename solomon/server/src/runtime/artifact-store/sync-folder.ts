// Syncthing-style transport: replicate by writing objects + signed manifests into a folder that a
// file-sync tool (Syncthing between the operator's own machines) keeps in step. No server, no S3
// semantics — just files.
//
//   <folder>/.stignore                                   ignores our in-flight temp files
//   <folder>/<tenantId>/objects/<hash>                   stored bytes (ciphertext when sensitive)
//   <folder>/<tenantId>/manifests/<hash>.json            SignedManifest
//
// The import side trusts nothing it finds in the folder: every manifest must verify under a signer this
// node already trusts, name the importing tenant, match its filename address, and its object must hash
// to that address (and authenticate/decrypt when the KEK is held). Anything else is reported rejected
// and never enters the store. The import never deletes from the folder (that would propagate).

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ArtifactStoreError, assertTenant, atomicWriteFile, fail } from './core.js';
import type { LocalArtifactStore } from './local-store.js';

export interface SyncImportReport {
  accepted: string[];
  skippedExisting: string[];
  rejected: Array<{ file: string; code: string; reason: string }>;
}

function ensureIgnore(folder: string): void {
  mkdirSync(folder, { recursive: true });
  const path = join(folder, '.stignore');
  if (!existsSync(path)) writeFileSync(path, '// solomon artifact-store: never sync half-written files\n.tmp-*\n', 'utf8');
}

export function exportToSyncFolder(store: LocalArtifactStore, folder: string, tenantId: string, objectHash: string): { objectFile: string; manifestFile: string } {
  assertTenant(tenantId);
  const { bytes, signed } = store.getStored(tenantId, objectHash);
  if (signed.manifest.sensitive && !signed.manifest.encryption) fail('ENCRYPT_BEFORE_REPLICATION', 'sensitive artifact is not envelope-encrypted');
  ensureIgnore(folder);
  const objectFile = join(folder, tenantId, 'objects', objectHash);
  const manifestFile = join(folder, tenantId, 'manifests', `${objectHash}.json`);
  // Object first, manifest last: a peer that sees the manifest can always find the bytes.
  if (!existsSync(objectFile)) atomicWriteFile(objectFile, bytes, 0o600);
  atomicWriteFile(manifestFile, JSON.stringify(signed, null, 2), 0o600);
  return { objectFile, manifestFile };
}

/**
 * After a KEK rewrap: rewrite the manifest for each object already exported to this folder with the CURRENT
 * (rewrapped, re-signed) manifest. The ciphertext is unchanged by a rewrap, so the object file is left alone;
 * an object the folder never held is reported `notReplicated` and nothing is written for it.
 */
export function refreshSyncFolderManifests(store: LocalArtifactStore, folder: string, targets: Array<{ tenantId: string; hash: string }>): { refreshed: Array<{ tenantId: string; hash: string }>; notReplicated: Array<{ tenantId: string; hash: string }>; failed: Array<{ tenantId: string; hash: string; code: string }> } {
  const report = { refreshed: [] as Array<{ tenantId: string; hash: string }>, notReplicated: [] as Array<{ tenantId: string; hash: string }>, failed: [] as Array<{ tenantId: string; hash: string; code: string }> };
  for (const { tenantId, hash } of targets) {
    try {
      assertTenant(tenantId);
      const manifestFile = join(folder, tenantId, 'manifests', `${hash}.json`);
      const objectFile = join(folder, tenantId, 'objects', hash);
      if (!existsSync(manifestFile) || !existsSync(objectFile)) { report.notReplicated.push({ tenantId, hash }); continue; }
      atomicWriteFile(manifestFile, JSON.stringify(store.getManifest(tenantId, hash), null, 2), 0o600);
      report.refreshed.push({ tenantId, hash });
    } catch (error) {
      report.failed.push({ tenantId, hash, code: (error as { code?: string }).code ?? 'REPLICA_REFRESH_FAILED' });
    }
  }
  return report;
}

export function importFromSyncFolder(store: LocalArtifactStore, folder: string, tenantId: string): SyncImportReport {
  assertTenant(tenantId);
  const report: SyncImportReport = { accepted: [], skippedExisting: [], rejected: [] };
  const manifestDir = join(folder, tenantId, 'manifests');
  if (!existsSync(manifestDir)) return report;
  for (const file of readdirSync(manifestDir).sort()) {
    if (!file.endsWith('.json') || file.startsWith('.tmp-')) continue;
    const address = file.slice(0, -5);
    const reject = (code: string, reason: string) => report.rejected.push({ file: `${tenantId}/manifests/${file}`, code, reason });
    if (!/^[a-f0-9]{64}$/.test(address)) { reject('INVALID_HASH', 'manifest filename is not a content address'); continue; }
    if (store.has(tenantId, address)) { report.skippedExisting.push(address); continue; }
    const objectFile = join(folder, tenantId, 'objects', address);
    if (!existsSync(objectFile)) { reject('OBJECT_NOT_FOUND', 'object not (yet) synced'); continue; }
    try {
      const raw = JSON.parse(readFileSync(join(manifestDir, file), 'utf8')) as { manifest?: { objectHash?: string } };
      if (raw?.manifest?.objectHash !== address) fail('MANIFEST_ADDRESS_MISMATCH', 'manifest filename and signed address disagree');
      store.importVerified(tenantId, readFileSync(objectFile), raw);
      report.accepted.push(address);
    } catch (error) {
      if (error instanceof ArtifactStoreError) reject(error.code, error.message);
      else reject('MANIFEST_INVALID', error instanceof Error ? error.message : String(error));
    }
  }
  return report;
}
