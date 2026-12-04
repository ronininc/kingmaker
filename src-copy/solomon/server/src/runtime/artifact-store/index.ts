// Operator-owned model and artifact storage (P1). See docs/SOLOMON_ACTIVE_COMPLETION_LIST.md.
//
//   core.ts         sha256 addressing, canonical JSON, atomic writes, tenant validation
//   keys.ts         Ed25519 signing key + AES-256 KEK custody (sealed storage, or 0600 keyfile)
//   manifest.ts     signed manifests + envelope encryption (per-object DEK wrapped by the KEK)
//   local-store.ts  content-addressed immutable local store with tenant boundaries
//   worker-cache.ts bounded LRU worker cache (pins/leases never evicted, persisted) + governed reacquisition
//   model-catalog.ts signed model -> content-hash catalog the cache acquires against
//   sigv4.ts        hand-rolled AWS SigV4
//   s3-garage.ts    Garage/S3 adapter (path-style) + ownership labelling + replicate/import
//   sync-folder.ts  Syncthing-style folder replication with verify-before-accept import

import { join } from 'node:path';
import { getDataRoot } from '../../utils/runtime-paths.js';
import { sealedStorageKeyProvider, type ArtifactKeyProvider } from './keys.js';
import { LocalArtifactStore } from './local-store.js';
import { ModelCatalog } from './model-catalog.js';

export * from './core.js';
export * from './keys.js';
export * from './manifest.js';
export * from './local-store.js';
export * from './worker-cache.js';
export * from './model-catalog.js';
export * from './sigv4.js';
export * from './s3-garage.js';
export * from './sync-folder.js';

let defaultStore: LocalArtifactStore | null = null;

/** The node's default store: <dataRoot>/artifact-store, keys in Solomon's sealed storage. */
export function getDefaultArtifactStore(keys: ArtifactKeyProvider = sealedStorageKeyProvider()): LocalArtifactStore {
  defaultStore ??= new LocalArtifactStore(join(getDataRoot(), 'artifact-store'), keys);
  return defaultStore;
}

let defaultCatalog: ModelCatalog | null = null;

/** The node's signed model catalog: <dataRoot>/artifact-store/model-catalog.json, verified with the
 *  default store's keys (the operator's sealed signing key + explicitly trusted peers). */
export function getDefaultModelCatalog(): ModelCatalog {
  defaultCatalog ??= new ModelCatalog(join(getDataRoot(), 'artifact-store', 'model-catalog.json'), getDefaultArtifactStore().keys);
  return defaultCatalog;
}
