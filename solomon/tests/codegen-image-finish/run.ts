#!/usr/bin/env tsx
/**
 * CONSTRUCTION-FIRST IMAGE FINISH — proves a real build request ("add a cinematic finish to this image")
 * ROUTES THROUGH THE CONSTRUCTION LANE in codegen-core, not the model or template lanes. With NO local
 * coding model configured, the request must still produce a valid, self-testing node_cli project whose
 * source is COMPOSED from vetted parts (the vgpu adapter + a validated shader-asset effect stack),
 * credited to the construction-first composer — never a model, never the fallback template echo.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-codegen-finish-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.NODE_ENV = 'test';
// Force the model-free lane: no model, no test-mode auto-discovery — the finish must come from composition.
delete process.env.SOLOMON_LOCAL_CODING_MODEL;
delete process.env.SOLOMON_CODEGEN_AUTO_DISCOVER_LOCAL_MODEL;

let passed = 0;
function ok(name: string, condition: boolean, detail = ''): void {
  assert.ok(condition, `${name}: ${detail}`);
  console.log(`  PASS ${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
}

async function main(): Promise<void> {
  console.log('\n  CODEGEN CONSTRUCTION-FIRST IMAGE FINISH\n');

  const [{ initDb }, { createTenant }, { runGovernedCodeGeneration }] = await Promise.all([
    import('../../server/src/storage/db.js'),
    import('../../server/src/storage/tenants.js'),
    import('../../server/src/runtime/codegen-core.js'),
  ]);
  initDb();
  createTenant('primary', 'Image Finish Tenant');

  const result = await runGovernedCodeGeneration({
    tenantId: 'primary',
    userId: 'builder-a',
    prompt: 'Add a cinematic finish with depth of field to this image.',
    promptOrigin: 'typed',
    surfaceOrigin: 'codegen',
  });

  ok('CIF-01 request routes to a node_cli project', result.project?.projectType === 'node_cli', `type=${result.project?.projectType}`);

  // Provenance is the construction-first COMPOSER — not a model call, not the fallback template.
  ok('CIF-02 credited to the construction-first composer (not model, not template)',
    result.generationProvenance?.providerKind === 'CONSTRUCTION_FIRST_COMPOSER'
      && result.generationProvenance?.modelAttempted === false
      && result.generationProvenance?.modelGenerated === false,
    `kind=${result.generationProvenance?.providerKind} modelAttempted=${result.generationProvenance?.modelAttempted}`);

  const rootPath = result.project!.rootPath;
  const source = readFileSync(join(rootPath, 'src', 'index.js'), 'utf8');
  ok('CIF-03 source is the composed finish, not a prompt echo',
    /export function finishPlan/.test(source) && /applyShaderStack/.test(source) && !source.includes('buildMessage'),
    `hasPlan=${/export function finishPlan/.test(source)} hasEcho=${source.includes('buildMessage')}`);

  // The composed recipe: the vgpu adapter + the exact effect stack parsed from the prompt, in order.
  const manifest = JSON.parse(readFileSync(join(rootPath, 'solomon-construction.json'), 'utf8')) as { adapter: string; entries: Array<string | { id: string }>; effects: Array<{ id: string; capability: string; mode: string }> };
  const entryIds = manifest.entries.map((entry) => (typeof entry === 'string' ? entry : entry.id));
  ok('CIF-04 composed from the vgpu adapter + the prompt-matched effect stack',
    manifest.adapter === 'adapter-vgpu-shader-post'
      && JSON.stringify(entryIds) === JSON.stringify(['fx-color-correct', 'fx-tonemap-aces', 'fx-depth-of-field', 'fx-vignette']),
    `adapter=${manifest.adapter} stack=${entryIds.join(',')}`);

  ok('CIF-05 every composed effect carries a real capability + mode from the shader store',
    manifest.effects.length === 4 && manifest.effects.every((effect) => !!effect.capability && (effect.mode === 'post' || effect.mode === 'overlay')),
    manifest.effects.map((effect) => `${effect.id}:${effect.mode}`).join(' '));

  // Rode the SAME node_cli validation the templates survive: syntax + the self-contained test executed.
  ok('CIF-06 the generated project passed node_cli validation (syntax + its own test ran)',
    result.validationChecks.some((check) => check.name === 'javascript_syntax' && check.passed)
      && result.validationChecks.some((check) => check.name === 'node_tests' && check.passed)
      && result.validationChecks.some((check) => check.name === 'request_not_prompt_echo' && check.passed),
    result.validationChecks.map((check) => `${check.name}=${check.passed ? 'P' : 'F'}`).join(','));

  ok('CIF-07 outputTruth reaches TESTED via the composed, self-testing project',
    result.outputTruth === 'TESTED',
    `truth=${result.outputTruth}`);

  // A different phrasing composes a different, still-valid stack — the parser is real, not hard-coded.
  const bare = await runGovernedCodeGeneration({
    tenantId: 'primary', userId: 'builder-a', promptOrigin: 'typed', surfaceOrigin: 'codegen',
    prompt: 'Please color grade and sharpen this rendered frame.',
  });
  const bareManifest = JSON.parse(readFileSync(join(bare.project!.rootPath, 'solomon-construction.json'), 'utf8')) as { entries: string[] };
  ok('CIF-08 a different finish request composes a different vetted stack',
    JSON.stringify(bareManifest.entries) === JSON.stringify(['fx-color-correct', 'fx-sharpen']),
    `stack=${bareManifest.entries.join(',')}`);

  console.log(`\n  CODEGEN CONSTRUCTION-FIRST IMAGE FINISH: ${passed}/8 PASSED\n`);
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
