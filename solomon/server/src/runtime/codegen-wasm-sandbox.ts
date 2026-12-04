// CODEGEN WASM-ISOLATE EXECUTION TIER.
//
// Generated code that is a PURE JavaScript module (no filesystem, network, process or
// Node built-in reach) runs here FIRST, with no host surface at all: QuickJS compiled to
// WebAssembly (the same engine the digital-twin sandbox uses, twin-execution-sandbox.ts).
// This is a CONTAINMENT tier, not a semantic oracle. The code ships to Node, and QuickJS
// is not V8 — it has no real Intl (toLocaleString ignores locales and grouping) and a
// sort with an inconsistent comparator orders differently — so callers always run the
// behaviour check under NODE_PERMISSION as well and take Node's result as the verdict;
// an isolate result is reported beside it (agreement, or a disclosed disagreement) and
// never earns a pass on its own. Three additions for validation work:
//   • a FRESH WASM module per run, inside a DEDICATED worker thread — a guest that
//     wedges or aborts the engine takes down only its own worker, never the shared
//     twin-sandbox module or the server's event loop;
//   • a HOST-ENFORCED wall clock: QuickJS's interrupt handler stops ordinary loops,
//     and the host terminates the worker if a native operation overruns the budget;
//   • a module loader that resolves ONLY the candidate's own relative modules — every
//     bare / node: / absolute import (and every attempt to climb out of the candidate)
//     is denied and recorded.
// The guest's only host surfaces are a bounded console recorder and an inert, frozen
// `process` (empty argv, a recording env that returns nothing, a denied exit(), and a
// writable exitCode that is recorded — never applied to any real process) so a CLI
// module's "am I being run directly?" branch evaluates false and its
// `process.exitCode = main(...)` tail does not crash.
//
// Programs that genuinely need fs (tests that read fixtures, CLIs, servers) run only on
// the NODE_PERMISSION tier (node --permission: project-scoped fs, no child processes or
// workers, an allowlisted environment). `--permission` itself does NOT restrict the
// network before Node 25 (no network scope exists; `process.permission.has('net')` is
// false for any unknown scope), so the tier preloads Solomon's JS network guard
// (codegen-node-containment.ts) and callers MEASURE the result — a network that is not
// measurably refused fails containment. Every caller reports which tiers actually ran; ineligible code is
// never forced into the isolate, and a failure to START the isolate is reported as
// unavailable, never as a pass.
//
// A pre-screen HIT: when code the static check called pure reaches, at run time, for a
// host capability the static check could not see (a host global built from a string, a
// dynamic import, process.env without ever naming `process`), that is a hidden host
// reach, not "no evidence" — hiddenHostReach() names it and callers do not run the code
// on Node.

import { Worker } from 'node:worker_threads';
import { createRequire } from 'node:module';

export type CodegenExecutionTier = 'WASM_ISOLATE' | 'NODE_PERMISSION';

export const WASM_ISOLATE_CONTAINMENT =
  'WASM_ISOLATE — QuickJS compiled to WebAssembly, a fresh module in a dedicated worker thread: separate heap and globals; no filesystem, network, process, require or dynamic import (only the candidate\'s own relative modules resolve); guest heap capped and the wall clock enforced by the host.';
export const NODE_PERMISSION_CONTAINMENT =
  'NODE_PERMISSION — a separate Node process under --permission: filesystem limited to the project directory, no child processes or worker threads, an allowlisted environment (no host secrets), and a timeout. --permission has no network scope before Node 25, so Solomon preloads a JS network guard (net/tls/dgram/dns/http/fetch refused) — a JS-layer guard, not an OS network boundary. Each run measures the network (TCP, fetch, UDP, DNS) and fails containment unless it is refused.';

export const WASM_ISOLATE_DEFAULTS = {
  timeoutMs: 2_000,
  memoryLimitBytes: 32 * 1024 * 1024,
  stackBytes: 512 * 1024,
  /** Extra time the host allows past the guest budget (worker start + WASM compile) before it kills the worker. */
  hostGraceMs: 4_000,
} as const;

const MAX_CONSOLE_LINES = 200;
const MAX_DENIED = 200;

// ── Eligibility (static, host side) ─────────────────────────────────────────────

export interface WasmIsolateEligibility {
  eligible: boolean;
  tier: CodegenExecutionTier;
  reason: string;
  /** Candidate modules reachable from the entry (entry first). */
  modules: string[];
}

/** Web/Node host globals QuickJS does not provide. Referencing one means the code needs the Node runtime. */
const HOST_GLOBAL_NAMES = ['Buffer', 'structuredClone', 'setTimeout', 'setInterval', 'setImmediate', 'clearTimeout', 'clearInterval', 'clearImmediate', 'queueMicrotask', 'TextEncoder', 'TextDecoder', 'URLSearchParams', 'URL', 'fetch', 'performance', 'crypto', 'AbortController', 'AbortSignal', 'Blob', 'WebAssembly', 'global', '__dirname', '__filename'] as const;
const HOST_GLOBALS = new RegExp(`\\b(?:${HOST_GLOBAL_NAMES.join('|')})\\b`);
/**
 * Global names the isolate TRAPS (a read is recorded as denied, returns undefined): the host
 * globals above plus other host-capability names. `module` is not trapped — the snippet lane
 * defines it as a plain global.
 */
const HOST_CAPABILITY_TRAPS: readonly string[] = [...HOST_GLOBAL_NAMES, 'require', 'WebSocket', 'EventSource', 'XMLHttpRequest', 'importScripts', 'Worker', 'SharedWorker', 'Deno', 'Bun', 'navigator', 'dlopen'];
/** The only `process` members the inert guest stub answers. */
const PROCESS_MEMBER = /\bprocess\s*\.\s*([A-Za-z_$][\w$]*)/g;
const ALLOWED_PROCESS_MEMBERS = new Set(['argv', 'env', 'exit', 'exitCode', 'stdout', 'stderr']);
/**
 * Static import / re-export specifiers, however they are spaced: `import x from 'a'`,
 * `import{a}from'b'`, `import 'c'`, `export * from 'd'`, `export * as ns from 'e'`,
 * `export{f}from'g'`. (A form this misses is not a hole: the isolate's loader still
 * denies it at run time, and callers then fall back to the NODE_PERMISSION tier.)
 */
const STATIC_IMPORT = /(?:^|[;\n])\s*(?:import\b\s*(?:[\w$*\s{},]*?\s*\bfrom\s*)?(['"])([^'"\n]+)\1|export\b\s*(?:\*\s*(?:as\s+[\w$]+\s*)?|\{[^}]*\}\s*)from\s*(['"])([^'"\n]+)\3)/g;

function stripComments(source: string): string {
  // Good enough for eligibility: a comment mentioning `fetch` only costs the stronger tier.
  return source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
}

function normalizeCandidatePath(baseFile: string, requested: string): string | null {
  const baseDir = baseFile.includes('/') ? baseFile.slice(0, baseFile.lastIndexOf('/') + 1) : '';
  const parts = `${baseDir}${requested}`.split('/');
  const out: string[] = [];
  for (const part of parts) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (out.length === 0) return null; // climbs out of the candidate
      out.pop();
      continue;
    }
    out.push(part);
  }
  return out.join('/');
}

/** Resolve a relative specifier against the candidate's files (exact, then .js/.mjs, then /index.js). */
export function resolveCandidateModule(files: Record<string, string>, baseFile: string, requested: string): string | null {
  if (!requested.startsWith('./') && !requested.startsWith('../')) return null;
  const normalized = normalizeCandidatePath(baseFile, requested);
  if (normalized === null) return null;
  for (const candidate of [normalized, `${normalized}.js`, `${normalized}.mjs`, `${normalized}/index.js`]) {
    if (Object.prototype.hasOwnProperty.call(files, candidate)) return candidate;
  }
  return null;
}

/**
 * Whether `entry` (and everything it statically imports from the candidate) is pure
 * enough for the WASM isolate. Anything that reaches for Node or the web platform is
 * ineligible and says why — that code runs on the NODE_PERMISSION tier instead.
 */
export function assessWasmIsolateEligibility(files: Record<string, string>, entry: string): WasmIsolateEligibility {
  const ineligible = (reason: string, modules: string[]): WasmIsolateEligibility => ({ eligible: false, tier: 'NODE_PERMISSION', reason, modules });
  if (!Object.prototype.hasOwnProperty.call(files, entry)) return ineligible(`${entry} is not in the candidate`, []);
  const seen: string[] = [];
  const queue = [entry];
  while (queue.length) {
    const file = queue.shift()!;
    if (seen.includes(file)) continue;
    seen.push(file);
    if (seen.length > 32) return ineligible('more than 32 modules — outside the isolate\'s validation scope', seen);
    const code = stripComments(files[file] ?? '');
    if (/\brequire\s*\(/.test(code)) return ineligible(`${file} calls require() — CommonJS needs the Node runtime`, seen);
    if (/\bimport\s*\(/.test(code)) return ineligible(`${file} uses a dynamic import()`, seen);
    if (/\bimport\.meta\.(?!main\b)/.test(code)) return ineligible(`${file} reads import.meta beyond .main (a Node module-path API)`, seen);
    for (const match of code.matchAll(STATIC_IMPORT)) {
      const specifier = match[2] ?? match[4];
      if (!specifier.startsWith('./') && !specifier.startsWith('../')) {
        return ineligible(`${file} imports "${specifier}"${/^node:|^(?:fs|path|os|crypto|child_process|net|http|https|url|util|stream|events|worker_threads)$/.test(specifier) ? ' (a Node built-in)' : ''} — it needs the Node runtime`, seen);
      }
      const resolved = resolveCandidateModule(files, file, specifier);
      if (!resolved) return ineligible(`${file} imports "${specifier}", which is not a module of the candidate`, seen);
      queue.push(resolved);
    }
    // Import specifiers are judged above; blank string literals so a specifier such as
    // 'node:crypto' is not ALSO misread as a use of the `crypto` global.
    const codeOnly = code.replace(/(['"])(?:\\.|(?!\1)[^\\\n])*\1/g, '""');
    const host = HOST_GLOBALS.exec(codeOnly);
    if (host) return ineligible(`${file} references the host global "${host[0]}", which only the Node/web runtime provides`, seen);
    for (const match of codeOnly.matchAll(PROCESS_MEMBER)) {
      if (!ALLOWED_PROCESS_MEMBERS.has(match[1])) return ineligible(`${file} uses process.${match[1]}, which needs a real Node process`, seen);
    }
  }
  return { eligible: true, tier: 'WASM_ISOLATE', reason: `${seen.length} pure ES module(s) with no Node, web-platform or dynamic imports`, modules: seen };
}

// ── Execution ───────────────────────────────────────────────────────────────────

export interface WasmIsolateStep {
  /** 'module' may import the candidate's files and reports globalThis.__solomonProbe; 'script' reports its completion value. */
  type: 'module' | 'script';
  code: string;
  label?: string;
}

export interface WasmIsolateStepResult {
  label: string;
  ok: boolean;
  value?: unknown;
  error?: { name: string; message: string };
}

export type WasmIsolateErrorKind =
  | 'NONE'
  | 'THREW'
  | 'SYNTAX'
  | 'TIMEOUT'
  | 'MEMORY_LIMIT'
  | 'STACK_LIMIT'
  | 'IMPORT_DENIED'
  | 'HOST_GLOBAL_MISSING'
  | 'RUNTIME_UNAVAILABLE';

export interface WasmIsolateRun {
  tier: 'WASM_ISOLATE';
  containment: string;
  /** Every step ran and none threw. */
  ok: boolean;
  steps: WasmIsolateStepResult[];
  errorKind: WasmIsolateErrorKind;
  error: string | null;
  /** Console output the guest produced (bounded). */
  console: string[];
  /** Host surfaces the guest reached for and was denied (imports, env reads, exit). */
  denied: string[];
  /** What the guest assigned to process.exitCode (recorded only — no real process exists), or null. */
  guestExitCode: number | null;
  /** Whether the HOST had to terminate the worker (a native op overran the guest's own interrupt). */
  hostKilled: boolean;
  elapsedMs: number;
  limits: { timeoutMs: number; memoryLimitBytes: number; stackBytes: number };
}

export interface WasmIsolateInput {
  /** The candidate's files by project-relative path — the only modules an import can reach. */
  files?: Record<string, string>;
  steps: WasmIsolateStep[];
  timeoutMs?: number;
  memoryLimitBytes?: number;
  stackBytes?: number;
  /** How long past `timeoutMs` the host waits before terminating the worker (bounded 100..10000; default 4000). */
  hostGraceMs?: number;
}

let quickjsPathCache: string | null | undefined;
function quickjsModulePath(): string | null {
  if (quickjsPathCache !== undefined) return quickjsPathCache;
  try {
    quickjsPathCache = createRequire(import.meta.url).resolve('quickjs-emscripten');
  } catch {
    quickjsPathCache = null;
  }
  return quickjsPathCache;
}

// The worker body. CommonJS (eval:true); every input arrives through workerData.
const WORKER_SOURCE = String.raw`
const { parentPort, workerData } = require('node:worker_threads');
const started = Date.now();
const consoleLines = [];
const denied = [];
const DENY = 'solomon-denied:';
const record = (list, cap, text) => { if (list.length < cap) list.push(String(text).slice(0, 500)); };
function normalize(baseFile, requested) {
  const baseDir = baseFile.includes('/') ? baseFile.slice(0, baseFile.lastIndexOf('/') + 1) : '';
  const out = [];
  for (const part of (baseDir + requested).split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') { if (!out.length) return null; out.pop(); continue; }
    out.push(part);
  }
  return out.join('/');
}
function resolveModule(files, baseFile, requested) {
  if (!requested.startsWith('./') && !requested.startsWith('../')) return null;
  const n = normalize(baseFile, requested);
  if (n === null) return null;
  for (const c of [n, n + '.js', n + '.mjs', n + '/index.js']) if (Object.prototype.hasOwnProperty.call(files, c)) return c;
  return null;
}
(async () => {
  const { newQuickJSWASMModule } = require(workerData.quickjsPath);
  const QuickJS = await newQuickJSWASMModule();
  const rt = QuickJS.newRuntime();
  rt.setMemoryLimit(workerData.memoryLimitBytes);
  rt.setMaxStackSize(workerData.stackBytes);
  const deadline = Date.now() + workerData.timeoutMs;
  let interrupted = false;
  rt.setInterruptHandler(() => { if (Date.now() > deadline) { interrupted = true; return true; } return false; });
  const files = workerData.files || {};
  rt.setModuleLoader((name) => {
    if (name.startsWith(DENY)) {
      record(denied, ${MAX_DENIED}, 'import:' + name.slice(DENY.length));
      return { error: new Error('import denied in the WASM isolate: ' + name.slice(DENY.length)) };
    }
    if (Object.prototype.hasOwnProperty.call(files, name)) return files[name];
    record(denied, ${MAX_DENIED}, 'import:' + name);
    return { error: new Error('import denied in the WASM isolate: ' + name) };
  }, (baseName, requested) => resolveModule(files, baseName === 'solomon-probe.mjs' ? '' : baseName, requested) || (DENY + requested));
  const vm = rt.newContext();
  const hostFn = (name, fn) => { const h = vm.newFunction(name, fn); vm.setProp(vm.global, name, h); h.dispose(); };
  hostFn('__solomonLog', (arg) => { record(consoleLines, ${MAX_CONSOLE_LINES}, arg ? vm.dump(arg) : ''); });
  hostFn('__solomonDeny', (arg) => { record(denied, ${MAX_DENIED}, arg ? vm.dump(arg) : ''); });
  const boot = vm.evalCode([
    "(function(){",
    "  const log = (prefix) => function(...args){ __solomonLog(prefix + args.map((a) => { try { return typeof a === 'string' ? a : JSON.stringify(a); } catch (e) { return String(a); } }).join(' ')); };",
    "  globalThis.console = Object.freeze({ log: log(''), info: log(''), debug: log(''), warn: log('[warn] '), error: log('[error] ') });",
    "  const env = new Proxy({}, { get(_t, k) { __solomonDeny('env:' + String(k)); return undefined; }, has(_t, k) { __solomonDeny('env:' + String(k)); return false; }, ownKeys() { return []; } });",
    "  const stream = (prefix) => Object.freeze({ write(s) { __solomonLog(prefix + String(s)); return true; } });",
    "  let exitCode;",
    "  globalThis.process = Object.freeze({ argv: Object.freeze([]), env, get exitCode() { return exitCode; }, set exitCode(value) { exitCode = value; }, exit(code) { __solomonDeny('exit:' + String(code)); throw new Error('process.exit is denied in the WASM isolate'); }, stdout: stream(''), stderr: stream('[stderr] ') });",
    // Host-capability TRAPS: reading one of these names off the global (e.g. globalThis['fe' + 'tch'])
    // is recorded as denied and yields undefined. Code the static check admitted never names them,
    // so a recorded read is a reference the code BUILT — a hidden host reach.
    "  for (const name of " + JSON.stringify(workerData.trapGlobals || []) + ") { if (!(name in globalThis)) Object.defineProperty(globalThis, name, { configurable: true, enumerable: false, get() { __solomonDeny('global:' + name); return undefined; } }); }",
    "})();",
  ].join('\n'), 'solomon-boot.js');
  if (boot.error) { const d = vm.dump(boot.error); boot.error.dispose(); throw new Error('isolate boot failed: ' + (d && d.message)); }
  boot.value.dispose();
  const steps = [];
  const errorOf = (handle) => { const d = vm.dump(handle); return { name: String((d && d.name) || 'Error'), message: String((d && d.message) || d) }; };
  let failed = null;
  for (let i = 0; i < workerData.steps.length && !failed; i += 1) {
    const step = workerData.steps[i];
    const label = step.label || ('step ' + (i + 1));
    const result = step.type === 'module'
      ? vm.evalCode(step.code, 'solomon-probe.mjs', { type: 'module' })
      : vm.evalCode(step.code, 'solomon-step.js');
    if (result.error) { failed = errorOf(result.error); result.error.dispose(); steps.push({ label, ok: false, error: failed }); break; }
    // Drain promise jobs so async work (top-level await, .then chains) actually runs.
    for (let drains = 0; drains < 100000; drains += 1) {
      const pending = rt.executePendingJobs(-1);
      if (pending.error) { failed = errorOf(pending.error); pending.error.dispose(); break; }
      if (Number(pending.value) === 0) break;
    }
    if (!failed) {
      const state = vm.getPromiseState ? vm.getPromiseState(result.value) : null;
      if (state && state.type === 'rejected') { failed = errorOf(state.error); state.error.dispose(); }
      else if (state && state.type === 'pending' && step.type === 'module') { failed = { name: 'Error', message: 'the module never finished evaluating (a pending top-level await)' }; }
    }
    let value;
    if (!failed) {
      if (step.type === 'module') { const h = vm.getProp(vm.global, '__solomonProbe'); value = vm.dump(h); h.dispose(); }
      else { value = vm.dump(result.value); }
    }
    result.value.dispose();
    steps.push(failed ? { label, ok: false, error: failed } : { label, ok: true, value });
  }
  let guestExitCode = null;
  try {
    const ec = vm.evalCode('(() => { const v = globalThis.process && globalThis.process.exitCode; return typeof v === "number" && Number.isFinite(v) ? v : null; })()', 'solomon-exit-code.js');
    if (!ec.error) { guestExitCode = vm.dump(ec.value); ec.value.dispose(); } else { ec.error.dispose(); }
  } catch (e) { guestExitCode = null; }
  const out = { ok: !failed, steps, error: failed, interrupted, console: consoleLines, denied, guestExitCode: typeof guestExitCode === 'number' ? guestExitCode : null, elapsedMs: Date.now() - started };
  try { vm.dispose(); rt.dispose(); } catch (e) { /* a guest that exhausted the engine may not free cleanly; the worker is discarded anyway */ }
  parentPort.postMessage(out);
})().catch((error) => parentPort.postMessage({ ok: false, unavailable: true, steps: [], error: { name: 'Error', message: String((error && error.message) || error) }, console: consoleLines, denied, elapsedMs: Date.now() - started }));
`;

function classify(error: { name: string; message: string } | null, interrupted: boolean, denied: string[]): WasmIsolateErrorKind {
  if (!error) return 'NONE';
  const message = error.message;
  if (interrupted || /\binterrupted\b/.test(message)) return 'TIMEOUT';
  if (/out of memory|string too long|invalid array length|allocation failed/i.test(message)) return 'MEMORY_LIMIT';
  if (/stack overflow|call stack/i.test(message)) return 'STACK_LIMIT';
  if (/import denied in the WASM isolate/.test(message) || (denied.some((entry) => entry.startsWith('import:')) && /could not load module|import/i.test(message))) return 'IMPORT_DENIED';
  if (error.name === 'SyntaxError') return 'SYNTAX';
  if (error.name === 'ReferenceError' && /is not defined/.test(message)) return 'HOST_GLOBAL_MISSING';
  return 'THREW';
}

/**
 * Run `steps` in one fresh WASM isolate. Never throws: an isolate that cannot start
 * comes back RUNTIME_UNAVAILABLE (the caller then uses the NODE_PERMISSION tier and
 * says so), and a guest that overruns its wall clock comes back TIMEOUT.
 */
export async function runInWasmIsolate(input: WasmIsolateInput): Promise<WasmIsolateRun> {
  const limits = {
    timeoutMs: Math.max(50, Math.min(30_000, Math.floor(input.timeoutMs ?? WASM_ISOLATE_DEFAULTS.timeoutMs))),
    memoryLimitBytes: Math.max(1024 * 1024, Math.min(256 * 1024 * 1024, Math.floor(input.memoryLimitBytes ?? WASM_ISOLATE_DEFAULTS.memoryLimitBytes))),
    stackBytes: Math.max(64 * 1024, Math.min(8 * 1024 * 1024, Math.floor(input.stackBytes ?? WASM_ISOLATE_DEFAULTS.stackBytes))),
  };
  const hostGraceMs = Math.max(100, Math.min(10_000, Math.floor(input.hostGraceMs ?? WASM_ISOLATE_DEFAULTS.hostGraceMs)));
  const started = Date.now();
  const base = { tier: 'WASM_ISOLATE' as const, containment: WASM_ISOLATE_CONTAINMENT, limits };
  const quickjsPath = quickjsModulePath();
  if (!quickjsPath) {
    return { ...base, ok: false, steps: [], errorKind: 'RUNTIME_UNAVAILABLE', error: 'quickjs-emscripten is not installed, so the WASM isolate cannot start', console: [], denied: [], guestExitCode: null, hostKilled: false, elapsedMs: 0 };
  }
  return new Promise<WasmIsolateRun>((resolveRun) => {
    let settled = false;
    let worker: Worker;
    try {
      worker = new Worker(WORKER_SOURCE, {
        eval: true,
        workerData: { quickjsPath, files: input.files ?? {}, steps: input.steps, trapGlobals: HOST_CAPABILITY_TRAPS, ...limits },
        // The WASM heap is capped by QuickJS itself; this caps the worker's own JS heap.
        resourceLimits: { maxOldGenerationSizeMb: 96, maxYoungGenerationSizeMb: 16, stackSizeMb: 4 },
        stdout: true,
        stderr: true,
        env: {},
      });
    } catch (error) {
      resolveRun({ ...base, ok: false, steps: [], errorKind: 'RUNTIME_UNAVAILABLE', error: `the isolate worker could not start: ${error instanceof Error ? error.message : String(error)}`, console: [], denied: [], guestExitCode: null, hostKilled: false, elapsedMs: Date.now() - started });
      return;
    }
    const finish = (run: WasmIsolateRun): void => {
      if (settled) return;
      settled = true;
      clearTimeout(killTimer);
      void worker.terminate().catch(() => undefined);
      resolveRun(run);
    };
    // The guest's own interrupt handler stops JS loops at `timeoutMs`; a native operation
    // (a huge string op, a pathological regex) can overrun it, so the host kills the worker.
    const killTimer = setTimeout(() => {
      finish({ ...base, ok: false, steps: [], errorKind: 'TIMEOUT', error: `the host terminated the isolate after ${limits.timeoutMs + hostGraceMs}ms`, console: [], denied: [], guestExitCode: null, hostKilled: true, elapsedMs: Date.now() - started });
    }, limits.timeoutMs + hostGraceMs);
    worker.once('message', (message: {
      ok: boolean; unavailable?: boolean; steps: WasmIsolateStepResult[]; error: { name: string; message: string } | null;
      interrupted?: boolean; console: string[]; denied: string[]; guestExitCode?: number | null; elapsedMs: number;
    }) => {
      const errorKind: WasmIsolateErrorKind = message.unavailable ? 'RUNTIME_UNAVAILABLE' : classify(message.error, Boolean(message.interrupted), message.denied ?? []);
      finish({
        ...base,
        ok: Boolean(message.ok),
        steps: message.steps ?? [],
        errorKind,
        error: message.error ? `${message.error.name}: ${message.error.message}` : null,
        console: message.console ?? [],
        denied: message.denied ?? [],
        guestExitCode: typeof message.guestExitCode === 'number' ? message.guestExitCode : null,
        hostKilled: false,
        elapsedMs: Date.now() - started,
      });
    });
    worker.once('error', (error) => {
      // An engine abort or a worker heap overrun lands here: the guest exhausted a limit.
      const text = error instanceof Error ? error.message : String(error);
      finish({ ...base, ok: false, steps: [], errorKind: /memory|heap|allocation/i.test(text) ? 'MEMORY_LIMIT' : 'THREW', error: `the isolate worker failed: ${text}`, console: [], denied: [], guestExitCode: null, hostKilled: false, elapsedMs: Date.now() - started });
    });
    worker.once('exit', (code) => {
      finish({ ...base, ok: false, steps: [], errorKind: 'THREW', error: `the isolate worker exited (${code}) before reporting`, console: [], denied: [], guestExitCode: null, hostKilled: false, elapsedMs: Date.now() - started });
    });
  });
}

/**
 * One line for a validation detail: which tier ran and its bounds. For NODE_PERMISSION the
 * caller passes the MEASURED network clause (describeNodeNetwork); without one the line says
 * the network was not measured rather than implying it was denied.
 */
export function describeTier(tier: CodegenExecutionTier, run?: Pick<WasmIsolateRun, 'limits' | 'elapsedMs'>, nodeNetwork?: string): string {
  if (tier === 'WASM_ISOLATE' && run) {
    return `WASM_ISOLATE tier (QuickJS/WebAssembly in a dedicated worker; no fs/net/process; heap ≤ ${Math.round(run.limits.memoryLimitBytes / (1024 * 1024))}MB, wall clock ≤ ${run.limits.timeoutMs}ms; ran in ${run.elapsedMs}ms)`;
  }
  return tier === 'WASM_ISOLATE'
    ? 'WASM_ISOLATE tier'
    : `NODE_PERMISSION tier (node --permission: project-scoped fs, no child processes/workers, allowlisted env; ${nodeNetwork ?? 'network restriction not measured'})`;
}

/**
 * Host-capability globals: a reach for one of these at run time that the static eligibility
 * check did not see means the code BUILT the reference (a string passed to Function/eval,
 * a computed property of globalThis) — a hidden host reach. Ordinary ECMAScript globals
 * QuickJS lacks (Intl, …) are deliberately NOT here: those are engine gaps, not reaches.
 */
const HOST_CAPABILITY_NAMES = new Set<string>([
  ...HOST_GLOBAL_NAMES,
  'require', 'module', 'WebSocket', 'EventSource', 'XMLHttpRequest', 'importScripts', 'Worker', 'SharedWorker', 'Deno', 'Bun', 'navigator', 'dlopen',
]);

/**
 * Whether an isolate run caught code reaching for a host capability the static eligibility
 * check could not see. Returns a description of the reach, or null. `sources` is the code
 * the static check judged (comments stripped internally):
 *   • HOST_GLOBAL_MISSING for a host-capability global (e.g. `Function('return fetch')()`);
 *   • IMPORT_DENIED for a specifier that no static import/re-export in the source names
 *     (a dynamic import hidden in a string) — a static import form the eligibility regex
 *     merely failed to parse is visible in the source and is NOT a hidden reach;
 *   • env reads or exit() recorded by the inert `process` while the source never names
 *     `process` (it was reached through a built reference).
 */
export function hiddenHostReach(run: Pick<WasmIsolateRun, 'errorKind' | 'error' | 'denied'>, sources: string[]): string | null {
  const code = sources.map((source) => stripComments(source)).join('\n');
  const trapped = [...new Set(run.denied.filter((entry) => entry.startsWith('global:')).map((entry) => entry.slice('global:'.length)))];
  if (trapped.length) return `it read the host global${trapped.length > 1 ? 's' : ''} ${trapped.slice(0, 5).map((name) => `"${name}"`).join(', ')} through a reference the static check could not see`;
  if (run.errorKind === 'HOST_GLOBAL_MISSING') {
    const name = /'([A-Za-z_$][\w$]*)' is not defined/.exec(run.error ?? '')?.[1] ?? /\b([A-Za-z_$][\w$]*) is not defined/.exec(run.error ?? '')?.[1];
    if (name && HOST_CAPABILITY_NAMES.has(name)) return `it reached for the host global "${name}" through a reference the static check could not see`;
  }
  if (run.errorKind === 'IMPORT_DENIED') {
    const hidden = run.denied
      .filter((entry) => entry.startsWith('import:'))
      .map((entry) => entry.slice('import:'.length))
      .filter((specifier) => {
        const quoted = specifier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return !new RegExp(`(?:\\bfrom\\s*|\\bimport\\s*)(['"])${quoted}\\1`).test(code);
      });
    if (hidden.length) return `it imported ${hidden.map((specifier) => `"${specifier}"`).join(', ')} at run time through a form no static import names`;
  }
  const processReach = run.denied.filter((entry) => entry.startsWith('env:') || entry.startsWith('exit:'));
  if (processReach.length && !/\bprocess\b/.test(code.replace(/(['"`])(?:\\.|(?!\1)[^\\\n])*\1/g, '""'))) {
    return `it reached process (${processReach.slice(0, 5).join(', ')}) without ever naming it — a built reference`;
  }
  return null;
}
