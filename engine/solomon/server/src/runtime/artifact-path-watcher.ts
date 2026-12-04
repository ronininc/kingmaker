import { watch as fsWatch, statSync, realpathSync, readlinkSync, type FSWatcher } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, resolve, sep } from 'node:path';
import type { ArtifactRead } from './artifact-read-tracker.js';

/**
 * Never the filesystem root, the home directory or an ancestor of it. A directory watch on macOS is
 * an FSEvents stream over its whole subtree (filtered afterwards), so watching / or ~ for one missing
 * child wakes the process on every write on the disk or in the home folder. A dependency whose nearest
 * existing ancestor is one of these is re-read on the next inventory change instead.
 */
export function isWatchableDirectory(directory: string, home: string = homedir()): boolean {
  const target = resolve(directory);
  if (dirname(target) === target) return false;
  const homeDir = resolve(home);
  return target !== homeDir && !homeDir.startsWith(target.endsWith(sep) ? target : target + sep);
}

/** Consecutive errors after which a directory is no longer re-armed (a persistently failing watch never loops). */
const MAX_REARMS = 3;

/**
 * Watch dependency parents, including existing ancestors of missing paths. No recursive watch or polling.
 * A watcher that errors is dropped and the consumer is told to re-read; its rebuild re-arms the directory.
 */
export function artifactPathWatcher(changed: () => void, options: { watch?: typeof fsWatch; home?: string } = {}) {
  const watch = options.watch ?? fsWatch;
  const home = options.home ?? homedir();
  const watchers = new Map<string, { watcher: FSWatcher; identity: string }>();
  const errors = new Map<string, number>();
  let interests = new Map<string, { names: Set<string>; children: boolean; identity: string }>();
  let closed = false;
  let queued = false;
  const invalidate = () => {
    if (closed || queued) return;
    queued = true;
    queueMicrotask(() => { queued = false; if (!closed) changed(); });
  };
  const close = () => {
    if (closed) return;
    closed = true;
    const old = [...watchers.values()]; watchers.clear(); interests.clear();
    for (const entry of old) entry.watcher.close();
  };
  return {
    replace(reads: ArtifactRead[]) {
      if (closed) return;
      const next = new Map<string, { names: Set<string>; children: boolean; identity: string }>();
      const add = (directory: string, name?: string, children = false) => {
        if (!isWatchableDirectory(directory, home)) return;
        let identity: string;
        try { const stat = statSync(directory); if (!stat.isDirectory()) return; identity = `${stat.dev}:${stat.ino}`; } catch { return; }
        const interest = next.get(directory) ?? { names: new Set<string>(), children: false, identity };
        if (name) interest.names.add(name);
        interest.children ||= children;
        next.set(directory, interest);
      };
      const seen = new Set<string>();
      const parents = (path: string) => {
        if (seen.has(path)) return;
        seen.add(path);
        let child = path;
        for (;;) {
          // Also watch the target of a symlink, including a dangling one that can be installed later.
          try { parents(resolve(dirname(child), readlinkSync(child))); } catch { /* ordinary path */ }
          try {
            const real = realpathSync(child);
            if (real !== child) parents(real);
          } catch { /* not installed yet */ }
          const parent = dirname(child);
          if (parent === child) break;
          add(parent, basename(child));
          child = parent;
        }
      };
      for (const read of reads) {
        parents(read.path);
        if (read.children) add(read.path, undefined, true);
      }
      interests = next;
      for (const [directory, entry] of watchers) {
        if (next.get(directory)?.identity !== entry.identity) { watchers.delete(directory); entry.watcher.close(); }
      }
      for (const directory of next.keys()) {
        if (watchers.has(directory) || (errors.get(directory) ?? 0) >= MAX_REARMS) continue;
        // A watch that cannot be armed fails this build only; armed watchers stay and a later change retries.
        const watcher = watch(directory, { persistent: false }, (_event, filename) => {
          errors.delete(directory);
          const interest = interests.get(directory);
          if (interest && (!filename || interest.children || interest.names.has(String(filename)))) invalidate();
        });
        watchers.set(directory, { watcher, identity: next.get(directory)!.identity });
        watcher.on('error', () => {
          if (closed || watchers.get(directory)?.watcher !== watcher) return;
          watchers.delete(directory);
          errors.set(directory, (errors.get(directory) ?? 0) + 1);
          try { watcher.close(); } catch { /* already closed */ }
          invalidate();
        });
        watcher.on('close', () => {
          if (watchers.get(directory)?.watcher !== watcher) return;
          watchers.delete(directory);
          invalidate();
        });
      }
    },
    /** The directories currently watched (inspection only). */
    directories: () => [...watchers.keys()],
    close,
  };
}
