// Metadata only, after the outer canonical or isolated transaction commits. No row or payload crosses this bus.
export interface StorageCommit { readonly tenantId: string; readonly operation: string }
const listeners = new Set<(change: StorageCommit) => void>();
export function onStorageCommitted(listener: (change: StorageCommit) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function publishStorageCommit(change: StorageCommit): void {
  const metadata = Object.freeze({ tenantId: change.tenantId, operation: change.operation });
  for (const listener of [...listeners]) { try { listener(metadata); } catch { /* committed state wins */ } }
}
