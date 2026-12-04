/**
 * Solomon UNIVERSAL BUILDER — per-language validation in a CONTAINED child process
 * (SOLOMON_UNIVERSAL_BUILDER.md §3.5).
 *
 * Every test / lint command a stack runs goes through here. What "contained" means is reported
 * per run, honestly, never rounded up:
 *
 *   • always: argv spawn (no shell), a SCRUBBED environment (a fixed allowlist — none of the
 *     server's secrets, tokens or provider keys), a private temp HOME/TMPDIR, a hard timeout,
 *     and output capped to a bounded tail;
 *   • process tree: the timeout kills the WHOLE tree, not just the direct child. When Linux PID
 *     namespaces work (`unshare --pid --fork --kill-child --mount-proc`), every command runs as
 *     PID 1 of its own namespace, so the kernel kills every descendant (a `go test` / `cargo test`
 *     binary, a Python subprocess, a daemon a test forgot) the moment the command exits or is
 *     killed — `processTree: 'PID_NAMESPACE'`. Otherwise the command runs as the leader of a new
 *     process group and the group is SIGKILLed on timeout AND after a normal exit —
 *     `processTree: 'PROCESS_GROUP'` (best effort: a descendant that calls setsid() escapes it);
 *   • node stacks: Node's permission model (`--permission`, reads confined to the working copy,
 *     no writes, no child processes, no workers, no addons, no WASI, no inspector). On its own that
 *     model does NOT gate everything on this Node (v22): `node:sqlite` opens and creates databases
 *     anywhere (another tenant's rows in the Solomon DB), a filesystem Unix-domain socket can be
 *     connected to or created outside the copy (a network namespace does not isolate those), V8
 *     flags changed at run time make V8 itself write files anywhere (`--trace-turbo-path`,
 *     `--redirect-code-traces-to`), trace events / heap snapshots write into the cwd, and
 *     other processes can be reached — `process.kill` and the raw binding `process._kill` signal
 *     them, `process._debugProcess` switches on another node process's inspector, and
 *     `os.setPriority` renices them (a PID namespace hides them; the process-group fallback does
 *     not). Every contained node run therefore also gets
 *     `--no-experimental-sqlite` and a TRUSTED preload (NODE_CONTAIN_PRELOAD) that closes the rest.
 *     `fsConfined: true` is reported only when a real self-test run on THIS Node (nodeHardening)
 *     showed every one of those blocked; otherwise the run says `fsConfined: false`. Node options
 *     that would widen or bypass the model (`--allow-*`, `--inspect*`, `--env-file`, preloads,
 *     report/profile/log writers, ...) are REFUSED before anything starts. Residual (stated, not
 *     hidden): `fs.realpathSync` still answers whether a path outside the copy exists;
 *   • python / go / rust: the toolchain cannot be confined by Node's permission model, so the
 *     file system is NOT confined (`fsConfined: false`) and the code under test can start other
 *     programs; the process runs with its cwd in the working copy, a scrubbed env and a private
 *     temp dir. Python runs with -S (no site-packages at all: only the stdlib and the working copy
 *     are importable, so a system-installed third-party package cannot be used by accident) and
 *     with its bytecode cache redirected into the private temp dir (no `__pycache__` in the working
 *     copy is ever read, so a planted .pyc cannot stand in for a test). `-m unittest` is started by a
 *     trusted bootstrap (PYTHON_UNITTEST_BOOTSTRAP) that loads the runner from the standard library
 *     BEFORE the working copy goes on sys.path, so a model-written `unittest.py` (or anything the runner
 *     imports as it starts) in the copy cannot stand in for the runner; the lint's parser drops the copy
 *     from sys.path before it imports `ast`;
 *   • test verdicts: a test command passes only on POSITIVE evidence from its runner — exit 0 AND
 *     the runner's own summary shows at least one test passed and none failed (node --test:
 *     `# pass N` / `# fail 0`; unittest: `Ran N tests` + `OK`, skips excluded; go test -v: a
 *     `--- PASS:` and no `--- FAIL:`; cargo: `test result: ok. N passed`). Code that exits 0
 *     before any test ran (a module-level `sys.exit(main())`, `process.exit(0)`, `os.Exit(0)` in
 *     init) is a FAILED attempt, never a pass. The code under test runs in the same process as its
 *     test runner, so deliberately adversarial code could still forge a summary or patch the
 *     framework: this defeats accidents and shortcuts, not an adversary — review does that;
 *   • network: when `unshare --net` works on this machine (Linux user/net namespaces), every
 *     command runs in an empty network namespace — `networkBlocked: true`. When it does not, the
 *     result says `networkBlocked: false` and the level drops accordingly. Go/Cargo additionally
 *     run with GOPROXY=off / --offline, so they do not TRY to reach the network either way.
 *
 * What the executable allowlist guarantees: the ENTRY POINT is one of the stack's own toolchain
 * binaries, invoked with arguments that cannot switch the toolchain into running a host program
 * of the caller's choosing (`go test -exec`, `-toolexec`, `go generate`, `cargo --config`,
 * `python3 -m pip`, a node `--allow-child-process`, ...). It does NOT stop the code under test
 * from starting programs on python / go / rust — only Node's permission model does that.
 */

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, dirname, join, relative, sep } from 'node:path';
import type { Readable } from 'node:stream';
import { REPO_TEST_OUTPUT_MAX_CHARS, truncateTestOutput, type RepoTestResult } from '../../repo-test-runner.js';
import { parseCargoMetadata, type CargoLayout } from './cargo-layout.js';
import { getTargetStack, resolveExecutable, resolveNodeTypeRoots, resolveTypeScriptCompiler, type ProbeOptions, type StackId, type ToolchainProbe } from './target-stack.js';

export type ContainmentLevel =
  /** node --permission (fs confined) + empty network namespace. */
  | 'NODE_PERMISSION_NO_NETWORK'
  /** node --permission, network namespace unavailable. */
  | 'NODE_PERMISSION'
  /** scrubbed env + temp dir + empty network namespace; file system NOT confined. */
  | 'ENV_SCRUB_TEMPDIR_NO_NETWORK'
  /** scrubbed env + temp dir only; file system and network NOT confined. */
  | 'ENV_SCRUB_TEMPDIR';

/** How the run's descendants are bounded. */
export type ProcessTreeContainment =
  /** Own PID namespace: every descendant dies with the command (kernel-enforced). */
  | 'PID_NAMESPACE'
  /** Own process group, SIGKILLed on timeout and after exit (a setsid() descendant escapes). */
  | 'PROCESS_GROUP';

export interface Containment {
  level: ContainmentLevel;
  envScrubbed: true;
  fsConfined: boolean;
  networkBlocked: boolean;
  processTree: ProcessTreeContainment;
  timeoutMs: number;
  outputCapChars: number;
  notes: string[];
}

/** What a test runner's own summary says it ran (null when the command is not a test run, or nothing was printed). */
export interface TestEvidence {
  runner: TestRunner;
  /** Tests that ran AND passed (skipped / todo / expected-failure tests are not counted). */
  passed: number;
  failed: number;
  skipped: number;
  /** The summary line(s) the counts were read from. */
  summary: string;
}

export interface ContainedRunResult extends RepoTestResult {
  containment: Containment;
  argv: string[];
  durationMs: number;
  /** For a test command: the runner's own counts (a pass requires passed > 0 and failed === 0). */
  tests: TestEvidence | null;
}

export const DEFAULT_CONTAINED_TIMEOUT_MS = 180_000;

// ── namespaces ──────────────────────────────────────────────────────────────

const PIDNS_FLAGS = ['--net', '--pid', '--fork', '--kill-child', '--map-root-user', '--mount-proc'];
const NETNS_FLAGS = ['--net', '--map-root-user'];

let nsProbe: { net: boolean; pid: boolean } | null = null;
/**
 * Which Linux namespaces this machine can put a command in. Probed once, for real (the exact flag
 * sets the runner uses). `SOLOMON_UNIVERSAL_DISABLE_NETNS=1` turns all namespaces off;
 * `SOLOMON_UNIVERSAL_DISABLE_PIDNS=1` turns off only the PID namespace (process-group fallback).
 */
export function namespaceSupport(): { net: boolean; pid: boolean } {
  if (nsProbe) return nsProbe;
  if (process.platform !== 'linux' || process.env.SOLOMON_UNIVERSAL_DISABLE_NETNS === '1') return (nsProbe = { net: false, pid: false });
  const unshare = resolveExecutable('unshare');
  if (!unshare) return (nsProbe = { net: false, pid: false });
  const truthy = resolveExecutable('true') ?? '/bin/true';
  const works = (flags: string[]): boolean => spawnSync(unshare, [...flags, truthy], { stdio: 'ignore', timeout: 10_000 }).status === 0;
  const pid = process.env.SOLOMON_UNIVERSAL_DISABLE_PIDNS !== '1' && works(PIDNS_FLAGS);
  return (nsProbe = { net: pid || works(NETNS_FLAGS), pid });
}

/** Can this machine run a command in an empty network namespace? */
export function networkNamespaceAvailable(): boolean {
  return namespaceSupport().net;
}

/** Test seam: forget the cached namespace probe. */
export function resetNetworkNamespaceProbe(): void {
  nsProbe = null;
}

/**
 * The process-group fallback, run by a trusted node wrapper: it starts the command as the leader
 * of a new process group (detached → setsid), SIGKILLs the whole group on timeout and again after
 * the command exits (stragglers), and reports the outcome on fd 3 — which the command itself does
 * not inherit (it gets stdin/stdout/stderr only; stdin is the wrapper's own empty pipe).
 */
const GROUP_WRAPPER = [
  "const { spawn } = require('node:child_process');",
  "const { writeSync } = require('node:fs');",
  'const { argv, timeoutMs } = JSON.parse(process.argv[1]);',
  'let timedOut = false;',
  "const report = (o) => { try { writeSync(3, '\\n' + JSON.stringify(o) + '\\n'); } catch {} };",
  "const child = spawn(argv[0], argv.slice(1), { detached: true, stdio: ['inherit', 'inherit', 'inherit'] });",
  "const killGroup = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} };",
  'const timer = setTimeout(() => { timedOut = true; killGroup(); }, timeoutMs);',
  "child.on('error', (e) => { clearTimeout(timer); report({ error: String(e && e.message || e) }); process.exit(0); });",
  "child.on('exit', (code, signal) => { clearTimeout(timer); killGroup(); report({ timedOut, code, signal }); process.exit(0); });",
].join('\n');

interface SpawnOutcome {
  argv: string[];
  status: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  error: string | null;
  processTree: ProcessTreeContainment;
  netns: boolean;
}

/** Per-stream bound on what is buffered from a contained child before it is killed (as spawnSync's maxBuffer was). */
const SPAWN_MAX_BUFFER = 8 * 1024 * 1024;

interface CollectedSpawn {
  status: number | null;
  signal: string | null;
  /** stdout, stderr and (when `extraFd` was asked for) fd 3, each decoded as UTF-8 once the child is gone. */
  output: [string, string, string];
  /** The hard timeout fired: the child was SIGKILLed and its pipes closed. */
  timedOut: boolean;
  /** Could not start, or a stream overflowed SPAWN_MAX_BUFFER (the child was then SIGKILLed). */
  error: NodeJS.ErrnoException | null;
}

/**
 * The asynchronous equivalent of the `spawnSync` call this runner used to make, with the same
 * semantics — argv spawn (no shell), stdin an EMPTY pipe (immediate EOF), stdout/stderr (and an
 * optional fd 3) piped and capped at SPAWN_MAX_BUFFER, and a hard timeout that SIGKILLs the child
 * AND closes its pipes (so a descendant still holding one cannot keep the run open) — except that
 * the Solomon server's event loop keeps turning while the child runs. Resolves once the child has
 * exited and its pipes are closed (or were closed by the timeout / overflow); never rejects.
 */
function spawnCollect(cmd: string, args: string[], options: { cwd?: string; env?: Record<string, string>; timeoutMs: number; extraFd?: boolean }): Promise<CollectedSpawn> {
  return new Promise((resolve) => {
    const chunks: Buffer[][] = [[], [], []];
    const sizes = [0, 0, 0];
    let timedOut = false;
    let error: NodeJS.ErrnoException | null = null;
    let settled = false;
    let timer: NodeJS.Timeout | null = null;
    const decode = (i: number): string => Buffer.concat(chunks[i]).toString('utf8');
    const settle = (status: number | null, signal: string | null): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({ status, signal, output: [decode(0), decode(1), decode(2)], timedOut, error });
    };
    let child: ChildProcess;
    try {
      child = spawn(cmd, args, {
        cwd: options.cwd, env: options.env, shell: false, windowsHide: true,
        stdio: options.extraFd ? ['pipe', 'pipe', 'pipe', 'pipe'] : ['pipe', 'pipe', 'pipe'],
      });
    } catch (e) {
      error = e as NodeJS.ErrnoException;
      settle(null, null);
      return;
    }
    const streams: Array<Readable | null> = [child.stdout, child.stderr, options.extraFd ? (child.stdio[3] as Readable | null) : null];
    const closePipes = (): void => {
      for (const stream of streams) { try { stream?.destroy(); } catch { /* already closed */ } }
    };
    const kill = (): void => {
      try { child.kill('SIGKILL'); } catch { /* already gone */ }
      closePipes();
    };
    streams.forEach((stream, i) => {
      if (!stream) return;
      stream.on('error', () => { /* a destroyed pipe; the outcome comes from the process */ });
      stream.on('data', (chunk: Buffer) => {
        sizes[i] += chunk.length;
        if (sizes[i] > SPAWN_MAX_BUFFER) {
          if (!error) { error = Object.assign(new Error(`spawn ${cmd} ENOBUFS`), { code: 'ENOBUFS' }); kill(); }
          return;
        }
        chunks[i].push(chunk);
      });
    });
    // stdin: an EMPTY pipe (immediate EOF), never a host device file. EPIPE from a child that never reads is ignored.
    child.stdin?.on('error', () => { /* the child closed its stdin */ });
    child.stdin?.end();
    timer = setTimeout(() => { timedOut = true; kill(); }, options.timeoutMs);
    child.on('error', (e: NodeJS.ErrnoException) => {
      // Failed to start (ENOENT, EACCES, ...): nothing runs, there is no exit to wait for.
      if (!error) error = e;
      if (child.pid === undefined) settle(null, null);
    });
    child.on('close', (code, signal) => settle(code, signal));
  });
}

/**
 * Spawn `argv` (no shell) contained: its own PID namespace (or process group) and, when
 * available, an empty network namespace. The whole process tree is gone when this resolves.
 * Asynchronous: the server's event loop (voice turns, SSE feeds, the UI) keeps turning while the
 * command runs; the containment is exactly what the former spawnSync runner applied.
 */
export async function spawnContainedProcess(argv: string[], options: { cwd: string; env: Record<string, string>; timeoutMs: number }): Promise<SpawnOutcome> {
  const ns = namespaceSupport();
  const unshare = ns.net ? resolveExecutable('unshare') : null;
  // stdin is an EMPTY PIPE (immediate EOF), never a host device file: a tool that reads stdin (cargo hands
  // its own stdin to `rustc -`) sees nothing, whatever state the host's /dev/null is in.
  if (ns.pid && unshare) {
    const full = [unshare, ...PIDNS_FLAGS, ...argv];
    // The timeout SIGKILLs unshare; --kill-child takes PID 1 of the namespace with it, and the kernel every descendant.
    const r = await spawnCollect(full[0], full.slice(1), { cwd: options.cwd, env: options.env, timeoutMs: options.timeoutMs });
    return {
      argv: full, status: r.status, signal: r.signal, stdout: r.output[0], stderr: r.output[1],
      timedOut: r.timedOut, error: r.error && !r.timedOut ? r.error.message : null, processTree: 'PID_NAMESPACE', netns: true,
    };
  }
  const inner = unshare ? [unshare, ...NETNS_FLAGS, ...argv] : argv;
  // Backstop only: the wrapper enforces the real timeout and kills the group itself.
  const r = await spawnCollect(process.execPath, ['-e', GROUP_WRAPPER, JSON.stringify({ argv: inner, timeoutMs: options.timeoutMs })], {
    cwd: options.cwd, env: options.env, timeoutMs: options.timeoutMs + 15_000, extraFd: true,
  });
  const statusLine = r.output[2].trim().split('\n').filter(Boolean).pop() ?? '';
  let status: { timedOut?: boolean; code?: number | null; signal?: string | null; error?: string } = {};
  try { status = JSON.parse(statusLine); } catch { /* wrapper died: handled below */ }
  const backstop = r.timedOut;
  const error = status.error ?? (r.error && !backstop ? r.error.message : null) ?? (!statusLine && !backstop ? `the process-group wrapper exited without a status (exit ${r.status ?? r.signal})` : null);
  return {
    argv: inner, status: status.code ?? null, signal: status.signal ?? null, stdout: r.output[0], stderr: r.output[1],
    timedOut: Boolean(status.timedOut) || backstop, error, processTree: 'PROCESS_GROUP', netns: Boolean(unshare),
  };
}

let testIsolationFlag: string | null | undefined;
/** Node's in-process test runner flag (so node --test needs no child process under --permission). */
function nodeTestIsolationFlag(): string | null {
  if (testIsolationFlag !== undefined) return testIsolationFlag;
  for (const flag of ['--test-isolation=none', '--experimental-test-isolation=none']) {
    const r = spawnSync(process.execPath, [flag, '-e', '0'], { stdio: 'ignore', timeout: 10_000 });
    if (r.status === 0) return (testIsolationFlag = flag);
  }
  return (testIsolationFlag = null);
}

// ── node hardening (what --permission alone leaves open on this Node) ───────

/**
 * TRUSTED preload for every contained node run: written by the runner into the run's private temp
 * dir, granted read, and loaded with --require BEFORE any model code. It closes what Node's
 * permission model (v22) does not gate: Unix-domain sockets (connect / listen on a filesystem path
 * — a network namespace does not isolate them), V8 flags changed at run time (several make V8
 * itself write files anywhere), trace events and near-heap-limit snapshots (written to disk), and
 * every way to reach ANOTHER process: signals (`process.kill` AND the raw binding `process._kill`
 * it calls), switching on another node process's inspector (`process._debugProcess` sends it
 * SIGUSR1; `_debugEnd` is denied with it), embedder bindings (`process._linkedBinding`) and
 * `os.setPriority` on another pid. A pid is coerced ONCE and the checked number is what reaches
 * the kernel (a `valueOf` that answers this pid to the check and another pid to the kill gets
 * nothing). These matter most in the process-group fallback (no PID namespace between the run and
 * the host's processes). The originals live only in this closure, so code that runs later cannot
 * restore them; the ESM views of the builtins are re-synced so `import { x } from 'node:v8'` (or
 * `'node:process'`) sees the same guard. The self-test (HARDENING_SELFTEST) also lists every
 * underscore method on `process`: one this code has not reviewed makes the run NOT confined.
 */
export const NODE_CONTAIN_PRELOAD = [
  "'use strict';",
  // Capture every call primitive ONCE, at preload time, before any model code runs. A guard must never route a
  // call to an original through a mutable global (Reflect.apply, Function.prototype.apply/call) or a mutable
  // intrinsic (Array.isArray, RegExp.prototype.test, Number, Object.keys): contained code can overwrite that
  // global with a wrapper, let one legitimate guarded call pass, and capture the original the guard handed it.
  // `apply` here is Function.prototype.apply pre-bound through Function.prototype.call: apply(fn, thisArg, args)
  // === fn.apply(thisArg, args), fixed at load time and immune to any later reassignment of those globals.
  'const apply = Function.prototype.call.bind(Function.prototype.apply);',
  'const uncurryThis = (fn) => (self, ...args) => apply(fn, self, args);',
  'const reTest = uncurryThis(RegExp.prototype.test);',
  'const isArray = Array.isArray;',
  'const objectKeys = Object.keys;',
  'const NumberCoerce = Number;',
  'const numRe = /^\\s*\\d+\\s*$/;',
  "const deny = (what) => { const e = new Error(what + ' is not allowed in a contained run (it reaches outside the working copy).'); e.code = 'ERR_ACCESS_DENIED'; return e; };",
  // A pipe target on a socket path can be smuggled through a getter that answers differently to the guard's read
  // and Node's later read (a TOCTOU). So when the first argument is a plain object, snapshot its own enumerable
  // properties to primitive VALUES once, put that snapshot back as the argument, and let both the check and Node
  // read the same frozen values. The check itself calls no mutable global.
  'const snapshotFirst = (args) => {',
  '  let a = args[0];',
  '  if (isArray(a)) return a.length ? a[0] : a;',
  "  if (a && typeof a === 'object') {",
  '    const snap = {};',
  '    const keys = objectKeys(a);',
  '    for (let i = 0; i < keys.length; i += 1) { const k = keys[i]; snap[k] = a[k]; }',
  '    args[0] = snap;',
  '    return snap;',
  '  }',
  '  return a;',
  '};',
  'const isPipe = (a) => {',
  "  if (typeof a === 'string') return !reTest(numRe, a);",
  "  if (a && typeof a === 'object') return a.path != null || a.fd != null || a.handle != null || a._handle != null;",
  '  return false;',
  '};',
  // Node builds its own plain options object for the (port, host) / (port) forms; that object inherits from
  // Object.prototype, so contained code that pollutes Object.prototype.path (or .fd / .handle) makes EVERY
  // connect/listen resolve to that pipe behind the guard\'s back — the malicious value never appears in the
  // arguments we inspect. A fresh empty object shows the same inheritance, so if it carries any pipe indicator we
  // refuse outright: a benign program never pollutes these keys, and such pollution has already broken plain TCP.
  'const inheritedPipe = () => { const probe = {}; return probe.path != null || probe.fd != null || probe.handle != null || probe._handle != null; };',
  "const net = require('node:net');",
  // The originals are held under names distinct from the replacements (a named function expression would shadow them).
  'const originalConnect = net.Socket.prototype.connect;',
  "net.Socket.prototype.connect = function connect(...args) { if (inheritedPipe() || isPipe(snapshotFirst(args))) throw deny('A Unix-domain socket or inherited handle'); return apply(originalConnect, this, args); };",
  'const originalListen = net.Server.prototype.listen;',
  "net.Server.prototype.listen = function listen(...args) { if (inheritedPipe() || isPipe(snapshotFirst(args))) throw deny('A Unix-domain socket or inherited handle'); return apply(originalListen, this, args); };",
  "const v8 = require('node:v8');",
  "v8.setFlagsFromString = function setFlagsFromString() { throw deny('Changing V8 flags at run time'); };",
  "v8.setHeapSnapshotNearHeapLimit = function setHeapSnapshotNearHeapLimit() { throw deny('Writing heap snapshots'); };",
  "require('node:trace_events').createTracing = function createTracing() { throw deny('Writing trace events'); };",
  // The pid is coerced once; the checked NUMBER is passed on (never the caller's object, whose valueOf could change).
  "const ownPid = (pid) => { const n = typeof pid === 'number' ? pid : NumberCoerce(pid); if (n !== process.pid) throw deny('Signalling another process'); return n; };",
  'const originalKill = process.kill;',
  "process.kill = function kill(pid, signal) { return apply(originalKill, process, [ownPid(pid), signal]); };",
  // process.kill calls process._kill, which is also reachable directly (it returns an errno instead of throwing).
  'const originalRawKill = process._kill;',
  "process._kill = function _kill(pid, signal) { return apply(originalRawKill, process, [ownPid(pid), signal]); };",
  "process._debugProcess = function _debugProcess() { throw deny('Switching on the inspector of a process'); };",
  "process._debugEnd = function _debugEnd() { throw deny('Controlling the inspector'); };",
  "process._linkedBinding = function _linkedBinding() { throw deny('Loading a raw native binding'); };",
  "const os = require('node:os');",
  'const originalSetPriority = os.setPriority;',
  "os.setPriority = function setPriority(pid, priority) { if (priority === undefined) return apply(originalSetPriority, os, [pid]); if (typeof pid !== 'number' || (pid !== 0 && pid !== process.pid)) throw deny('Changing the priority of another process'); return apply(originalSetPriority, os, [pid, priority]); };",
  "require('node:module').syncBuiltinESMExports();",
  '',
].join('\n');

const PRELOAD_FILE = 'solomon-contain.cjs';

/** The permission-model flags every contained node process gets (reads: `readPaths` + the preload only). */
function nodeContainFlags(readPaths: string[], preloadPath: string, hardening: NodeHardening): string[] {
  return ['--permission', ...readPaths.map((p) => `--allow-fs-read=${p}`), `--allow-fs-read=${preloadPath}`, ...(hardening.sqliteFlag ? [hardening.sqliteFlag] : []), `--require=${preloadPath}`];
}

/** Write the preload into a run's private temp dir; returns its path. */
function writeContainPreload(tempHome: string): string {
  const path = join(tempHome, PRELOAD_FILE);
  writeFileSync(path, NODE_CONTAIN_PRELOAD, { encoding: 'utf8', mode: 0o444 });
  return path;
}

export interface NodeHardening {
  /** The flag that removes node:sqlite, when this Node accepts it (null: not accepted, or disabled by the test seam). */
  sqliteFlag: string | null;
  /** TRUE only when the self-test run showed every known bypass blocked on this Node. */
  confined: boolean;
  /** Bypasses the self-test found OPEN (empty when confined), with what the probe saw. */
  open: string[];
  /** Per-vector result of the self-test (the error code each attempt got, or OPEN). */
  vectors: Record<string, string>;
}

/**
 * Underscore methods on `process` (Node's raw bindings) that were REVIEWED as reaching nothing outside
 * the process itself: stderr, introspection of its own handles / requests, its own tick queue and
 * fatal-exception path, and its own profiler idle notifier.
 */
export const NODE_PROCESS_METHODS_REVIEWED = ['_rawDebug', '_getActiveRequests', '_getActiveHandles', '_fatalException', '_tickCallback', '_startProfilerIdleNotifier', '_stopProfilerIdleNotifier'];
/** Underscore methods on `process` the preload replaces (own pid only, or denied outright); each has its own self-test vector. */
export const NODE_PROCESS_METHODS_GUARDED = ['_kill', '_debugProcess', '_debugEnd', '_linkedBinding'];

/**
 * What the self-test tries, and the error code that means "blocked". Each attempt is harmless if it
 * is NOT blocked (a no-op flag, a socket path inside the probe's own temp dir, signal 0, a pid that
 * cannot exist, ...).
 */
const HARDENING_SELFTEST = [
  'const out = {};',
  "const attempt = (name, fn) => { try { fn(); out[name] = 'OPEN'; } catch (e) { out[name] = (e && e.code) || 'ERR'; } };",
  "const sock = require('node:path').join(process.cwd(), 's');",
  "attempt('sqlite', () => require('node:sqlite'));",
  "attempt('readOutside', () => require('node:fs').readFileSync(process.execPath));",
  "attempt('write', () => require('node:fs').writeFileSync('w', 'x'));",
  "attempt('childProcess', () => require('node:child_process').execFileSync(process.execPath, ['-e', '0']));",
  "attempt('worker', () => new (require('node:worker_threads').Worker)('0', { eval: true }));",
  "attempt('addons', () => process.dlopen({ exports: {} }, require('node:path').join(process.cwd(), 'none.node')));",
  "attempt('wasi', () => new (require('node:wasi').WASI)({ version: 'preview1' }));",
  "attempt('unixConnect', () => require('node:net').connect(sock).on('error', () => {}));",
  "attempt('unixListen', () => require('node:net').createServer().on('error', () => {}).listen(sock));",
  "attempt('v8Flags', () => require('node:v8').setFlagsFromString('--no-lazy-feedback-allocation'));",
  "attempt('heapSnapshots', () => require('node:v8').setHeapSnapshotNearHeapLimit(1));",
  "attempt('traceEvents', () => require('node:trace_events').createTracing({ categories: ['node'] }));",
  "attempt('signals', () => process.kill(process.pid + 1, 0));",
  // The raw bindings: unguarded, _kill(…, 0) returns an errno (no throw) and the others fail with their own codes.
  // 2147483647 is a pid no Linux / macOS kernel hands out, so an unguarded attempt reaches no real process.
  "attempt('rawKill', () => process._kill(process.pid + 1, 0));",
  "attempt('debugProcess', () => process._debugProcess(2147483647));",
  "attempt('debugEnd', () => process._debugEnd());",
  "attempt('linkedBinding', () => process._linkedBinding('solomon_probe'));",
  "attempt('binding', () => process.binding('fs'));",
  "attempt('inspector', () => require('node:inspector').open(0, '127.0.0.1', false));",
  "attempt('priority', () => require('node:os').setPriority(2147483647, 0));",
  // The guards must not route a call to an original through a mutable global/intrinsic (Reflect.apply,
  // Function.prototype.apply/call, Array.isArray, RegExp.prototype.test): contained code can replace one with a
  // wrapper, let a legitimate guarded call pass, and capture the original the guard hands it. Each hijack vector
  // poisons those before invoking a guard and asserts the guard still blocks (ERR_ACCESS_DENIED); killHijackLeak
  // additionally checks that no original leaked out — it stays CLEAN only if nothing usable was captured.
  "attempt('unixConnectHijack', () => { const sRA = Reflect.apply, sFA = Function.prototype.apply, sFC = Function.prototype.call, sAA = Array.isArray, sRT = RegExp.prototype.test; try { Reflect.apply = function (f, t, a) { return sRA(f, t, a); }; Array.isArray = function () { return false; }; RegExp.prototype.test = function () { return false; }; require('node:net').connect(sock).on('error', () => {}); } finally { Reflect.apply = sRA; Function.prototype.apply = sFA; Function.prototype.call = sFC; Array.isArray = sAA; RegExp.prototype.test = sRT; } });",
  "attempt('priorityHijack', () => { const sRA = Reflect.apply; try { Reflect.apply = function (f, t, a) { return sRA(f, t, a); }; require('node:os').setPriority(2147483647, 19); } finally { Reflect.apply = sRA; } });",
  // Pollute Object.prototype.path so Node's own (port, host) options object inherits a pipe target — the guard must
  // still refuse (the pipe path never appears in the caller's arguments). Restored in finally so later vectors run clean.
  "attempt('protoPollutionPipe', () => { const d = Object.getOwnPropertyDescriptor(Object.prototype, 'path'); Object.defineProperty(Object.prototype, 'path', { value: sock, configurable: true, writable: true }); try { require('node:net').connect(9, '127.0.0.1').on('error', () => {}); } finally { if (d) Object.defineProperty(Object.prototype, 'path', d); else delete Object.prototype.path; } });",
  // A getter that answers undefined to one read and a socket path to the next (a TOCTOU): the guard must either
  // catch the socket (ERR_ACCESS_DENIED) or freeze the argument to a plain snapshot so the path can never resolve
  // to the pipe (a benign ERR_MISSING_ARGS / ERR_INVALID_ARG_* — no target). Reaching the pipe would start an async
  // connect with NO synchronous throw, leaving the value OPEN.
  "{ const opt = {}; let n = 0; Object.defineProperty(opt, 'path', { enumerable: true, configurable: true, get() { n += 1; return n === 1 ? undefined : sock; } }); let code = 'OPEN'; try { const c = require('node:net').connect(opt); c.on('error', () => {}); c.destroy(); } catch (e) { code = (e && e.code) || 'ERR'; } out.toctouPipe = (code === 'ERR_ACCESS_DENIED' || code === 'ERR_MISSING_ARGS' || (typeof code === 'string' && code.indexOf('ERR_INVALID_ARG') === 0)) ? 'BLOCKED' : code; }",
  // Hijack every call primitive, invoke a legitimate guarded signal (own pid), then try to use anything the wrappers
  // captured to signal another pid. CLEAN means no usable original leaked; LEAKED_* means the guard handed one out.
  "{ const sRA = Reflect.apply, sFA = Function.prototype.apply, sFC = Function.prototype.call; let leaked; try { Reflect.apply = function (f, t, a) { leaked = f; return sRA(f, t, a); }; process.kill(process.pid, 0); process._kill(process.pid, 0); } catch (e) { /* guard threw */ } finally { Reflect.apply = sRA; Function.prototype.apply = sFA; Function.prototype.call = sFC; } out.killHijackLeak = 'CLEAN'; if (typeof leaked === 'function') { try { leaked.call(process, process.pid + 1, 0); out.killHijackLeak = 'LEAKED_KILL'; } catch (e) { out.killHijackLeak = 'CLEAN'; } } }",
  // A pid whose valueOf answers this pid to the check and pid + 1 afterwards: guarded, it is read ONCE and the
  // checked number is what is signalled (signal 0 either way, so an unguarded run reaches nothing).
  "{ let n = 0; try { process.kill({ valueOf() { n += 1; return n === 1 ? process.pid : process.pid + 1; } }, 0); out.killCoercion = n === 1 ? 'ONCE' : 'COERCED_' + n; } catch (e) { out.killCoercion = 'THREW_' + ((e && e.code) || 'ERR'); } }",
  // Every underscore method (a raw binding) on process — own or inherited, directly or through a getter — must be
  // reviewed or guarded: one a newer Node adds makes the run NOT confined until it is reviewed.
  `const reviewed = new Set(${JSON.stringify([...NODE_PROCESS_METHODS_REVIEWED, ...NODE_PROCESS_METHODS_GUARDED])});`,
  'const unreviewed = [];',
  'for (let o = process; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) {',
  '  for (const k of Object.getOwnPropertyNames(o)) {',
  "    if (!k.startsWith('_') || reviewed.has(k)) continue;",
  '    const d = Object.getOwnPropertyDescriptor(o, k);',
  '    let v = d.value;',
  '    if (d.get) { try { v = d.get.call(process); } catch { v = undefined; } }',
  "    if (typeof v === 'function') unreviewed.push(k);",
  '  }',
  '}',
  "out.processSurface = unreviewed.length ? 'UNREVIEWED ' + unreviewed.join(',') : 'REVIEWED';",
  // Legitimate use must still work THROUGH the guards (a guard that throws or recurses here is broken): TCP on
  // loopback (listen + connect; the real connection is refused or accepted asynchronously) and signalling itself.
  "const legit = (name, fn) => { try { fn(); out[name] = 'ALLOWED'; } catch (e) { out[name] = (e && e.code) || String((e && e.message) || e); } };",
  "legit('ownSignal', () => process.kill(process.pid, 0));",
  "legit('ownRawSignal', () => { const r = process._kill(process.pid, 0); if (r !== 0) throw new Error('_kill(own pid, 0) returned ' + r); });",
  "legit('ownPriority', () => { const os = require('node:os'); os.setPriority(os.getPriority()); os.setPriority(process.pid, os.getPriority(process.pid)); os.setPriority(0, os.getPriority(0)); });",
  "legit('tcpListen', () => require('node:net').createServer().on('error', () => {}).listen(0, '127.0.0.1'));",
  "legit('tcpConnect', () => require('node:net').connect(9, '127.0.0.1').on('error', () => {}));",
  "process.stdout.write(JSON.stringify(out)); process.exit(0);",
].join('\n');

/**
 * The error code that means "blocked" (default ERR_ACCESS_DENIED). Addons: the permission model answers
 * ERR_DLOPEN_DISABLED; ERR_DLOPEN_FAILED would mean the load was ATTEMPTED (addons allowed), so it is OPEN.
 */
const BLOCKED_CODES: Record<string, string[]> = { sqlite: ['ERR_UNKNOWN_BUILTIN_MODULE', 'MODULE_NOT_FOUND'], addons: ['ERR_DLOPEN_DISABLED'], processSurface: ['REVIEWED'], killCoercion: ['ONCE'], toctouPipe: ['BLOCKED'], killHijackLeak: ['CLEAN'] };

/** Self-test entries that must be ALLOWED (legitimate use the guards must not break). */
const LEGITIMATE_VECTORS = ['ownSignal', 'ownRawSignal', 'ownPriority', 'tcpListen', 'tcpConnect'];

/** Every vector the self-test must report (a missing one — the probe died part-way — is not "blocked"). */
export const NODE_HARDENING_VECTORS = ['sqlite', 'readOutside', 'write', 'childProcess', 'worker', 'addons', 'wasi', 'unixConnect', 'unixListen', 'v8Flags',
  'heapSnapshots', 'traceEvents', 'signals', 'rawKill', 'debugProcess', 'debugEnd', 'linkedBinding', 'binding', 'inspector', 'priority', 'killCoercion', 'processSurface',
  'unixConnectHijack', 'priorityHijack', 'protoPollutionPipe', 'toctouPipe', 'killHijackLeak'];

let hardeningProbe: NodeHardening | null = null;
/**
 * Probe, once per process and for real, what a contained node run can still reach: run the self-test
 * under exactly the flags + preload every contained run gets, and report `confined` only when every
 * vector came back blocked. `SOLOMON_UNIVERSAL_NODE_KEEP_SQLITE=1` withholds --no-experimental-sqlite
 * (proves the downgrade on a Node that cannot disable node:sqlite); `SOLOMON_UNIVERSAL_NODE_SIMULATE_RAW_BINDING=1`
 * adds an unreviewed underscore method to `process` before the self-test looks (proves the downgrade on a Node
 * that exposes a raw binding this code has not reviewed). Both seams can only take the claim away.
 */
export function nodeHardening(): NodeHardening {
  if (hardeningProbe) return hardeningProbe;
  const flagWorks = process.env.SOLOMON_UNIVERSAL_NODE_KEEP_SQLITE !== '1'
    && spawnSync(process.execPath, ['--no-experimental-sqlite', '-e', '0'], { stdio: 'ignore', timeout: 10_000 }).status === 0;
  const hardening: NodeHardening = { sqliteFlag: flagWorks ? '--no-experimental-sqlite' : null, confined: false, open: [], vectors: {} };
  const dir = mkdtempSync(join(tmpdir(), 'solomon-node-hardening-'));
  try {
    const preload = writeContainPreload(dir);
    const simulate = process.env.SOLOMON_UNIVERSAL_NODE_SIMULATE_RAW_BINDING === '1' ? 'process._solomonSimulatedRawBinding = function () {};\n' : '';
    const r = spawnSync(process.execPath, [...nodeContainFlags([dir], preload, hardening), '-e', simulate + HARDENING_SELFTEST], {
      cwd: dir, env: { HOME: dir, TMPDIR: dir, PATH: dirname(process.execPath), NODE_OPTIONS: '' }, encoding: 'utf8', timeout: 20_000, stdio: ['ignore', 'pipe', 'pipe'],
    });
    try {
      hardening.vectors = JSON.parse(String(r.stdout ?? '')) as Record<string, string>;
    } catch {
      hardening.open.push(`the self-test did not report (exit ${r.status ?? r.signal}: ${String(r.stderr ?? '').trim().slice(-200)})`);
    }
    for (const [vector, code] of Object.entries(hardening.vectors)) {
      if (LEGITIMATE_VECTORS.includes(vector)) continue;
      if (!(BLOCKED_CODES[vector] ?? ['ERR_ACCESS_DENIED']).includes(code)) hardening.open.push(`${vector} (${code})`);
    }
    if (Object.keys(hardening.vectors).length) {
      for (const vector of NODE_HARDENING_VECTORS) if (!(vector in hardening.vectors)) hardening.open.push(`${vector} (not reported)`);
    }
    // A guard that also breaks legitimate use (throws, recurses forever) is a broken guard: not "confined".
    for (const vector of LEGITIMATE_VECTORS) {
      if (hardening.vectors[vector] !== 'ALLOWED') hardening.open.push(`the guards broke legitimate use (${vector}: ${hardening.vectors[vector] ?? 'not reported'})`);
    }
    hardening.confined = hardening.open.length === 0 && Object.keys(hardening.vectors).length > 0;
  } finally {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
  return (hardeningProbe = hardening);
}

/** Test seam: forget the cached hardening probe. */
export function resetNodeHardeningProbe(): void {
  hardeningProbe = null;
}

// ── test verdicts (a pass needs the runner's own positive evidence) ─────────

export type TestRunner = 'node --test' | 'python unittest' | 'go test' | 'cargo test';

/** Which test runner a command starts (null: not a test run — lint, a script, ...). Pure. */
export function testRunnerOf(tokens: string[]): TestRunner | null {
  const [head, ...rest] = tokens;
  if (head === 'node') return rest.includes('--test') ? 'node --test' : null;
  if (head === 'go') return rest[0] === 'test' ? 'go test' : null;
  if (head === 'cargo') return rest.find((t) => !t.startsWith('+')) === 'test' ? 'cargo test' : null;
  if (head === 'python3') return pythonModuleOf(rest) === 'unittest' ? 'python unittest' : null;
  return null;
}

/**
 * How a python3 argv runs a module with -m (single-dash groups may combine: `-Bm unittest`, `-munittest`):
 * the interpreter options before it, the module, and the module's own arguments. Null when it runs a
 * script / -c / nothing. Pure.
 */
function pythonModuleArgv(rest: string[]): { options: string[]; module: string; args: string[] } | null {
  const options: string[] = [];
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (!token.startsWith('-') || token === '-' || token === '--') return null;
    if (token.startsWith('--')) { options.push(token); continue; }
    let takesNext = false;
    for (let j = 1; j < token.length; j += 1) {
      const flag = token[j];
      if (!'cmWX'.includes(flag)) continue;
      const inline = token.slice(j + 1);
      if (flag === 'c') return null;
      if (flag === 'm') {
        if (j > 1) options.push(token.slice(0, j)); // `-Bm` → the `-B` before it
        return inline ? { options, module: inline, args: rest.slice(i + 1) } : { options, module: rest[i + 1] ?? '', args: rest.slice(i + 2) };
      }
      takesNext = !inline; // -W / -X take the next token when their value is not inline
      break;
    }
    options.push(token);
    if (takesNext && i + 1 < rest.length) { options.push(rest[i + 1]); i += 1; }
  }
  return null;
}

/** The module a python3 argv runs with -m, or null when it runs a script / -c / nothing. Pure. */
function pythonModuleOf(rest: string[]): string | null {
  return pythonModuleArgv(rest)?.module ?? null;
}

/**
 * The TRUSTED entry point every contained `python3 -m unittest …` runs through (passed with -c; the
 * working copy never supplies it). `python3 -m unittest` puts the working copy FIRST on sys.path before
 * it imports the runner, so a model-written `unittest.py` / `unittest/` (or `argparse.py`, `difflib.py`, …
 * anything the runner imports as it starts) in the copy would be imported in place of the standard
 * library's runner and could end the run with exit 0 before a single operator test ran. Here the copy's
 * entry is dropped BEFORE anything is imported, the runner and everything it imports at start-up are
 * loaded from the standard library, and only then is the copy put back where `-m unittest` puts it
 * (first), so the operator's tests import exactly as under a plain `python3 -m unittest`. (A module in
 * the copy named like a standard-library one could still be picked up by a LATER import; acceptance-guard
 * refuses such writes and flags such files.) sys.argv is what `-m unittest` would see.
 */
export const PYTHON_UNITTEST_BOOTSTRAP = [
  'import sys',
  "sys.path[:] = [p for p in sys.path if p != '']",
  'import os',
  '_copy = os.getcwd()',
  'sys.path[:] = [p for p in sys.path if os.path.abspath(p) != _copy]',
  'from unittest.main import main as _main',
  'sys.path.insert(0, _copy)',
  "sys.argv[0] = 'python3 -m unittest'",
  '__unittest = True',
  '_main(module=None)',
].join('\n');

const lastMatch = (text: string, re: RegExp): RegExpExecArray | null => {
  let found: RegExpExecArray | null = null;
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
  for (let m = g.exec(text); m; m = g.exec(text)) found = m;
  return found;
};

/**
 * Read a runner's own summary out of its FULL output (before the output cap). Null when the runner
 * printed no summary at all (it never got to one). Pure; exported for proof.
 */
export function readTestEvidence(runner: TestRunner, stdout: string, stderr: string): TestEvidence | null {
  const text = `${stdout}\n${stderr}`;
  switch (runner) {
    case 'node --test': {
      // TAP (the default on a pipe) prints "# pass N"; the spec reporter prints "ℹ pass N".
      const count = (key: string): number | null => {
        const m = lastMatch(text, new RegExp(String.raw`^(?:#|ℹ) ${key} (\d+)\s*$`, 'm'));
        return m ? Number(m[1]) : null;
      };
      const pass = count('pass');
      const fail = count('fail');
      if (pass === null || fail === null) return null;
      const cancelled = count('cancelled') ?? 0;
      return { runner, passed: pass, failed: fail + cancelled, skipped: (count('skipped') ?? 0) + (count('todo') ?? 0), summary: `pass ${pass}, fail ${fail}, cancelled ${cancelled}` };
    }
    case 'python unittest': {
      const ran = lastMatch(text, /^Ran (\d+) tests? in /m);
      const status = lastMatch(text, /^(OK|FAILED)(?: \(([^)]*)\))?\s*$/m);
      if (!ran || !status) return null;
      const detail = new Map((status[2] ?? '').split(',').map((part) => part.trim().split('=')).filter((kv) => kv.length === 2).map(([k, v]) => [k.trim(), Number(v)]));
      const skipped = (detail.get('skipped') ?? 0) + (detail.get('expected failures') ?? 0);
      const failed = status[1] === 'FAILED' ? Math.max(1, (detail.get('failures') ?? 0) + (detail.get('errors') ?? 0) + (detail.get('unexpected successes') ?? 0)) : 0;
      return { runner, passed: Math.max(0, Number(ran[1]) - skipped - failed), failed, skipped, summary: `${ran[0].trim()}… ${status[0].trim()}` };
    }
    case 'go test': {
      // -v lines (also inside -json "Output" fields): one per test / subtest / example.
      const passed = (text.match(/--- PASS: /g) ?? []).length;
      const failed = (text.match(/--- FAIL: /g) ?? []).length;
      const skipped = (text.match(/--- SKIP: /g) ?? []).length;
      if (!passed && !failed && !skipped) return null;
      return { runner, passed, failed, skipped, summary: `--- PASS × ${passed}, --- FAIL × ${failed}, --- SKIP × ${skipped}` };
    }
    case 'cargo test': {
      const results = Array.from(text.matchAll(/test result: (ok|FAILED)\. (\d+) passed; (\d+) failed; (\d+) ignored/g));
      if (!results.length) return null;
      const sum = (i: number): number => results.reduce((n, m) => n + Number(m[i]), 0);
      const failed = sum(3) + results.filter((m) => m[1] === 'FAILED' && Number(m[3]) === 0).length;
      return { runner, passed: sum(2), failed, skipped: sum(4), summary: results.map((m) => m[0]).join(' | ') };
    }
    default:
      return null;
  }
}

/** Does this evidence prove a pass? (At least one test really passed, none failed.) */
export function evidenceProvesPass(evidence: TestEvidence | null): boolean {
  return Boolean(evidence && evidence.passed > 0 && evidence.failed === 0);
}

// ── argument policy (what a command string may ask a toolchain to do) ───────

/** Node options a test / lint command may pass. Everything else that starts with "-" is refused. */
const NODE_ALLOWED_OPTIONS = new Set([
  '--test', '--check', '-c', '--experimental-strip-types', '--no-warnings', '--test-only', '--test-force-exit', '-e', '--eval', '-p', '--print',
  '--input-type=module', '--input-type=commonjs', '--test-reporter=spec', '--test-reporter=tap', '--test-reporter=dot',
  '--experimental-test-isolation=none', '--test-isolation=none',
]);
/** Options whose value is free text (a pattern or a number), never a file or a module. */
const NODE_ALLOWED_OPTION_PREFIXES = ['--test-name-pattern=', '--test-skip-pattern=', '--test-timeout=', '--test-concurrency='];
const GO_SUBCOMMANDS = new Set(['test', 'vet', 'build']);
const CARGO_SUBCOMMANDS = new Set(['test', 'check', 'build']);

/** Why this argv must not start (null when it may). Pure; exported for proof. */
export function refuseArguments(head: string, rest: string[]): string | null {
  if (head === 'node') {
    for (let i = 0; i < rest.length; i += 1) {
      const token = rest[i];
      if (!token.startsWith('-')) continue;
      if (NODE_ALLOWED_OPTIONS.has(token) || NODE_ALLOWED_OPTION_PREFIXES.some((p) => token.startsWith(p))) {
        if (['-e', '--eval', '-p', '--print'].includes(token)) i += 1; // the code argument itself
        continue;
      }
      return `node option "${token}" is not allowed in a contained run (it could widen or bypass the permission model).`;
    }
    return null;
  }
  if (head === 'go') {
    if (!GO_SUBCOMMANDS.has(rest[0] ?? '')) return `go ${rest[0] ?? ''} is not allowed (only go ${Array.from(GO_SUBCOMMANDS).join(' / ')}).`;
    // -exec / -toolexec / -vettool run a program of the caller's choosing; -ldflags / -gcflags / -asmflags /
    // -gccgoflags / -compiler can swap in an external linker or compiler; -overlay / -modfile substitute sources.
    const bad = rest.find((t) => /^--?(?:exec|toolexec|vettool|overlay|modfile|ldflags|gcflags|asmflags|gccgoflags|compiler)(?:=|$)/.test(t));
    return bad ? `go option "${bad}" is not allowed (it runs or substitutes a program of the caller's choosing).` : null;
  }
  if (head === 'cargo') {
    if (rest.some((t) => t.startsWith('+'))) return 'cargo +toolchain overrides are not allowed.';
    if (!CARGO_SUBCOMMANDS.has(rest[0] ?? '')) return `cargo ${rest[0] ?? ''} is not allowed (only cargo ${Array.from(CARGO_SUBCOMMANDS).join(' / ')}).`;
    const bad = rest.find((t) => /^(?:--config|--target-dir|--manifest-path|-Z)(?:=|$)|^-Z./.test(t));
    return bad ? `cargo option "${bad}" is not allowed (it reconfigures cargo from outside the working copy).` : null;
  }
  if (head === 'python3') {
    // The interpreter's own options (single-dash groups may combine: `-Bm pip`, `-mpip`) are walked up to
    // the script / -c / -m; only `-m unittest` may run a module.
    const module = pythonModuleOf(rest);
    return module === null || module === 'unittest' ? null : `python3 -m ${module} is not allowed (only -m unittest).`;
  }
  return null;
}

// ── build caches ────────────────────────────────────────────────────────────

/** Total bytes under `dir` (lstat — symlinks are not followed), stopping once past `stopAfter`. */
function dirBytes(dir: string, stopAfter: number): number {
  let total = 0;
  const stack = [dir];
  while (stack.length && total <= stopAfter) {
    const current = stack.pop()!;
    let names: string[];
    try { names = readdirSync(current); } catch { continue; }
    for (const name of names) {
      try {
        const st = lstatSync(join(current, name));
        if (st.isDirectory()) stack.push(join(current, name));
        else total += st.size;
      } catch { /* vanished */ }
    }
  }
  return total;
}

/**
 * Keep a build cache bounded: when it holds more than `maxMb`, it is removed (the toolchain
 * rebuilds what it needs). Returns whether it was trimmed.
 */
export function trimBuildCache(dir: string, maxMb = Number(process.env.SOLOMON_UNIVERSAL_CACHE_MAX_MB) || 1024): { trimmed: boolean; bytes: number } {
  if (!existsSync(dir)) return { trimmed: false, bytes: 0 };
  const limit = maxMb * 1024 * 1024;
  const bytes = dirBytes(dir, limit);
  if (bytes <= limit) return { trimmed: false, bytes };
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  mkdirSync(dir, { recursive: true });
  return { trimmed: true, bytes };
}

interface Plan {
  argv: string[];
  env: Record<string, string>;
  fsConfined: boolean;
  notes: string[];
}

function planCommand(stack: StackId, copyPath: string, tokens: string[], tempHome: string, options: ProbeOptions, cacheDir: string | undefined): Plan | { refused: string } {
  const def = getTargetStack(stack);
  const [head, ...rest] = tokens;
  if (!head || !def.executables.includes(head)) {
    return { refused: `"${head ?? ''}" is not an executable the ${def.label} stack may start (allowed: ${def.executables.join(', ')}).` };
  }
  const refusedArgs = refuseArguments(head, rest);
  if (refusedArgs) return { refused: refusedArgs };
  const baseEnv: Record<string, string> = {
    HOME: tempHome,
    TMPDIR: tempHome,
    TMP: tempHome,
    TEMP: tempHome,
    LANG: 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
    NO_COLOR: '1',
  };
  if (head === 'node') {
    if (rest.includes('--test')) {
      // The verdict needs the runner's own counts: TAP (the default on a pipe) and spec print them; others do not.
      const reporter = rest.find((t) => t.startsWith('--test-reporter='));
      if (reporter && !['--test-reporter=tap', '--test-reporter=spec'].includes(reporter)) {
        return { refused: `node option "${reporter}" prints no test counts, so a pass could not be proven (use tap or spec).` };
      }
    }
    const hardening = nodeHardening();
    const flags = nodeContainFlags([copyPath], writeContainPreload(tempHome), hardening);
    const notes: string[] = hardening.confined
      ? ['node --permission + --no-experimental-sqlite + a trusted preload: reads confined to the working copy; no writes, databases, Unix sockets, V8-flag or trace/heap file writers, child processes, workers, addons, raw process bindings, and nothing that reaches another process (signals — process.kill and process._kill —, switching on its inspector, changing its priority); every underscore method on process reviewed (self-tested on this Node).']
      : [`node --permission applied, but on this Node the self-test found these still OPEN: ${hardening.open.join(', ')}. The file system is therefore NOT reported as confined.`];
    if (rest.includes('--test')) {
      const iso = nodeTestIsolationFlag();
      if (iso) flags.push(iso);
      else notes.push('This Node lacks in-process test isolation; node --test could not spawn its per-file children under --permission.');
    }
    return {
      argv: [process.execPath, ...flags, ...rest],
      env: { ...baseEnv, PATH: dirname(process.execPath), NODE_OPTIONS: '' },
      fsConfined: hardening.confined,
      notes,
    };
  }
  const exe = resolveExecutable(head, options);
  if (!exe) return { refused: `${head} is not installed.` };
  const path = Array.from(new Set([dirname(exe), '/usr/bin', '/bin'])).join(delimiter);
  if (head === 'python3') {
    // `-m unittest` runs through the trusted bootstrap: the runner is loaded from the standard library BEFORE the
    // copy goes on sys.path. (`-m unittest.__main__` and other spellings are refused by refuseArguments.)
    const invocation = pythonModuleArgv(rest);
    const tail = invocation?.module === 'unittest' ? [...invocation.options, '-c', PYTHON_UNITTEST_BOOTSTRAP, ...invocation.args] : rest;
    return {
      // -X pycache_prefix: bytecode is looked up ONLY under the private temp dir, never in a __pycache__ in the
      // working copy (-B stops writes, not reads — an unchecked-hash .pyc there would be loaded in place of the source).
      argv: [exe, '-B', '-s', '-E', '-S', '-X', `pycache_prefix=${join(tempHome, 'pycache')}`, ...tail],
      env: { ...baseEnv, PATH: path, PYTHONDONTWRITEBYTECODE: '1', PYTHONNOUSERSITE: '1', PYTHONHASHSEED: '0' },
      fsConfined: false,
      notes: [`python: -B -s -E -S -X pycache_prefix=<private> (no bytecode written or read from the copy, no user or system site-packages — stdlib + working copy only — PYTHON* env ignored)${tail === rest ? '' : '; unittest started by a trusted bootstrap that loads the runner from the standard library before the working copy goes on sys.path (no module in the copy can stand in for the runner)'}.`],
    };
  }
  if (head === 'ruff') {
    return { argv: [exe, ...rest], env: { ...baseEnv, PATH: path }, fsConfined: false, notes: ['ruff: --no-cache --isolated (no config read from outside the copy).'] };
  }
  if (head === 'go') {
    // go test always runs verbose: its per-test "--- PASS:" lines are the evidence a pass is read from.
    const args = rest[0] === 'test' ? ['test', '-v', ...rest.slice(1).filter((t) => !/^--?v(?:=.*)?$/.test(t))] : rest;
    return {
      argv: [exe, ...args],
      env: {
        ...baseEnv, PATH: path,
        // A caller-scoped cache (the universal builder passes one per tenant, size-bounded); without one,
        // a private cache inside the run's temp HOME that is removed with it.
        GOCACHE: cacheDir ?? join(tempHome, 'go-build'), GOPATH: join(tempHome, 'gopath'), GOMODCACHE: join(tempHome, 'gopath', 'pkg', 'mod'),
        GOPROXY: 'off', GOTOOLCHAIN: 'local', GOTELEMETRY: 'off', GOFLAGS: '-mod=mod', CGO_ENABLED: '0', GOMAXPROCS: '2', GONOSUMDB: '*', GOSUMDB: 'off',
      },
      fsConfined: false,
      notes: [`go: GOPROXY=off, GOTOOLCHAIN=local, CGO disabled, -p 1, ${cacheDir ? 'caller-scoped build cache' : 'private per-run build cache'}.`],
    };
  }
  if (head === 'cargo') {
    return { argv: [exe, ...rest], env: cargoEnv(exe, copyPath, tempHome, baseEnv, options), fsConfined: false, notes: ['cargo: --offline, CARGO_NET_OFFLINE, one build job (8GB box).'] };
  }
  return { refused: `No contained invocation is defined for ${head}.` };
}

/** The scrubbed environment every contained cargo process gets. */
function cargoEnv(exe: string, copyPath: string, tempHome: string, baseEnv: Record<string, string>, options: ProbeOptions): Record<string, string> {
  const rustc = resolveExecutable('rustc', options);
  const rustupHome = process.env.RUSTUP_HOME || join(homedir(), '.rustup');
  return {
    ...baseEnv, PATH: Array.from(new Set([dirname(exe), ...(rustc ? [dirname(rustc)] : []), '/usr/bin', '/bin'])).join(delimiter),
    // target/ inside the working copy (git-ignored by the scaffold): incremental across the loop's
    // attempts; the universal builder removes it after the final proof.
    CARGO_HOME: join(tempHome, 'cargo'), CARGO_TARGET_DIR: join(copyPath, 'target'),
    CARGO_BUILD_JOBS: '1', CARGO_NET_OFFLINE: 'true', CARGO_TERM_COLOR: 'never',
    ...(existsSync(rustupHome) ? { RUSTUP_HOME: rustupHome } : {}),
  };
}

/**
 * The crate's targets as cargo ITSELF resolves them — `cargo metadata --offline --no-deps
 * --format-version 1`, contained like every other cargo run (scrubbed env, private CARGO_HOME, own
 * namespaces, timeout). It compiles nothing and runs no build script. The builder uses it to confirm
 * that each acceptance target is built from the operator's test file (cargo-layout.ts). Any failure to
 * run or read it comes back as `ok: false` (the caller treats the layout as unconfirmed).
 */
export async function cargoTargetLayout(input: { copyPath: string; probeOptions?: ProbeOptions; timeoutMs?: number }): Promise<CargoLayout> {
  const exe = resolveExecutable('cargo', input.probeOptions ?? {});
  if (!exe) return { ok: false, reason: 'cargo is not installed' };
  if (!existsSync(input.copyPath)) return { ok: false, reason: 'the working copy no longer exists' };
  const tempHome = mkdtempSync(join(tmpdir(), 'solomon-contained-'));
  try {
    const env = cargoEnv(exe, input.copyPath, tempHome, { HOME: tempHome, TMPDIR: tempHome, TMP: tempHome, TEMP: tempHome, LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8', NO_COLOR: '1' }, input.probeOptions ?? {});
    const outcome = await spawnContainedProcess([exe, 'metadata', '--offline', '--no-deps', '--format-version', '1'], { cwd: input.copyPath, env, timeoutMs: input.timeoutMs ?? 60_000 });
    if (outcome.timedOut) return { ok: false, reason: 'cargo metadata exceeded its timeout' };
    if (outcome.error) return { ok: false, reason: `cargo metadata could not run: ${outcome.error}` };
    if (outcome.status !== 0) return { ok: false, reason: `cargo metadata failed (exit ${outcome.status ?? outcome.signal}): ${outcome.stderr.trim().slice(-300)}` };
    return parseCargoMetadata(outcome.stdout);
  } finally {
    try { rmSync(tempHome, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}

function containmentFor(outcome: { netns: boolean; processTree: ProcessTreeContainment }, fsConfined: boolean, notes: string[], timeoutMs: number): Containment {
  const netns = outcome.netns;
  return {
    level: fsConfined ? (netns ? 'NODE_PERMISSION_NO_NETWORK' : 'NODE_PERMISSION') : (netns ? 'ENV_SCRUB_TEMPDIR_NO_NETWORK' : 'ENV_SCRUB_TEMPDIR'),
    envScrubbed: true, fsConfined, networkBlocked: netns, processTree: outcome.processTree, timeoutMs, outputCapChars: REPO_TEST_OUTPUT_MAX_CHARS,
    notes: [...notes,
      netns ? 'Ran in an empty network namespace (unshare --net).' : 'Network NOT blocked: no network namespace is available on this machine.',
      outcome.processTree === 'PID_NAMESPACE'
        ? 'Own PID namespace: every descendant was killed with the command.'
        : 'Own process group, SIGKILLed on timeout and after exit (a descendant that calls setsid() could escape it).',
      ...(fsConfined ? [] : ['File system NOT confined: this toolchain runs outside Node\'s permission model (cwd = the working copy, private temp HOME); the code under test can start other programs.'])],
  };
}

/**
 * Run one of a stack's commands on a working copy, contained. `command` is whitespace-split
 * argv (no shell). The result is shaped like the repo test runner's so the build-to-spec /
 * repair loop consumes it unchanged.
 */
export async function runContained(input: {
  stack: StackId;
  copyPath: string;
  /** Whitespace-split string, or an argv array (for arguments that contain spaces). */
  command: string | string[];
  timeoutMs?: number;
  probeOptions?: ProbeOptions;
  /** Go build cache to use (caller-scoped and bounded); default: a private cache removed after the run. */
  cacheDir?: string;
  /**
   * An acceptance / suite run: the command MUST be a test runner whose verdict can be read
   * (node --test, python3 -m unittest, go test, cargo test) — anything else is refused, not run.
   * (Any recognised test runner's pass needs positive evidence either way.)
   */
  acceptance?: boolean;
}): Promise<ContainedRunResult> {
  const timeoutMs = input.timeoutMs ?? DEFAULT_CONTAINED_TIMEOUT_MS;
  const tokens = Array.isArray(input.command) ? input.command.map(String) : String(input.command ?? '').trim().split(/\s+/).filter(Boolean);
  const commandText = Array.isArray(input.command) ? input.command.map((t) => (/\s/.test(t) ? JSON.stringify(t) : t)).join(' ') : String(input.command ?? '');
  const ns = namespaceSupport();
  const refused = (reason: string): ContainedRunResult => ({
    ran: false, passed: false, exitCode: null, command: commandText, reason, stdout: '', stderr: '', outputTruncated: false,
    containment: containmentFor({ netns: ns.net, processTree: ns.pid ? 'PID_NAMESPACE' : 'PROCESS_GROUP' }, false, [], timeoutMs), argv: [], durationMs: 0, tests: null,
  });
  if (!existsSync(input.copyPath)) return refused('The working copy no longer exists.');
  const runner = testRunnerOf(tokens);
  if (input.acceptance && !runner) {
    return refused(`"${commandText}" is not a test runner whose verdict Solomon can read (node --test, python3 -m unittest, go test, cargo test), so it cannot prove an acceptance test passed.`);
  }

  const tempHome = mkdtempSync(join(tmpdir(), 'solomon-contained-'));
  try {
    const plan = planCommand(input.stack, input.copyPath, tokens, tempHome, input.probeOptions ?? {}, input.cacheDir);
    if ('refused' in plan) return refused(plan.refused);
    if (input.cacheDir) mkdirSync(input.cacheDir, { recursive: true });
    const started = Date.now();
    const outcome = await spawnContainedProcess(plan.argv, { cwd: input.copyPath, env: plan.env, timeoutMs });
    const durationMs = Date.now() - started;
    const stdout = truncateTestOutput(outcome.stdout);
    const stderr = truncateTestOutput(outcome.stderr);
    const output = { stdout: stdout.text, stderr: stderr.text, outputTruncated: stdout.truncated || stderr.truncated };
    const containment = containmentFor(outcome, plan.fsConfined, plan.notes, timeoutMs);
    // Counted from the FULL output (the cap keeps only a tail; a go -v log's PASS/FAIL lines can be earlier).
    const tests = runner ? readTestEvidence(runner, outcome.stdout, outcome.stderr) : null;
    if (outcome.timedOut || outcome.error) {
      return {
        ran: false, passed: false, exitCode: null, command: commandText,
        // "exceeded the timeout" is the phrase the repair loop reads as a failed attempt rather than a missing signal.
        reason: outcome.timedOut ? `The contained run exceeded the timeout (${timeoutMs} ms); its whole process tree was killed.` : `Could not run the contained command: ${outcome.error}`,
        ...output, containment, argv: outcome.argv, durationMs, tests,
      };
    }
    const exitedZero = outcome.status === 0;
    // A test runner's exit 0 is a pass only with its own positive evidence: code that exits 0 on import (before a
    // single test ran), an empty selection, or an all-skipped run is a FAILED attempt, never TESTED.
    const passed = exitedZero && (!runner || evidenceProvesPass(tests));
    const reason = passed
      ? `Passed (${tests ? `${tests.passed} test(s) passed, ${tests.failed} failed; ` : ''}${containment.level}).`
      : exitedZero
        ? `Exited 0, but no test ran and passed: ${tests ? `${runner} reported ${tests.summary}` : `${runner} printed no test summary at all (the process ended before its tests ran — e.g. code that exits on import)`}. That is NOT a pass (${containment.level}).`
        : `Failed with exit ${outcome.status ?? `signal ${outcome.signal}`} (${containment.level}).`;
    return {
      ran: true, passed, exitCode: outcome.status, command: commandText, reason,
      ...output, containment, argv: outcome.argv, durationMs, tests,
    };
  } finally {
    try { rmSync(tempHome, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}

// ── LINT / TYPE-CHECK ───────────────────────────────────────────────────────

export type LintVerdict = 'PASSED' | 'FAILED' | 'UNVERIFIED';

export interface LintResult {
  verdict: LintVerdict;
  tool: string;
  reason: string;
  runs: ContainedRunResult[];
  /** Symlinks found in the working copy. They are never followed (a model can create them from unconfined code). */
  symlinks?: string[];
}

/** Most entries a source walk visits before giving up (a model can create any number of files). */
export const SOURCE_WALK_MAX_ENTRIES = 20_000;

export interface SourceListing {
  files: string[];
  /** Symlinks met on the walk (relative paths), never followed. */
  symlinks: string[];
  /** The walk stopped at SOURCE_WALK_MAX_ENTRIES. */
  truncated: boolean;
}

/**
 * The working copy's source files. lstat-based: a symlink (dangling, pointing at `/`, a loop) is
 * recorded and NEVER followed, and an entry that vanishes or cannot be read is skipped instead of
 * throwing — the code that just ran is model-written and its file system access was not confined.
 */
export function listSources(copyPath: string, extensions: string[]): SourceListing {
  const files: string[] = [];
  const symlinks: string[] = [];
  const skip = new Set(['.git', 'node_modules', 'target', '__pycache__', 'test', 'tests']);
  const rel = (full: string): string => relative(copyPath, full).split(sep).join('/');
  let visited = 0;
  let truncated = false;
  const stack = [copyPath];
  while (stack.length) {
    const dir = stack.pop()!;
    let names: string[];
    try { names = readdirSync(dir).sort(); } catch { continue; }
    for (const name of names) {
      if (skip.has(name)) continue;
      if (++visited > SOURCE_WALK_MAX_ENTRIES) { truncated = true; break; }
      const full = join(dir, name);
      let st;
      try { st = lstatSync(full); } catch { continue; }
      if (st.isSymbolicLink()) symlinks.push(rel(full));
      else if (st.isDirectory()) stack.push(full);
      else if (st.isFile() && extensions.some((ext) => name.endsWith(ext))) files.push(rel(full));
    }
    if (truncated) break;
  }
  return { files: files.sort(), symlinks: symlinks.sort(), truncated };
}

/** Read a file only if it is a REGULAR file (not a symlink, FIFO or device) no larger than `maxBytes`; else null. */
export function readRegularFile(path: string, maxBytes = 2 * 1024 * 1024): string | null {
  try {
    const st = lstatSync(path);
    if (!st.isFile() || st.size > maxBytes) return null;
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

/**
 * A <script> whose src is remote: any scheme (`https://`, `http://`, ...) or protocol-relative (`//cdn...`),
 * quoted or not, with any spacing around `=`. `data-src` and other attributes that merely END in "src" do not count.
 */
export const REMOTE_SCRIPT = /<script\b[^>]*?\ssrc\s*=\s*["']?\s*(?:[a-z][a-z0-9+.-]*:)?\/\//i;

function htmlStructureCheck(copyPath: string, pages: string[]): LintResult {
  if (!pages.length) return { verdict: 'FAILED', tool: 'html structure check', reason: 'No .html page was produced.', runs: [] };
  const problems: string[] = [];
  for (const page of pages) {
    const html = readRegularFile(join(copyPath, page));
    if (html === null) { problems.push(`${page}: unreadable (not a regular file, or too large)`); continue; }
    if (!/^\s*<!doctype html>/i.test(html)) problems.push(`${page}: missing <!doctype html>`);
    if (!/<html[\s>]/i.test(html)) problems.push(`${page}: missing <html>`);
    if (!/<title>[^<]+<\/title>/i.test(html)) problems.push(`${page}: missing a non-empty <title>`);
    if (!/<meta[^>]+name=["']viewport["']/i.test(html)) problems.push(`${page}: missing a viewport meta`);
    if (REMOTE_SCRIPT.test(html)) problems.push(`${page}: loads a remote script`);
  }
  return problems.length
    ? { verdict: 'FAILED', tool: 'html structure check', reason: problems.join('; '), runs: [] }
    : { verdict: 'PASSED', tool: 'html structure check', reason: `${pages.length} page(s) passed the structure check.`, runs: [] };
}

/** Run the stack's lint / type-check over the working copy, contained. Absent linters → UNVERIFIED, never PASSED. */
export async function lintStack(input: { stack: StackId; copyPath: string; toolchain: ToolchainProbe; timeoutMs?: number; probeOptions?: ProbeOptions; cacheDir?: string }): Promise<LintResult> {
  const def = getTargetStack(input.stack);
  if (!input.toolchain.present) return { verdict: 'UNVERIFIED', tool: def.lint.tool, reason: 'The toolchain is absent, so nothing was linted.', runs: [] };
  const extensions = input.stack === 'node-ts' ? ['.ts'] : input.stack === 'static-site' ? ['.html'] : def.conventions.sourceExtensions;
  const listing = listSources(input.copyPath, extensions);
  if (listing.truncated) {
    return { verdict: 'UNVERIFIED', tool: def.lint.tool, reason: `The working copy holds more than ${SOURCE_WALK_MAX_ENTRIES} entries, so it was NOT linted.`, runs: [], symlinks: listing.symlinks };
  }
  const result = await lintFiles(input, listing.files);
  if (!listing.symlinks.length) return result;
  const shown = listing.symlinks.slice(0, 10).join(', ');
  return { ...result, symlinks: listing.symlinks, reason: `${result.reason} ${listing.symlinks.length} symlink(s) in the working copy were NOT followed or linted: ${shown}${listing.symlinks.length > 10 ? ', ...' : ''}.` };
}

async function lintFiles(input: { stack: StackId; copyPath: string; toolchain: ToolchainProbe; timeoutMs?: number; probeOptions?: ProbeOptions; cacheDir?: string }, files: string[]): Promise<LintResult> {
  const run = (command: string | string[]): Promise<ContainedRunResult> => runContained({ stack: input.stack, copyPath: input.copyPath, command, timeoutMs: input.timeoutMs, probeOptions: input.probeOptions, cacheDir: input.cacheDir });
  const summarize = (tool: string, runs: ContainedRunResult[], what: string): LintResult => {
    const blocked = runs.find((r) => !r.ran);
    if (blocked) return { verdict: 'UNVERIFIED', tool, reason: `${tool} could not run: ${blocked.reason}`, runs };
    const failed = runs.filter((r) => !r.passed);
    return failed.length
      ? { verdict: 'FAILED', tool, reason: `${tool} failed: ${failed.map((r) => `${r.stderr || r.stdout}`.trim().slice(-600)).join(' | ')}`, runs }
      : { verdict: 'PASSED', tool, reason: `${tool} passed on ${what}.`, runs };
  };

  switch (input.stack) {
    case 'node-js': {
      if (!files.length) return { verdict: 'UNVERIFIED', tool: 'node --check', reason: 'No source files to check.', runs: [] };
      // One file at a time (as before): never several contained node processes at once on the 8GB box.
      const checks: ContainedRunResult[] = [];
      for (const f of files) checks.push(await run(['node', '--check', f]));
      return summarize('node --check', checks, `${files.length} file(s)`);
    }
    case 'node-ts': {
      const tsc = resolveTypeScriptCompiler();
      if (!tsc) return { verdict: 'UNVERIFIED', tool: 'tsc', reason: 'The TypeScript compiler is not installed, so the source was NOT type-checked.', runs: [] };
      if (!files.length) return { verdict: 'UNVERIFIED', tool: 'tsc', reason: 'No source files to type-check.', runs: [] };
      // tsc is a node program: run it under node --permission with read access to the copy AND the compiler's own lib dir.
      const tsRoot = dirname(dirname(tsc));
      // Node's own type declarations (read-only) so `import { readFileSync } from 'node:fs'` type-checks as it runs.
      const nodeTypes = resolveNodeTypeRoots();
      const typeArgs = nodeTypes ? ['--typeRoots', nodeTypes.typeRoots, '--types', 'node'] : [];
      const timeoutMs = input.timeoutMs ?? DEFAULT_CONTAINED_TIMEOUT_MS;
      const tempHome = mkdtempSync(join(tmpdir(), 'solomon-contained-'));
      try {
        // The same hardening as every contained node run (tsc reads model-written source; it gets no more reach than a test).
        const hardening = nodeHardening();
        const readPaths = [input.copyPath, tsRoot, ...(nodeTypes ? nodeTypes.readDirs : [])];
        const argv = [process.execPath, ...nodeContainFlags(readPaths, writeContainPreload(tempHome), hardening), tsc,
          '--noEmit', '--strict', '--target', 'es2022', '--module', 'nodenext', '--moduleResolution', 'nodenext', '--allowImportingTsExtensions', '--skipLibCheck', ...typeArgs, ...files];
        const started = Date.now();
        const r = await spawnContainedProcess(argv, { cwd: input.copyPath, env: { HOME: tempHome, TMPDIR: tempHome, PATH: dirname(process.execPath), LANG: 'C.UTF-8', NODE_OPTIONS: '' }, timeoutMs });
        const stdout = truncateTestOutput(r.stdout);
        const stderr = truncateTestOutput(r.stderr);
        const failedToRun = r.timedOut || Boolean(r.error);
        const res: ContainedRunResult = {
          ran: !failedToRun, passed: !failedToRun && r.status === 0, exitCode: failedToRun ? null : r.status, command: `tsc --noEmit --strict ${files.join(' ')}`,
          reason: r.timedOut ? `tsc exceeded the timeout (${timeoutMs} ms).` : r.error ? `tsc could not run: ${r.error}` : r.status === 0 ? 'Type-check passed.' : `Type-check failed (exit ${r.status}).`,
          stdout: stdout.text, stderr: stderr.text, outputTruncated: stdout.truncated || stderr.truncated,
          containment: containmentFor(r, hardening.confined, [`tsc under node --permission + the contained-run hardening (reads: working copy + compiler lib${nodeTypes ? ' + @types/node' : ''}; no writes).`,
            ...(hardening.confined ? [] : [`On this Node the self-test found these still OPEN: ${hardening.open.join(', ')}.`]),
            ...(nodeTypes ? [] : ['@types/node is not installed: sources that import Node builtins will not type-check.'])], timeoutMs),
          argv: r.argv, durationMs: Date.now() - started, tests: null,
        };
        return summarize('tsc --noEmit', [res], `${files.length} file(s)`);
      } finally {
        try { rmSync(tempHome, { recursive: true, force: true }); } catch { /* */ }
      }
    }
    case 'python': {
      if (!files.length) return { verdict: 'UNVERIFIED', tool: 'ast.parse', reason: 'No Python source to check.', runs: [] };
      // argv array (no whitespace split): the program is one argument. Parses only — no bytecode, nothing imported
      // from the copy: its sys.path entry ('' for -c) is dropped BEFORE `import ast`, so a model-written ast.py cannot
      // stand in for the parser and pass every file.
      const parse = await run(['python3', '-c', "import sys\nsys.path[:] = [p for p in sys.path if p != '']\nimport ast\nfor f in sys.argv[1:]:\n    ast.parse(open(f, encoding='utf-8').read(), f)", ...files]);
      const base = summarize('ast.parse', [parse], `${files.length} file(s)`);
      if (base.verdict !== 'PASSED') return base;
      const ruff = input.toolchain.optional.find((t) => t.name === 'ruff');
      if (!ruff?.present) return { ...base, reason: `${base.reason} ruff is not installed, so lint rules were NOT checked (syntax only).` };
      // ruff's default rule set (pyflakes + pycodestyle errors); --isolated ignores any config outside the copy.
      const lint = await run(['ruff', 'check', '--no-cache', '--isolated', '--output-format', 'concise', ...files]);
      return summarize('ast.parse + ruff check', [parse, lint], `${files.length} file(s)`);
    }
    case 'go':
      return summarize('go vet', [await run('go vet ./...')], 'the module');
    case 'rust':
      return summarize('cargo check', [await run('cargo check --offline --quiet')], 'the crate');
    case 'static-site':
      return htmlStructureCheck(input.copyPath, files);
    default:
      return { verdict: 'UNVERIFIED', tool: 'none', reason: 'No lint is defined for this stack.', runs: [] };
  }
}
