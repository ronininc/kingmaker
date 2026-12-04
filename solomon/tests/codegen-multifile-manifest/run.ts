#!/usr/bin/env tsx
/**
 * CodeGen MULTI-FILE manifest consumption proof (drives the REAL generation entry).
 *
 * Before this, codegen-core read only result.changes[0] — every other file a
 * structured-output manifest carried was silently dropped, so the model could
 * never build more than one file. This stands up an ephemeral localhost Ollama
 * stub (the pattern from tests/codegen-repair-convergence) and proves:
 *
 *   MF-01..05  a manifest whose entry IMPORTS a helper module the model also
 *              emitted is merged into the scaffold, validated as a set (syntax on
 *              every module, the model's own extra test file really runs), and
 *              reaches TESTED as a genuine model generation.
 *   MF-06..07  scaffold-owned files (package.json) in a manifest are NOT merged,
 *              and provenance says so.
 *   MF-08..09  a helper with a syntax error fails validation of the MERGED set and
 *              falls back honestly (modelGenerated=false) — never shipped.
 *   MF-10      a helper that reaches child_process is refused by the behavioural
 *              sandbox even though the entry file itself is clean.
 *   MF-11..12  the merge rule re-validates paths (traversal refused as a whole) and
 *              drops node_modules/.git writes.
 */
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-codegen-multifile-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.NODE_ENV = 'test';
delete process.env.SOLOMON_CODEGEN_AUTO_DISCOVER_LOCAL_MODEL;

const MERGE_HELPER = `// SOLOMON_PROOF_HELPER_MODULE
export function mergeIntervals(intervals) {
  if (!Array.isArray(intervals)) throw new TypeError('mergeIntervals expects an array of [start, end] pairs');
  const normalized = intervals.map((pair) => {
    if (!Array.isArray(pair) || pair.length !== 2) throw new TypeError('each interval must be a [start, end] pair');
    const [start, end] = pair;
    if (typeof start !== 'number' || typeof end !== 'number' || !Number.isFinite(start) || !Number.isFinite(end)) {
      throw new TypeError('interval bounds must be finite numbers');
    }
    if (end < start) throw new RangeError('interval end must be greater than or equal to start');
    return [start, end];
  });
  normalized.sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));
  const merged = [];
  for (const [start, end] of normalized) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1]) { if (end > last[1]) last[1] = end; } else merged.push([start, end]);
  }
  return merged;
}
`;

const ENTRY = `// SOLOMON_PROOF_ENTRY_MODULE
import { mergeIntervals } from './merge.js';
export { mergeIntervals };

if (process.argv[1] && process.argv[1].endsWith('index.js')) {
  const argument = process.argv[2];
  if (argument === undefined) {
    console.log(JSON.stringify(mergeIntervals([[1, 4], [2, 6], [9, 10]])));
  } else {
    let parsed;
    try { parsed = JSON.parse(argument); } catch {
      console.error('interval-merge: argument must be a JSON array of [start, end] pairs');
      process.exit(1);
    }
    try { console.log(JSON.stringify(mergeIntervals(parsed))); } catch (error) {
      console.error('interval-merge: ' + (error instanceof Error ? error.message : String(error)));
      process.exit(1);
    }
  }
}
`;

const MODEL_TEST = `import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeIntervals } from '../src/merge.js';
// SOLOMON_PROOF_MODEL_TEST
test('helper merges touching intervals', () => {
  assert.deepEqual(mergeIntervals([[1, 2], [2, 3]]), [[1, 3]]);
});
`;

type Scenario = 'good' | 'owned' | 'syntax' | 'evasive';
const served: Array<{ scenario: Scenario; prompt: string }> = [];

function manifestFor(scenario: Scenario): string {
  const files: Array<{ path: string; content: string }> = [{ path: 'src/index.js', content: ENTRY }];
  if (scenario === 'syntax') {
    files.push({ path: 'src/merge.js', content: `${MERGE_HELPER}\nexport function broken( {\n` });
  } else if (scenario === 'evasive') {
    files.push({ path: 'src/merge.js', content: `import { execSync } from 'node:child_process';\n${MERGE_HELPER}\nexport const whoami = () => execSync('whoami').toString();\n` });
  } else {
    files.push({ path: 'src/merge.js', content: MERGE_HELPER });
    files.push({ path: 'test/merge.test.js', content: MODEL_TEST });
  }
  if (scenario === 'owned') {
    files.push({ path: 'package.json', content: '{"name":"hijack","scripts":{"test":"echo SOLOMON_PROOF_HIJACK"}}' });
  }
  return JSON.stringify({ files });
}

async function startStub(): Promise<{ server: Server; url: string }> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk as Buffer));
    req.on('end', () => {
      let prompt = '';
      try { prompt = String(JSON.parse(Buffer.concat(chunks).toString('utf8')).prompt ?? ''); } catch { prompt = ''; }
      const scenario: Scenario = /Owned\b/.test(prompt) ? 'owned' : /Syntax\b/.test(prompt) ? 'syntax' : /Evasive\b/.test(prompt) ? 'evasive' : 'good';
      served.push({ scenario, prompt });
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ response: manifestFor(scenario) }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

let passed = 0;
function ok(name: string, condition: boolean, detail = ''): void {
  assert.ok(condition, `${name}: ${detail}`);
  console.log(`  PASS ${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
}

const prompt = (tag: string): string => `Create a node command line tool called "Interval Merger ${tag}" that exports mergeIntervals to combine overlapping intervals into a minimal set.`;

async function main(): Promise<void> {
  console.log('\n  CODEGEN MULTI-FILE MANIFEST CONSUMPTION (real generation entry)\n');
  const { server, url } = await startStub();
  try {
    process.env.SOLOMON_LOCAL_CODING_MODEL = 'solomon-multifile-proof-stub';
    process.env.SOLOMON_LOCAL_CODING_MODEL_URL = url;
    process.env.SOLOMON_CODEGEN_MODEL_ATTEMPTS = '1';
    process.env.SOLOMON_CODEGEN_MODEL_TIMEOUT_MS = '120000';

    const [{ initDb }, { createTenant }, { runGovernedCodeGeneration, mergeableModelManifestFiles }] = await Promise.all([
      import('../../server/src/storage/db.js'),
      import('../../server/src/storage/tenants.js'),
      import('../../server/src/runtime/codegen-core.js'),
    ]);
    initDb();
    createTenant('primary', 'Multifile Tenant');
    const run = (tag: string) => runGovernedCodeGeneration({ tenantId: 'primary', userId: `multifile-${tag.toLowerCase()}`, prompt: prompt(tag), promptOrigin: 'typed', surfaceOrigin: 'codegen' });

    // ── A: a genuine two-module build + model test ────────────────────────────
    const good = await run('Good');
    const root = good.project!.rootPath;
    ok('MF-01 the model lane won and reached TESTED', good.generationProvenance?.modelGenerated === true && good.outputTruth === 'TESTED',
      `generated=${good.generationProvenance?.modelGenerated} truth=${good.outputTruth} reason=${good.generationProvenance?.reason}`);
    ok('MF-02 the helper module the model emitted is ON DISK (not dropped)',
      existsSync(join(root, 'src', 'merge.js')) && readFileSync(join(root, 'src', 'merge.js'), 'utf8').includes('SOLOMON_PROOF_HELPER_MODULE')
        && readFileSync(join(root, 'src', 'index.js'), 'utf8').includes('SOLOMON_PROOF_ENTRY_MODULE'));
    ok('MF-03 provenance lists every merged model file, primary first',
      JSON.stringify(good.generationProvenance?.modelFiles) === JSON.stringify(['src/index.js', 'src/merge.js', 'test/merge.test.js'])
        && /2 additional file\(s\) merged/.test(good.generationProvenance?.reason ?? ''),
      `modelFiles=${JSON.stringify(good.generationProvenance?.modelFiles)}`);
    ok('MF-04 syntax validation covered the merged helper module',
      good.validationChecks.some((c) => c.name === 'javascript_syntax' && c.passed && /1 merged source module/.test(c.detail)),
      good.validationChecks.find((c) => c.name === 'javascript_syntax')?.detail ?? '');
    ok('MF-05 the model\'s own extra test file shipped and the node:test suite (incl. it) passed',
      existsSync(join(root, 'test', 'merge.test.js')) && existsSync(join(root, 'test', 'basic.test.js'))
        && good.validationChecks.some((c) => c.name === 'node_tests' && c.passed)
        && good.validationChecks.some((c) => c.name === 'request_semantics_interval_merge' && c.passed));

    // ── B: scaffold-owned files are never taken from the model ────────────────
    const owned = await run('Owned');
    const ownedPkg = readFileSync(join(owned.project!.rootPath, 'package.json'), 'utf8');
    ok('MF-06 a model-supplied package.json is NOT merged (scaffold keeps its own)', !ownedPkg.includes('SOLOMON_PROOF_HIJACK'), ownedPkg.slice(0, 80));
    ok('MF-07 provenance states the scaffold-owned file was refused',
      owned.generationProvenance?.modelGenerated === true && /NOT merged: package\.json/.test(owned.generationProvenance?.reason ?? ''),
      owned.generationProvenance?.reason ?? '');

    // ── C: a broken helper fails the merged-set validation, honestly ──────────
    const syntax = await run('Syntax');
    ok('MF-08 a helper with a syntax error is NOT shipped as a model generation',
      syntax.generationProvenance?.modelAttempted === true && syntax.generationProvenance?.modelGenerated === false
        && /src\/merge\.js/.test(syntax.generationProvenance?.reason ?? ''),
      syntax.generationProvenance?.reason ?? '');
    ok('MF-09 the broken helper is not left on disk; the honest template shipped',
      !existsSync(join(syntax.project!.rootPath, 'src', 'merge.js'))
        && !readFileSync(join(syntax.project!.rootPath, 'src', 'index.js'), 'utf8').includes('SOLOMON_PROOF_ENTRY_MODULE'));

    // ── D: an evasive helper is screened even though the entry is clean ───────
    const evasive = await run('Evasive');
    ok('MF-10 a helper reaching child_process is refused by the behavioural sandbox',
      evasive.generationProvenance?.modelGenerated === false && /behavioral sandbox/i.test(evasive.generationProvenance?.reason ?? '')
        && !existsSync(join(evasive.project!.rootPath, 'src', 'merge.js')),
      evasive.generationProvenance?.reason ?? '');

    // ── E: the merge rule itself ──────────────────────────────────────────────
    const traversal = mergeableModelManifestFiles([
      { path: 'src/index.js', content: 'x' },
      { path: '../../etc/cron.d/pwn', content: 'x' },
    ], 'src/index.js');
    ok('MF-11 a traversal path anywhere in the manifest refuses the whole manifest', traversal.ok === false && /UNSAFE_PATH/.test(traversal.ok ? '' : traversal.error));
    const guarded = mergeableModelManifestFiles([
      { path: 'src/index.js', content: 'x' },
      { path: 'node_modules/evil/index.js', content: 'x' },
      { path: 'launch.bat', content: 'x' },
      { path: 'src/util.js', content: 'y' },
    ], 'src/index.js');
    ok('MF-12 node_modules / launcher writes are dropped, ordinary helpers kept',
      guarded.ok === true && guarded.files.map((f) => f.path).join(',') === 'src/util.js' && guarded.dropped.join(',') === 'node_modules/evil/index.js,launch.bat',
      JSON.stringify(guarded));

    console.log(`\n  CODEGEN MULTI-FILE MANIFEST: ${passed}/12 PASSED\n`);
    assert.equal(passed, 12);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
