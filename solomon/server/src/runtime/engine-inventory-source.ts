import { collectArtifactReads } from './artifact-read-tracker.js';
import { artifactPathWatcher } from './artifact-path-watcher.js';
import { getLocalAvailableEngineIds } from './engine-installation.js';
import { observeStatus } from './observed-status-source.js';

export function observeEngineInventory(read = getLocalAvailableEngineIds, watchOptions: Parameters<typeof artifactPathWatcher>[1] = {}) {
  let watcher: ReturnType<typeof artifactPathWatcher>;
  const source = observeStatus({
    build: async () => {
      // Arm dependencies before the final read, closing the initial subscribe/read gap. A watcher that
      // errored was dropped by the watcher and this rebuild re-arms it: one error never fails the source.
      let previous = '';
      for (let attempt = 0; attempt < 8; attempt++) {
        const inventory = collectArtifactReads(read);
        const dependencies = JSON.stringify(inventory.reads.sort((a, b) => a.path.localeCompare(b.path)));
        watcher.replace(inventory.reads);
        if (dependencies === previous) return [...new Set(inventory.value)].sort();
        previous = dependencies;
      }
      throw new Error('ENGINE_INVENTORY_DEPENDENCIES_UNSTABLE');
    },
    subscribe: (changed) => {
      watcher = artifactPathWatcher(changed, watchOptions);
      return () => watcher.close();
    },
    signature: (ids) => JSON.stringify(ids), deadline: () => null,
  });
  return source;
}

let shared: { source: ReturnType<typeof observeEngineInventory>; refs: number } | undefined;
export function acquireEngineInventory() {
  const entry = shared ??= { source: observeEngineInventory(), refs: 0 };
  entry.refs++;
  let released = false;
  return { source: entry.source, release() {
    if (released) return;
    released = true;
    if (--entry.refs === 0) { entry.source.close(); shared = undefined; }
  } };
}
