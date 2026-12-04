// MAC EXEC — the ONE process seam for the macOS control surface (WP3).
//
// Every OS tool the mac provider touches (osascript, pbcopy/pbpaste, screencapture, tesseract,
// shortcuts, open) is launched through MacExec.run(cmd, args[], {input, timeoutMs}). The default
// implementation uses child_process.spawn with shell:false and an argv ARRAY, so no string is ever
// interpreted by a shell. Tests inject a recorder at exactly this seam (the OS boundary) and assert
// every argv. Nothing here decides policy; it only runs a named binary with literal arguments.
import { spawn } from 'node:child_process';

export interface MacExecOptions {
  /** Written to the child's stdin, then stdin is closed. */
  input?: string | Buffer;
  /** Hard kill after this long (default 15 s). */
  timeoutMs?: number;
}

export interface MacExecResult {
  /** Exit code; null when the process could not be spawned or was killed. */
  code: number | null;
  stdout: string;
  /** Raw stdout bytes (clipboard save/restore keeps non-text content intact). */
  stdoutBuffer: Buffer;
  stderr: string;
  timedOut: boolean;
  /** Spawn error (ENOENT for a missing binary, …). */
  error?: string;
}

export interface MacExec {
  run(cmd: string, args: string[], opts?: MacExecOptions): Promise<MacExecResult>;
}

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

/** The production exec: spawn with shell:false, literal argv, bounded time and output. */
export function createNodeMacExec(): MacExec {
  return {
    run(cmd, args, opts = {}) {
      return new Promise<MacExecResult>((resolve) => {
        const out: Buffer[] = [];
        const err: Buffer[] = [];
        let outBytes = 0;
        let settled = false;
        let timedOut = false;
        const finish = (code: number | null, error?: string) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          const stdoutBuffer = Buffer.concat(out);
          resolve({ code, stdout: stdoutBuffer.toString('utf8'), stdoutBuffer, stderr: Buffer.concat(err).toString('utf8'), timedOut, ...(error ? { error } : {}) });
        };
        let child: ReturnType<typeof spawn>;
        try {
          child = spawn(cmd, args, { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
        } catch (error) {
          finish(null, error instanceof Error ? error.message : String(error));
          return;
        }
        const timer = setTimeout(() => { timedOut = true; try { child.kill('SIGKILL'); } catch { /* gone */ } }, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
        timer.unref?.();
        child.stdout?.on('data', (chunk: Buffer) => { outBytes += chunk.length; if (outBytes <= MAX_OUTPUT_BYTES) out.push(chunk); });
        child.stderr?.on('data', (chunk: Buffer) => { if (err.length < 256) err.push(chunk); });
        child.on('error', (error) => finish(null, error.message));
        child.on('close', (code) => finish(timedOut ? null : code));
        try {
          if (opts.input !== undefined) child.stdin?.end(opts.input);
          else child.stdin?.end();
        } catch { /* child already exited */ }
      });
    },
  };
}

export interface RecordedExecCall { cmd: string; args: string[]; input?: string }

/**
 * A recording exec for tests: records every call (cmd + argv + input) and answers through the given
 * handler. It never spawns anything.
 */
export function createRecordingMacExec(
  handler: (cmd: string, args: string[], input: string | undefined) => Partial<MacExecResult> | Promise<Partial<MacExecResult>>,
): MacExec & { calls: RecordedExecCall[] } {
  const calls: RecordedExecCall[] = [];
  return {
    calls,
    async run(cmd, args, opts = {}) {
      const input = opts.input === undefined ? undefined : String(opts.input);
      calls.push({ cmd, args: [...args], ...(input !== undefined ? { input } : {}) });
      const res = await handler(cmd, [...args], input);
      const stdout = res.stdout ?? '';
      return { code: res.code ?? 0, stdout, stdoutBuffer: res.stdoutBuffer ?? Buffer.from(stdout), stderr: res.stderr ?? '', timedOut: res.timedOut ?? false, ...(res.error ? { error: res.error } : {}) };
    },
  };
}

let defaultExec: MacExec | null = null;
/** Process-wide default exec (the node spawner) unless a test installed another. */
export function getDefaultMacExec(): MacExec {
  if (!defaultExec) defaultExec = createNodeMacExec();
  return defaultExec;
}
