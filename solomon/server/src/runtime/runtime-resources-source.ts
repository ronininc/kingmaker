import { acquireEngineInventory } from './engine-inventory-source.js';
import { canonicalManagedEngineId, observedManagedEngineProcesses, onManagedEngineProcessChanged } from './engine-process-lifecycle.js';
import { readDistributedResourceFacts, onDistributedWorkerStatusChanged, WORKER_HEARTBEAT_TTL_MS } from './distributed-worker-runtime.js';
import { countFreshResources } from './resource-counts.js';
import { observeStatus } from './observed-status-source.js';

function createSource(tenantId: string) {
  const inventory = acquireEngineInventory();
  let failed = false;
  return observeStatus({
    build: async () => {
      await inventory.source.ready;
      if (failed) throw new Error('ENGINE_INVENTORY_UNAVAILABLE');
      const facts = readDistributedResourceFacts(tenantId);
      const { nextDeadline, ...counts } = countFreshResources(facts.workers, facts.jobs, Date.now(), WORKER_HEARTBEAT_TTL_MS);
      const running = observedManagedEngineProcesses().filter((process) => process.state === 'running' && process.alive);
      const runningEngineIds = [...new Set(running.map((process) => canonicalManagedEngineId(process.engineId)).filter((id): id is string => id !== null))].sort();
      return { snapshot: { tenantId, ...counts, installedEngineIds: inventory.source.snapshot(), runningEngineIds,
        otherRunningProcesses: running.filter((process) => canonicalManagedEngineId(process.engineId) === null).length }, nextDeadline };
    },
    subscribe: (changed) => {
      const stopInventory = inventory.source.subscribe(changed, () => { failed = true; changed(); });
      const stopProcesses = onManagedEngineProcessChanged(changed);
      const stopWorkers = onDistributedWorkerStatusChanged((tenant) => { if (!tenant || tenant === tenantId) changed(); });
      return () => { stopInventory(); stopProcesses(); stopWorkers(); inventory.release(); };
    },
    signature: (value) => JSON.stringify(value.snapshot), deadline: (value) => value.nextDeadline,
  });
}
const sources = new Map<string, { source: ReturnType<typeof createSource>; refs: number }>();
export function acquireRuntimeResources(tenantId: string) {
  let entry = sources.get(tenantId);
  if (!entry) { entry = { source: createSource(tenantId), refs: 0 }; sources.set(tenantId, entry); }
  entry.refs++;
  let released = false;
  return { source: entry.source, release() {
    if (released) return;
    released = true;
    if (--entry.refs === 0) { entry.source.close(); sources.delete(tenantId); }
  } };
}
