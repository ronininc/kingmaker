// Portable `npm` spawning for Solomon's build/packaging/proof scripts.
//
// WHY THIS EXISTS. On Windows `npm` is `npm.cmd`, a batch shim. Spawning a bare `npm`
// without a shell never resolves it (libuv only tries .com/.exe → ENOENT), and
// since the CVE-2024-27980 fix Node refuses to spawn a .cmd/.bat without
// `shell: true` (EINVAL). Either way the calling script dies — and when it did
// `process.exit(result.status ?? 1)` it died SILENTLY, because a failed spawn has
// `status === null` and `result.error` was never printed.
//
// The spec returned here works on every host:
//   1. Prefer running npm's own JS entry point with the CURRENT node binary
//      (`process.execPath npm-cli.js …`). `npm run` exports npm_execpath for
//      exactly this purpose; when it is absent we look for the npm that ships
//      next to this node. No shell, no .cmd shim, no argument re-quoting.
//   2. Otherwise fall back to `npm.cmd` through a shell on Windows (arguments
//      containing whitespace or shell metacharacters are quoted) and plain
//      `npm` elsewhere.
//
// Every helper is pure/injectable (platform, env, execPath, existsSync) so the
// Windows branch is unit-testable from a Linux or macOS host.

import { spawn, spawnSync } from 'node:child_process';
import { existsSync as fsExistsSync } from 'node:fs';
import path from 'node:path';

function isNpmCliScript(candidate) {
  if (!candidate) return false;
  const base = String(candidate).split(/[\\/]/).pop().toLowerCase();
  return base === 'npm-cli.js' || base === 'npm-cli.cjs' || base === 'npm-cli.mjs';
}

/** Candidate npm-cli.js locations bundled next to a node binary (official installers + tarballs). */
export function bundledNpmCliCandidates(execPath, platform) {
  const pathApi = platform === 'win32' ? path.win32 : path.posix;
  const binDir = pathApi.dirname(execPath);
  return platform === 'win32'
    ? [pathApi.join(binDir, 'node_modules', 'npm', 'bin', 'npm-cli.js')]
    : [
      pathApi.join(binDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
      pathApi.join(binDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    ];
}

/** Quote one argument for cmd.exe when it has to go through a shell. */
export function quoteForWindowsShell(arg) {
  const value = String(arg);
  if (value.length > 0 && !/[\s"&|<>^()%!,;=]/.test(value)) return value;
  return `"${value.replace(/"/g, '""')}"`;
}

/**
 * Resolve how to run `npm <args>` on this host.
 * @returns {{ command: string, args: string[], shell: boolean, via: 'npm-cli' | 'npm-cmd-shell' | 'npm-path' }}
 */
export function npmSpawnSpec(args = [], options = {}) {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const execPath = options.execPath ?? process.execPath;
  const exists = options.existsSync ?? fsExistsSync;
  const list = args.map(String);

  const fromEnv = String(env.npm_execpath ?? '').trim();
  const cli = isNpmCliScript(fromEnv) && exists(fromEnv)
    ? fromEnv
    : bundledNpmCliCandidates(execPath, platform).find((candidate) => exists(candidate));
  if (cli) {
    return { command: execPath, args: [cli, ...list], shell: false, via: 'npm-cli' };
  }
  if (platform === 'win32') {
    return { command: 'npm.cmd', args: list.map(quoteForWindowsShell), shell: true, via: 'npm-cmd-shell' };
  }
  return { command: 'npm', args: list, shell: false, via: 'npm-path' };
}

/** Human-readable command line for diagnostics. */
export function describeNpmCommand(args = []) {
  return `npm ${args.map(String).join(' ')}`.trim();
}

/**
 * Explain a spawnSync result that is not a clean exit 0 (spawn error, signal, or
 * non-zero status). Returns null for success.
 */
export function describeSpawnFailure(result, label) {
  if (!result) return `${label}: no result`;
  if (result.error) return `${label}: could not start (${result.error.code ?? 'ERROR'}: ${result.error.message})`;
  if (result.signal) return `${label}: terminated by signal ${result.signal}`;
  if (typeof result.status !== 'number') return `${label}: produced no exit status`;
  if (result.status !== 0) return `${label}: exited ${result.status}`;
  return null;
}

/** spawnSync(`npm <args>`) portably. Options are passed through (shell is decided here). */
export function spawnNpmSync(args, options = {}, specOptions = {}) {
  const spec = npmSpawnSpec(args, { env: options.env, ...specOptions });
  return spawnSync(spec.command, spec.args, { ...options, shell: spec.shell });
}

/** spawn(`npm <args>`) portably. Options are passed through (shell is decided here). */
export function spawnNpm(args, options = {}, specOptions = {}) {
  const spec = npmSpawnSpec(args, { env: options.env, ...specOptions });
  return spawn(spec.command, spec.args, { ...options, shell: spec.shell });
}

/**
 * Run `npm <args>` with inherited stdio; on any failure print WHY (never a bare
 * exit 1) and exit non-zero. Returns only on success.
 */
export function runNpmOrExit(args, options = {}, specOptions = {}) {
  const result = spawnNpmSync(args, { stdio: 'inherit', ...options }, specOptions);
  const failure = describeSpawnFailure(result, describeNpmCommand(args));
  if (failure) {
    console.error(`[npm] ${failure}`);
    process.exit(typeof result.status === 'number' && result.status !== 0 ? result.status : 1);
  }
  return result;
}
