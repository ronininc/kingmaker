import { execFile } from 'node:child_process';
import { opendirSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { artifactPathWatcher } from './artifact-path-watcher.js';
import { watchProcessExit } from './process-exit-watch.js';
import type { ArtifactRead } from './artifact-read-tracker.js';

export type OllamaObservation = {
  modelChanges: 'watching' | 'partial' | 'unavailable';
  processExit: 'watching' | 'not-found' | 'unavailable' | 'remote';
  detail: string;
};
export type OllamaHostWatch = ReturnType<typeof watchOllamaHost>;
export type OllamaHostWatchOptions = { endpoint?: string; manifests?: string; restartFiles?: string[]; maxDirectories?: number };

function listenerPid(port: number): Promise<number | null> {
  return new Promise((done, failed) => {
    execFile(process.platform === 'darwin' ? '/usr/sbin/lsof' : 'lsof',
      ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], { timeout: 2_000, maxBuffer: 1024 }, (error, stdout) => {
        if (error) {
          if ('code' in error && error.code === 1) done(null); else failed(new Error('listener_discovery_unavailable'));
          return;
        }
        const pids = [...new Set(stdout.trim().split(/\s+/).filter(s => /^\d+$/.test(s)).map(Number))];
        done(pids.length === 1 && pids[0] > 0 ? pids[0] : null);
      });
  });
}

/** Metadata only. Bounded enumeration deliberately never enters Ollama blobs. */
function manifestDirectories(root: string, limit: number): { reads: ArtifactRead[]; partial: boolean } {
  const reads: ArtifactRead[] = [], pending = [{ path: root, depth: 0 }];
  let entries = 0, partial = false;
  while (pending.length) {
    if (reads.length >= limit) { partial = true; break; }
    const next = pending.shift()!; reads.push({ path: next.path, children: true });
    let dir: ReturnType<typeof opendirSync> | null = null;
    try {
      dir = opendirSync(next.path);
      for (;;) {
        const entry = dir.readSync(); if (!entry) break;
        if (++entries > 4096) { partial = true; pending.length = 0; break; }
        if (entry.isSymbolicLink()) { partial = true; continue; }
        if (!entry.isDirectory()) continue;
        if (next.depth >= 8 || pending.length + reads.length >= limit) { partial = true; continue; }
        pending.push({ path: join(next.path, entry.name), depth: next.depth + 1 });
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') partial = true;
    } finally { dir?.closeSync(); }
  }
  return { reads, partial };
}

/** Event files discover a newly started listener; their writes alone never probe /tags.
 * Unknown/quiet service starts and remote endpoints still need the explicit check.
 * Opening/closing this observer never starts or stops Ollama or loads a model.
 */
export function watchOllamaHost(invalidate: () => void, metadataChanged: () => void, options: OllamaHostWatchOptions = {}) {
  let closed = false, modelFailed = false, pid: number | null = null, processClose: (() => void) | null = null;
  let discovering = false, discoverAgain = false, generation = 0;
  const status: OllamaObservation = { modelChanges: 'unavailable', processExit: 'unavailable',
    detail: 'External changes are observed where local watchers are available. Use Check again after a quiet restart or for a remote service.' };
  const report = (next: Partial<OllamaObservation>) => {
    if (closed || Object.entries(next).every(([key, value]) => status[key as keyof OllamaObservation] === value)) return;
    Object.assign(status, next); metadataChanged();
  };
  let endpoint: URL | null = null;
  try { endpoint = new URL(options.endpoint ?? process.env.SOLOMON_OLLAMA_ENDPOINT ?? 'http://localhost:11434'); } catch { /* explicit check reports invalid endpoint */ }
  const local = Boolean(endpoint && ['http:', 'https:'].includes(endpoint.protocol)
    && ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname));
  const port = Number(endpoint?.port || (endpoint?.protocol === 'https:' ? 443 : 80));
  const manifests = resolve(options.manifests ?? join(process.env.OLLAMA_MODELS || join(homedir(), '.ollama', 'models'), 'manifests'));
  const configuredFiles = process.env.SOLOMON_OLLAMA_EVENT_FILES;
  const restartFiles = options.restartFiles ?? (configuredFiles !== undefined
    ? configuredFiles.split('|').filter(Boolean).slice(0, 8).map(path => resolve(path))
    : process.platform === 'darwin' ? [
    join(homedir(), 'Library/Logs/Ollama/server.log'), '/opt/homebrew/var/log/ollama.log', '/usr/local/var/log/ollama.log',
    join(tmpdir(), 'solomon-ollama-serve.log'), join(tmpdir(), 'solomon-ollama.log'),
  ] : []);
  const limit = Math.max(1, Math.min(256, options.maxDirectories ?? 256));

  const discover = async () => {
    if (closed || !local) return;
    if (discovering) { discoverAgain = true; return; }
    discovering = true;
    try {
      do {
        discoverAgain = false;
        const next = await listenerPid(port);
        if (closed) return;
        if (next === pid && processClose) continue;
        const old = pid; processClose?.(); processClose = null; pid = next; const mine = ++generation;
        if (old !== next) invalidate();
        if (!next) { report({ processExit: 'not-found' }); continue; }
        processClose = watchProcessExit(next, state => {
          if (closed || generation !== mine) return;
          if (state === 'watching') {
            // Registration and discovery straddle I/O: verify that this PID still owns the listener.
            void listenerPid(port).then(current => {
              if (closed || generation !== mine) return;
              if (current === next) report({ processExit: 'watching' }); else void discover();
            }).catch(() => { if (!closed && generation === mine) report({ processExit: 'unavailable' }); });
          } else {
            processClose?.(); processClose = null; pid = null; generation++;
            report({ processExit: state === 'exited' ? 'not-found' : 'unavailable' });
            if (state === 'exited') { invalidate(); void discover(); }
          }
        });
      } while (discoverAgain && !closed);
    } catch { report({ processExit: 'unavailable' }); }
    finally { discovering = false; }
  };
  const modelWatcher = artifactPathWatcher(() => { attachModels(); invalidate(); void discover(); });
  function attachModels() {
    if (closed || modelFailed) return;
    try {
      const scan = manifestDirectories(manifests, limit); modelWatcher.replace(scan.reads);
      report({ modelChanges: scan.partial ? 'partial' : 'watching' });
    } catch { modelFailed = true; report({ modelChanges: 'unavailable' }); }
  }
  // Log contents may contain prompts. Watch metadata only, and do no readiness
  // work if the identity is unchanged (avoids /tags -> log -> /tags feedback).
  const restartWatcher = artifactPathWatcher(() => { attachRestarts(); void discover(); });
  function attachRestarts() {
    try { restartWatcher.replace(restartFiles.map(path => ({ path, children: false }))); } catch { /* no recurring retries */ }
  }
  if (local) { attachModels(); attachRestarts(); void discover(); }
  else report({ processExit: 'remote' });
  return {
    snapshot: (): OllamaObservation => ({ ...status, detail: [
      status.modelChanges === 'partial' ? 'Some model folders cannot be watched.' : '',
      status.modelChanges === 'unavailable' ? 'Model changes cannot be watched here.' : '',
      status.processExit === 'unavailable' ? 'Process changes cannot be watched here.' : '',
      'Use Check again after a quiet restart, for a remote service, or if Ollama stores models elsewhere.',
    ].filter(Boolean).join(' ') }),
    // Explicit checks can attach a listener started without an observable file.
    recheck: () => { if (!closed && local) { attachModels(); void discover(); } },
    close() {
      if (closed) return;
      closed = true; generation++; modelWatcher.close(); restartWatcher.close(); processClose?.(); processClose = null;
    },
  };
}
