import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { randomUUID } from 'node:crypto';
import { readFileSync, mkdtempSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function freePort() {
  const server = createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

// One model and one inference at a time. A random request prefix isolates this
// loopback worker from other local HTTP clients. It serves an empty public root.
//
// A new whisper-server binary has no macOS Metal shader cache, so its first start
// compiles the embedded Metal library (measured 52s on the 8GB M3; 0.07s once
// cached). That compile is progress, not a hang: time spent in the Metal phase is
// excluded from the startupMs budget, up to metalCompileMs. Killing the compile
// would also discard the cache it is building, failing every later start the same
// way. Every other phase keeps the plain startupMs budget.
//
// Idle release: a resident model holds ~210 MB for the whole session on an 8GB machine shared with
// other heavy tools. After idleReleaseMs without a warm or transcription the worker is stopped; the next
// utterance re-warms it (~0.6-1.2s once the Metal shader cache is warm, and the rolling partial pass
// starts that during speech). 0 disables release.
//
// Stage release (desktop/voice-pipeline.mjs): release() stops an IDLE worker now, for the voice pipeline's
// "transcribe → release STT → think". It never stops a transcription in flight (busy → not released) and never
// disposes: the next warm or utterance brings a fresh worker back, exactly as after an idle release.
export function createResidentStt({ executable, model, threads = 3, startupMs = 60_000, metalCompileMs = 150_000, inferenceMs = 25_000,
  idleReleaseMs = Number(process.env.SOLOMON_STT_IDLE_RELEASE_MS ?? 600_000), onDiagnostic }) {
  let child = null;
  let ready = null;
  let endpoint = null;
  let epoch = 0;
  let disposed = false;
  let active = null;
  let queue = Promise.resolve();
  let retired = Promise.resolve();
  let inflight = 0;
  let idleTimer = null;
  const armIdle = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = null;
    if (!(idleReleaseMs > 0) || disposed) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (disposed || !child || !endpoint || inflight > 0 || active) return;
      const pid = child.pid ?? null;
      stop();
      try { onDiagnostic?.({ event: 'resident_idle_release', idleMs: idleReleaseMs, pid }); } catch { /* diagnostics never own lifecycle */ }
    }, idleReleaseMs);
    idleTimer.unref?.();
  };
  const stop = () => {
    epoch += 1;
    active?.abort();
    const old = child;
    child = null; ready = null; endpoint = null;
    if (old) {
      retired = new Promise((resolve) => {
        old.once('close', resolve);
        try { old.kill('SIGKILL'); } catch { resolve(); }
      });
    }
  };
  async function warm() {
    if (disposed) throw new Error('stt_disposed');
    if (ready) return ready;
    const ticket = epoch;
    ready = (async () => {
      await retired;
      const port = await freePort();
      if (ticket !== epoch || disposed) throw new Error('stt_cancelled');
      const prefix = `/stt-${randomUUID()}`;
      const publicRoot = mkdtempSync(join(tmpdir(), 'solomon-stt-public-'));
      const started = Date.now();
      let phase = 'spawn';
      let metalSince = null; let metalSpentMs = 0;
      const setPhase = (next) => {
        if (phase === 'model_load_failed' || phase === 'allocation_failed') return; // a failure cause is final
        const now = Date.now();
        if (phase === 'metal_initializing' && next !== phase) { metalSpentMs += now - metalSince; metalSince = null; }
        if (next === 'metal_initializing' && phase !== next) metalSince = now;
        phase = next;
      };
      const metalMs = () => Math.min(metalCompileMs, metalSpentMs + (metalSince === null ? 0 : Date.now() - metalSince));
      let exitCode = null; let exitSignal = null; let spawnCode = null;
      const diagnostic = () => ({ phase, elapsedMs: Date.now() - started, metalMs: metalMs(), pid: proc.pid ?? null, exitCode, exitSignal, spawnCode });
      const report = (event) => { try { onDiagnostic?.({ event, ...diagnostic() }); } catch { /* diagnostics never own lifecycle */ } };
      const proc = spawn(executable, ['-m', model, '-t', String(threads), '-bo', '1', '-nf', '-sns',
        '--host', '127.0.0.1', '--port', String(port), '--request-path', prefix, '--public', publicRoot],
      { shell: false, stdio: ['ignore', 'ignore', 'pipe'] });
      child = proc;
      let failed = false;
      // Retain only lifecycle categories. Native stderr can contain paths or
      // recognized text and must never be copied into the diagnostic log.
      // Classify line by line so the latest line sets the phase: the Metal compile's
      // "loaded" line and the model-load lines after it often share one chunk.
      proc.stderr?.on('data', (chunk) => {
        for (const line of String(chunk).split('\n')) {
          if (/failed to (?:open|load).*model/i.test(line)) setPhase('model_load_failed');
          else if (/out of memory|failed to allocate/i.test(line)) setPhase('allocation_failed');
          else if (/listening|server is running/i.test(line)) setPhase('listening');
          else if (/ggml_metal|Metal backend/i.test(line)) setPhase('metal_initializing');
          else if (/loading model|whisper_model_load/i.test(line)) setPhase('model_loading');
        }
      });
      proc.once('error', (error) => { failed = true; spawnCode = /^[A-Z0-9_]+$/.test(error.code || '') ? error.code : 'SPAWN_ERROR'; });
      proc.once('close', (code, signal) => {
        exitCode = code; exitSignal = signal;
        failed = true;
        try { rmdirSync(publicRoot); } catch { /* empty directory only */ }
        if (child === proc) { child = null; ready = null; endpoint = null; }
      });
      const url = `http://127.0.0.1:${port}${prefix}`;
      report('resident_start');
      const withinBudget = () => Date.now() - started - metalMs() < startupMs;
      while (!failed && child === proc && ticket === epoch && withinBudget()) {
        try {
          const response = await fetch(`${url}/health`, { signal: AbortSignal.timeout(500) });
          if (response.ok && (await response.json()).status === 'ok' && child === proc && ticket === epoch) {
            endpoint = url;
            setPhase('ready'); report('resident_ready'); armIdle();
            return { ok: true, runtime: 'whisper.cpp-resident', pid: proc.pid };
          }
        } catch { /* worker is loading */ }
        await delay(100);
      }
      const reason = ticket !== epoch || disposed ? 'stt_cancelled' : failed ? 'stt_start_exited' : 'stt_start_timeout';
      report(reason);
      throw Object.assign(new Error(reason), { diagnostic: diagnostic() });
    })().catch((error) => { if (ticket === epoch) stop(); throw error; });
    return ready;
  }
  // `prompt` is whisper's INITIAL PROMPT (the server's per-request `prompt` field): decoding is
  // conditioned as if that text had just been said, which biases toward its vocabulary. Optional — an
  // absent or empty prompt sends nothing, exactly as before.
  function transcribe(wav, language, { prompt } = {}) {
    const ticket = epoch;
    inflight += 1;
    const job = queue.then(async () => {
      if (ticket !== epoch || disposed) throw new Error('stt_cancelled');
      await warm();
      if (ticket !== epoch || disposed) throw new Error('stt_cancelled');
      active = new AbortController();
      const form = new FormData();
      form.set('file', new Blob([readFileSync(wav)], { type: 'audio/wav' }), 'speech.wav');
      form.set('response_format', 'json');
      form.set('language', language);
      form.set('temperature', '0');
      form.set('temperature_inc', '0');
      const initialPrompt = typeof prompt === 'string' ? prompt.trim() : '';
      if (initialPrompt) form.set('prompt', initialPrompt);
      try {
        const response = await fetch(`${endpoint}/inference`, { method: 'POST', body: form,
          signal: AbortSignal.any([active.signal, AbortSignal.timeout(inferenceMs)]) });
        if (!response.ok) throw new Error(`stt_http_${response.status}`);
        const result = await response.json();
        if (ticket !== epoch) throw new Error('stt_cancelled');
        return String(result.text || '');
      } catch (error) {
        // A cancelled HTTP request can leave native inference running. Retire the
        // worker before admitting another job, never overlap heavy inference.
        if (ticket === epoch) stop();
        throw error;
      } finally { active = null; }
    });
    queue = job.catch(() => {});
    job.then(() => {}, () => {}).finally(() => { inflight -= 1; armIdle(); });
    return job;
  }
  function release({ reason = 'release' } = {}) {
    if (disposed) return { released: false, why: 'disposed' };
    if (!child) return { released: false, why: 'not_loaded' };
    if (inflight > 0 || active || !endpoint) return { released: false, why: 'busy' }; // never mid-transcription or mid-start
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = null;
    const pid = child.pid ?? null;
    stop();
    try { onDiagnostic?.({ event: 'resident_release', reason, pid }); } catch { /* diagnostics never own lifecycle */ }
    return { released: true, pid };
  }
  return { warm, transcribe, release, get loaded() { return Boolean(child && endpoint); }, cancel() {
    if (active || (ready && !endpoint)) stop();
    else epoch += 1; // reject queued work while preserving an idle loaded model
  }, dispose() { disposed = true; if (idleTimer) clearTimeout(idleTimer); idleTimer = null; stop(); } };
}
