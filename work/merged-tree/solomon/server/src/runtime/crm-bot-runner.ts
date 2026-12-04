// CRM BOT RUNNER — an attached CRM's bots, run on Solomon's machine, and "Save to Solomon" intake.
//
// Operator, 2026-10-06: "i want to be able to write my own custom methods directly into the crm for my bots by creating
// bots at will without having to pay cloudflare." — and: "don't hardcode it, because solomon is supposed to go into
// crms agnostically." So nothing here knows which CRM it is talking to. A CRM that stores bots (each a method: one ES
// module, `export default async function run(input, ctx)`, plus examples and a schedule) and queues their runs offers
// the BOT PROTOCOL: four tools, found by the ROLE each declares (tools/list `_meta['solomon/role']`), else by a
// binding's own names, else by the spine's `crm.` convention (resolveBotProtocol). The CRM never executes method code;
// this side does, through a BotCrmPort (crm-bot-loop.ts builds one per attached CRM the binding allows):
//   • BOT RUNS — the claim-runs role hands over queued runs (the method source, its input — for a real run the CRM rows the
//     bot reads — and for a test run the owner's examples). Each method runs in CodeGen's MEASURED snippet sandbox:
//     a separate node process under --permission (no files, child processes or workers) with Solomon's network guard
//     preloaded, an allowlisted environment and a capped heap; inside it a null-prototype vm context holding no host
//     object, the module linked with every import refused, and microtasks drained inside the time limit
//     (microtaskMode 'afterEvaluate'), so an async method is bounded too. The sandbox is probed before any method runs
//     in it; one that does not hold runs nothing. The verdict (each example compared as canonical JSON) is computed on
//     the HOST side from a nonce-framed line, so a method can shape its own output and nothing else.
//     The report-run role returns the result before the lease ends.
//   • SAVE TO SOLOMON — the claim-exports role hands over a FINALIZED method the owner chose to keep (operator: "i only want
//     complete methods ... methods solomon writes for himself are better ... so if he sandboxes the ones i write then
//     feed them with the transformed versions via solomon's governance and codegen's additions"). Intake:
//       1. screen it (the CRM's own method rules, the sandbox-escape shapes, the skill threat markers, no customer
//          data in the method or its name);
//       2. prove the owner's version on every one of the owner's examples in the sandbox;
//       3. CodeGen's LOCAL coder (sovereign endpoint only, under the 8GB coder contract) writes Solomon's own version
//          of the same contract — one repair round;
//       4. prove Solomon's version on the same examples: it is adopted only if it passes ALL of them, otherwise the
//          owner's proven version is kept and the receipt says why;
//       5. write a knowledge-base skill (SKILL.md, method.mjs, owner-method.mjs, examples.json, PROVENANCE.md) under
//          ~/.claude/solomon/crm-bots/<crm>/ and sync the skill library;
//       6. the report-export role takes a receipt the owner reads in the CRM. The Vault is never touched: promotion
//          stays the owner's ROOT tap.
//     Only an OPERATOR-OWNED CRM feeds Solomon's knowledge base; a client's methods stay the client's (default-deny).
// Nothing here sends a method, an example or a CRM row off this machine.

import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { runChild, snippetContainmentFailure, snippetHostEscapeShape, snippetNodeArgs, snippetNodeContainment, snippetSandboxEnvironment, localSnippetCoder, pickSnippetModel, extractCode } from './codegen-snippet.js';
import type { NodeContainmentProbe } from './codegen-node-containment.js';
import { getInstalledOllamaModels } from './ollama-local-provider.js';
import { screenSkillSafety } from './capability-acquisition.js';
import { detectCustomerData } from './capability-vault.js';
import { syncSkillLibrary } from './skill-library.js';
import { logger } from '../utils/logging.js';
import type { BotCrmPort } from './crm-bot-protocol.js';

// ── limits (the CRM enforces its own; these keep this side honest before it reports) ────────────────────────────────
export const BOT_RUNNER_LIMITS = {
  sourceBytes: 48 * 1024,
  outputBytes: 64 * 1024,
  logChars: 8 * 1024,
  /** Per call of run(): sync work AND the promise chain it starts. */
  testCaseMs: 2_000,
  runCaseMs: 10_000,
  /** Node startup under memory pressure on an 8GB host (see codegen-snippet SANDBOX_TIMEOUT_MS). */
  startupMs: 15_000,
  runsPerTick: 2,
  exportsPerTick: 1,
  /** The local coder's budget for a whole module (a snippet gets 700). */
  rewriteTokens: 2_400,
  rewriteTimeoutMs: 180_000,
} as const;

export { BOT_PROTOCOL_ROLES, BOT_ROLE_META_KEY, DEFAULT_BOT_TOOLS, resolveBotProtocol, type BotCrmPort, type BotProtocolTools, type BotRole } from './crm-bot-protocol.js';

export interface BotExample { name: string; input: unknown; expect: unknown }
export interface ClaimedRun {
  run_id: string;
  kind: 'run' | 'test';
  bot: { id: string; name: string };
  method: { id: string; version: number; sha256: string; source: string };
  input: Record<string, unknown>;
  examples?: BotExample[];
}
export interface ClaimedExport {
  export_id: string;
  bot: { name: string; description: string; reads: string };
  method: { id: string; version: number; sha256: string; source: string; examples: BotExample[]; finalized_at: number | null };
  evidence: { real_runs_ok: number; average_ms: number | null };
}

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** The CRM's own method rules (worker/bots.ts checkMethodSource), applied again here, plus the sandbox-escape shapes. */
export function methodSourceProblem(source: string): string | null {
  if (typeof source !== 'string' || !source.trim()) return 'The method is empty.';
  if (Buffer.byteLength(source, 'utf8') > BOT_RUNNER_LIMITS.sourceBytes) return `The method is over ${BOT_RUNNER_LIMITS.sourceBytes / 1024} KB.`;
  if (!/\bexport\s+default\b/.test(source)) return 'The method needs `export default async function run(input, ctx) { … }`.';
  if (/^\s*import[\s{*'"]/m.test(source) || /\bimport\s*\(/.test(source) || /\brequire\s*\(/.test(source)) {
    return 'Methods take no imports: Solomon hands them their input and ctx, and runs them with no network or files.';
  }
  const escape = snippetHostEscapeShape(source);
  return escape ? `The method ${escape}; it is not run.` : null;
}

/** Canonical JSON (object keys sorted), so {a,b} and {b,a} compare equal and nothing else does. */
export function canonicalJson(value: unknown): string {
  const seen = new Set<unknown>();
  const walk = (v: unknown): unknown => {
    if (v === null || typeof v !== 'object') return v;
    if (seen.has(v)) throw new Error('circular value');
    seen.add(v);
    const out = Array.isArray(v) ? v.map(walk) : Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, walk((v as Record<string, unknown>)[k])]));
    seen.delete(v);
    return out;
  };
  return JSON.stringify(walk(value === undefined ? null : value));
}

/**
 * The sandbox program (CommonJS, run with `-e` under snippetNodeArgs). Host functions it needs later are captured before
 * any method code runs; the result goes to fd 1 behind a per-run nonce the method never sees; the process exits as soon
 * as it is written. Each case gets a FRESH context, so one example cannot leave state for the next.
 */
const BOT_HARNESS = `'use strict';
const vm = require('node:vm');
const { writeSync } = require('node:fs');
const parse = JSON.parse; const stringify = JSON.stringify; const exit = process.exit.bind(process); const now = Date.now;
const runInContext = vm.runInContext; const createContext = vm.createContext; const SourceTextModule = vm.SourceTextModule; const Synthetic = vm.SyntheticModule;
const isArray = Array.isArray; const create = Object.create;
let ctx;
let escapeAttempt = null;
const importModuleDynamically = async () => {
  escapeAttempt = escapeAttempt || 'it called a dynamic import() at run time';
  if (!Synthetic) throw runInContext('new Error("dynamic import is denied in the bot sandbox")', ctx);
  const m = new Synthetic([], () => {}, { context: ctx }); await m.link(() => {}); await m.evaluate(); return m;
};
const PRELUDE = "globalThis.console = { log() {}, error() {}, warn() {}, info() {}, debug() {} }; void 0;";
const CALL = \`(() => {
  const logs = []; let size = 0;
  const text = (x) => { try { return typeof x === 'string' ? x : JSON.stringify(x); } catch (e) { return String(x); } };
  const log = (...args) => { if (logs.length < 200 && size < 8192) { const line = args.map(text).join(' ').slice(0, 1000); size += line.length; logs.push(line); } };
  const message = (e) => { try { return String((e && e.message) || e); } catch (inner) { return 'an unreadable error'; } };
  const finish = (o) => { o.logs = logs; try { globalThis.__out = JSON.stringify(o); } catch (e) { globalThis.__out = JSON.stringify({ error: 'the result is not JSON: ' + message(e), logs }); } };
  const fn = globalThis.__method;
  if (typeof fn !== 'function') { finish({ error: 'export default is not a function' }); return; }
  let input;
  try { input = JSON.parse(globalThis.__input); } catch (e) { finish({ error: 'unreadable input' }); return; }
  let pending;
  try { pending = Promise.resolve(fn(input, Object.freeze({ log }))); } catch (e) { finish({ error: message(e) }); return; }
  pending.then((v) => finish({ ok: true, value: v === undefined ? null : v }), (e) => finish({ error: message(e) }));
})(); void 0;\`;
let buf = '';
process.stdin.on('data', (d) => { buf += d; }).on('end', async () => {
  const { source, inputs, nonce, caseMs } = parse(buf);
  buf = '';
  const results = [];
  const done = () => { try { writeSync(1, nonce + stringify({ results, escapeAttempt }) + '\\n'); } finally { exit(0); } };
  for (const input of inputs) {
    const started = now();
    const result = { ok: false, value: null, error: null, logs: [], ms: 0 };
    try {
      ctx = createContext(create(null), { microtaskMode: 'afterEvaluate', importModuleDynamically });
      runInContext(PRELUDE, ctx);
      let mod;
      try { mod = new SourceTextModule(source, { context: ctx, identifier: 'bot-method.mjs', importModuleDynamically }); }
      catch (e) { throw new Error('syntax error: ' + String(e && e.message)); }
      await mod.link(() => { throw new Error('imports are refused'); });
      await mod.evaluate({ timeout: caseMs });
      if (mod.status !== 'evaluated') throw new Error('the module did not finish loading');
      ctx.__method = mod.namespace.default;
      ctx.__input = input;
      runInContext(CALL, ctx, { timeout: caseMs });
      const raw = ctx.__out;
      if (typeof raw !== 'string') throw new Error('it never finished: run() awaited something that never settles (the sandbox has no timers, network or files)');
      const out = parse(raw);
      result.logs = isArray(out && out.logs) ? out.logs.filter((l) => typeof l === 'string').slice(0, 200) : [];
      if (out && out.ok === true) { result.ok = true; result.value = out.value === undefined ? null : out.value; }
      else result.error = String((out && out.error) || 'it failed without an error message');
    } catch (e) {
      let m; try { m = String(e && e.message); } catch (inner) { m = 'an unreadable error'; }
      result.error = /timed out/i.test(m) ? 'it ran past its ' + caseMs + ' ms limit' : m;
    }
    result.ms = now() - started;
    results.push(result);
  }
  done();
});`;

export interface MethodCaseResult { ok: boolean; value: unknown; error: string | null; logs: string[]; ms: number }
export interface MethodRun { ran: boolean; problem: string | null; results: MethodCaseResult[]; escapeAttempt: string | null }
export interface SandboxDeps {
  /** The measured containment of CodeGen's snippet sandbox (probed once per process). */
  containment?: () => Promise<NodeContainmentProbe>;
}

/** Run a method on each input in the measured sandbox. Never throws; `ran: false` means nothing was executed. */
export async function runBotMethod(source: string, inputs: unknown[], opts: { caseMs?: number; deps?: SandboxDeps } = {}): Promise<MethodRun> {
  const refuse = (problem: string): MethodRun => ({ ran: false, problem, results: [], escapeAttempt: null });
  const problem = methodSourceProblem(source);
  if (problem) return refuse(problem);
  let probe: NodeContainmentProbe;
  try { probe = await (opts.deps?.containment ?? snippetNodeContainment)(); } catch (e) { return refuse(`Solomon's sandbox could not be measured: ${errText(e)}`); }
  const failure = snippetContainmentFailure(probe);
  if (failure) return refuse(`Solomon's sandbox does not hold on this machine (${failure}), so the method was not run.`);
  const caseMs = opts.caseMs ?? BOT_RUNNER_LIMITS.testCaseMs;
  let serialized: string[];
  try { serialized = inputs.map((input) => JSON.stringify(input === undefined ? null : input)); } catch (e) { return refuse(`The input is not JSON: ${errText(e)}`); }
  const nonce = `SOLOMON-BOT-${randomBytes(16).toString('hex')}:`;
  const budget = BOT_RUNNER_LIMITS.startupMs + inputs.length * (caseMs + 500);
  const child = await runChild(process.execPath, snippetNodeArgs(['-e', BOT_HARNESS]), JSON.stringify({ source, inputs: serialized, nonce, caseMs }), budget, snippetSandboxEnvironment());
  const framed = child.stdout.split('\n').filter((line) => line.startsWith(nonce));
  if (framed.length !== 1) return refuse(child.error ? `The sandbox did not finish (${child.error}).` : `The sandbox returned no result (it crashed or exited early${child.stderr.trim() ? `: ${clip(child.stderr.trim().split('\n').pop() ?? '', 200)}` : ''}).`);
  let parsed: { results?: unknown; escapeAttempt?: unknown };
  try { parsed = JSON.parse(framed[0]!.slice(nonce.length)); } catch { return refuse('The sandbox result was unreadable.'); }
  const results = (Array.isArray(parsed.results) ? parsed.results : []).map((r): MethodCaseResult => {
    const row = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>;
    return { ok: row.ok === true, value: row.value ?? null, error: typeof row.error === 'string' ? row.error : null, logs: Array.isArray(row.logs) ? row.logs.filter((l): l is string => typeof l === 'string') : [], ms: Number(row.ms) || 0 };
  });
  if (results.length !== inputs.length) return refuse('The sandbox did not run every input.');
  const escapeAttempt = typeof parsed.escapeAttempt === 'string' ? parsed.escapeAttempt : null;
  return { ran: true, problem: escapeAttempt ? `${escapeAttempt} — a sandbox-escape attempt (contained), so the result does not count` : null, results, escapeAttempt };
}

export interface ExampleVerdict { name: string; pass: boolean; got?: unknown; expect?: unknown; error?: string }
export interface ExamplesProof { ran: boolean; problem: string | null; passed: number; total: number; verdicts: ExampleVerdict[]; logs: string[] }

/** Prove a method against examples: each output must equal its `expect` as canonical JSON. */
export async function proveMethod(source: string, examples: BotExample[], deps?: SandboxDeps): Promise<ExamplesProof> {
  const run = await runBotMethod(source, examples.map((e) => e.input), { deps });
  if (!run.ran || run.escapeAttempt) return { ran: run.ran, problem: run.problem, passed: 0, total: examples.length, verdicts: [], logs: [] };
  const verdicts = examples.map((example, i): ExampleVerdict => {
    const r = run.results[i]!;
    if (!r.ok) return { name: example.name, pass: false, error: r.error ?? 'failed' };
    let pass = false;
    try { pass = canonicalJson(r.value) === canonicalJson(example.expect); } catch { pass = false; }
    return pass ? { name: example.name, pass } : { name: example.name, pass, got: r.value, expect: example.expect };
  });
  return { ran: true, problem: null, passed: verdicts.filter((v) => v.pass).length, total: examples.length, verdicts, logs: run.results.flatMap((r) => r.logs) };
}

// ── BOT RUNS ────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface BotTickResult { claimed: number; reported: Array<{ run_id: string; kind: string; status: 'ok' | 'error'; note: string }>; error?: string }

const logTail = (lines: string[]) => clip(lines.join('\n'), BOT_RUNNER_LIMITS.logChars);
const fitsOutput = (value: unknown) => { try { return Buffer.byteLength(JSON.stringify(value ?? null), 'utf8') <= BOT_RUNNER_LIMITS.outputBytes; } catch { return false; } };

export async function executeClaimedRun(run: ClaimedRun, deps?: SandboxDeps): Promise<Record<string, unknown>> {
  const started = Date.now();
  const base = { run_id: run.run_id };
  // The CRM hashed the method when it was saved; a source that does not match is not the owner's method.
  if (sha256(run.method.source) !== run.method.sha256) return { ...base, status: 'error', error: 'The method source does not match its saved hash; it was not run.', ...(run.kind === 'test' ? { examples_passed: 0, examples_total: run.examples?.length ?? 0 } : {}), duration_ms: Date.now() - started };
  if (run.kind === 'test') {
    const examples = run.examples ?? [];
    const proof = await proveMethod(run.method.source, examples, deps);
    if (!proof.ran || proof.problem) return { ...base, status: 'error', error: proof.problem ?? 'not run', examples_passed: 0, examples_total: examples.length, duration_ms: Date.now() - started };
    const output = { examples: proof.verdicts };
    return { ...base, status: 'ok', output: fitsOutput(output) ? output : { examples: proof.verdicts.map(({ name, pass, error }) => ({ name, pass, ...(error ? { error } : {}) })) }, examples_passed: proof.passed, examples_total: proof.total, log: logTail(proof.logs), duration_ms: Date.now() - started };
  }
  const result = await runBotMethod(run.method.source, [run.input ?? {}], { caseMs: BOT_RUNNER_LIMITS.runCaseMs, deps });
  const one = result.results[0];
  if (!result.ran || result.escapeAttempt || !one) return { ...base, status: 'error', error: result.problem ?? 'not run', duration_ms: Date.now() - started };
  if (!one.ok) return { ...base, status: 'error', error: clip(one.error ?? 'failed', 2000), log: logTail(one.logs), duration_ms: Date.now() - started };
  if (!fitsOutput(one.value)) return { ...base, status: 'error', error: `The output is over ${BOT_RUNNER_LIMITS.outputBytes / 1024} KB.`, log: logTail(one.logs), duration_ms: Date.now() - started };
  return { ...base, status: 'ok', output: one.value, log: logTail(one.logs), duration_ms: Date.now() - started };
}

/** Claim queued bot runs, run each in the sandbox, report each. Never throws. */
export async function runBotTick(port: BotCrmPort, opts: { deps?: SandboxDeps; limit?: number } = {}): Promise<BotTickResult> {
  let runs: ClaimedRun[];
  try {
    const claimed = await port.callTool<{ runs?: ClaimedRun[] }>(port.tools.claimRuns, { limit: opts.limit ?? BOT_RUNNER_LIMITS.runsPerTick });
    runs = Array.isArray(claimed?.runs) ? claimed.runs : [];
  } catch (error) {
    return { claimed: 0, reported: [], error: errText(error) };
  }
  const reported: BotTickResult['reported'] = [];
  for (const run of runs) {
    const report = await executeClaimedRun(run, opts.deps).catch((e) => ({ run_id: run.run_id, status: 'error', error: errText(e), ...(run.kind === 'test' ? { examples_passed: 0, examples_total: run.examples?.length ?? 0 } : {}) }));
    const status = report.status === 'ok' ? 'ok' as const : 'error' as const;
    const note = run.kind === 'test' ? `${report.examples_passed ?? 0}/${report.examples_total ?? 0} examples` : status === 'ok' ? 'ran' : String(report.error ?? '');
    try { await port.callTool(port.tools.reportRun, report); }
    catch (error) { reported.push({ run_id: run.run_id, kind: run.kind, status: 'error', note: `the report did not reach the CRM: ${errText(error)}` }); continue; }
    reported.push({ run_id: run.run_id, kind: run.kind, status, note: clip(note, 200) });
  }
  if (reported.length) logger.audit('crm-bot-runner', 'Bot runs', { crm: port.crmId, runs: reported.map((r) => ({ run_id: r.run_id, kind: r.kind, status: r.status })) });
  return { claimed: runs.length, reported };
}

// ── SAVE TO SOLOMON ─────────────────────────────────────────────────────────────────────────────────────────────────
/** Where Solomon keeps the CRM bot methods he has taken in (one of the skill library's roots), one folder per CRM. */
export function crmBotSkillRoot(env: NodeJS.ProcessEnv = process.env): string {
  return String(env.SOLOMON_CRM_BOT_SKILLS ?? '').trim() || join(homedir(), '.claude', 'solomon', 'crm-bots');
}
const slugOf = (text: string, max: number, fallback: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max).replace(/-+$/, '') || fallback;
/** `crm-bot-<crm>-<bot>`: two CRMs' bots with the same name never collide. */
export function crmBotSkillName(crmId: string, botName: string): string {
  return `crm-bot-${slugOf(crmId, 24, 'crm')}-${slugOf(botName, 40, 'method')}`;
}

/** Writes Solomon's version of a method; null when no local coder can. */
export type MethodRewriter = (prompt: string) => Promise<{ ok: true; text: string; model: string } | { ok: false; error: string }>;

/** The default rewriter: CodeGen's local coder (a sovereign endpoint only, under the 8GB coder contract), never a cloud model. */
export function localMethodRewriter(env: NodeJS.ProcessEnv = process.env): MethodRewriter {
  return async (prompt) => {
    const model = pickSnippetModel(getInstalledOllamaModels(), env);
    if (!model) return { ok: false, error: 'no local coder model is installed' };
    const out = await localSnippetCoder(prompt, { model, timeoutMs: BOT_RUNNER_LIMITS.rewriteTimeoutMs, numPredict: BOT_RUNNER_LIMITS.rewriteTokens } as never);
    return out.ok ? { ok: true, text: out.response, model } : { ok: false, error: out.error ?? 'the local coder failed' };
  };
}

export function rewritePrompt(item: ClaimedExport, previous?: { code: string; problem: string }): string {
  const shown = item.method.examples.slice(0, 8).map((e, i) => `${i + 1}. ${e.name}: run(${clip(JSON.stringify(e.input), 600)}) must return ${clip(JSON.stringify(e.expect), 600)}`);
  return [
    `Rewrite this CRM bot method ("${item.bot.name}"${item.bot.description ? `: ${clip(item.bot.description, 200)}` : ''}) as your own version.`,
    'Keep the contract exactly:',
    '- One JavaScript ES module. No import, no require, no network, no files, no timers, no globals beyond plain JavaScript.',
    '- `export default async function run(input, ctx)`. `input` is { inputs, data?, reads? }; `ctx.log(...)` writes a log line.',
    '- For every example below it must return exactly the same JSON value as the original.',
    'Make it better only where that is safe: check the input, handle missing fields and empty data, never change the input object, keep it short and readable.',
    'Original method:',
    '```js',
    item.method.source,
    '```',
    `Examples (${item.method.examples.length}):`,
    ...shown,
    ...(previous ? ['Your previous version failed:', previous.problem, '```js', clip(previous.code, 6000), '```', 'Fix it.'] : []),
    'Reply with ONE ```js code block containing the whole module, and nothing else.',
  ].join('\n');
}

export interface IntakeReceipt {
  status: 'accepted' | 'rejected';
  reason: string;
  skill_id?: string;
  skill_path?: string;
  adopted?: 'solomon' | 'owner';
  owner_version: { method_id: string; version: number; sha256: string; examples_passed: number; examples_total: number };
  solomon_version?: { sha256?: string; examples_passed?: number; examples_total?: number; model?: string; attempts: number; problem?: string };
  checks: string[];
  library?: string;
  vault: string;
  at: string;
}

const VAULT_NOTE = 'Not promoted to the Vault: promotion is the owner\'s ROOT tap.';

function skillFiles(port: BotCrmPort, item: ClaimedExport, name: string, adopted: { who: 'solomon' | 'owner'; source: string }, receipt: IntakeReceipt): Record<string, string> {
  const description = clip(`${item.bot.description || `The owner's CRM bot "${item.bot.name}"`} — a proven CRM bot method (v${item.method.version}) Solomon runs in his sandbox on { inputs, data }.`.replace(/\s+/g, ' '), 300);
  const solomon = receipt.solomon_version;
  return {
    'SKILL.md': [
      '---',
      `name: ${name}`,
      `description: ${JSON.stringify(description)}`,
      '---',
      `# ${item.bot.name} (CRM bot method)`,
      '',
      `From: ${port.label} (${port.crmId}).`,
      `What it does: ${item.bot.description || 'see method.mjs'}`,
      `Reads from the CRM: ${item.bot.reads || 'nothing (inputs only)'}`,
      'Contract: one ES module, `export default async function run(input, ctx)`; input is { inputs, data?, reads? }; it returns JSON.',
      '',
      `In use: method.mjs — ${adopted.who === 'solomon' ? 'Solomon\'s own version' : 'the owner\'s version'} (sha256 ${sha256(adopted.source).slice(0, 16)}…), ${adopted.who === 'solomon' ? solomon?.examples_passed : receipt.owner_version.examples_passed}/${item.method.examples.length} of the owner's examples in Solomon's sandbox.`,
      `The owner's original: owner-method.mjs (sha256 ${item.method.sha256.slice(0, 16)}…), ${receipt.owner_version.examples_passed}/${receipt.owner_version.examples_total} examples.`,
      `Examples: examples.json (${item.method.examples.length}, written by the owner; kept on this machine, not indexed).`,
      '',
      'How Solomon uses it: run method.mjs with the CRM bot runner (runBotMethod) — node --permission, the network guard, no files, no child processes, no credentials.',
      VAULT_NOTE,
      '',
    ].join('\n'),
    'method.mjs': adopted.source.endsWith('\n') ? adopted.source : `${adopted.source}\n`,
    'owner-method.mjs': item.method.source.endsWith('\n') ? item.method.source : `${item.method.source}\n`,
    'examples.json': `${JSON.stringify(item.method.examples, null, 2)}\n`,
    'PROVENANCE.md': [
      `# Provenance: ${name}`,
      '',
      `- Source: ${port.label} (${port.crmId}), the owner's bot "${item.bot.name}", method ${item.method.id} v${item.method.version}, finalized ${item.method.finalized_at ? new Date(item.method.finalized_at * 1000).toISOString() : 'unknown'}.`,
      `- Saved to Solomon: export ${item.export_id}; ${item.evidence.real_runs_ok} real run(s) ok${item.evidence.average_ms !== null ? `, ${item.evidence.average_ms} ms average` : ''}.`,
      `- Intake: ${receipt.at}. ${receipt.checks.join('; ')}.`,
      `- Owner's version: sha256 ${item.method.sha256}, ${receipt.owner_version.examples_passed}/${receipt.owner_version.examples_total} examples.`,
      solomon?.sha256 ? `- Solomon's version: sha256 ${solomon.sha256}, ${solomon.examples_passed}/${solomon.examples_total} examples, written by ${solomon.model ?? 'the local coder'} in ${solomon.attempts} attempt(s).` : `- Solomon's version: not adopted (${solomon?.problem ?? 'not attempted'}).`,
      `- In use: ${adopted.who === 'solomon' ? 'Solomon\'s version' : 'the owner\'s version'}.`,
      `- ${VAULT_NOTE}`,
      '',
    ].join('\n'),
  };
}

/** Replace the skill folder in one step: write beside it, then swap, so a reader never sees half a skill. */
function writeSkillFolder(root: string, name: string, files: Record<string, string>): string {
  mkdirSync(root, { recursive: true });
  const final = join(root, name);
  const staging = join(root, `.${name}.staging-${randomBytes(4).toString('hex')}`);
  mkdirSync(staging);
  for (const [file, text] of Object.entries(files)) writeFileSync(join(staging, file), text, { mode: 0o600 });
  let retired: string | null = null;
  if (existsSync(final)) { retired = join(root, `.${name}.retired-${randomBytes(4).toString('hex')}`); renameSync(final, retired); }
  renameSync(staging, final);
  if (retired) rmSync(retired, { recursive: true, force: true });
  return final;
}

export interface IntakeDeps extends SandboxDeps {
  rewrite?: MethodRewriter;
  env?: NodeJS.ProcessEnv;
  /** Re-index the skill library after the folder is written (default: syncSkillLibrary). */
  sync?: () => Promise<{ skills?: number } | unknown>;
  now?: () => Date;
}

/** Take one saved method through intake. Never throws; returns the receipt to report. */
export async function intakeSavedMethod(port: BotCrmPort, item: ClaimedExport, deps: IntakeDeps = {}): Promise<IntakeReceipt> {
  const env = deps.env ?? process.env;
  const at = (deps.now?.() ?? new Date()).toISOString();
  const examples = Array.isArray(item.method.examples) ? item.method.examples : [];
  const checks: string[] = [];
  const owner = { method_id: item.method.id, version: item.method.version, sha256: item.method.sha256, examples_passed: 0, examples_total: examples.length };
  const reject = (reason: string, extra: Partial<IntakeReceipt> = {}): IntakeReceipt => ({ status: 'rejected', reason, owner_version: owner, checks, vault: VAULT_NOTE, at, ...extra });

  // 0. Whose CRM: a client's methods are the client's, so they never enter Solomon's own knowledge base.
  if (!port.ownedByOperator) return reject(`${port.label} is not one of the operator's own CRMs; its methods stay in it and are not taken into Solomon's knowledge base.`);
  // 1. Screen.
  if (sha256(item.method.source) !== item.method.sha256) return reject('The method source does not match its saved hash.');
  checks.push('hash matches the CRM');
  const sourceProblem = methodSourceProblem(item.method.source);
  if (sourceProblem) return reject(sourceProblem);
  checks.push('method rules + sandbox-escape screen clean');
  const name = crmBotSkillName(port.crmId, item.bot.name);
  const safety = screenSkillSafety({ id: name, sourceText: [item.bot.name, item.bot.description, item.method.source].join('\n') });
  if (!safety.safe) return reject(`The skill screen blocked it: ${safety.blockers.join('; ')}.`);
  checks.push('skill threat screen clean');
  const leaked = detectCustomerData([item.bot.name, item.bot.description, item.method.source].join('\n'));
  if (leaked.length) return reject(`The method or its name holds customer data (${leaked.join(', ')}); a knowledge-base skill carries logic, not customer records. Move that data into the bot's inputs.`);
  checks.push('no customer data in the method or its name');
  if (!examples.length) return reject('A method needs at least one example to be proven.');

  // 2. Prove the owner's version.
  const ownerProof = await proveMethod(item.method.source, examples, deps);
  owner.examples_passed = ownerProof.passed;
  if (!ownerProof.ran || ownerProof.problem) return reject(ownerProof.problem ?? 'The owner\'s version could not be run.');
  if (ownerProof.passed !== examples.length) {
    const first = ownerProof.verdicts.find((v) => !v.pass);
    return reject(`The owner's version passed ${ownerProof.passed} of ${examples.length} examples here${first ? ` (first miss: "${first.name}"${first.error ? `: ${clip(first.error, 160)}` : ''})` : ''}; only complete methods are taken in.`);
  }
  checks.push(`owner's version passed ${ownerProof.passed}/${examples.length} in the sandbox`);

  // 3–4. Solomon's own version: written by the local coder, adopted only if it passes every example.
  const rewrite = deps.rewrite ?? localMethodRewriter(env);
  const solomon: NonNullable<IntakeReceipt['solomon_version']> = { attempts: 0 };
  let adopted: { who: 'solomon' | 'owner'; source: string } = { who: 'owner', source: item.method.source };
  let previous: { code: string; problem: string } | undefined;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    solomon.attempts = attempt;
    const written = await rewrite(rewritePrompt(item, previous)).catch((e) => ({ ok: false as const, error: errText(e) }));
    if (!written.ok) { solomon.problem = written.error; break; }
    solomon.model = written.model;
    const code = extractCode(written.text);
    const problem = methodSourceProblem(code) ?? (detectCustomerData(code).length ? 'it wrote customer data into the method' : null) ?? (screenSkillSafety({ id: name, sourceText: code }).safe ? null : 'the skill screen blocked it');
    if (problem) { solomon.problem = problem; previous = { code, problem }; continue; }
    const proof = await proveMethod(code, examples, deps);
    solomon.sha256 = sha256(code);
    solomon.examples_passed = proof.passed;
    solomon.examples_total = examples.length;
    if (proof.ran && !proof.problem && proof.passed === examples.length) {
      solomon.problem = undefined;
      adopted = { who: 'solomon', source: code };
      break;
    }
    const miss = proof.verdicts.find((v) => !v.pass);
    solomon.problem = proof.problem ?? `passed ${proof.passed} of ${examples.length}${miss ? ` (first miss: "${miss.name}"${miss.error ? `: ${clip(miss.error, 160)}` : `, got ${clip(JSON.stringify(miss.got), 160)}`})` : ''}`;
    previous = { code, problem: solomon.problem };
  }
  checks.push(adopted.who === 'solomon' ? `Solomon's version passed ${examples.length}/${examples.length} and is in use` : `Solomon's version not adopted (${solomon.problem ?? 'not attempted'}); the owner's proven version is in use`);

  // 5. The knowledge-base skill, then the library index.
  const receipt: IntakeReceipt = { status: 'accepted', reason: adopted.who === 'solomon' ? 'Taken in; Solomon\'s version passed every example and is in use.' : 'Taken in; the owner\'s proven version is in use.', adopted: adopted.who, owner_version: owner, solomon_version: solomon, checks, vault: VAULT_NOTE, at };
  let path: string;
  try { path = writeSkillFolder(join(crmBotSkillRoot(env), slugOf(port.crmId, 24, 'crm')), name, skillFiles(port, item, name, adopted, receipt)); }
  catch (error) { return reject(`The skill folder could not be written: ${errText(error)}`, { solomon_version: solomon }); }
  receipt.skill_id = name;
  receipt.skill_path = path;
  try {
    const synced = await (deps.sync ?? (() => syncSkillLibrary()))();
    const count = (synced as { skills?: unknown })?.skills;
    receipt.library = `skill library synced${typeof count === 'number' ? ` (${count} skills)` : ''}`;
  } catch (error) {
    receipt.library = `written, not yet indexed (${clip(errText(error), 200)}); the next library sync picks it up`;
  }
  return receipt;
}

export interface ExportTickResult { claimed: number; reported: Array<{ export_id: string; status: 'accepted' | 'rejected'; reason: string }>; error?: string }

/** Claim saved methods, take each through intake, report each receipt. Never throws. */
export async function runExportTick(port: BotCrmPort, deps: IntakeDeps = {}): Promise<ExportTickResult> {
  const { claimExports, reportExport } = port.tools;
  if (!claimExports || !reportExport) return { claimed: 0, reported: [] };
  // A client's CRM keeps its methods: nothing is claimed, so its owner's Save-to-Solomon stays queued in that CRM.
  if (!port.ownedByOperator) return { claimed: 0, reported: [] };
  let items: ClaimedExport[];
  try {
    const claimed = await port.callTool<{ exports?: ClaimedExport[] }>(claimExports, { limit: BOT_RUNNER_LIMITS.exportsPerTick });
    items = Array.isArray(claimed?.exports) ? claimed.exports : [];
  } catch (error) {
    return { claimed: 0, reported: [], error: errText(error) };
  }
  const reported: ExportTickResult['reported'] = [];
  for (const item of items) {
    const receipt = await intakeSavedMethod(port, item, deps).catch((e): IntakeReceipt => ({ status: 'rejected', reason: `Intake failed: ${errText(e)}`, owner_version: { method_id: item.method?.id ?? '', version: item.method?.version ?? 0, sha256: item.method?.sha256 ?? '', examples_passed: 0, examples_total: 0 }, checks: [], vault: VAULT_NOTE, at: new Date().toISOString() }));
    try { await port.callTool(reportExport, { export_id: item.export_id, status: receipt.status, receipt }); }
    catch (error) { reported.push({ export_id: item.export_id, status: 'rejected', reason: `the receipt did not reach the CRM: ${errText(error)}` }); continue; }
    reported.push({ export_id: item.export_id, status: receipt.status, reason: receipt.reason });
  }
  if (reported.length) logger.audit('crm-bot-runner', 'Save to Solomon', { crm: port.crmId, exports: reported });
  return { claimed: items.length, reported };
}

/** One pass over one CRM: runs first (an owner waiting on Test), then saved methods. Never throws. */
export async function runBotProtocolTick(port: BotCrmPort, deps: IntakeDeps = {}): Promise<{ runs: BotTickResult; exports: ExportTickResult }> {
  const runs = await runBotTick(port, { deps });
  const exports = await runExportTick(port, deps);
  return { runs, exports };
}
