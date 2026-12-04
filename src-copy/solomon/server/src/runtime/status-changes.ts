// Invalidation only: never publish records, credentials or connector configuration.
// A missing tenant means device-wide state changed; a tenant means only its view.
const listeners = new Set<(tenantId?: string) => void>();
export function noteRuntimeStatusChanged(tenantId?: string): void {
  for (const listener of [...listeners]) { try { listener(tenantId); } catch { /* observation only */ } }
}
export function onRuntimeStatusChanged(listener: (tenantId?: string) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
