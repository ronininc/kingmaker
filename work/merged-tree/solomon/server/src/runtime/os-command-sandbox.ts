// OS COMMAND SANDBOX — the one builder for an OS-contained command line.
//
// Solomon has exactly one general command sandbox. It used to live inside self-build-runtime.ts as the
// private sandboxedInvocation; it is extracted here so the capability trial reuses it instead of growing a
// second sandbox. Two profiles share the same mechanism:
//
//   • 'self-build-workspace' — the historic self-build validation profile, byte-for-byte unchanged:
//       deny network, write the isolated workspace and the system temp directories.
//   • 'trial' — the capability-trial profile, stricter:
//       deny network, write ONLY the listed scratch directories, the candidate checkout read-only,
//       secrets and the governed data root hidden from the command.
//
// macOS = sandbox-exec with an SBPL profile. Linux = bubblewrap (bwrap --unshare-net). Any other host has
// no supported OS sandbox; callers FAIL_CLOSED. This is process containment on the host kernel — there is
// NO VM anywhere in this path, and nothing built here may be described as VM isolation.
//
// Paths handed to the 'trial' profile must already be real paths (realpathSync): sandbox-exec matches the
// resolved vnode path, so "/var/folders/…" never matches an access to "/private/var/folders/…".

import { execFile, spawnSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { platform } from 'node:os';

export type OsSandboxKind = 'macos-sandbox-exec' | 'linux-bwrap';

export interface OsSandboxInvocation {
  executable: string;
  args: string[];
  kind: OsSandboxKind;
}

export type OsSandboxProfile =
  | {
    /** Self-build validation: the workspace and system temp directories are writable. */
    profile: 'self-build-workspace';
    workspace: string;
  }
  | {
    /** Capability trial: only `writable` may be written; `readOnly` is re-exposed through `hidden`. */
    profile: 'trial';
    cwd: string;
    writable: string[];
    readOnly: string[];
    hidden: string[];
  };

export function executableAvailable(command: string): boolean {
  const probe = spawnSync(command, ['--version'], { stdio: 'ignore' });
  return probe.status === 0;
}

/** The OS sandbox this host supports, or null when there is none (callers fail closed). */
export function detectOsSandbox(host: NodeJS.Platform = platform()): OsSandboxKind | null {
  if (host === 'darwin' && existsSync('/usr/bin/sandbox-exec')) return 'macos-sandbox-exec';
  if (host === 'linux' && executableAvailable('bwrap')) return 'linux-bwrap';
  return null;
}

const usable = new Map<OsSandboxKind, boolean>();

/**
 * Whether the sandbox actually STARTS a contained process here, not just whether its binary exists: bwrap
 * is refused on hosts that block unprivileged user namespaces. Probed once per process with a no-op
 * program; the answer is cached.
 */
export function osSandboxUsable(kind: OsSandboxKind): boolean {
  const cached = usable.get(kind);
  if (cached !== undefined) return cached;
  const probe = usableProbe(kind);
  const ok = probe ? spawnSync(probe.command, probe.args, { stdio: 'ignore', timeout: 10_000 }).status === 0 : false;
  usable.set(kind, ok);
  return ok;
}

/** osSandboxUsable for callers that must keep the event loop free; same probe, same per-process cache. */
export async function osSandboxUsableAsync(kind: OsSandboxKind): Promise<boolean> {
  const cached = usable.get(kind);
  if (cached !== undefined) return cached;
  const probe = usableProbe(kind);
  const ok = probe ? await new Promise<boolean>((resolveProbe) => { execFile(probe.command, probe.args, { timeout: 10_000 }, (error) => resolveProbe(!error)); }) : false;
  usable.set(kind, ok);
  return ok;
}

function usableProbe(kind: OsSandboxKind): { command: string; args: string[] } | null {
  const noop = ['/usr/bin/true', '/bin/true'].find((path) => existsSync(path));
  if (!noop) return null;
  return kind === 'macos-sandbox-exec'
    ? { command: '/usr/bin/sandbox-exec', args: ['-p', '(version 1) (allow default) (deny network*)', noop] }
    : {
      command: 'bwrap',
      args: ['--die-with-parent', '--unshare-net', '--unshare-pid', '--unshare-ipc', '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', noop],
    };
}

function sbplString(path: string): string {
  return `"${path.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function subpaths(paths: string[]): string {
  return paths.map((path) => `(subpath ${sbplString(path)})`).join(' ');
}

function requireAbsolute(paths: string[], label: string): void {
  for (const path of paths) {
    if (typeof path !== 'string' || !path.startsWith('/') || path.includes('\0')) {
      throw new Error(`FAIL_CLOSED: OS sandbox ${label} path must be absolute: ${String(path).slice(0, 120)}`);
    }
  }
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function selfBuildWorkspaceInvocation(kind: OsSandboxKind, workspace: string, argv: string[]): OsSandboxInvocation {
  if (kind === 'macos-sandbox-exec') {
    const escaped = workspace.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const policy = `(version 1) (deny default) (allow process*) (allow file-read*) (allow file-write* (subpath "${escaped}") (subpath "/private/tmp") (subpath "/tmp")) (deny network*)`;
    return { executable: '/usr/bin/sandbox-exec', args: ['-p', policy, ...argv], kind };
  }
  return {
    executable: 'bwrap',
    args: [
      '--die-with-parent', '--unshare-net', '--ro-bind', '/', '/',
      '--bind', workspace, workspace, '--tmpfs', '/tmp', '--dev', '/dev', '--proc', '/proc',
      '--chdir', workspace, ...argv,
    ],
    kind,
  };
}

/**
 * The trial SBPL profile: read everything → hide the contents of secrets and the data root → re-expose the
 * checkout and scratch → write only scratch → deny every network operation. Metadata stays readable so path
 * resolution works; file contents of a hidden path do not. The re-expose rule must name the SAME operation
 * as the hide rule (file-read-data): an (allow file-read* …) after a (deny file-read-data …) does not undo
 * it — checked against sandbox-exec on macOS 26.
 */
export function trialSandboxExecPolicy(spec: { writable: string[]; readOnly: string[]; hidden: string[] }): string {
  const rules = ['(version 1)', '(deny default)', '(allow process*)', '(allow sysctl-read)', '(allow file-read*)'];
  if (spec.hidden.length) rules.push(`(deny file-read-data ${subpaths(spec.hidden)})`);
  const exposed = [...spec.readOnly, ...spec.writable];
  if (exposed.length) rules.push(`(allow file-read-data ${subpaths(exposed)})`);
  const writes = [subpaths(spec.writable), '(literal "/dev/null")'].filter(Boolean).join(' ');
  rules.push(`(allow file-write* ${writes})`);
  rules.push('(deny network*)');
  return rules.join(' ');
}

/** The trial bubblewrap argv (before the command). The whole host is read-only; hidden paths are masked. */
export function trialBwrapArgs(spec: { cwd: string; writable: string[]; readOnly: string[]; hidden: string[] }): string[] {
  const args = ['--die-with-parent', '--unshare-net', '--unshare-pid', '--unshare-ipc', '--ro-bind', '/', '/'];
  for (const path of spec.hidden) {
    if (!existsSync(path)) continue;
    if (isDirectory(path)) args.push('--tmpfs', path);
    else args.push('--ro-bind', '/dev/null', path);
  }
  args.push('--dev', '/dev', '--proc', '/proc');
  for (const path of spec.readOnly) args.push('--ro-bind', path, path);
  for (const path of spec.writable) args.push('--bind', path, path);
  args.push('--chdir', spec.cwd);
  return args;
}

/**
 * Wrap argv (argv[0] is the program; no shell anywhere) in the host's OS sandbox for the given profile.
 * Never returns an uncontained invocation.
 */
export function buildOsSandboxInvocation(kind: OsSandboxKind, profile: OsSandboxProfile, argv: string[]): OsSandboxInvocation {
  if (!argv.length || argv.some((part) => typeof part !== 'string' || part.includes('\0')) || !argv[0]) {
    throw new Error('FAIL_CLOSED: OS sandbox command must be a non-empty argv of plain strings.');
  }
  if (profile.profile === 'self-build-workspace') return selfBuildWorkspaceInvocation(kind, profile.workspace, argv);
  requireAbsolute([profile.cwd], 'cwd');
  requireAbsolute(profile.writable, 'writable');
  requireAbsolute(profile.readOnly, 'read-only');
  requireAbsolute(profile.hidden, 'hidden');
  if (kind === 'macos-sandbox-exec') {
    return { executable: '/usr/bin/sandbox-exec', args: ['-p', trialSandboxExecPolicy(profile), ...argv], kind };
  }
  return { executable: 'bwrap', args: [...trialBwrapArgs(profile), ...argv], kind };
}
