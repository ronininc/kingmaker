#!/usr/bin/env tsx
// CODEGEN FLOOR TEST — drive the REAL governed codegen loop against the REAL local coder (no test-mode
// timeout starve), on (1) a deterministic archetype and (2) an off-archetype feature, and print the
// honest result: what model ran, outputTruth, whether the model actually wrote it, the validation
// checks, and the generated code itself. This is the true 8GB floor — no faking.
import { mkdirSync, mkdtempSync, existsSync, readFileSync, statSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'codegen-floor-'));
mkdirSync(join(root, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = root;
process.env.SOLOMON_DATA_DIR = join(root, 'data');
process.env.SOLOMON_ENV_PATH = join(root, '.env');
process.env.SOLOMON_SECURE_ROOT = join(root, 'secure');
// Real budget: do NOT set SOLOMON_CODEGEN_MODEL_TIMEOUT_MS, do NOT force NODE_ENV=test.
// Optional overrides to probe the ceiling: FLOOR_MODEL, FLOOR_TIMEOUT (ms), FLOOR_ONLY (A|B).
if (process.env.FLOOR_MODEL) process.env.SOLOMON_LOCAL_CODING_MODEL = process.env.FLOOR_MODEL;
if (process.env.FLOOR_TIMEOUT) process.env.SOLOMON_CODEGEN_MODEL_TIMEOUT_MS = process.env.FLOOR_TIMEOUT;

function listFiles(dir: string): string[] {
  const out: string[] = []; const stack = [dir];
  while (stack.length) { const c = stack.pop()!; for (const e of readdirSync(c)) { const a = join(c, e); if (statSync(a).isDirectory()) stack.push(a); else out.push(a); } }
  return out;
}

async function run(codegen: any, paths: any, label: string, prompt: string, projectName: string): Promise<void> {
  console.log(`\n${'━'.repeat(74)}\n▶ ${label}\n  prompt: ${prompt}`);
  const t0 = Date.now();
  let res: any;
  try { res = await codegen.runGovernedCodeGeneration({ tenantId: 'floor', userId: 'robbie', prompt, projectName }); }
  catch (e) { console.log(`  ✗ threw: ${e instanceof Error ? e.message : e}`); return; }
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  const prov = res.generationProvenance ?? {};
  const checks = (res.validationChecks ?? res.project?.validationChecks ?? []) as Array<{ name: string; passed: boolean }>;
  console.log(`  ⏱  ${secs}s`);
  console.log(`  outputTruth      : ${res.outputTruth}`);
  console.log(`  modelGenerated   : ${prov.modelGenerated} ${prov.model ? '(' + prov.model + ')' : ''}${prov.reason ? ' — ' + prov.reason : ''}`);
  console.log(`  checks           : ${checks.map((c) => `${c.name}:${c.passed ? 'ok' : 'FAIL'}`).join('  ') || '(none)'}`);
  if (res.blockedReasons?.length) console.log(`  blocked          : ${res.blockedReasons.join('; ')}`);
  // Read the generated source from disk.
  const projectId = res.projectId ?? res.project?.projectId ?? res.project?.summary?.projectId;
  const base = paths.getCodegenProjectsDir ? join(paths.getCodegenProjectsDir(), 'floor', projectId ?? '') : '';
  if (base && existsSync(base)) {
    const files = listFiles(base).filter((f) => /\.(js|mjs|ts|html)$/.test(f) && !/proof|codegen\.json/.test(f));
    const main = files.sort((a, b) => statSync(b).size - statSync(a).size)[0];
    console.log(`  files            : ${listFiles(base).map((f) => relative(base, f)).join(', ')}`);
    if (main) {
      const src = readFileSync(main, 'utf8');
      console.log(`  ── ${relative(base, main)} (${src.split('\n').length} lines) ──`);
      console.log(src.split('\n').slice(0, 32).map((l) => '   | ' + l).join('\n'));
    }
  }
}

async function main(): Promise<void> {
  const [{ initDb }, { createTenant }, codegen, paths] = await Promise.all([
    import('../server/src/storage/db.js'),
    import('../server/src/storage/tenants.js'),
    import('../server/src/runtime/codegen-core.js'),
    import('../server/src/utils/runtime-paths.js'),
  ]);
  initDb();
  createTenant('floor', 'Floor Test');
  const only = process.env.FLOOR_ONLY;
  console.log(`CODEGEN FLOOR — real local coder, real budget, on this 8GB box${process.env.FLOOR_MODEL ? ` (forced ${process.env.FLOOR_MODEL}, ${process.env.FLOOR_TIMEOUT ?? 'default'}ms)` : ''}`);
  if (only !== 'B') await run(codegen, paths, 'A · deterministic archetype (secure RNG)', 'Create a cryptographically secure random number generator between 10 and 99.', 'Floor RNG');
  if (only !== 'A') await run(codegen, paths, 'B · off-archetype feature (needs the model)', process.env.FLOOR_PROMPT ?? 'Create a Node.js command line program that reads a text file path from argv and prints the 5 most frequent words with their counts.', 'Floor Feature B');
  console.log(`\n${'━'.repeat(74)}\ndone.`);
}

void main().catch((e) => { console.error(e); process.exit(1); });
