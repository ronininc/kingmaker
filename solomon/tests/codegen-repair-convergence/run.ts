#!/usr/bin/env tsx
/**
 * CodeGen bounded repair loop CONVERGENCE proof (drives the REAL generation entry).
 *
 * This exercises runGovernedCodeGeneration (server/src/runtime/codegen-core.ts, the
 * exported function that contains the attempt loop at ~2551-2608) end to end — NOT a
 * reimplementation. It stands up an ephemeral localhost HTTP server that mimics
 * Ollama's /api/generate and returns a schema-valid file manifest
 * ({ files:[{ path, content }] }). The manifest carries a DELIBERATELY BROKEN
 * interval-merge implementation on the first call and, ONLY once the incoming prompt
 * carries the threaded repair-feedback signal, a CORRECT one. The coder is pointed at
 * the stub via SOLOMON_LOCAL_CODING_MODEL(+_URL); NODE_ENV=test keeps auto-discovery
 * off so nothing but this stub can answer.
 *
 * It proves three gate-sensitive facts:
 *   1. CONVERGENCE — broken (attempt 1) -> real validation fails -> repair feedback is
 *      threaded -> fixed (attempt 2) -> final artifact is modelGenerated=true and
 *      outputTruth='TESTED', within the attempt budget.
 *   2. FEEDBACK IS LOAD-BEARING — the fixed reply is served ONLY because the repair
 *      feedback reached the stub (the stub keys on the threaded feedback text); the
 *      first, feedback-free call is answered with the broken implementation.
 *   3. HONEST FALLBACK — a stub that ALWAYS returns broken output makes the loop
 *      exhaust its budget and DEFER to the built-in template honestly
 *      (modelGenerated=false); the broken model output is never shipped as a
 *      generation.
 *
 * No production code is changed and validation/governance are not weakened: the same
 * unchanged materialize/validate pipeline (which runs real node:test + a runtime
 * interval-merge behaviour probe) decides every candidate.
 */
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AddressInfo } from 'node:net';

// Runtime root + test mode must be set BEFORE the runtime modules are imported.
const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-codegen-repair-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.NODE_ENV = 'test';
// Auto-discovery is already off under NODE_ENV=test; assert it explicitly so a
// developer's real Ollama inventory can never answer these calls instead of the stub.
delete process.env.SOLOMON_CODEGEN_AUTO_DISCOVER_LOCAL_MODEL;

// The exact string modelIntent() prepends when — and only when — a repair-feedback
// string from conciseModelRepairFeedback() is threaded into the next attempt.
const REPAIR_FEEDBACK_SIGNAL = 'A previous candidate failed local validation';

// A validatable interval-merge module that TYPE-VALIDATES its input (so it loads and
// runs) but never merges overlaps — it fails the unchanged runtime behaviour probe.
const BROKEN_SOURCE = `// SOLOMON_PROOF_BROKEN_IMPL — validates shapes but never merges overlapping intervals.
export function mergeIntervals(intervals) {
  if (!Array.isArray(intervals)) {
    throw new TypeError('mergeIntervals expects an array of [start, end] pairs');
  }
  return intervals.map((pair) => {
    if (!Array.isArray(pair) || pair.length !== 2) {
      throw new TypeError('each interval must be a [start, end] pair');
    }
    const start = pair[0];
    const end = pair[1];
    if (typeof start !== 'number' || typeof end !== 'number' || !Number.isFinite(start) || !Number.isFinite(end)) {
      throw new TypeError('interval bounds must be finite numbers');
    }
    if (end < start) {
      throw new RangeError('interval end must be greater than or equal to start');
    }
    return [start, end];
  });
}

mergeIntervals([[0, 0]]);

if (process.argv[1] && process.argv[1].endsWith('index.js')) {
  const argument = process.argv[2];
  if (argument === undefined) {
    console.log(JSON.stringify(mergeIntervals([[1, 4], [2, 6], [9, 10]])));
  } else {
    let parsed;
    try {
      parsed = JSON.parse(argument);
    } catch {
      console.error('interval-merge: argument must be a JSON array of [start, end] pairs');
      process.exit(1);
    }
    try {
      console.log(JSON.stringify(mergeIntervals(parsed)));
    } catch (error) {
      console.error('interval-merge: ' + (error instanceof Error ? error.message : String(error)));
      process.exit(1);
    }
  }
}
`;

// The corrected module: validates, copies, sorts, and merges overlapping/touching
// intervals. It passes the unchanged behaviour probe and node:test suite.
const FIXED_SOURCE = `// SOLOMON_PROOF_FIXED_IMPL — validates, copies, sorts, and merges overlapping/touching intervals.
export function mergeIntervals(intervals) {
  if (!Array.isArray(intervals)) {
    throw new TypeError('mergeIntervals expects an array of [start, end] pairs');
  }
  const normalized = intervals.map((pair) => {
    if (!Array.isArray(pair) || pair.length !== 2) {
      throw new TypeError('each interval must be a [start, end] pair');
    }
    const start = pair[0];
    const end = pair[1];
    if (typeof start !== 'number' || typeof end !== 'number' || !Number.isFinite(start) || !Number.isFinite(end)) {
      throw new TypeError('interval bounds must be finite numbers');
    }
    if (end < start) {
      throw new RangeError('interval end must be greater than or equal to start');
    }
    return [start, end];
  });
  normalized.sort((left, right) => (left[0] - right[0]) || (left[1] - right[1]));
  const merged = [];
  for (const [start, end] of normalized) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1]) {
      if (end > last[1]) last[1] = end;
    } else {
      merged.push([start, end]);
    }
  }
  return merged;
}

mergeIntervals([[0, 0]]);

if (process.argv[1] && process.argv[1].endsWith('index.js')) {
  const argument = process.argv[2];
  if (argument === undefined) {
    console.log(JSON.stringify(mergeIntervals([[1, 4], [2, 6], [9, 10]])));
  } else {
    let parsed;
    try {
      parsed = JSON.parse(argument);
    } catch {
      console.error('interval-merge: argument must be a JSON array of [start, end] pairs');
      process.exit(1);
    }
    try {
      console.log(JSON.stringify(mergeIntervals(parsed)));
    } catch (error) {
      console.error('interval-merge: ' + (error instanceof Error ? error.message : String(error)));
      process.exit(1);
    }
  }
}
`;

interface StubCall {
  index: number;
  hadRepairSignal: boolean;
  served: 'broken' | 'fixed';
}

interface StubState {
  /** When true the stub ignores the repair signal and always returns broken output. */
  alwaysBroken: boolean;
  calls: StubCall[];
}

const stub: StubState = { alwaysBroken: false, calls: [] };

function manifest(source: string): string {
  // Exactly the shape the local-model provider's structured-output format demands.
  return JSON.stringify({ files: [{ path: 'src/index.js', content: source }] });
}

async function startStub(): Promise<{ server: Server; url: string }> {
  const server = createServer((req, res) => {
    if (req.method !== 'POST' || !req.url?.startsWith('/api/generate')) {
      res.statusCode = 404;
      res.end('not found');
      return;
    }
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk as Buffer));
    req.on('end', () => {
      let prompt = '';
      try {
        prompt = String(JSON.parse(Buffer.concat(chunks).toString('utf8')).prompt ?? '');
      } catch {
        prompt = '';
      }
      const hadRepairSignal = prompt.includes(REPAIR_FEEDBACK_SIGNAL);
      const serveFixed = !stub.alwaysBroken && hadRepairSignal;
      stub.calls.push({ index: stub.calls.length + 1, hadRepairSignal, served: serveFixed ? 'fixed' : 'broken' });
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ response: manifest(serveFixed ? FIXED_SOURCE : BROKEN_SOURCE) }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return { server, url: `http://127.0.0.1:${port}` };
}

let passed = 0;
function ok(name: string, condition: boolean, detail = ''): void {
  assert.ok(condition, `${name}: ${detail}`);
  console.log(`  PASS ${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
}

// The interval-merge archetype prompt (kept per-scenario so idempotency keys differ).
function intervalPrompt(tag: string): string {
  return `Create a node command line tool called "Interval Merger ${tag}" that exports mergeIntervals to combine overlapping intervals into a minimal set.`;
}

async function main(): Promise<void> {
  console.log('\n  CODEGEN BOUNDED REPAIR-LOOP CONVERGENCE (real generation entry)\n');

  const { server, url } = await startStub();
  try {
    // Point the sovereign local coder at the stub and give the loop a real budget.
    process.env.SOLOMON_LOCAL_CODING_MODEL = 'solomon-repair-proof-stub';
    process.env.SOLOMON_LOCAL_CODING_MODEL_URL = url;
    process.env.SOLOMON_CODEGEN_MODEL_ATTEMPTS = '2';
    process.env.SOLOMON_CODEGEN_MODEL_TIMEOUT_MS = '120000';

    const [{ initDb }, { createTenant }, { runGovernedCodeGeneration }] = await Promise.all([
      import('../../server/src/storage/db.js'),
      import('../../server/src/storage/tenants.js'),
      import('../../server/src/runtime/codegen-core.js'),
    ]);
    initDb();
    createTenant('primary', 'Repair Convergence Tenant');

    // ---------------------------------------------------------------------------
    // SCENARIO A — CONVERGENCE + FEEDBACK IS LOAD-BEARING
    // Broken first, fixed only after the threaded repair feedback arrives.
    // ---------------------------------------------------------------------------
    stub.alwaysBroken = false;
    stub.calls = [];
    const converge = await runGovernedCodeGeneration({
      tenantId: 'primary',
      userId: 'repair-converge',
      prompt: intervalPrompt('Converge'),
      promptOrigin: 'typed',
      surfaceOrigin: 'codegen',
    });

    ok('RC-01 routed to the node_cli interval-merge archetype',
      converge.project?.projectType === 'node_cli',
      `type=${converge.project?.projectType}`);

    ok('RC-02 the stub was invoked exactly twice (attempt 1 broken, attempt 2 fixed)',
      stub.calls.length === 2
        && stub.calls[0].served === 'broken'
        && stub.calls[1].served === 'fixed',
      `calls=${JSON.stringify(stub.calls)}`);

    // Load-bearing: attempt 1 carried NO repair signal (and got broken); attempt 2
    // carried the threaded feedback (and only then got the fixed reply).
    ok('RC-03 FEEDBACK IS LOAD-BEARING: attempt 1 had no repair signal, attempt 2 did',
      stub.calls[0].hadRepairSignal === false && stub.calls[1].hadRepairSignal === true,
      `att1Signal=${stub.calls[0].hadRepairSignal} att2Signal=${stub.calls[1].hadRepairSignal}`);

    ok('RC-04 CONVERGENCE: final artifact is genuinely model-generated over the local lane',
      converge.generationProvenance?.modelGenerated === true
        && converge.generationProvenance?.providerId === 'local-model'
        && converge.generationProvenance?.authority === 'MODEL_ASSISTED',
      `modelGenerated=${converge.generationProvenance?.modelGenerated} provider=${converge.generationProvenance?.providerId}`);

    ok('RC-05 CONVERGENCE: outputTruth reached TESTED within the attempt budget',
      converge.outputTruth === 'TESTED',
      `truth=${converge.outputTruth}`);

    ok('RC-06 the interval-merge behaviour probe genuinely ran and passed on the model source',
      converge.validationChecks.some((c) => c.name === 'request_semantics_interval_merge' && c.passed)
        && converge.validationChecks.some((c) => c.name === 'node_tests' && c.passed),
      converge.validationChecks.map((c) => `${c.name}=${c.passed ? 'P' : 'F'}`).join(','));

    // The SHIPPED source is the model's corrected implementation, not the template.
    const convergeSource = readFileSync(join(converge.project!.rootPath, 'src', 'index.js'), 'utf8');
    ok('RC-07 the shipped source is the model\'s FIXED implementation (not the broken one, not the template)',
      convergeSource.includes('SOLOMON_PROOF_FIXED_IMPL') && !convergeSource.includes('SOLOMON_PROOF_BROKEN_IMPL'),
      `hasFixed=${convergeSource.includes('SOLOMON_PROOF_FIXED_IMPL')} hasBroken=${convergeSource.includes('SOLOMON_PROOF_BROKEN_IMPL')}`);

    // Independent end-to-end CLI behaviour on the converged artifact.
    const convergeEntry = join(converge.project!.rootPath, 'src', 'index.js');
    const validOut = (await import('node:child_process')).execFileSync(process.execPath, [convergeEntry, '[[5,8],[1,3],[3,6]]'], { encoding: 'utf8' }).trim();
    ok('RC-08 converged CLI merges valid JSON input correctly', validOut === '[[1,8]]', `stdout=${validOut}`);

    // ---------------------------------------------------------------------------
    // SCENARIO B — HONEST FALLBACK
    // The stub ALWAYS returns broken output. The loop must exhaust its budget and
    // defer to the honest template, never shipping the broken model output.
    // ---------------------------------------------------------------------------
    stub.alwaysBroken = true;
    stub.calls = [];
    const fallback = await runGovernedCodeGeneration({
      tenantId: 'primary',
      userId: 'repair-fallback',
      prompt: intervalPrompt('Fallback'),
      promptOrigin: 'typed',
      surfaceOrigin: 'codegen',
    });

    ok('RC-09 an always-broken model exhausts the attempt budget (2 attempts spent)',
      stub.calls.length === 2 && stub.calls.every((c) => c.served === 'broken'),
      `calls=${JSON.stringify(stub.calls)}`);

    ok('RC-10 HONEST FALLBACK: provenance says model was attempted but NOT model-generated',
      fallback.generationProvenance?.modelAttempted === true
        && fallback.generationProvenance?.modelGenerated === false
        && /not model-generated/i.test(fallback.generationProvenance?.reason ?? ''),
      `attempted=${fallback.generationProvenance?.modelAttempted} generated=${fallback.generationProvenance?.modelGenerated}`);

    // The broken model output is NEVER written as the artifact — the deterministic
    // template implementation is on disk instead.
    const fallbackSource = readFileSync(join(fallback.project!.rootPath, 'src', 'index.js'), 'utf8');
    ok('RC-11 HONEST FALLBACK: the broken model output was discarded (not shipped as a generation)',
      !fallbackSource.includes('SOLOMON_PROOF_BROKEN_IMPL')
        && !fallbackSource.includes('SOLOMON_PROOF_FIXED_IMPL')
        && fallbackSource.includes('export function mergeIntervals'),
      `hasBroken=${fallbackSource.includes('SOLOMON_PROOF_BROKEN_IMPL')}`);

    // The honest template is itself correct, so the request is still fulfilled truthfully.
    const fallbackEntry = join(fallback.project!.rootPath, 'src', 'index.js');
    assert(existsSync(fallbackEntry));
    const fallbackOut = (await import('node:child_process')).execFileSync(process.execPath, [fallbackEntry, '[[5,8],[1,3],[3,6]]'], { encoding: 'utf8' }).trim();
    ok('RC-12 the honest template fallback still fulfils the request correctly', fallbackOut === '[[1,8]]', `stdout=${fallbackOut}`);

    console.log(`\n  CODEGEN BOUNDED REPAIR-LOOP CONVERGENCE: ${passed}/12 PASSED\n`);
    assert.equal(passed, 12, 'all convergence assertions must pass');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
