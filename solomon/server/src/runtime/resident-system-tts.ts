import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { SynthRequest, SynthResult } from './voice-synthesis.js';

export interface SystemSpeechState {
  revision: number; state: 'cold' | 'warming' | 'ready' | 'synthesizing' | 'failed' | 'unavailable';
  resident: boolean; queued: number; idleAt: number | null; reason?: string;
}
type Job = { id: number; request: SynthRequest; warming: boolean; signal?: AbortSignal; resolve: (result: SynthResult) => void; cancel: () => void };
const failure = (reason: string): SynthResult => ({ ok: false, engine: 'system', reason });
export class ResidentSystemSpeech {
  private child: ChildProcessWithoutNullStreams | null = null;
  private pending: Job[] = [];
  private active: Job | null = null;
  private sequence = 0;
  private buffer = '';
  private deadline?: ReturnType<typeof setTimeout>;
  private idle?: ReturnType<typeof setTimeout>;
  private warmJob: { promise: Promise<SynthResult>; controller: AbortController; waiters: number } | null = null;
  private warmed = false;
  private disposed = false;
  private listeners = new Set<() => void>();
  private status: SystemSpeechState = { revision: 0, state: 'cold', resident: false, queued: 0, idleAt: null };
  constructor(private executable: string, private timeoutMs = 20000, private idleMs = 120000) {}
  snapshot = (): SystemSpeechState => ({ ...this.status });
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener); return () => { this.listeners.delete(listener); };
  };
  private publish(state: SystemSpeechState['state'], idleAt: number | null = null, reason?: string) {
    const next = { state, resident: Boolean(this.child), queued: this.pending.length, idleAt, ...(reason ? { reason } : {}) };
    const { revision, ...previous } = this.status;
    if (JSON.stringify(next) === JSON.stringify(previous)) return;
    this.status = { revision: revision + 1, ...next };
    for (const listener of [...this.listeners]) { try { listener(); } catch { /* observation cannot fail speech */ } }
  }
  warm(signal?: AbortSignal): Promise<SynthResult> {
    if (this.disposed || signal?.aborted) return Promise.resolve(failure('speech_cancelled'));
    if (this.warmed && this.child) {
      // A readiness read never extends residency. Only actual synthesis owns idle time.
      return Promise.resolve({ ok: true, engine: 'system' });
    }
    if (!this.warmJob) {
      const controller = new AbortController();
      const job = { promise: this.enqueue({ text: 'Ready.', engine: 'system' }, controller.signal, true), controller, waiters: 0 };
      this.warmJob = job;
      void job.promise.finally(() => { if (this.warmJob === job) this.warmJob = null; });
    }
    const job = this.warmJob; job.waiters++;
    return new Promise(resolveJob => {
      let settled = false;
      const settle = (result: SynthResult) => {
        if (settled) return; settled = true;
        signal?.removeEventListener('abort', cancel); job.waiters--; resolveJob(result);
      };
      const cancel = () => {
        settle(failure('speech_cancelled'));
        if (!job.waiters && this.warmJob === job) { this.warmJob = null; job.controller.abort(); }
      };
      signal?.addEventListener('abort', cancel, { once: true });
      void job.promise.then(settle);
      if (signal?.aborted) cancel();
    });
  }
  synthesize(request: SynthRequest, signal?: AbortSignal): Promise<SynthResult> {
    return this.enqueue(request, signal, false);
  }
  private enqueue(request: SynthRequest, signal: AbortSignal | undefined, warming: boolean): Promise<SynthResult> {
    if (this.disposed || signal?.aborted) return Promise.resolve(failure('speech_cancelled'));
    if (!request.text.trim() || request.text.length > 6000) return Promise.resolve(failure('speech_invalid_text'));
    if (this.pending.length >= 4) return Promise.resolve(failure('speech_queue_full'));
    return new Promise(resolveJob => {
      const job: Job = { id: ++this.sequence, request, warming, signal, resolve: resolveJob, cancel: () => {
        if (this.active === job) {
          // Cancel only this utterance. Killing the warmed process here made a
          // replaced answer pay the entire native voice startup cost again.
          this.child?.stdin.write(JSON.stringify({ cancel: job.id }) + '\n');
          this.finish(failure('speech_cancelled'));
        }
        else { this.pending = this.pending.filter(item => item !== job); signal?.removeEventListener('abort', job.cancel); resolveJob(failure('speech_cancelled'));
          this.publish(this.status.state, this.status.idleAt, this.status.reason); }
      } };
      signal?.addEventListener('abort', job.cancel, { once: true });
      this.pending.push(job); this.pump();
      if (this.active) this.publish(this.active.warming ? 'warming' : 'synthesizing');
    });
  }
  private stopChild() {
    const child = this.child; this.child = null; this.buffer = ''; this.warmed = false;
    clearTimeout(this.idle);
    if (child) { child.stdin.destroy(); child.kill('SIGKILL'); }
  }
  private finish(result: SynthResult) {
    clearTimeout(this.deadline);
    const job = this.active; this.active = null;
    if (result.ok && this.child) this.warmed = true;
    else if (result.reason !== 'speech_cancelled') this.warmed = false;
    job?.signal?.removeEventListener('abort', job.cancel); job?.resolve(result);
    this.pump(!result.ok && result.reason !== 'speech_cancelled' ? result.reason : undefined);
  }
  private pump(reason?: string) {
    if (this.active) return;
    const job = this.pending.shift();
    if (!job) {
      clearTimeout(this.idle);
      if (this.child) {
        const idleAt = Date.now() + this.idleMs;
        this.idle = setTimeout(() => { this.stopChild(); this.publish('cold'); }, this.idleMs); this.idle.unref();
        this.publish(reason ? 'failed' : this.warmed ? 'ready' : 'cold', idleAt, reason);
      } else this.publish(reason ? 'failed' : 'cold', null, reason);
      return;
    }
    clearTimeout(this.idle); this.active = job;
    if (!this.child) {
      try {
        const child = spawn(this.executable, [], { stdio: 'pipe', shell: false }); this.child = child;
        // Native framework diagnostics are not an application transcript log.
        child.stderr.resume();
        child.stdout.setEncoding('utf8');
        const failed = () => { if (this.child === child) { this.stopChild(); this.finish(failure('system_speech_worker_failed')); } };
        child.once('error', failed); child.once('exit', failed); child.stdin.on('error', failed);
        child.stdout.on('data', (chunk: string) => {
          if (this.child !== child) return;
          this.buffer += chunk;
          if (this.buffer.length > 24 * 1024 * 1024) { failed(); return; }
          let end: number;
          while ((end = this.buffer.indexOf('\n')) >= 0) {
            const line = this.buffer.slice(0, end); this.buffer = this.buffer.slice(end + 1);
            try {
              const data = JSON.parse(line);
              if (data.id !== this.active?.id) continue;
              const audio = typeof data.audioBase64 === 'string' ? Buffer.from(data.audioBase64, 'base64') : Buffer.alloc(0);
              const valid = data.ok && audio.length > 44 && audio.length <= 16 * 1024 * 1024 + 44
                && audio.toString('ascii', 0, 4) === 'RIFF' && audio.toString('ascii', 8, 12) === 'WAVE'
                && audio.readUInt32LE(40) === audio.length - 44 && Number.isFinite(data.sampleRate) && data.sampleRate > 0;
              this.finish(valid ? { ok: true, engine: 'system', format: 'wav', audioBase64: data.audioBase64,
                sampleRate: data.sampleRate, bytes: audio.length, durationMs: data.durationMs, latencyMs: data.latencyMs }
                : failure('system_speech_invalid_audio'));
            } catch { failed(); return; }
          }
        });
      } catch { this.finish(failure('system_speech_worker_failed')); return; }
    }
    this.publish(job.warming ? 'warming' : 'synthesizing');
    // An observer may cancel or dispose during the start event. It no longer owns stdin/deadlines.
    if (this.active !== job || !this.child || this.disposed) return;
    this.deadline = setTimeout(() => { this.stopChild(); this.finish(failure('system_speech_timeout')); }, this.timeoutMs);
    this.child.stdin.write(JSON.stringify({ ...job.request, id: job.id }) + '\n');
  }
  dispose() {
    this.disposed = true;
    const jobs = [...this.pending]; this.pending = [];
    this.stopChild(); clearTimeout(this.deadline);
    if (this.active) jobs.push(this.active); this.active = null;
    for (const job of jobs) { job.signal?.removeEventListener('abort', job.cancel); job.resolve(failure('speech_cancelled')); }
    this.publish('unavailable', null, 'speech_disposed'); this.listeners.clear();
  }
}
let singleton: ResidentSystemSpeech | null = null;
export function systemSpeechWorker(): ResidentSystemSpeech | null {
  if (process.platform !== 'darwin') return null;
  if (singleton) return singleton;
  const executable = process.env.SOLOMON_SYSTEM_TTS_EXECUTABLE || [
    resolve(process.cwd(), 'desktop/build/voice-runtime/tts/solomon-system-tts'),
    resolve(process.cwd(), '../desktop/build/voice-runtime/tts/solomon-system-tts'),
  ].find(existsSync);
  if (!executable || !existsSync(executable)) return null;
  singleton = new ResidentSystemSpeech(executable);
  process.once('exit', () => singleton?.dispose());
  return singleton;
}
