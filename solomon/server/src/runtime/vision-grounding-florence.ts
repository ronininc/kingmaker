// FLORENCE-2 GROUNDING PROVIDER — the real backend for the vision-grounding lane.
//
// Spawns the MIT Florence-2 sidecar (server/vision-sidecar/florence_grounding.py) as a bounded,
// one-shot subprocess: write the JSON request to stdin, read one JSON result from stdout. Never on
// the network at inference (the sidecar defaults to HF offline). isAvailable() is an HONEST check —
// python + the entry script must exist — so the lane reports available:false, not a fake box, on a
// host that has not installed the model. OFF BY DEFAULT: nothing registers this provider until a
// boot path (or the operator) calls registerGroundingProvider(createFlorenceGroundingProvider()),
// so it costs zero compute and never touches the voice critical path unless explicitly turned on.

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { logger } from '../utils/logging.js';
import { registerGroundingProvider, type GroundingProvider, type GroundingRequest } from './vision-grounding-lane.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// The repo root holds server/vision-sidecar/. Depth from HERE differs between the tsx/dev layout
// (server/src/runtime) and COMPILED output (server/dist/... under `npm start`), so search UPWARD
// for the sidecar rather than assuming a fixed depth — a fixed `../../..` under dist builds a wrong
// path and makes grounding report unavailable even when installed. Falls back to the dev depth.
function resolveRepoRoot(here: string): string {
  let dir = here;
  for (let i = 0; i < 8; i += 1) {
    if (existsSync(path.join(dir, 'server', 'vision-sidecar', 'florence_daemon.py'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.resolve(here, '..', '..', '..');
}
const REPO_ROOT = resolveRepoRoot(HERE);
const SIDECAR_ENTRY = path.join(REPO_ROOT, 'server', 'vision-sidecar', 'florence_grounding.py');
const DAEMON_ENTRY = path.join(REPO_ROOT, 'server', 'vision-sidecar', 'florence_daemon.py');

// Resolve a python spec to a path, but leave a BARE command (e.g. "python3", no slash) alone so it
// is looked up on PATH — path.resolve() would wrongly turn "python3" into "<cwd>/python3".
function asPythonSpec(spec: string): string {
  return spec.includes('/') ? path.resolve(spec) : spec;
}
function resolvePython(): string {
  const override = (process.env.SOLOMON_VISION_PYTHON ?? '').trim();
  if (override) return asPythonSpec(override);
  // A dedicated venv if the intake created one, else the system python3.
  const venv = path.join(REPO_ROOT, '.solomon-upstreams', 'venv-vision', 'bin', 'python');
  return existsSync(venv) ? venv : 'python3';
}

const PER_CALL_TIMEOUT_MS = 60_000;

export function createFlorenceGroundingProvider(opts: { python?: string; entry?: string } = {}): GroundingProvider {
  const entry = opts.entry ? path.resolve(opts.entry) : SIDECAR_ENTRY;
  const python = opts.python ? asPythonSpec(opts.python) : resolvePython();

  return {
    id: 'florence-2-mit',
    isAvailable() {
      // Entry must exist; an absolute python override must exist. 'python3' on PATH is assumed
      // resolvable (a spawn failure at call time still fails open honestly).
      if (!existsSync(entry)) return false;
      if (path.isAbsolute(python) && !existsSync(python)) return false;
      return true;
    },
    ground(req: GroundingRequest) {
      return new Promise((resolve, reject) => {
        const child = spawn(python, [entry], { stdio: ['pipe', 'pipe', 'pipe'] });
        let out = '';
        let err = '';
        const timer = setTimeout(() => {
          try { child.kill('SIGKILL'); } catch { /* already gone */ }
          reject(new Error(`florence_timeout_${PER_CALL_TIMEOUT_MS}ms`));
        }, PER_CALL_TIMEOUT_MS);
        timer.unref?.();

        child.stdout.on('data', (d) => { out += d.toString(); });
        child.stderr.on('data', (d) => { err += d.toString(); });
        // An async stdin error (EPIPE when the child exits mid-write) is uncatchable by the write's
        // try/catch; swallow it here so it can't crash Node — the child 'close'/'error' handler
        // rejects the promise (fail-open).
        child.stdin.on('error', () => { /* handled via close/error */ });
        child.on('error', (e) => { clearTimeout(timer); reject(e); });
        child.on('close', (code) => {
          clearTimeout(timer);
          if (code !== 0) {
            let detail = err.trim();
            try { const parsed = JSON.parse(out); if (parsed?.error) detail = `code=${parsed.error.code} ${parsed.error.detail ?? ''}`; } catch { /* keep stderr */ }
            reject(new Error(`florence_exit_${code}: ${detail.slice(0, 300)}`));
            return;
          }
          try {
            const parsed = JSON.parse(out);
            if (parsed?.error) { reject(new Error(`florence_error: ${JSON.stringify(parsed.error)}`)); return; }
            resolve({ regions: parsed.regions ?? [], text: typeof parsed.text === 'string' ? parsed.text : undefined });
          } catch (e) {
            reject(new Error(`florence_bad_output: ${e instanceof Error ? e.message : String(e)}`));
          }
        });

        try {
          child.stdin.write(JSON.stringify({
            task: req.task, query: req.query ?? '',
            imagePath: req.imagePath, imageBase64: req.imageBase64,
            maxRegions: req.maxRegions ?? 32,
          }));
          child.stdin.end();
        } catch (e) {
          clearTimeout(timer);
          reject(e instanceof Error ? e : new Error(String(e)));
        }
      });
    },
  };
}

// ── PERSISTENT DAEMON PROVIDER ──────────────────────────────────────────────────────────────────
// Loads Florence-2 ONCE and serves many requests over NDJSON (florence_daemon.py), killing the ~11s
// cold-load the one-shot pays per call (~200ms warm). Requests are SERIALIZED (one in-flight — a
// single model can't run parallel inferences on an 8GB host anyway), correlated by id, per-call
// timed out, and the child is respawned on crash. LAZY start (first call warms it) + IDLE EVICTION
// (kill after idle so torch's RAM is returned to voice) make it a good 8GB citizen.

const DAEMON_WARM_TIMEOUT_MS = 180_000; // cold load may include a first-time weights fetch
const DAEMON_CALL_TIMEOUT_MS = 60_000;
const DAEMON_IDLE_MS = (() => {
  const raw = Number(process.env.SOLOMON_VISION_IDLE_MS);
  return Number.isFinite(raw) && raw >= 0 ? raw : 600_000; // default 10 min; 0 = never evict
})();
// 8GB resource bounds: cap the serialization backlog and the stdout accumulator so a stuck daemon or
// a chatty session can never grow memory without bound, and cap a single request's inline image.
const DAEMON_MAX_QUEUE = 8;
const DAEMON_MAX_STDOUT_BYTES = 8 * 1024 * 1024;
const DAEMON_MAX_IMAGE_BASE64 = 32 * 1024 * 1024;

export function createFlorenceDaemonProvider(opts: { python?: string; entry?: string } = {}): GroundingProvider & { dispose: () => void } {
  const entry = opts.entry ? path.resolve(opts.entry) : DAEMON_ENTRY;
  const python = opts.python ? asPythonSpec(opts.python) : resolvePython();

  let child: ChildProcessWithoutNullStreams | null = null;
  let generation = 0;          // increments per spawn; a stale process's late events are ignored
  let ready: Promise<void> | null = null;
  let buffer = '';
  let seq = 0;
  let queued = 0;              // depth of the serialization chain
  let disposed = false;        // dispose() is terminal — nothing restarts the daemon afterward
  const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  let tail: Promise<unknown> = Promise.resolve();
  let idleTimer: NodeJS.Timeout | null = null;

  const failAll = (err: Error) => {
    for (const [, p] of pending) { clearTimeout(p.timer); p.reject(err); }
    pending.clear();
  };
  // Tear down the CURRENT child only. A stale process's handler must NOT call this (it would kill the
  // successor) — handlers guard by generation first. Rejects every in-flight request; next call respawns.
  const teardownCurrent = (err: Error) => {
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
    failAll(err);
    const dead = child; child = null; ready = null; buffer = '';
    try { dead?.kill('SIGKILL'); } catch { /* already gone */ }
  };
  const armIdle = () => {
    if (DAEMON_IDLE_MS <= 0 || disposed) return;
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (pending.size === 0) { logger.info('vision-grounding', 'daemon idle-evicted (RAM returned)'); teardownCurrent(new Error('idle_evicted')); }
    }, DAEMON_IDLE_MS);
    idleTimer.unref?.();
  };

  const start = (): Promise<void> => {
    if (disposed) return Promise.reject(new Error('daemon_disposed'));
    generation += 1;
    const myGen = generation;
    const proc = spawn(python, [entry], { stdio: ['pipe', 'pipe', 'pipe'] });
    child = proc;
    buffer = '';
    const isCurrent = () => myGen === generation && child === proc;
    ready = new Promise<void>((resolve, reject) => {
      let settled = false;
      const settleResolve = () => { if (!settled) { settled = true; resolve(); } };
      // P0: readiness ALWAYS settles — a crash/exit before warm rejects it instead of hanging every
      // queued call forever.
      const settleReject = (e: Error) => { if (!settled) { settled = true; reject(e); } };
      const warm = setTimeout(() => {
        if (isCurrent()) teardownCurrent(new Error('daemon_warm_timeout')); else { try { proc.kill('SIGKILL'); } catch { /* gone */ } }
        settleReject(new Error('daemon_warm_timeout'));
      }, DAEMON_WARM_TIMEOUT_MS);
      warm.unref?.();

      proc.stdout.on('data', (d) => {
        if (!isCurrent()) return; // output from a superseded process — ignore
        buffer += d.toString();
        if (buffer.length > DAEMON_MAX_STDOUT_BYTES) { clearTimeout(warm); teardownCurrent(new Error('daemon_stdout_overflow')); settleReject(new Error('daemon_stdout_overflow')); return; }
        let nl: number;
        while ((nl = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (!line) continue;
          let msg: any;
          try { msg = JSON.parse(line); } catch { continue; } // ignore any non-protocol line
          if (msg === null || typeof msg !== 'object') continue; // valid JSON that isn't an envelope
          if (typeof msg.ready === 'boolean') {
            clearTimeout(warm);
            if (msg.ready) { logger.info('vision-grounding', `daemon warm (device=${msg.device ?? '?'})`); settleResolve(); }
            else { const e = new Error(`daemon_not_ready: ${JSON.stringify(msg.error)}`); teardownCurrent(e); settleReject(e); }
            continue;
          }
          const p = pending.get(msg.id);
          if (!p) continue;
          pending.delete(msg.id);
          clearTimeout(p.timer);
          if (msg.error) p.reject(new Error(`florence_error: ${JSON.stringify(msg.error)}`));
          else p.resolve({ regions: Array.isArray(msg.regions) ? msg.regions : [], text: typeof msg.text === 'string' ? msg.text : undefined });
        }
      });
      proc.stderr.on('data', () => { /* library chatter — ignore; failures arrive as protocol errors */ });
      // P1: an async stdin error (EPIPE when the child died) is uncatchable by the write's try/catch;
      // handle it here so it can never crash Node. The close handler settles the pending requests.
      proc.stdin.on('error', () => { /* handled via close/error below */ });
      proc.on('error', (e) => {
        clearTimeout(warm);
        const err = e instanceof Error ? e : new Error(String(e));
        if (isCurrent()) teardownCurrent(err); else { try { proc.kill('SIGKILL'); } catch { /* gone */ } }
        settleReject(err);
      });
      proc.on('close', (code) => {
        clearTimeout(warm);
        const err = new Error(`daemon_exited_${code}`);
        if (myGen === generation) teardownCurrent(err); // the CURRENT child died — a stale one is left alone
        settleReject(err);                              // P0: unblock anyone awaiting THIS spawn's readiness
      });
    });
    return ready;
  };

  const ensureReady = (): Promise<void> => {
    if (disposed) return Promise.reject(new Error('daemon_disposed'));
    if (child && ready) return ready;
    return start();
  };

  const groundOne = async (req: GroundingRequest) => {
    if (disposed) throw new Error('daemon_disposed');
    await ensureReady();
    const proc = child;
    if (!proc) throw new Error('daemon_unavailable');
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
    const id = ++seq;
    const result = new Promise<{ regions: any[]; text?: string }>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        // P1: reap the stalled worker so the next request gets a fresh daemon instead of queuing
        // behind inference that is still running for a request we already abandoned.
        if (child === proc) teardownCurrent(new Error(`florence_call_timeout_${DAEMON_CALL_TIMEOUT_MS}ms`));
        reject(new Error(`florence_call_timeout_${DAEMON_CALL_TIMEOUT_MS}ms`));
      }, DAEMON_CALL_TIMEOUT_MS);
      timer.unref?.();
      pending.set(id, { resolve, reject, timer });
    });
    const settleWriteError = (err: Error) => {
      const p = pending.get(id);
      if (p) { pending.delete(id); clearTimeout(p.timer); p.reject(err); }
      // A broken stdin poisons every future write — reap this child so the next call respawns fresh
      // (an alive child with a dead pipe would otherwise fail silently until idle eviction, if any).
      if (child === proc) teardownCurrent(err);
    };
    try {
      proc.stdin.write(JSON.stringify({
        id, task: req.task, query: req.query ?? '',
        imagePath: req.imagePath, imageBase64: req.imageBase64, maxRegions: req.maxRegions ?? 32,
      }) + '\n', (err) => { if (err) settleWriteError(err instanceof Error ? err : new Error(String(err))); });
    } catch (e) {
      settleWriteError(e instanceof Error ? e : new Error(String(e)));
    }
    try { return await result; } finally { armIdle(); }
  };

  return {
    id: 'florence-2-mit-daemon',
    isAvailable() {
      if (disposed) return false;
      if (!existsSync(entry)) return false;
      if (path.isAbsolute(python) && !existsSync(python)) return false;
      return true;
    },
    ground(req: GroundingRequest) {
      if (disposed) return Promise.reject(new Error('daemon_disposed'));
      // Reject an oversized image BEFORE it enters the queue, so it never occupies backlog memory.
      if (typeof req.imageBase64 === 'string' && req.imageBase64.length > DAEMON_MAX_IMAGE_BASE64) {
        return Promise.reject(new Error(`florence_image_too_large_${DAEMON_MAX_IMAGE_BASE64}`));
      }
      // Bound the serialization backlog so a burst can't pile unbounded requests (each holding an
      // image payload) on the 8GB host.
      if (queued >= DAEMON_MAX_QUEUE) return Promise.reject(new Error(`florence_queue_full_${DAEMON_MAX_QUEUE}`));
      queued += 1;
      // Serialize: chain each call after the previous so only one request is in flight.
      const run = () => groundOne(req);
      const p = tail.then(run, run).finally(() => { queued -= 1; });
      tail = p.catch(() => {});
      return p;
    },
    dispose() { disposed = true; teardownCurrent(new Error('disposed')); },
  };
}

// Kill any daemon child when the backend exits, so torch never lingers as an orphan.
let activeDaemon: (GroundingProvider & { dispose: () => void }) | null = null;
// 'exit' is sync-only (covers process.exit() and a drained loop). For SIGINT/SIGTERM we dispose the
// child THEN, only if nobody else will act on the signal, re-raise it — so we clean up without
// SUPPRESSING the default exit and without double-firing another module's handler.
const disposeActiveDaemon = () => { try { activeDaemon?.dispose(); } catch { /* shutting down */ } };
const handleFatalSignal = (sig: NodeJS.Signals) => {
  disposeActiveDaemon();
  if (process.listenerCount(sig) === 0) { try { process.kill(process.pid, sig); } catch { /* re-raise best-effort */ } }
};
try {
  process.once('exit', disposeActiveDaemon);
  process.once('SIGINT', () => handleFatalSignal('SIGINT'));
  process.once('SIGTERM', () => handleFatalSignal('SIGTERM'));
} catch { /* env without process signals */ }

/** Register the Florence provider only if it is genuinely available on this host. Honest no-op
 *  otherwise — returns whether it registered. Prefers the PERSISTENT DAEMON (fast, warm-once);
 *  SOLOMON_VISION_DAEMON=0 falls back to the spawn-per-call one-shot. A boot path calls this. */
export async function registerFlorenceIfAvailable(): Promise<boolean> {
  const useDaemon = process.env.SOLOMON_VISION_DAEMON !== '0';
  const provider = useDaemon ? createFlorenceDaemonProvider() : createFlorenceGroundingProvider();
  const ok = await provider.isAvailable();
  if (ok) {
    if (useDaemon) activeDaemon = provider as GroundingProvider & { dispose: () => void };
    registerGroundingProvider(provider);
    logger.info('vision-grounding', `Florence-2 provider registered (${useDaemon ? 'persistent daemon' : 'one-shot'}, sidecar present)`);
  } else {
    logger.info('vision-grounding', 'Florence-2 sidecar not present — vision grounding stays unavailable (honest)');
  }
  return ok;
}
