import { existsSync, readFileSync, watch, type FSWatcher } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import type { BuildIdentity } from '../../../contracts/types.js';

export type SyncStatus = 'VERIFIED' | 'OUT_OF_SYNC' | 'NO_STAMP';

export interface BuildSyncStatus {
  syncStatus: SyncStatus;
  runningBuildId: string;
  diskBuildId: string | null;
  runningBuiltAt: string;
  diskBuiltAt: string | null;
  stampPath: string | null;
  message: string;
}

function stampCandidates(): string[] {
  const explicitStampPath = (process.env.SOLOMON_BUILD_STAMP_PATH ?? '').trim();
  const explicitCandidates = explicitStampPath ? [resolve(explicitStampPath)] : [];

  const runtimeRoot = (process.env.SOLOMON_RUNTIME_ROOT ?? '').trim();
  const runtimeCandidates = runtimeRoot ? [join(runtimeRoot, 'solomon-build.json')] : [];

  const moduleDir = import.meta.dirname ?? __dirname;
  const runningFromSourceTree =
    moduleDir.includes(`${sep}src${sep}`) &&
    !moduleDir.includes(`${sep}dist${sep}`);
  if (runningFromSourceTree) {
    return [...explicitCandidates, ...runtimeCandidates];
  }

  return [...explicitCandidates, ...runtimeCandidates,
    join(moduleDir, '..', '..', '..', '..', '..', 'solomon-build.json'),
    join(moduleDir, '..', '..', '..', '..', 'solomon-build.json'),
    join(moduleDir, '..', '..', '..', 'solomon-build.json'),
  ];
}

function locateStamp(): string | null { return stampCandidates().find((path) => existsSync(path)) ?? null; }

function parseStamp(path: string): BuildIdentity | null {
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8'));
    return {
      buildId: raw.buildId ?? 'unknown',
      builtAt: raw.builtAt ?? new Date().toISOString(),
      sourceRef: raw.sourceRef ?? 'unknown',
      version: raw.version ?? '0.0.0',
      runtimeMode: raw.runtimeMode === 'packaged' ? 'packaged' : 'source',
    };
  } catch {
    return null;
  }
}

let cachedIdentity: BuildIdentity | null = null;
let cachedStampPath: string | null = null;

export function getBuildIdentity(): BuildIdentity {
  if (cachedIdentity) return cachedIdentity;

  cachedStampPath = locateStamp();
  if (cachedStampPath) {
    const parsed = parseStamp(cachedStampPath);
    if (parsed) {
      cachedIdentity = parsed;
      return cachedIdentity;
    }
  }

  if (process.env.SOLOMON_PACKAGED_RUNTIME === '1') {
    cachedIdentity = {
      buildId: 'missing-packaged-stamp',
      builtAt: 'n/a',
      sourceRef: 'packaged',
      version: '0.0.0',
      runtimeMode: 'packaged',
    };
    return cachedIdentity;
  }

  cachedIdentity = {
    buildId: 'dev',
    builtAt: 'n/a',
    sourceRef: 'source',
    version: '0.0.0',
    runtimeMode: 'source',
  };
  return cachedIdentity;
}

export function reloadBuildIdentity(): BuildIdentity {
  cachedIdentity = null;
  cachedStampPath = null;
  const identity = getBuildIdentity();
  publishSyncChange();
  return identity;
}

const syncListeners = new Set<{ changed(): void; failed(error: Error): void }>();
let stampWatchers: FSWatcher[] = [];
let syncSignature: string | null = null;
let queuedChange = false;
function publishSyncChange(): void {
  if (!syncListeners.size) return;
  const next = JSON.stringify(getBuildSyncStatus());
  if (next === syncSignature) return;
  syncSignature = next;
  for (const listener of [...syncListeners]) { try { listener.changed(); } catch { /* observation only */ } }
}

/** Watch directories, not the file inode: atomic stamp replacement remains visible. */
export function onBuildSyncChanged(changed: () => void, failed: (error: Error) => void): () => void {
  const listener = { changed, failed };
  if (!syncListeners.size) {
    syncSignature = JSON.stringify(getBuildSyncStatus());
    const files = stampCandidates();
    const directories = [...new Set(files.map(dirname))];
    try {
      for (const directory of directories) {
        const watcher = watch(directory, { persistent: false }, (_event, filename) => {
          if (filename && !files.some((file) => dirname(file) === directory && basename(file) === String(filename))) return;
          if (queuedChange) return;
          queuedChange = true;
          queueMicrotask(() => { queuedChange = false; publishSyncChange(); });
        });
        watcher.on('error', (error) => {
          for (const subscriber of [...syncListeners]) { try { subscriber.failed(error); } catch { /* observation only */ } }
        });
        stampWatchers.push(watcher);
      }
    } catch (error) {
      for (const watcher of stampWatchers) watcher.close();
      stampWatchers = [];
      throw error;
    }
  }
  syncListeners.add(listener);
  return () => {
    syncListeners.delete(listener);
    if (!syncListeners.size) {
      for (const watcher of stampWatchers) watcher.close();
      stampWatchers = [];
      syncSignature = null;
    }
  };
}

export function getBuildSyncStatus(): BuildSyncStatus {
  const running = getBuildIdentity();
  const stampPath = cachedStampPath ?? locateStamp();

  if (!stampPath) {
    return {
      syncStatus: 'NO_STAMP',
      runningBuildId: running.buildId,
      diskBuildId: null,
      runningBuiltAt: running.builtAt,
      diskBuiltAt: null,
      stampPath: null,
      message: 'No build stamp found. Run npm run stamp:dev to create one.',
    };
  }

  const disk = parseStamp(stampPath);
  if (!disk) {
    return {
      syncStatus: 'NO_STAMP',
      runningBuildId: running.buildId,
      diskBuildId: null,
      runningBuiltAt: running.builtAt,
      diskBuiltAt: null,
      stampPath,
      message: 'Build stamp file exists but could not be parsed.',
    };
  }

  const verified = running.buildId === disk.buildId;
  return {
    syncStatus: verified ? 'VERIFIED' : 'OUT_OF_SYNC',
    runningBuildId: running.buildId,
    diskBuildId: disk.buildId,
    runningBuiltAt: running.builtAt,
    diskBuiltAt: disk.builtAt,
    stampPath,
    message: verified
      ? `Verified - build ${running.buildId}`
      : `Out of sync: running build ${running.buildId} vs disk build ${disk.buildId}. Reload identity or restart.`,
  };
}
