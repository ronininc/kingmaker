#!/usr/bin/env tsx
/**
 * C3 gate-sensitive proof: the deterministic, model-free interval-merge archetype.
 *
 * With NO local coding model configured (NODE_ENV=test, no auto-discover), an
 * interval-merge request must reach outputTruth === 'TESTED' through a genuinely
 * GENERATED mergeIntervals implementation — not a validation probe over a
 * prompt-echo. Deleting the archetype wiring makes the template fall back to the
 * buildMessage echo, the interval-semantics check fails, and this proof FAILS.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-codegen-interval-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.NODE_ENV = 'test';
// Force the model-free lane: no model, and no test-mode auto-discovery.
delete process.env.SOLOMON_LOCAL_CODING_MODEL;
delete process.env.SOLOMON_CODEGEN_AUTO_DISCOVER_LOCAL_MODEL;

let passed = 0;
function ok(name: string, condition: boolean, detail = ''): void {
  assert.ok(condition, `${name}: ${detail}`);
  console.log(`  PASS ${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
}

async function main(): Promise<void> {
  console.log('\n  CODEGEN INTERVAL-MERGE ARCHETYPE (C3)\n');

  const [{ initDb }, { createTenant }, { runGovernedCodeGeneration }] = await Promise.all([
    import('../../server/src/storage/db.js'),
    import('../../server/src/storage/tenants.js'),
    import('../../server/src/runtime/codegen-core.js'),
  ]);
  initDb();
  createTenant('primary', 'Interval Merge Tenant');

  const result = await runGovernedCodeGeneration({
    tenantId: 'primary',
    userId: 'builder-a',
    prompt: 'Create a node command line tool called "Interval Merger" that exports mergeIntervals to combine overlapping intervals.',
    promptOrigin: 'typed',
    surfaceOrigin: 'codegen',
  });

  ok('CIM-01 project is a node_cli generated model-free', result.project?.projectType === 'node_cli', `type=${result.project?.projectType}`);

  // The deterministic archetype is the model-free lane, so provenance is template
  // (NOT model-generated) — yet the artifact genuinely implements the request.
  ok('CIM-02 provenance is the deterministic template lane (not a model)',
    result.generationProvenance?.modelGenerated === false,
    `modelGenerated=${result.generationProvenance?.modelGenerated}`);

  const source = readFileSync(join(result.project!.rootPath, 'src', 'index.js'), 'utf8');
  ok('CIM-03 the generated source really implements mergeIntervals (not a prompt echo)',
    source.includes('export function mergeIntervals') && !source.includes('buildMessage'),
    `hasMerge=${source.includes('export function mergeIntervals')} hasEcho=${source.includes('buildMessage')}`);

  ok('CIM-04 request_not_prompt_echo passed',
    result.validationChecks.some((c) => c.name === 'request_not_prompt_echo' && c.passed),
    result.validationChecks.map((c) => `${c.name}=${c.passed ? 'P' : 'F'}`).join(','));

  ok('CIM-05 request_semantics_interval_merge check ran and passed',
    result.validationChecks.some((c) => c.name === 'request_semantics_interval_merge' && c.passed),
    result.validationChecks.find((c) => c.name === 'request_semantics_interval_merge')?.detail ?? 'missing');

  ok('CIM-06 outputTruth reaches TESTED via a genuinely generated implementation',
    result.outputTruth === 'TESTED',
    `truth=${result.outputTruth}`);

  ok('CIM-07 no CODEGEN_REQUEST_IMPLEMENTATION_UNAVAILABLE hold (the archetype implemented it)',
    !(result.blockedReasonCodes ?? []).includes('CODEGEN_REQUEST_IMPLEMENTATION_UNAVAILABLE'),
    `codes=${(result.blockedReasonCodes ?? []).join(',') || 'none'}`);

  // Independent end-to-end CLI behaviour: valid JSON in -> merged JSON out,
  // malformed input -> nonzero exit + stderr.
  const entry = join(result.project!.rootPath, 'src', 'index.js');
  assert(existsSync(entry));
  const validOut = execFileSync(process.execPath, [entry, '[[5,8],[1,3],[3,6]]'], { encoding: 'utf8' }).trim();
  ok('CIM-08 CLI merges valid JSON input correctly', validOut === '[[1,8]]', `stdout=${validOut}`);

  let badExit = 0;
  let badStderr = '';
  try {
    execFileSync(process.execPath, [entry, 'not-json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error: any) {
    badExit = typeof error?.status === 'number' ? error.status : 1;
    badStderr = String(error?.stderr ?? '');
  }
  ok('CIM-09 malformed CLI input fails nonzero with stderr', badExit !== 0 && badStderr.trim().length > 0, `exit=${badExit} stderr=${badStderr.trim().slice(0, 80)}`);

  console.log(`\n  CODEGEN INTERVAL-MERGE ARCHETYPE: ${passed}/9 PASSED\n`);
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
