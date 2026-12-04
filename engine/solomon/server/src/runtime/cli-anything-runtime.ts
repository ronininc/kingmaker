import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export function cliAnythingBinary(): string {
  const upstreamRoot = String(process.env.SOLOMON_UPSTREAM_ROOT ?? path.join(os.homedir(), 'Projects', 'TSS', '.solomon-upstreams'));
  return String(process.env.SOLOMON_CLI_HUB_BIN ?? path.join(upstreamRoot, 'venv-cli-anything', process.platform === 'win32' ? 'Scripts/cli-hub.exe' : 'bin/cli-hub'));
}

export function inspectCliAnything() {
  const binary = cliAnythingBinary();
  return { installed: existsSync(binary), binary, authority: 'SOLOMON_UPSTREAM_ONLY' as const };
}

/**
 * Full CLI-Hub downstream surface. Callers must cross Solomon's ROOT/session
 * boundary before entering here; CLI-Anything receives no callback authority.
 */
export async function runCliAnything(args: string[]) {
  const status = inspectCliAnything();
  if (!status.installed) throw new Error('CLI_ANYTHING_NOT_PROVISIONED');
  const cleanArgs = args.map((arg) => String(arg)).filter((arg) => !arg.includes('\0'));
  if (cleanArgs.length === 0) cleanArgs.push('list');
  const startedAt = Date.now();
  try {
    const { stdout, stderr } = await execFileAsync(status.binary, cleanArgs, {
      timeout: 30 * 60_000,
      maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, SOLOMON_CLI_ANYTHING_AUTHORITY: 'SOLOMON_ROOT_SESSION' },
    });
    return { ok: true, args: cleanArgs, stdout, stderr, exitCode: 0, durationMs: Date.now() - startedAt };
  } catch (error) {
    const failure = error as Error & { stdout?: string; stderr?: string; code?: number | string };
    return { ok: false, args: cleanArgs, stdout: failure.stdout ?? '', stderr: failure.stderr ?? failure.message, exitCode: failure.code ?? 1, durationMs: Date.now() - startedAt };
  }
}
