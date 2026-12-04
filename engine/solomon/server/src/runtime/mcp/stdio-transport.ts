// MCP HUB — stdio transport: one local MCP server as a child process speaking newline-delimited
// JSON-RPC on stdin/stdout.
//
// Launch discipline (the child executes code on the owner's machine, so adding one is a RED, owner-confirmed
// action whose card shows the exact program, argv, folder and env; this module enforces the mechanical half):
//   • spawn(command, args, { shell: false }) — never through a shell, so arguments are never re-parsed.
//   • WHAT the launch line does is NOT decided here by screening interpreter flags. A denylist over every
//     interpreter's inline-code grammar cannot be complete (six review rounds each found a new spelling), so it was
//     replaced by an ALLOWLIST of recognised MCP launch shapes (launch-shape.ts). A line that matches no shape is not
//     refused: it becomes an UNRECOGNISED-launch RED proposal that shows the argv verbatim and needs a typed operator
//     on the screen.
//   • What remains here are the few HARD refusals that hold whatever the shape (validateStdioLaunch):
//       – a POSIX shell / cmd as the command (also behind `env`) with -c (or any -…c… flag bundle, --command,
//         fish -C, cmd /c /k /r) or with a shell-metacharacter argument, and `env -S/--split-string` (spec: the
//         shell's own command-string form is never a launch line);
//       – SOLOMON_* env; loader / startup-hook env (LD_*, DYLD_*, NODE_OPTIONS, PYTHONPATH, PERL5OPT, BASH_ENV,
//         PATH …) — they make the child run code the confirmed line does not show; install-steering / config-root
//         env (UV_*, PIP_*, HOME, XDG_*, CA-bundle overrides …) — they change WHICH package the launcher fetches;
//       – NUL / newline in the command, NUL in an argument, over-long or too many arguments, a malformed env name.
//   • The child env is a MINIMAL allowlist: PATH, HOME, LANG, TMPDIR from this process, plus the
//     operator-configured vars. A configured value of the form 'vault:<id>' is resolved at spawn time
//     through the credentials vault (audited). SOLOMON_* variables are NEVER passed, configured or not.
//   • stderr is kept in an 8 KB ring buffer for diagnostics (never logged wholesale, never ledgered).
//   • Child exit (or spawn failure) closes the transport with MCP_TRANSPORT_CLOSED.
import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { basename } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { classifyMessage, encodeLine, LineDecoder, McpError, type JsonRpcMessage } from './jsonrpc.js';
import type { McpTransport, McpTransportDiagnostics } from './types.js';

type Child = ChildProcessByStdio<Writable, Readable, Readable>;

export const STDERR_RING_BYTES = 8 * 1024;
export const INHERITED_ENV_ALLOWLIST = Object.freeze(['PATH', 'HOME', 'LANG', 'TMPDIR']);
/** POSIX-style shells (and cmd) whose command-string flag is hard-refused. PowerShell is not parsed here: any
 *  PowerShell line is an unrecognised launch (shown verbatim on a RED card). */
const SHELLS = new Set([
  'sh', 'bash', 'zsh', 'dash', 'ksh', 'mksh', 'fish', 'csh', 'tcsh', 'ash', 'busybox', 'cmd',
  'oksh', 'loksh', 'pdksh', 'yash', 'hush', 'posh', 'rbash',
]);
const SHELL_METACHARACTERS = /[;&|`$<>(){}\[\]*?!~\\'"\n\r\t#]/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const VAULT_REF = /^vault:[A-Za-z0-9_.:-]{1,200}$/;
export const STDIO_MAX_ARGS = 64;
export const STDIO_MAX_ARG_LENGTH = 4096;

export interface StdioLaunchSpec {
  command: string;
  args: string[];
  cwd?: string | null;
  /** Operator-configured env. A value may be 'vault:<credentialId>' (resolved at spawn). */
  env?: Record<string, string>;
}

/** Resolves a 'vault:<id>' reference to its secret value, or null when it cannot be resolved (fail closed). */
export type VaultReferenceResolver = (reference: string) => string | null;

export function isVaultReference(value: string): boolean {
  return VAULT_REF.test(String(value ?? ''));
}

function commandName(command: string): string {
  return basename(String(command ?? '')).toLowerCase().replace(/\.(exe|cmd|bat|com)$/, '');
}

function isShellName(name: string): boolean {
  return SHELLS.has(name) || /^(ba|da|z|k|mk|c|tc|a|y|rba|lk|ok|lok|pdk|hu|po)?sh[0-9.]*$/.test(name);
}

/** The shell's command-string flag (sh -c, bash -lc, fish -C, cmd /c …), or null. */
function shellCommandStringFlag(shell: string, args: string[]): string | null {
  for (const raw of args) {
    const a = String(raw);
    if (shell === 'cmd') { if (/^\/[ckr]/i.test(a)) return a; continue; }
    if (/^-[A-Za-z]*c[A-Za-z]*$/.test(a) || /^--command(=|$)/.test(a)) return a;
    if (shell === 'fish' && (/^-[A-Za-z]*C/.test(a) || /^--init-command(=|$)/.test(a))) return a;
  }
  return null;
}

/**
 * A Windows batch file (.cmd / .bat, any case; Windows ignores trailing dots and spaces in a file name, and an NTFS
 * ':stream' suffix still names the file): Windows runs it through cmd.exe, which re-parses the argv (fixer round 11).
 */
export function isWindowsBatchFile(command: string): boolean {
  const name = String(command ?? '').split(/[\\/]/).pop() ?? '';
  return /\.(cmd|bat)[.\s]*(:.*)?$/i.test(name);
}

/** Loader / startup-hook env vars: each one makes the child load or run code the command line does not show. */
export const LOADER_INJECTION_ENV = /^(LD_[A-Z0-9_]*|DYLD_[A-Z0-9_]*|NODE_OPTIONS|NODE_PATH|NODE_REPL_EXTERNAL_MODULE|ELECTRON_RUN_AS_NODE|PYTHONSTARTUP|PYTHONPATH|PYTHONHOME|PYTHONINSPECT|PYTHONUSERBASE|PERL5OPT|PERL5LIB|PERLLIB|PERL5DB|RUBYOPT|RUBYLIB|BASH_ENV|ENV|ZDOTDIR|SHELLOPTS|BASHOPTS|PS4|PROMPT_COMMAND|IFS|JAVA_TOOL_OPTIONS|_JAVA_OPTIONS|JDK_JAVA_OPTIONS|GCONV_PATH|GLIBC_TUNABLES|MALLOC_[A-Z0-9_]*|LUA_INIT[A-Z0-9_]*|PHPRC|PHP_INI_SCAN_DIR|GIT_[A-Z0-9_]*|NPM_CONFIG_[A-Z0-9_]*|PATH|DOTNET_[A-Z0-9_]*|COREHOST_[A-Z0-9_]*|CORECLR_[A-Z0-9_]*|COMPLUS_[A-Z0-9_]*|CLASSPATH|JAVA_HOME|R_PROFILE[A-Z0-9_]*|R_ENVIRON[A-Z0-9_]*|R_LIBS[A-Z0-9_]*|PAGER|MANPAGER|EDITOR|VISUAL|LESSOPEN|LESSCLOSE|SSH_ASKPASS|SUDO_ASKPASS|JULIA_DEPOT_PATH|JULIA_LOAD_PATH|JULIA_PROJECT|JULIA_BINDIR|JULIA_EDITOR|JULIA_PKG_[A-Z0-9_]*|EMACS[A-Z0-9_]*|ALTERNATE_EDITOR)$/i;

/**
 * Install-steering / config-root env vars: they redirect WHICH code a launcher fetches or which config it reads
 * (package index, registry, proxy trust root, home / config folder), so the confirmed `uvx mcp-server-git` would
 * really install something else. Refused outright — never merely hidden on the card.
 */
export const INSTALL_STEERING_ENV = /^(UV_[A-Z0-9_]*|PIP_[A-Z0-9_]*|PIPX_[A-Z0-9_]*|POETRY_[A-Z0-9_]*|PDM_[A-Z0-9_]*|HATCH_[A-Z0-9_]*|CONDA_[A-Z0-9_]*|MAMBA_[A-Z0-9_]*|YARN_[A-Z0-9_]*|PNPM_[A-Z0-9_]*|COREPACK_[A-Z0-9_]*|BUN_[A-Z0-9_]*|BUNFIG[A-Z0-9_]*|DENO_[A-Z0-9_]*|GEM_[A-Z0-9_]*|BUNDLE_[A-Z0-9_]*|RUBYGEMS_[A-Z0-9_]*|CARGO_[A-Z0-9_]*|RUSTUP_[A-Z0-9_]*|GOPROXY|GOFLAGS|GOSUMDB|GONOSUMDB|GONOSUMCHECK|GONOPROXY|GOINSECURE|GOPRIVATE|GOTOOLCHAIN|GOPATH|GOROOT|DOCKER_[A-Z0-9_]*|PODMAN_[A-Z0-9_]*|CONTAINER_HOST|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|XDG_[A-Z0-9_]*|NODE_EXTRA_CA_CERTS|SSL_CERT_FILE|SSL_CERT_DIR|REQUESTS_CA_BUNDLE|CURL_CA_BUNDLE)$/i;

/** Why a configured env NAME is hard-refused, or null. */
export function stdioEnvNameProblem(name: string): string | null {
  if (!ENV_NAME.test(name)) return `Invalid env var name "${name.slice(0, 40)}".`;
  if (/^SOLOMON_/i.test(name)) return `SOLOMON_* variables are never passed to an MCP server ("${name}").`;
  if (LOADER_INJECTION_ENV.test(name)) return `The env var "${name}" makes the process load or run code the command line does not show (loader / startup hook); it is refused. Put what it loads into the command and arguments instead.`;
  if (INSTALL_STEERING_ENV.test(name)) return `The env var "${name}" steers which package, registry, index or config folder the launcher uses, so what runs would not be what the command line shows; it is refused.`;
  return null;
}

/**
 * The HARD launch refusals (pure). This is NOT the authorization and NOT a judgement of what the line does — adding a
 * stdio server is a RED proposal the owner confirms, and the line is classified against the recognised launch shapes
 * (launch-shape.ts) for the card. This only refuses what is never a launch line whatever it would run.
 */
export function validateStdioLaunch(spec: StdioLaunchSpec): { ok: true } | { ok: false; reason: string } {
  const command = String(spec?.command ?? '').trim();
  if (!command) return { ok: false, reason: 'A command is required.' };
  if (command.includes('\0') || /[\n\r]/.test(command)) return { ok: false, reason: 'The command contains a control character.' };
  if (isWindowsBatchFile(command)) return { ok: false, reason: `Refused: ${JSON.stringify(basename(command).slice(0, 80))} is a Windows batch file (.cmd / .bat). Windows runs it through cmd.exe, which re-parses every argument as a command line (so an argument is not data), and Node refuses to spawn one without a shell. Point the command at the program itself (node.exe <script>, the server's .exe).` };
  if (!Array.isArray(spec.args ?? [])) return { ok: false, reason: 'args must be an array of strings.' };
  const args = (spec.args ?? []).map((a) => String(a));
  if (args.length > STDIO_MAX_ARGS) return { ok: false, reason: `Too many arguments (max ${STDIO_MAX_ARGS}).` };
  if (args.some((a) => a.includes('\0') || a.length > STDIO_MAX_ARG_LENGTH)) return { ok: false, reason: 'An argument contains a NUL byte or is too long.' };

  let effective = commandName(command);
  let effectiveArgs = args;
  // Unwrap `env [-i] [VAR=val …] <cmd> …` exactly as env parses it, so a shell cannot hide behind it.
  if (effective === 'env') {
    let index = 0;
    for (; index < args.length; index += 1) {
      const a = args[index];
      if (a === '-i' || a === '--ignore-environment' || a === '-') continue;
      if (a === '--') { index += 1; break; }
      if (a.startsWith('-')) return { ok: false, reason: `Refused: env option "${a.slice(0, 40)}" is not allowed (-S/--split-string re-parses a string as a command line; options that take values are refused).` };
      const eq = a.indexOf('=');
      if (eq >= 0) { // env treats ANY pre-command argument containing '=' as an assignment
        const problem = stdioEnvNameProblem(a.slice(0, eq));
        if (problem) return { ok: false, reason: problem };
        continue;
      }
      break;
    }
    if (index >= args.length) return { ok: false, reason: '`env` without a command is not an MCP server.' };
    effective = commandName(args[index]);
    effectiveArgs = args.slice(index + 1);
  }
  if (isShellName(effective)) {
    const flag = shellCommandStringFlag(effective, effectiveArgs);
    if (flag) return { ok: false, reason: `Refused: "${effective} ${flag}" would run an inline shell command. Point the command at the MCP server binary or script instead.` };
    const meta = effectiveArgs.find((a) => SHELL_METACHARACTERS.test(a));
    if (meta !== undefined) return { ok: false, reason: `Refused: a shell was given an argument with shell metacharacters (${JSON.stringify(meta.slice(0, 40))}).` };
  }
  for (const [name, value] of Object.entries(spec.env ?? {})) {
    const problem = stdioEnvNameProblem(name);
    if (problem) return { ok: false, reason: problem };
    if (typeof value !== 'string') return { ok: false, reason: `Env var "${name}" must be a string.` };
    if (value.includes('\0')) return { ok: false, reason: `Env var "${name}" contains a NUL byte.` };
  }
  if (spec.cwd != null && (typeof spec.cwd !== 'string' || spec.cwd.includes('\0'))) return { ok: false, reason: 'cwd must be a plain path.' };
  return { ok: true };
}

/**
 * The child's PATH keeps only ABSOLUTE entries (fixer round 13). An empty entry ('a::b', a leading / trailing ':')
 * or a relative one ('.', 'bin') is searched in the child's WORKING folder — which the proposer picked — by every
 * PATH lookup the child makes: `#!/usr/bin/env node` in npx, npm / uv starting node / python / sh. Reproduced: with
 * PATH ':/usr/bin', the real npx ran a ./node planted in the working folder.
 */
export function absolutePathEntries(pathValue: string, platform: NodeJS.Platform = process.platform): string {
  const sep = platform === 'win32' ? ';' : ':';
  const abs = platform === 'win32' ? (p: string) => /^([A-Za-z]:[\\/]|[\\/]{2}[^\\/])/.test(p) : (p: string) => p.startsWith('/');
  return String(pathValue ?? '').split(sep).filter((entry) => entry && abs(entry)).join(sep);
}

/**
 * The child env: ONLY the allowlisted inherited vars plus the configured ones (vault refs resolved).
 * SOLOMON_* never passes even if configured. Throws MCP_SPAWN_REFUSED when a vault ref cannot be resolved.
 */
export function buildChildEnv(configured: Record<string, string> | undefined, resolveVault: VaultReferenceResolver | null, parent: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of INHERITED_ENV_ALLOWLIST) {
    const value = parent[key];
    if (typeof value === 'string' && value) env[key] = key === 'PATH' ? absolutePathEntries(value) : value;
  }
  for (const [name, raw] of Object.entries(configured ?? {})) {
    if (!ENV_NAME.test(name) || /^SOLOMON_/i.test(name)) continue;
    let value = String(raw ?? '');
    if (isVaultReference(value)) {
      const resolved = resolveVault ? resolveVault(value) : null;
      if (resolved === null || resolved === undefined) throw new McpError('MCP_SPAWN_REFUSED', `The vault reference for env var "${name}" could not be resolved; the server was not started.`);
      value = resolved;
    }
    env[name] = value;
  }
  return env;
}

// Every live child, so a parent exit never orphans an MCP server process (8 GB budget: no stray residents).
const LIVE_CHILDREN = new Set<Child>();
let exitHookInstalled = false;
function trackChild(child: Child): void {
  LIVE_CHILDREN.add(child);
  child.once('exit', () => LIVE_CHILDREN.delete(child));
  if (!exitHookInstalled) {
    exitHookInstalled = true;
    process.once('exit', () => { for (const c of LIVE_CHILDREN) { try { c.kill('SIGTERM'); } catch { /* already gone */ } } });
  }
}

export interface StdioTransportOptions {
  resolveVault?: VaultReferenceResolver | null;
  /** Parent env the allowlist is read from (tests pass a synthetic one). */
  parentEnv?: NodeJS.ProcessEnv;
  stderrBytes?: number;
}

export class StdioTransport implements McpTransport {
  readonly kind = 'stdio' as const;
  onmessage?: (message: JsonRpcMessage) => void;
  onclose?: (error: McpError) => void;
  private child: Child | null = null;
  private readonly decoder = new LineDecoder();
  private stderr = '';
  private invalidFrames = 0;
  private closed = false;
  private closeEmitted = false;

  constructor(private readonly spec: StdioLaunchSpec, private readonly options: StdioTransportOptions = {}) {}

  async start(): Promise<void> {
    if (this.child || this.closed) throw new McpError('MCP_TRANSPORT_CLOSED', 'stdio transport already started or closed');
    const verdict = validateStdioLaunch(this.spec);
    if (!verdict.ok) throw new McpError('MCP_SPAWN_REFUSED', verdict.reason);
    const env = buildChildEnv(this.spec.env, this.options.resolveVault ?? null, this.options.parentEnv ?? process.env);
    const child = spawn(this.spec.command, this.spec.args.map(String), {
      shell: false,
      cwd: this.spec.cwd || undefined,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    }) as Child;
    this.child = child;
    trackChild(child);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => this.onStdout(chunk));
    child.stderr.on('data', (chunk: string) => this.onStderr(chunk));
    child.stdin.on('error', () => { /* EPIPE after exit — surfaced through 'exit' */ });
    child.once('exit', (code, signal) => {
      const tail = this.stderr.trim().split('\n').slice(-3).join(' | ').slice(0, 300);
      this.emitClose(new McpError('MCP_TRANSPORT_CLOSED', `MCP server process exited (${signal ?? `code ${code}`})${tail ? `; stderr: ${tail}` : ''}`));
    });
    await new Promise<void>((resolve, reject) => {
      child.once('spawn', () => resolve());
      child.once('error', (error) => {
        this.emitClose(new McpError('MCP_TRANSPORT_CLOSED', `could not start "${basename(this.spec.command)}": ${error.message}`));
        reject(new McpError('MCP_TRANSPORT_CLOSED', `could not start "${basename(this.spec.command)}": ${error.message}`));
      });
    });
  }

  private onStdout(chunk: string): void {
    for (const line of this.decoder.push(chunk)) {
      if (!line.ok) { this.invalidFrames += 1; continue; }
      const classified = classifyMessage(line.value);
      if (classified.kind === 'invalid') { this.invalidFrames += 1; continue; }
      try { this.onmessage?.(classified.message); } catch { /* a handler fault never kills the pipe */ }
    }
  }

  private onStderr(chunk: string): void {
    const cap = this.options.stderrBytes ?? STDERR_RING_BYTES;
    this.stderr = (this.stderr + chunk).slice(-cap);
  }

  async send(message: JsonRpcMessage): Promise<void> {
    const child = this.child;
    if (!child || this.closed || child.stdin.destroyed || !child.stdin.writable) throw new McpError('MCP_TRANSPORT_CLOSED', 'the MCP server process is not running');
    await new Promise<void>((resolve, reject) => {
      child.stdin.write(encodeLine(message), 'utf8', (error) => {
        if (error) reject(new McpError('MCP_TRANSPORT_CLOSED', `write to MCP server failed: ${error.message}`));
        else resolve();
      });
    });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const child = this.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      this.emitClose(new McpError('MCP_TRANSPORT_CLOSED', 'stdio transport closed'));
      return;
    }
    const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
    try { child.stdin.end(); } catch { /* already closed */ }
    const term = setTimeout(() => { try { child.kill('SIGTERM'); } catch { /* gone */ } }, 1_000);
    const kill = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, 3_000);
    term.unref(); kill.unref();
    await Promise.race([exited, new Promise<void>((resolve) => { const t = setTimeout(resolve, 4_000); t.unref(); })]);
    clearTimeout(term); clearTimeout(kill);
    this.emitClose(new McpError('MCP_TRANSPORT_CLOSED', 'stdio transport closed'));
  }

  setProtocolVersion(): void { /* stdio carries no version header */ }
  resetSession(): void { /* stdio sessions are the process itself */ }

  diagnostics(): McpTransportDiagnostics {
    return { kind: 'stdio', stderrTail: this.stderr, sessionId: null, pid: this.child?.pid ?? null, invalidFrames: this.invalidFrames };
  }

  private emitClose(error: McpError): void {
    if (this.closeEmitted) return;
    this.closeEmitted = true;
    this.closed = true;
    try { this.onclose?.(error); } catch { /* ignore */ }
  }
}
