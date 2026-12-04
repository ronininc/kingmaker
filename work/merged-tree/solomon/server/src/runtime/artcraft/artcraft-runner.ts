// ARTCRAFT RUNNER — one contained, argv-only invocation of an ArtCraft CLI.
//
// Every call runs inside the host's OS sandbox (Linux bubblewrap --unshare-net, macOS sandbox-exec
// (deny network*)): no network, writes only to the job directory, the operator's home / temp / data root /
// secrets hidden except the binary's own folder, the job directory and the declared input files. The
// child gets a scrubbed environment (PATH + locale; HOME and TMPDIR are the job directory), so no token
// in Solomon's process ever reaches it. There is no shell anywhere on this path.
//
// The sandbox is REQUIRED by default: with no usable OS sandbox the call is refused, because "local-first,
// no cloud round-trips" is the build order's rule and only the kernel can prove it. The operator may set
// SOLOMON_ARTCRAFT_OS_SANDBOX=off to run with the scrubbed environment only; the receipt then says the
// network was NOT kernel-blocked.

import { spawn } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { dirname, sep } from 'node:path';
import { buildOsSandboxInvocation, type OsSandboxKind } from '../os-command-sandbox.js';
import { paceChild, runningTimeout } from '../paced-heavy-job.js';
import { cadChildEnv, cadHiddenRoots, cadOsSandboxAsync } from '../fabrication/cad-script-sandbox.js';

export interface ArtcraftInvocation {
  /** The resolved CLI binary (absolute). */
  bin: string;
  /** Arguments after the binary. Plain strings, never interpreted by a shell. */
  args: string[];
  /** The job directory: the child's cwd, HOME and TMPDIR, and the ONLY place it may write. */
  jobDir: string;
  /** Input files or folders the child must read (re-exposed read-only through the hidden roots). */
  readOnly: string[];
  /** Solomon-owned folders the child may also write (LightCraft's persistent library). Never operator input. */
  writable?: string[];
  timeoutMs: number;
  signal?: AbortSignal | null;
}

export interface ArtcraftContainment {
  osSandbox: OsSandboxKind | null;
  networkKernelBlocked: boolean;
  envScrubbed: true;
  detail: string;
}

export interface ArtcraftProcessResult {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
  ms: number;
  containment: ArtcraftContainment;
}

export type ArtcraftSpawn = (inv: ArtcraftInvocation) => Promise<ArtcraftProcessResult>;

const OUTPUT_CAP = 256_000;

function real(path: string): string | null {
  try { return existsSync(path) ? realpathSync(path) : null; } catch { return null; }
}

function within(child: string, parent: string): boolean {
  return child === parent || child.startsWith(parent.endsWith(sep) ? parent : `${parent}${sep}`);
}

export function artcraftSandboxSetting(env: NodeJS.ProcessEnv = process.env): 'require' | 'off' {
  return /^(off|0|false|no)$/i.test(String(env.SOLOMON_ARTCRAFT_OS_SANDBOX ?? '').trim()) ? 'off' : 'require';
}

export type ContainedCommand =
  | { ok: true; executable: string; args: string[]; env: NodeJS.ProcessEnv; cwd: string; containment: ArtcraftContainment }
  | { ok: false; detail: string };

/** The contained command line for one invocation, or the reason it is refused. */
export async function containArtcraftCommand(inv: ArtcraftInvocation, env: NodeJS.ProcessEnv = process.env): Promise<ContainedCommand> {
  const jobDir = real(inv.jobDir);
  if (!jobDir) return { ok: false, detail: 'ARTCRAFT_SANDBOX_FAIL_CLOSED: the job directory does not exist.' };
  const childEnv = cadChildEnv(jobDir, { XDG_CONFIG_HOME: jobDir, XDG_CACHE_HOME: jobDir, XDG_DATA_HOME: jobDir });
  const argv = [inv.bin, ...inv.args];
  if (argv.some((part) => typeof part !== 'string' || part.includes('\0'))) return { ok: false, detail: 'ARTCRAFT_SANDBOX_FAIL_CLOSED: argv must be plain strings.' };
  const kind = await cadOsSandboxAsync();
  if (!kind) {
    if (artcraftSandboxSetting(env) === 'require') {
      return { ok: false, detail: 'ARTCRAFT_OS_SANDBOX_UNAVAILABLE: this host has no usable OS sandbox (macOS sandbox-exec or Linux bubblewrap), so the ArtCraft call was not run. Install bubblewrap, or set SOLOMON_ARTCRAFT_OS_SANDBOX=off to run without a kernel network block.' };
    }
    return {
      ok: true, executable: inv.bin, args: inv.args, env: childEnv, cwd: jobDir,
      containment: { osSandbox: null, networkKernelBlocked: false, envScrubbed: true, detail: 'SOLOMON_ARTCRAFT_OS_SANDBOX=off: scrubbed environment only; network and file access are NOT kernel-blocked.' },
    };
  }
  const hidden = cadHiddenRoots();
  if (hidden.some((secret) => within(secret, jobDir))) {
    return { ok: false, detail: `ARTCRAFT_SANDBOX_FAIL_CLOSED: the job directory ${jobDir} contains a protected root; refusing to make it writable.` };
  }
  const extra = (inv.writable ?? []).map((path) => real(path));
  if (extra.some((path) => !path)) return { ok: false, detail: 'ARTCRAFT_SANDBOX_FAIL_CLOSED: a writable folder does not exist.' };
  const exposing = (extra as string[]).find((dir) => hidden.some((secret) => within(secret, dir)));
  if (exposing) return { ok: false, detail: `ARTCRAFT_SANDBOX_FAIL_CLOSED: ${exposing} contains a protected root; refusing to make it writable.` };
  const binDir = real(dirname(inv.bin));
  if (!binDir) return { ok: false, detail: 'ARTCRAFT_SANDBOX_FAIL_CLOSED: the binary folder does not exist.' };
  const inputs = inv.readOnly.map((path) => real(path));
  if (inputs.some((path) => !path)) return { ok: false, detail: 'ARTCRAFT_SANDBOX_FAIL_CLOSED: an input file does not exist.' };
  const readOnly = [...new Set([binDir, ...(inputs as string[])])].filter((path) => !hidden.some((secret) => within(secret, path)));
  const invocation = buildOsSandboxInvocation(kind, { profile: 'trial', cwd: jobDir, writable: [jobDir, ...(extra as string[])], readOnly, hidden }, argv);
  return {
    ok: true, executable: invocation.executable, args: invocation.args, env: childEnv, cwd: jobDir,
    containment: {
      osSandbox: kind, networkKernelBlocked: true, envScrubbed: true,
      detail: `${kind === 'macos-sandbox-exec' ? 'sandbox-exec' : 'bubblewrap'}: no network, writes only to the job directory, home/temp/data roots hidden except the binary, the inputs and the job directory.`,
    },
  };
}

/** Run one contained invocation. Never throws: a refusal or spawn error comes back as code -1 with the reason. */
export const runArtcraftContained: ArtcraftSpawn = async (inv) => {
  const started = Date.now();
  const contained = await containArtcraftCommand(inv);
  if (!contained.ok) {
    return { code: -1, stdout: '', stderr: contained.detail, timedOut: false, aborted: false, ms: 0, containment: { osSandbox: null, networkKernelBlocked: false, envScrubbed: true, detail: contained.detail } };
  }
  return new Promise((resolveRun) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let aborted = false;
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(contained.executable, contained.args, { cwd: contained.cwd, env: contained.env, stdio: ['ignore', 'pipe', 'pipe'], shell: false, windowsHide: true });
    } catch (error) {
      resolveRun({ code: -1, stdout, stderr: String(error), timedOut, aborted, ms: Date.now() - started, containment: contained.containment });
      return;
    }
    const cap = (s: string, d: Buffer) => (s.length > OUTPUT_CAP ? s : s + String(d));
    child.stdout?.on('data', (d: Buffer) => { stdout = cap(stdout, d); });
    child.stderr?.on('data', (d: Buffer) => { stderr = cap(stderr, d); });
    // sandbox-exec execs the app in place: inside a paced (background, heavy) step the app is paced, and the
    // limit counts running time only. Anywhere else this is a plain timer.
    paceChild(child);
    const timer = runningTimeout(child, inv.timeoutMs, () => { timedOut = true; child.kill('SIGKILL'); });
    const onAbort = () => { aborted = true; child.kill('SIGKILL'); };
    inv.signal?.addEventListener('abort', onAbort, { once: true });
    let settled = false;
    const done = (code: number, extra = '') => {
      if (settled) return;
      settled = true;
      timer.clear();
      inv.signal?.removeEventListener('abort', onAbort);
      resolveRun({ code, stdout, stderr: `${stderr}${extra}`, timedOut, aborted, ms: Date.now() - started, containment: contained.containment });
    };
    child.on('error', (error) => done(-1, String(error)));
    child.on('close', (code) => done(code ?? -1));
  });
};
