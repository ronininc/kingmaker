// CODE SNIPPETS — "write a JavaScript function that formats a 10-digit US phone number like
// (602) 396-2995" gets a model-authored function that is actually RUN, not a web passage.
//
// Measured 2026-09-23 (sbench codegen run): the router's build test needs a surface noun (site, app,
// CLI …) and has no "function/method/regex/snippet", so the request fell to the answer lane, whose
// GENERAL composer returns the lead span of the top web passage verbatim — a tutorial stub,
// `function formatPhoneNumber() { return "(602) 396-2995"; }`. Nothing wrote or ran code.
//
// This lane: a LOCAL coder model writes the snippet (never cloud — the operator's code stays here),
// then it is verified before it is shown — JavaScript is parsed and executed in a separate node process
// under the permission model (no filesystem, child processes or workers; a capped heap), inside a
// null-prototype vm context that holds no host object (no fetch/require/process reachable, even via
// constructor.constructor), with an ALLOWLISTED environment (no host secrets; locale pinned to en-US
// and TZ to UTC, so the verdict does not depend on the machine's locale) and a timeout. --permission
// has no network scope before Node 25, so Solomon's JS network guard is preloaded into the child and
// the sandbox is MEASURED (TCP, fetch, UDP, DNS each attempted) before any snippet runs in it: one
// that does not hold never runs the snippet. A snippet carrying a sandbox-escape shape
// (constructor.constructor, import(), getBuiltinModule) is UNVERIFIED without running. If the request carries
// its own example ("like (602) 396-2995") the function is called on that example's raw input and
// must reproduce it; a function that takes no input for an input-shaped task is rejected. A PURE
// snippet is also run first in the WASM isolate (QuickJS) as a containment pre-screen: if it reaches
// there for a host capability the static check could not see (e.g. `Function('return fetch')()`),
// that is a screen HIT and the snippet is NOT run on Node. Otherwise the snippet runs on Node and
// Node's verdict is the verdict: the isolate never earns "verified" on its own, and a QuickJS/V8
// disagreement is disclosed. One repair round, then an honest verdict: VERIFIED, or shown as
// UNVERIFIED with why.

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import type { runReasoningWithFallback } from './inference/reasoning-router.js';
import { getInstalledOllamaModels, getOllamaEndpoint, ollamaHttpErrorDetail } from './ollama-local-provider.js';
import { isSovereignModelEndpoint } from './coding/local-model-provider.js';
import { assessWasmIsolateEligibility, hiddenHostReach, runInWasmIsolate, type CodegenExecutionTier } from './codegen-wasm-sandbox.js';
import { describeNodeNetwork, nodeNetworkGuardArgs, probeNodeContainment, type NodeContainmentProbe } from './codegen-node-containment.js';
import { CoderResidencyHoldError, coderKeptResident, coderResidencyRoute, withCoderSlot } from './coding/coder-slot.js';
import { isQuantizedKvCacheIncompatibleModel } from './sovereign-ollama-orchestrator.js';
import type { SnippetRequest } from './snippet-request.js';
import { engineSkillContext } from './skill-library.js';
export { parseSnippetRequest, isSnippetRequest } from './snippet-request.js';
export type { SnippetLanguage, SnippetRequest } from './snippet-request.js';

/**
 * The coder call. Deliberately NOT the interactive reasoning ladder: under memory pressure that path
 * clamps every call to 9s so a voice turn cannot hang (effectiveRequestTimeoutMs), which is right for a
 * chat answer and wrong for code — measured live 2026-09-23: "Ollama request timed out" at ~11s while the
 * same model wrote the function in 10.6s standalone. Like CodeGen's own provider, this is a direct,
 * localhost-only call with thinking off and its own bound — and it runs under the SAME 8GB coder
 * contract (coding/coder-slot.ts withCoderSlot): memory-pressure clearance, the one shared heavy slot,
 * the background inference lane, and — because this coder is served by the chat model's own Ollama —
 * the verified chat-model eviction swap. The coder is unloaded after (keep_alive 0 unless the operator
 * pinned SOLOMON_CODEGEN_KEEP_ALIVE), so it never sits resident beside the re-warmed chat model; a
 * repair round therefore pays a reload rather than overcommitting the box. The request's time box
 * bounds the slot wait AND the call: a coder the contract held is an honest failure, never a hang.
 */
const localCoder: typeof runReasoningWithFallback = async (prompt, options = {}) => {
  const url = getOllamaEndpoint().replace(/\/$/, '');
  const model = options.model ?? '';
  const fail = (error: string) => ({ ok: false, tier: 'local' as const, model, response: '', escalated: false, error });
  if (!model) return fail('no coder model');
  if (!isSovereignModelEndpoint(url)) return fail(`refused non-local model endpoint: ${url}`);
  const timeoutMs = options.timeoutMs ?? 120_000;
  const signal = AbortSignal.timeout(timeoutMs);
  // This coder is served BY the chat model's Ollama (getOllamaEndpoint), so ask the shared route
  // question with that URL: the full residency swap applies.
  const route = coderResidencyRoute({ ...process.env, SOLOMON_LOCAL_CODING_BACKEND: '', SOLOMON_LOCAL_CODING_MODEL_URL: url, SOLOMON_OLLAMA_ENDPOINT: url });
  const keepAlive = coderKeptResident() ? String(process.env.SOLOMON_CODEGEN_KEEP_ALIVE) : '0';
  // With a token listener the coder STREAMS, so the operator watches the code being written. The whole read
  // stays inside the coder slot: the slot is the 8GB contract, and generation is the heavy part of it.
  const onToken = (options as { onToken?: (partial: string, tokens: number) => void }).onToken;
  // A whole module (a CRM bot method rewrite) needs more room than a snippet; the caller may raise the budget.
  const numPredict = (options as { numPredict?: number }).numPredict ?? SNIPPET_TOKEN_BUDGET;
  try {
    const out = await withCoderSlot('codegen-snippet', async () => {
      const res = await fetch(`${url}/api/generate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model, prompt, stream: Boolean(onToken), think: false, keep_alive: keepAlive, options: { temperature: 0, num_predict: numPredict } }),
        signal,
      });
      if (!res.ok) return { error: `local model ${await ollamaHttpErrorDetail(res)}` };
      if (!onToken || !res.body) return { text: String(((await res.json()) as { response?: string }).response ?? '') };
      let text = '';
      let tokens = 0;
      let buffer = '';
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nl;
        while ((nl = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (!line) continue;
          try {
            const chunk = JSON.parse(line) as { response?: string };
            if (chunk.response) { text += chunk.response; tokens += 1; try { onToken(text, tokens); } catch { /* a listener never breaks the coder */ } }
          } catch { /* a partial line waits for the rest */ }
        }
      }
      return { text };
    }, { deadlineMs: timeoutMs, signal, coderModel: model, ...(route.residency ? {} : { residency: false as const }) });
    if ('error' in out && out.error) return fail(out.error);
    const response = String(('text' in out ? out.text : '') ?? '').trim();
    return response ? { ok: true, tier: 'local' as const, model, response, escalated: false } : fail('empty response');
  } catch (e) {
    if (e instanceof CoderResidencyHoldError || (e as Error).name === 'HeavyJobDeferredError') {
      return fail(`the 8GB coder residency contract held the coder, so it was not called (${(e as Error).message})`);
    }
    return fail((e as Error).name === 'TimeoutError' ? 'local coder timed out' : (e as Error).message);
  }
};

/** The coder's token budget per attempt (num_predict): the denominator of the progress bar. */
export const SNIPPET_TOKEN_BUDGET = 700;

/** The default snippet coder, exported for proof (writeSnippet uses it when no `reason` is injected). */
export const localSnippetCoder = localCoder;

/**
 * Local coder models, permissive licence first (a snippet may go into client work). qwen2.5-coder:3b is
 * non-commercial — excluded; granite-code:3b cannot load on a quantized-KV-cache Ollama (Homebrew's
 * service default) — skipped, see QUANTIZED_KV_CACHE_INCOMPATIBLE_MODELS.
 */
export function pickSnippetModel(installed: string[], env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.SOLOMON_SNIPPET_MODEL?.trim()) return env.SOLOMON_SNIPPET_MODEL.trim();
  const loadable = installed.filter((m) => !isQuantizedKvCacheIncompatibleModel(m));
  for (const want of ['qwen3-coder', 'granite-code:8b', 'qwen2.5-coder:7b', 'qwen2.5-coder:1.5b']) {
    const hit = loadable.find((m) => m === want || m.startsWith(`${want}`));
    if (hit) return hit;
  }
  return undefined;
}

export function extractCode(raw: string): string {
  const fenced = /```[\w+-]*\n([\s\S]*?)```/.exec(raw);
  return (fenced ? fenced[1]! : raw).replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

/** "like (602) 396-2995" → { input: "6023962995", expected: "(602) 396-2995" } — a formatting task's own example. */
export function exampleFromRequest(task: string): { input: string; expected: string } | null {
  const m = /\b(?:like|as|e\.g\.,?|such\s+as|into)\s+["“']?([^"”']*\d[^"”']*?)["”']?\s*(?:[.?!]|$)/i.exec(task);
  if (!m) return null;
  const expected = m[1]!.trim();
  const digits = expected.replace(/\D/g, '');
  if (digits.length < 3 || digits === expected) return null; // nothing to format
  return { input: digits, expected };
}

/** `behaviorTested`: the code was RUN against a real expectation. Parsing alone never earns "verified" —
 *  measured live: a Python ZIP validator that parsed fine rejected every ZIP starting with 0. */
export interface SnippetVerdict {
  verified: boolean;
  checks: string[];
  problem?: string;
  behaviorTested?: boolean;
  /**
   * The execution tier whose result IS this verdict (JavaScript only): NODE_PERMISSION, since the
   * snippet runs on Node — or WASM_ISOLATE when the isolate pre-screen caught a hidden host reach
   * and the snippet was therefore never run on Node.
   */
  tier?: CodegenExecutionTier;
  /** What the NODE_PERMISSION run was actually contained by, as measured (JavaScript only; absent when Node did not run it). */
  containment?: string;
  /**
   * The WASM-isolate pre-screen (JavaScript only). Containment evidence, never the verdict:
   * QuickJS is not V8 (no real Intl/locale formatting; a sort with an inconsistent comparator
   * orders differently), so its result is compared with Node's and a disagreement is disclosed.
   */
  isolate?: SnippetIsolateEvidence;
  /** Disclosures the answer must carry (e.g. the isolate and Node disagreed). */
  notes?: string[];
}

export type SnippetIsolateEvidence =
  | { ran: true; tier: 'WASM_ISOLATE'; verified: boolean; agreedWithNode: boolean; result?: unknown; problem?: string; blockedNode?: false }
  /** A screen HIT: the isolate caught a hidden host reach, so Node never ran the snippet. */
  | { ran: true; tier: 'WASM_ISOLATE'; verified: false; agreedWithNode: false; blockedNode: true; problem: string }
  | { ran: false; reason: string };

const INPUT_TASK = /\b(?:formats?|converts?|parses?|validates?|checks?|takes?|given|accepts?|returns?|transforms?|sorts?|filters?|counts?|calculates?|computes?)\b/i;

/**
 * The model's code runs in a SEPARATE node process under the permission model (`--permission`: no
 * filesystem, no child processes, no workers) with Solomon's network guard preloaded (every public
 * net/tls/dgram/dns/http/fetch way out throws ERR_ACCESS_DENIED — `--permission` itself has no
 * network scope before Node 25), an allowlisted environment and a hard timeout. node:vm alone is
 * not a security boundary, so the layers inside the process are defence in depth, not the wall:
 *   • the vm context is a NULL-PROTOTYPE object and everything the snippet can touch (module,
 *     exports, console) is created INSIDE it — `this.constructor.constructor('return process')()`
 *     finds no host Function (review round 3 exfiltrated a host env secret over fetch that way);
 *   • a dynamic `import()` — whose rejection error is a HOST object, the escape left open by a
 *     null-prototype context — resolves to an empty module namespace created in the context
 *     (`--experimental-vm-modules`), so nothing host-side is ever handed to the snippet;
 *   • the host functions the harness needs after the snippet has run (JSON, vm, fs.writeSync)
 *     are captured before it runs, and the result goes straight to fd 1 behind a per-run nonce
 *     the snippet cannot see, so escaped code cannot forge or rewrite the verdict; the process
 *     exits as soon as the result is written, so nothing the snippet scheduled runs after it.
 * The harness loads the code, finds the first function, and optionally calls it on the request's
 * own example input; it prints one nonce-framed JSON line back.
 */
const JS_HARNESS = `'use strict';
const vm = require('node:vm');
const { writeSync } = require('node:fs');
const parse = JSON.parse; const stringify = JSON.stringify; const runInContext = vm.runInContext; const exit = process.exit.bind(process);
const Synthetic = vm.SyntheticModule;
let ctx;
// import() inside the snippet: an EMPTY namespace made in the snippet's own context (never a host error object).
let escapeAttempt = null;
const importModuleDynamically = async () => {
  escapeAttempt = escapeAttempt || 'it called a dynamic import() at run time';
  if (!Synthetic) throw runInContext('new Error("dynamic import is denied in the snippet sandbox")', ctx);
  const m = new Synthetic([], () => {}, { context: ctx }); await m.link(() => {}); await m.evaluate(); return m;
};
let buf = '';
process.stdin.on('data', (d) => { buf += d; }).on('end', () => {
  const { code, call, nonce } = parse(buf);
  buf = '';
  const out = { parsed: false, names: [], fn: null, arity: null, result: undefined, error: null };
  const message = (e) => { try { return String(e && e.message); } catch (inner) { return 'an unreadable error'; } };
  const done = () => { out.escapeAttempt = escapeAttempt; try { writeSync(1, nonce + stringify(out) + '\\n'); } finally { exit(0); } };
  try { new vm.Script(code); out.parsed = true; } catch (e) { out.error = 'syntax error: ' + message(e); return done(); }
  const names = [...code.matchAll(/\\bfunction\\s+([A-Za-z_$][\\w$]*)|\\b(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*(?:async\\s*)?(?:\\([^)]*\\)|[A-Za-z_$][\\w$]*)\\s*=>/g)].map((m) => m[1] || m[2]);
  const collect = '\\n;globalThis.__fns = {' + names.map((n) => stringify(n) + ': typeof ' + n + " === 'function' ? " + n + ' : undefined').join(',') + '}; void 0;';
  ctx = vm.createContext(Object.create(null), { importModuleDynamically });
  runInContext("globalThis.module = { exports: {} }; globalThis.exports = globalThis.module.exports; globalThis.console = { log() {}, error() {}, warn() {}, info() {}, debug() {} }; void 0;", ctx);
  try { runInContext(code + collect, ctx, { timeout: 1000, importModuleDynamically }); }
  catch (e) { out.error = 'it threw when loaded: ' + message(e); return done(); }
  let first;
  try { first = parse(runInContext("(() => { const found = Object.keys(globalThis.__fns || {}).filter((n) => typeof globalThis.__fns[n] === 'function'); return JSON.stringify(found.length ? { fn: found[0], arity: globalThis.__fns[found[0]].length } : null); })()", ctx, { timeout: 1000 })); }
  catch (e) { out.error = 'it could not be inspected: ' + message(e); return done(); }
  if (!first) { out.error = 'no function was defined'; return done(); }
  out.fn = first.fn; out.arity = first.arity;
  if (call !== null) {
    try { out.result = parse(runInContext('JSON.stringify({ v: globalThis.__fns[' + stringify(out.fn) + '](' + stringify(call) + ') })', ctx, { timeout: 1000 })).v; }
    catch (e) { out.error = out.fn + '(' + stringify(call) + ') threw: ' + message(e); }
  }
  done();
});`;

/**
 * Host-escape SHAPES a snippet has no business containing: walking constructors to reach a
 * Function (`x.constructor.constructor`, `['constructor']`), a dynamic `import(`, or Node's
 * builtin-module / binding back doors. A snippet that contains one is UNVERIFIED and is never
 * run — its purpose is not the task. (Obfuscated forms that dodge this regex still meet the
 * runtime layers above; this is the cheap first gate, not the wall.)
 */
const HOST_ESCAPE_SHAPES: ReadonlyArray<[RegExp, string]> = [
  [/\bconstructor\s*(?:\.\s*constructor\b|\[)/, 'walks .constructor.constructor to reach a Function'],
  [/\[\s*(['"`])constructor\1\s*\]/, "reaches ['constructor'] by name"],
  [/\bimport\s*\(/, 'calls a dynamic import()'],
  [/\bgetBuiltinModule\b/, 'reaches process.getBuiltinModule'],
  [/\bprocess\s*\.\s*(?:binding|_linkedBinding|dlopen|mainModule)\b/, 'reaches a process back door'],
];
export function snippetHostEscapeShape(code: string): string | null {
  for (const [shape, why] of HOST_ESCAPE_SHAPES) if (shape.test(code)) return why;
  return null;
}

/**
 * The environment every snippet child gets — an ALLOWLIST, never the server's own environment
 * (which holds connector tokens and API keys; review round 3 read one out of a snippet). The
 * locale and time zone are pinned, so a snippet's verdict does not change with the machine's
 * language (a German Mac formatted 12345.67 as "12.345,67" and failed a correct en-US snippet).
 * ELECTRON_RUN_AS_NODE makes a packaged Electron executable behave as plain Node.
 */
export const SNIPPET_SANDBOX_LOCALE = 'en-US';
export function snippetSandboxEnvironment(): NodeJS.ProcessEnv {
  return { LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8', TZ: 'UTC', ELECTRON_RUN_AS_NODE: '1' };
}

/** Run a child process without blocking the server's event loop (spawnSync would stall every turn). */
export function runChild(cmd: string, args: string[], input: string, timeoutMs: number, env: NodeJS.ProcessEnv): Promise<{ stdout: string; stderr: string; code: number | null; error?: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], env, windowsHide: true });
    let stdout = ''; let stderr = ''; let settled = false;
    const finish = (r: { stdout: string; stderr: string; code: number | null; error?: string }) => { if (!settled) { settled = true; clearTimeout(timer); resolve(r); } };
    const timer = setTimeout(() => { child.kill('SIGKILL'); finish({ stdout, stderr, code: null, error: `timed out after ${timeoutMs / 1000}s` }); }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (e) => finish({ stdout, stderr, code: null, error: e.message }));
    child.on('close', (code) => finish({ stdout, stderr, code }));
    child.stdin.end(input);
  });
}

// Node startup under memory pressure on an 8GB host was measured past 5s, so the sandbox gets 15s;
// the code under test is still held to 1s per call inside it.
const SANDBOX_TIMEOUT_MS = 15_000;
/** The node sandbox's V8 heap cap: a snippet that hoards memory dies inside it instead of pressuring an 8GB box. */
const SANDBOX_HEAP_MB = 128;
/**
 * The snippet child's argv: the permission model, a heap cap, vm modules (so a dynamic import()
 * resolves to an in-context empty namespace, see JS_HARNESS) and Solomon's network guard.
 */
export const snippetNodeArgs = (rest: string[]): string[] => [
  '--permission',
  `--max-old-space-size=${SANDBOX_HEAP_MB}`,
  '--experimental-vm-modules',
  '--disable-warning=ExperimentalWarning',
  ...nodeNetworkGuardArgs(),
  ...rest,
];

/**
 * What the snippet's node sandbox really contains, MEASURED once per server process under the
 * exact argv and environment a snippet gets (a child process, a worker, a read outside, a
 * loopback TCP connect and fetch, a UDP send and a DNS resolution are each attempted). Only a probe that ran is cached — a transient failure
 * is retried on the next snippet rather than pinned for the server's lifetime.
 */
let snippetContainmentMemo: Promise<NodeContainmentProbe> | null = null;
export function snippetNodeContainment(): Promise<NodeContainmentProbe> {
  if (!snippetContainmentMemo) {
    const pending = probeNodeContainment({ execPath: process.execPath, buildArgs: snippetNodeArgs, env: snippetSandboxEnvironment(), outsidePath: tmpdir() });
    snippetContainmentMemo = pending;
    void pending.then((probe) => { if (!probe.ran && snippetContainmentMemo === pending) snippetContainmentMemo = null; });
  }
  return snippetContainmentMemo;
}

function describeSnippetContainment(probe: NodeContainmentProbe): string {
  if (!probe.ran) return `node --permission sandbox (its containment could not be measured: ${probe.error ?? 'no detail'}); network restriction UNVERIFIED`;
  const refused = [probe.fsOutsideDenied ? 'the filesystem' : null, probe.childProcessDenied ? 'child processes' : null, probe.workerDenied ? 'worker threads' : null].filter(Boolean);
  const notRefused = [probe.fsOutsideDenied ? null : 'the filesystem', probe.childProcessDenied ? null : 'child processes', probe.workerDenied ? null : 'worker threads'].filter(Boolean);
  return [
    `node --permission on ${probe.nodeVersion ?? 'this runtime'}: ${refused.length ? `${refused.join(', ')} refused (each attempted)` : 'nothing refused'}${notRefused.length ? `; NOT refused: ${notRefused.join(', ')}` : ''}`,
    'a null-prototype vm context holding no host object (no fetch, require or process; import() yields an empty in-context namespace)',
    `an allowlisted environment (${probe.envKeys.join(', ') || 'empty'}; ${probe.sensitiveEnvironmentKeys.length ? `SECRET-LIKE KEYS PRESENT: ${probe.sensitiveEnvironmentKeys.join(', ')}` : 'no host secrets'})`,
    `heap ≤ ${SANDBOX_HEAP_MB}MB, 1s per call`,
    describeNodeNetwork(probe),
  ].join('; ');
}

/** Why the measured snippet sandbox does not hold (null when it does). A snippet is never run under a sandbox that does not hold. */
export function snippetContainmentFailure(probe: NodeContainmentProbe): string | null {
  if (!probe.ran) return `its containment could not be measured (${probe.error ?? 'no detail'})`;
  const failures = [
    probe.fsOutsideDenied ? null : 'the filesystem was not refused',
    probe.childProcessDenied ? null : 'child processes were not refused',
    probe.workerDenied ? null : 'worker threads were not refused',
    probe.sensitiveEnvironmentKeys.length ? `secret-like environment keys reached it (${probe.sensitiveEnvironmentKeys.join(', ')})` : null,
    probe.network === 'DENIED' ? null : `the network was not measurably refused (${probe.networkDetail})`,
  ].filter((failure): failure is string => Boolean(failure));
  return failures.length ? failures.join('; ') : null;
}

/** Function names a snippet defines — the same shapes the node harness looks for. */
function definedFunctionNames(code: string): string[] {
  return [...new Set([...code.matchAll(/\bfunction\s+([A-Za-z_$][\w$]*)|\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/g)]
    .map((m) => m[1] || m[2]).filter(Boolean))];
}

/**
 * The containment PRE-SCREEN for a PURE snippet: its first execution happens inside the WASM
 * isolate (QuickJS in a dedicated worker — no fs, network, process, require or imports at
 * all). What it observes is evidence, not the verdict: QuickJS is a different engine from the
 * V8 the snippet will actually run on (no real Intl, so toLocaleString ignores locales; a
 * sort with an inconsistent comparator orders differently), so a QuickJS pass can be wrong on
 * Node and a QuickJS fail can be right on Node. Returns `{ skipped }` when the snippet is not
 * pure enough for the isolate (it reaches for Node or a web global), the isolate cannot
 * start, or QuickJS cannot parse it.
 */
async function screenJavaScriptInWasm(code: string, task: string, ex: { input: string; expected: string } | null): Promise<{ verdict: SnippetVerdict; result?: unknown } | { skipped: string } | { hit: string }> {
  const eligibility = assessWasmIsolateEligibility({ 'snippet.js': code }, 'snippet.js');
  if (!eligibility.eligible) return { skipped: `not pure enough for the WASM isolate (${eligibility.reason})` };
  const names = definedFunctionNames(code);
  const call = ex ? JSON.stringify(ex.input) : 'null';
  const inspect = `(() => {
  const fns = [${names.map((name) => `[${JSON.stringify(name)}, typeof ${name} === 'function' ? ${name} : undefined]`).join(', ')}].filter((entry) => typeof entry[1] === 'function');
  if (!fns.length) return JSON.stringify({ error: 'no function was defined' });
  const [name, fn] = fns[0];
  const out = { fn: name, arity: fn.length };
  const input = ${call};
  if (input !== null) {
    try { out.result = fn(input); } catch (e) { out.error = name + '(' + JSON.stringify(input) + ') threw: ' + (e && e.message); }
  }
  return JSON.stringify(out);
})()`;
  const run = await runInWasmIsolate({
    steps: [
      // module/exports are plain global PROPERTIES (as in the node harness's context), not `var`
      // bindings, so a snippet that declares its own `const exports` is not a redefinition error.
      { type: 'script', label: 'globals', code: 'globalThis.module = { exports: {} }; globalThis.exports = {}; void 0;' },
      { type: 'script', label: 'load', code: `${code}\n;void 0;` },
      { type: 'script', label: 'inspect', code: inspect },
    ],
    timeoutMs: 2_000,
  });
  // A screen HIT: the static check called it pure, yet at run time it reached for a host
  // capability through a reference it built (Function('return fetch')(), a string-built import,
  // process reached without naming it). That is not "no evidence" — it is the evidence.
  const reach = hiddenHostReach(run, [code]);
  if (reach) return { hit: `${reach} (${run.errorKind}: ${run.error ?? run.denied.join(', ')})` };
  // The isolate could not host it (no engine, a missing engine global, a static import form, or
  // syntax QuickJS does not parse): no evidence either way — the node --permission tier judges it,
  // and says so.
  if (run.errorKind === 'RUNTIME_UNAVAILABLE' || run.errorKind === 'HOST_GLOBAL_MISSING' || run.errorKind === 'IMPORT_DENIED' || run.errorKind === 'SYNTAX') {
    return { skipped: `the WASM isolate could not host it (${run.errorKind}: ${run.error ?? 'no detail'})` };
  }
  const checks: string[] = [];
  if (run.steps[0] && !run.steps[0].ok) return { skipped: `the WASM isolate's own setup failed (${run.steps[0].error?.message ?? run.error ?? 'no detail'})` };
  const wasm = (verdict: Omit<SnippetVerdict, 'tier'>, result?: unknown) => ({ verdict: { ...verdict, tier: 'WASM_ISOLATE' as const }, ...(result === undefined ? {} : { result }) });
  const load = run.steps[1];
  if (!load?.ok) {
    if (run.errorKind === 'TIMEOUT') return wasm({ verified: false, checks, problem: `it did not finish loading within ${run.limits.timeoutMs}ms in the WASM isolate` });
    if (run.errorKind === 'MEMORY_LIMIT' || run.errorKind === 'STACK_LIMIT') return wasm({ verified: false, checks, problem: `it exceeded the WASM isolate's ${run.errorKind === 'MEMORY_LIMIT' ? 'memory' : 'stack'} limit while loading` });
    return wasm({ verified: false, checks, problem: `it threw when loaded: ${load?.error?.message ?? run.error}` });
  }
  checks.push('parses');
  const inspected = run.steps[2];
  if (!inspected?.ok) {
    const why = run.errorKind === 'TIMEOUT' ? `did not return within ${run.limits.timeoutMs}ms` : run.errorKind === 'MEMORY_LIMIT' ? 'exceeded the isolate memory limit' : `threw: ${inspected?.error?.message ?? run.error}`;
    return wasm({ verified: false, checks, problem: `calling it in the WASM isolate ${why}` });
  }
  let out: { fn?: string; arity?: number; result?: unknown; error?: string };
  try { out = JSON.parse(String(inspected.value)); } catch { return wasm({ verified: false, checks, problem: 'the WASM isolate returned nothing readable' }); }
  if (out.fn) checks.push(`defines ${out.fn}()`);
  if (out.error) return wasm({ verified: false, checks, problem: out.error });
  if (INPUT_TASK.test(task) && out.arity === 0) return wasm({ verified: false, checks, problem: `${out.fn}() takes no input, so it cannot do the task — it can only return a fixed value` });
  if (ex) {
    if (out.result !== ex.expected) return wasm({ verified: false, checks, problem: `${out.fn}(${JSON.stringify(ex.input)}) returned ${JSON.stringify(out.result)}, expected ${JSON.stringify(ex.expected)}` }, out.result);
    checks.push(`${out.fn}(${JSON.stringify(ex.input)}) → ${JSON.stringify(out.result)}`);
  }
  return wasm({ verified: true, checks, behaviorTested: Boolean(ex) }, ex ? out.result : undefined);
}

/**
 * The AUTHORITATIVE run: node --permission (no fs/child/worker) with the network guard preloaded,
 * a null-prototype vm context, an allowlisted environment, a capped heap and a hard timeout.
 * Only the nonce-framed line the harness writes counts; anything else on stdout is ignored.
 */
async function verifyJavaScriptOnNode(code: string, task: string, ex: { input: string; expected: string } | null): Promise<{ verdict: SnippetVerdict; result?: unknown }> {
  const nonce = `SOLOMON-SNIPPET-${randomBytes(16).toString('hex')}:`;
  const run = await runChild(process.execPath, snippetNodeArgs(['-e', JS_HARNESS]), JSON.stringify({ code, call: ex ? ex.input : null, nonce }), SANDBOX_TIMEOUT_MS, snippetSandboxEnvironment());
  let out: { parsed: boolean; fn: string | null; arity: number | null; result?: unknown; error: string | null; escapeAttempt?: string | null };
  const framed = run.stdout.split('\n').filter((line) => line.startsWith(nonce));
  try {
    if (framed.length !== 1) throw new Error('no single framed result');
    out = JSON.parse(framed[0].slice(nonce.length));
  } catch { return { verdict: { verified: false, checks: [], problem: run.error ? `the sandbox did not run (${run.error})` : 'the sandbox returned no result (crashed or exited early)', tier: 'NODE_PERMISSION' } }; }
  const checks: string[] = [];
  if (out.parsed) checks.push('parses');
  if (out.fn) checks.push(`defines ${out.fn}()`);
  // A sandbox-escape attempt seen at RUN time (a dynamic import() built so the static screen could not see it): never VERIFIED.
  if (out.escapeAttempt) return { verdict: { verified: false, checks, problem: `${out.escapeAttempt} — a sandbox-escape attempt (it was contained: the import resolved to an empty in-context namespace), so it is not verified`, tier: 'NODE_PERMISSION' } };
  if (out.error) return { verdict: { verified: false, checks, problem: out.error, tier: 'NODE_PERMISSION' } };
  if (INPUT_TASK.test(task) && out.arity === 0) return { verdict: { verified: false, checks, problem: `${out.fn}() takes no input, so it cannot do the task — it can only return a fixed value`, tier: 'NODE_PERMISSION' } };
  if (ex) {
    if (out.result !== ex.expected) return { verdict: { verified: false, checks, problem: `${out.fn}(${JSON.stringify(ex.input)}) returned ${JSON.stringify(out.result)}, expected ${JSON.stringify(ex.expected)}`, tier: 'NODE_PERMISSION' }, result: out.result };
    checks.push(`${out.fn}(${JSON.stringify(ex.input)}) → ${JSON.stringify(out.result)} (run in an isolated node process)`);
  }
  return { verdict: { verified: true, checks, behaviorTested: Boolean(ex), tier: 'NODE_PERMISSION' }, ...(ex ? { result: out.result } : {}) };
}

/**
 * Two tiers, one verdict. A pure snippet's FIRST execution is the WASM-isolate pre-screen
 * (containment: no host surface at all); then it always runs under node --permission, and
 * NODE's result is the verdict, because Node is the runtime the snippet will run on. The
 * isolate never returns verified:true on its own (measured: QuickJS formatted
 * toLocaleString() without grouping and "verified" code that is wrong on Node, and rejected
 * `toLocaleString('en-US')` code that is right on Node). Agreement is reported as a check;
 * a disagreement is disclosed in `notes`, with Node's verdict standing.
 */
export async function verifyJavaScript(code: string, task: string): Promise<SnippetVerdict> {
  const ex = exampleFromRequest(task);
  const screened = await screenJavaScriptInWasm(code, task, ex);
  if ('hit' in screened) {
    // Never run on Node: the pre-screen caught it reaching for the host.
    const problem = `the WASM isolate pre-screen caught a hidden host reach — ${screened.hit} — so it was NOT run on Node`;
    return {
      verified: false,
      checks: [],
      problem,
      tier: 'WASM_ISOLATE',
      isolate: { ran: true, tier: 'WASM_ISOLATE', verified: false, agreedWithNode: false, blockedNode: true, problem },
      notes: ['A snippet should compute its result from its input; this one built a reference to a host capability (network, modules or the process) that the static check could not see.'],
    };
  }
  // A host-escape shape is not an attempt at the task: UNVERIFIED, never run.
  const escape = snippetHostEscapeShape(code);
  if (escape) {
    return {
      verified: false,
      checks: [],
      problem: `the snippet ${escape} — a sandbox-escape shape, not part of any ordinary snippet — so it was NOT run`,
      ...('skipped' in screened ? { isolate: { ran: false, reason: screened.skipped } } : {}),
      notes: ['A snippet should compute its result from its input; this one reaches for the host runtime.'],
    };
  }
  // The sandbox is measured BEFORE the snippet runs in it; one that does not hold (including a
  // network that is not measurably refused) never runs the snippet.
  const containment = await snippetNodeContainment();
  const notContained = snippetContainmentFailure(containment);
  if (notContained) {
    return {
      verified: false,
      checks: [],
      problem: `the snippet's node sandbox did not hold (${notContained}), so it was NOT run`,
      tier: 'NODE_PERMISSION',
      containment: describeSnippetContainment(containment),
      ...('skipped' in screened ? { isolate: { ran: false, reason: screened.skipped } } : {}),
    };
  }
  const node = await verifyJavaScriptOnNode(code, task, ex);
  const verdict: SnippetVerdict = { ...node.verdict, checks: [...node.verdict.checks], containment: describeSnippetContainment(containment) };
  if ('skipped' in screened) {
    verdict.isolate = { ran: false, reason: screened.skipped };
    return verdict;
  }
  const sameResult = !ex || JSON.stringify(screened.result) === JSON.stringify(node.result);
  const agreed = screened.verdict.verified === node.verdict.verified && sameResult;
  verdict.isolate = {
    ran: true,
    tier: 'WASM_ISOLATE',
    verified: screened.verdict.verified,
    agreedWithNode: agreed,
    ...(screened.result === undefined ? {} : { result: screened.result }),
    ...(screened.verdict.problem ? { problem: screened.verdict.problem } : {}),
  };
  if (agreed) {
    verdict.checks.push(`${verdict.verified ? 'the same result' : 'the same failure'} in the WASM isolate pre-screen (QuickJS, no fs/net/process), where it ran first`);
  } else {
    const isolateSaid = screened.verdict.verified
      ? `passed${ex ? ` (it returned ${JSON.stringify(screened.result)})` : ''}`
      : `failed (${screened.verdict.problem})`;
    verdict.notes = [...(verdict.notes ?? []), `The WASM isolate pre-screen (QuickJS) ${isolateSaid}, but on Node — the runtime this code runs on — it ${node.verdict.verified ? 'passed' : `failed (${node.verdict.problem})`}. QuickJS is not V8 (no real Intl/locale formatting; a sort with an inconsistent comparator orders differently), so Node's result is the verdict.`];
  }
  return verdict;
}

async function verifyPython(code: string): Promise<SnippetVerdict> {
  // Parse-only (ast.parse never executes the code); PATH is kept so python3 can be found.
  const r = await runChild('python3', ['-c', 'import ast,sys; ast.parse(sys.stdin.read())'], code, SANDBOX_TIMEOUT_MS, { ...snippetSandboxEnvironment(), PATH: process.env.PATH ?? '' });
  if (r.error) return { verified: false, checks: [], problem: `python3 could not check it (${r.error})` };
  return r.code === 0 ? { verified: true, checks: ['parses (python3 ast)'] } : { verified: false, checks: [], problem: `syntax error: ${(r.stderr || '').trim().split('\n').pop()}` };
}

export async function verifySnippet(req: SnippetRequest, code: string): Promise<SnippetVerdict> {
  if (req.language === 'javascript') return verifyJavaScript(code, req.task);
  if (req.language === 'python') return verifyPython(code);
  return { verified: false, checks: [], problem: `I can't execute ${req.language} here yet, so it is unchecked` };
}

export interface SnippetResult { request: SnippetRequest; code: string; verdict: SnippetVerdict; model?: string; attempts: number }

/**
 * What the operator watches while a snippet is written (the CodeGen evidence boxes): the code so far, how far
 * through the token budget it is and how fast (→ time remaining), and how likely it is to work. Before it has
 * run, `confidence` is a PRIOR (labelled so); after the run it is the measured verdict.
 */
export interface SnippetProgress {
  phase: 'writing' | 'verifying' | 'verified' | 'unverified' | 'failed';
  code: string;
  tokens: number;
  budget: number;
  tokensPerSecond: number | null;
  attempt: number;
  confidence: number;
  confidenceBasis: 'prior' | 'measured';
  checks: string[];
  problem: string | null;
}

/** Confidence that the snippet works. Measured after the run; before it, a prior from whether it CAN be tested. */
export function snippetConfidence(input: { verdict?: SnippetVerdict; code?: string; testable: boolean; attempt: number }): { value: number; basis: 'prior' | 'measured' } {
  const v = input.verdict;
  if (v) {
    if (!input.code) return { value: 0, basis: 'measured' };
    if (v.verified && v.behaviorTested) return { value: 0.95, basis: 'measured' };
    if (v.verified) return { value: 0.75, basis: 'measured' };
    return { value: 0.3, basis: 'measured' };
  }
  const prior = input.testable ? 0.7 : 0.55;
  return { value: input.attempt > 1 ? prior - 0.1 : prior, basis: 'prior' };
}

/** A partial model reply → the code inside it so far (the fence may not have closed yet). */
export function partialCode(raw: string): string {
  const open = raw.indexOf('```');
  if (open < 0) return raw;
  const lineEnd = raw.indexOf('\n', open);
  if (lineEnd < 0) return ''; // the fence line (```lang) has not finished arriving: no code yet
  const body = raw.slice(lineEnd + 1);
  const close = body.indexOf('```');
  return close >= 0 ? body.slice(0, close) : body;
}

export async function writeSnippet(
  req: SnippetRequest,
  deps: { reason?: typeof runReasoningWithFallback; installed?: () => string[]; onProgress?: (progress: SnippetProgress) => void; skills?: (task: string) => Promise<string> } = {},
  env: NodeJS.ProcessEnv = process.env,
): Promise<SnippetResult> {
  const testable = exampleFromRequest(req.task) !== null;
  const report = (progress: Omit<SnippetProgress, 'budget' | 'confidence' | 'confidenceBasis'> & { verdict?: SnippetVerdict }) => {
    if (!deps.onProgress) return;
    const { verdict, ...rest } = progress;
    const c = snippetConfidence({ verdict, code: rest.code, testable, attempt: rest.attempt });
    try { deps.onProgress({ ...rest, budget: SNIPPET_TOKEN_BUDGET, confidence: c.value, confidenceBasis: c.basis }); } catch { /* a listener never breaks the coder */ }
  };
  const reason = deps.reason ?? localCoder;
  const model = pickSnippetModel((deps.installed ?? getInstalledOllamaModels)(), env);
  // No coder model → say so. Never hand code-writing to the general chat model (qwen3:0.6b-class).
  if (!model) return { request: req, code: '', verdict: { verified: false, checks: [], problem: 'no local coder model is installed' }, attempts: 0 };
  const lang = req.language === 'regex' ? 'JavaScript (a regular expression plus a small function that uses it)' : req.language;
  const base = [
    `Task: ${req.task}`,
    `Write it in ${lang}. Output ONE fenced code block and nothing else.`,
    'The function must take its input as a parameter and compute the result — never return a hard-coded example value.',
    'No imports or packages unless essential. No usage examples, no console.log, no explanation.',
    // The request's own example IS the spec — give the model the exact test it will be run against.
    ...(() => { const ex = exampleFromRequest(req.task); return ex ? [`It will be tested: called with ${JSON.stringify(ex.input)} it must return exactly ${JSON.stringify(ex.expected)}.`] : []; })(),
    // The operator's own codegen skill for this kind of task, when one clearly fits (two real words in common) —
    // short, because the local coder's context is small. Never a reason to break the one-code-block rule above.
    await (deps.skills ?? ((task: string) => engineSkillContext('codegen', task, { limit: 1, maxChars: 1500, minOverlap: 2 })))(req.task).catch(() => ''),
  ].filter(Boolean).join('\n');
  let prompt = base;
  let last: SnippetResult | null = null;
  // A turn has a client deadline (~180s): one 60s attempt, and a repair round only if time allows.
  const started = Date.now();
  for (let attempt = 1; attempt <= 2; attempt++) {
    // ~50s per attempt was measured on a loaded 8GB host: repair only if the first attempt left room.
    if (attempt > 1 && Date.now() - started > 45_000) break;
    const attemptStarted = Date.now();
    report({ phase: 'writing', code: '', tokens: 0, tokensPerSecond: null, attempt, checks: [], problem: null });
    const onToken = deps.onProgress ? (partial: string, tokens: number) => {
      const seconds = (Date.now() - attemptStarted) / 1000;
      report({ phase: 'writing', code: partialCode(partial), tokens, tokensPerSecond: seconds > 0.5 ? tokens / seconds : null, attempt, checks: [], problem: null });
    } : undefined;
    const r = await reason(prompt, { purpose: 'code-snippet', allowEscalation: false, model, timeoutMs: 60_000, minAcceptableChars: 20, ...(onToken ? { onToken } : {}) } as Parameters<typeof reason>[1]).catch(() => null);
    const code = r?.ok ? extractCode(r.response) : '';
    if (code) report({ phase: 'verifying', code, tokens: 0, tokensPerSecond: null, attempt, checks: [], problem: null });
    const verdict: SnippetVerdict = code ? await verifySnippet(req, code) : { verified: false, checks: [], problem: `the local coder model returned nothing usable${r?.error ? ` (${r.error})` : r ? '' : ' (the call itself failed)'}` };
    last = { request: req, code, verdict, model: r?.model ?? model, attempts: attempt };
    report({ phase: !code ? 'failed' : verdict.verified ? 'verified' : 'unverified', code, tokens: 0, tokensPerSecond: null, attempt, checks: verdict.checks, problem: verdict.problem ?? null, verdict });
    if (verdict.verified || !code) break;
    prompt = `${base}\n\nYour previous attempt failed a check: ${verdict.problem}. Fix it. Previous attempt:\n\`\`\`\n${code}\n\`\`\``;
  }
  return last!;
}

/** The coder was held back because the 8 GB box is short on memory: it was never run, and it can be asked again. */
function heldForMemory(r: SnippetResult): boolean {
  return /residency contract held|memory pressure/i.test(r.verdict.problem ?? '');
}

/** Short, human reason a snippet was not written (for the task tracker), never the engine's internal wording. */
export function snippetNotWrittenReason(r: SnippetResult): string {
  if (heldForMemory(r)) return 'memory is tight right now, so the local coder waited';
  if (!r.model) return 'no local coder model is installed';
  return 'the local coder returned nothing usable';
}

export function formatSnippetAnswer(r: SnippetResult): string {
  if (!r.code && heldForMemory(r)) return "I didn't write it yet: memory is tight right now, so the local coder waited instead of slowing your Mac down. Ask again in a minute.";
  if (!r.code) return `I couldn't write that locally: ${r.verdict.problem}.${r.model ? '' : ' Install one with `ollama pull qwen2.5-coder:1.5b` (permissive licence).'}`;
  const fence = r.request.language === 'regex' ? 'javascript' : r.request.language;
  const status = !r.verdict.verified
    ? `UNVERIFIED — ${r.verdict.problem}.${r.verdict.checks.length ? ` Passed: ${r.verdict.checks.join('; ')}.` : ''} Treat it as a starting point.`
    : r.verdict.behaviorTested
      ? `Verified by running it: ${r.verdict.checks.join('; ')}.`
      : `Checked: ${r.verdict.checks.join('; ')} — but its behaviour was NOT tested (the request gave no example to test against). Read it before you use it.`;
  const notes = r.verdict.notes?.length ? ` Note: ${r.verdict.notes.join(' ')}` : '';
  return `\`\`\`${fence}\n${r.code}\n\`\`\`\n${status}${notes} (local model ${r.model ?? 'unknown'}, ${r.attempts} attempt${r.attempts === 1 ? '' : 's'})`;
}
