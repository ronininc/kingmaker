#!/usr/bin/env tsx
/**
 * solomon:local-coding-sovereignty-proof
 *
 * Proves Solomon's coding/refactoring capability works with:
 *   - external provider tokens UNSET
 *   - outbound model access disabled (SOLOMON_OFFLINE=1)
 *   - SaaS integrations disabled (SOLOMON_DISABLE_EXTERNAL_PROVIDERS=1)
 *   - a local repository fixture created inside the test harness
 *
 * A network TRIPWIRE replaces global fetch with a throwing stub for the whole
 * run: if any required step silently invokes an external service, the proof
 * fails. Demonstrates: repo indexing, symbol lookup, deterministic generation,
 * AST modification, local typecheck, local tests, patch/diff, proof-manifest,
 * rollback, behavioral comparison, and truthful degraded status.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// --- Enforce offline, token-free environment BEFORE importing runtime ------
delete process.env.OPENAI_API_KEY;
delete process.env.ANTHROPIC_API_KEY;
delete process.env.GEMINI_API_KEY;
process.env.SOLOMON_OFFLINE = '1';
process.env.SOLOMON_DISABLE_EXTERNAL_PROVIDERS = '1';
delete process.env.SOLOMON_ENABLE_EXTERNAL_CODING;
delete process.env.SOLOMON_LOCAL_CODING_MODEL;

// Network tripwire: any outbound fetch during the proof fails it.
let networkAttempts = 0;
const originalFetch = globalThis.fetch;
(globalThis as { fetch: unknown }).fetch = (...args: unknown[]) => {
  networkAttempts += 1;
  throw new Error(`SOVEREIGNTY_VIOLATION: outbound fetch attempted during offline coding proof: ${String(args[0])}`);
};

import {
  discoverRepository, indexSymbols, findReferences, analyzeDependencies, structuralSearch,
  generateFromTemplate, generateInterfaceFromSchema, addInterfaceFieldInSource,
  addImportInSource, addEnumMemberInSource, removeInterfaceFieldInSource,
  snapshotRepository, snapshotDiff, restoreSnapshot,
  localTypecheck, gitInit, createPatch, rollback, sha256Text, fileHash, writeFile,
} from '../server/src/runtime/coding/local-coding-runtime.js';
import { createDefaultCodingRegistry } from '../server/src/runtime/coding/coding-providers.js';
import { resolveCodingNetworkBoundary, type CodingProviderContext } from '../server/src/runtime/coding/coding-model-provider.js';

interface Check { name: string; pass: boolean; detail: string }
const checks: Check[] = [];
const add = (name: string, pass: boolean, detail = '') => { checks.push({ name, pass, detail }); console.log(`  ${pass ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); };

function nodeRun(cwd: string, file: string): { code: number; out: string } {
  try {
    const out = execFileSync('node', [file], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { code: 0, out };
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string };
    return { code: err.status ?? 1, out: `${err.stdout ?? ''}${err.stderr ?? ''}` };
  }
}

function main(): void {
  console.log('\n============================================================');
  console.log('  SOLOMON LOCAL CODING SOVEREIGNTY PROOF (offline, token-free)');
  console.log('============================================================\n');

  const repo = mkdtempSync(join(tmpdir(), 'solomon-coding-fixture-'));
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeFileSync(join(repo, 'src', 'model.ts'), 'export interface Widget {\n  id: string;\n}\n\nexport const defaultWidget: Widget = { id: "w0" };\n');
  writeFileSync(join(repo, 'src', 'calc.mjs'), 'export function add(a, b) {\n  return a + b;\n}\n');
  writeFileSync(join(repo, 'src', 'calc.test.mjs'), 'import { add } from "./calc.mjs";\nimport assert from "node:assert/strict";\nassert.equal(add(2, 3), 5);\nconsole.log("CALC_TEST_PASS");\n');
  gitInit(repo);

  const ctx: CodingProviderContext = { repoRoot: repo, env: process.env };
  const registry = createDefaultCodingRegistry();
  const boundary = resolveCodingNetworkBoundary(process.env);

  // 1. Repository indexing
  const index = discoverRepository(repo);
  add('1. repository indexing', index.fileCount >= 3, `${index.fileCount} source files`);

  // 2. Symbol lookup + references + deps + structural search
  const symbols = indexSymbols(index);
  const hasWidget = symbols.some((s) => s.name === 'Widget' && s.kind === 'interface');
  const refs = findReferences(index, 'Widget');
  const deps = analyzeDependencies(index);
  const interfaces = structuralSearch(index, 'interface');
  add('2. symbol lookup / references / deps / structural search', hasWidget && refs.length >= 2 && deps.length >= 1 && interfaces.length >= 1, `Widget refs=${refs.length}, interfaces=${interfaces.length}`);

  // 3. Deterministic code generation (template + schema, no model)
  const tmplProvider = registry.select({ kind: 'GENERATE', intent: 'greeter', template: 'export const greet = () => "{{who}}";', variables: { who: 'Solomon' }, outputPath: 'src/greet.ts' }, ctx);
  const tmplResult = tmplProvider ? tmplProvider.generate({ kind: 'GENERATE', intent: 'greeter', template: 'export const greet = () => "{{who}}";', variables: { who: 'Solomon' }, outputPath: 'src/greet.ts' }, ctx) : null;
  const schemaGen = generateInterfaceFromSchema({ properties: { id: { type: 'string' }, count: { type: 'integer' } }, required: ['id'] }, 'Thing');
  const tmplOk = Boolean(tmplResult?.ok) && tmplResult!.changes[0].content.includes('Solomon') && tmplResult!.usedExternalNetwork === false;
  add('3. deterministic code generation (template + schema)', tmplOk && schemaGen.includes('id: string') && schemaGen.includes('count?: number'), `provider=${tmplResult?.providerId}`);

  // 4. AST-based modification (add a field to the Widget interface), then apply
  const modelPath = join(repo, 'src', 'model.ts');
  const refactor = registry.select({ kind: 'REFACTOR', intent: 'add label', refactor: { type: 'add_interface_field', params: { interface: 'Widget', field: 'label', fieldType: 'string' } }, targetFile: 'src/model.ts' }, ctx);
  const refactorResult = refactor ? refactor.generate({ kind: 'REFACTOR', intent: 'add label', refactor: { type: 'add_interface_field', params: { interface: 'Widget', field: 'label', fieldType: 'string' } }, targetFile: 'src/model.ts' }, ctx) : null;
  if (refactorResult?.ok) writeFile(modelPath, refactorResult.changes[0].content);
  const modelAfter = readFileSync(modelPath, 'utf8');
  add('4. AST-based modification', Boolean(refactorResult?.ok) && /label:\s*string/.test(modelAfter) && refactorResult!.authority === 'DETERMINISTIC', `refactor=${refactorResult?.providerId}`);

  // 4b. Extended AST catalogue (add_import, add_enum_member, remove_interface_field) — deterministic
  const withImport = addImportInSource(readFileSync(modelPath, 'utf8'), 'randomUUID', 'node:crypto');
  const withEnum = addEnumMemberInSource('export enum Color { Red, Green }', 'Color', 'Blue');
  const removed = removeInterfaceFieldInSource('export interface P { a: string; b: number; }', 'P', 'b');
  add('4b. extended AST refactors (import / enum member / remove field)', withImport.ok && /randomUUID/.test(withImport.text) && withEnum.ok && /Blue/.test(withEnum.text) && removed.ok && !/b:\s*number/.test(removed.text), '');

  // 5. Local typecheck — the added field makes defaultWidget incomplete → a real, LOCAL diagnostic
  const tc = localTypecheck([modelPath]);
  add('5. local typechecking (real offline diagnostics)', tc.diagnostics.some((d) => d.includes('label')), `${tc.diagnostics.length} diagnostic(s)`);
  // Fix the object so a subsequent typecheck is clean (demonstrates a clean pass too).
  writeFile(modelPath, modelAfter.replace('{ id: "w0" }', '{ id: "w0", label: "W0" }'));
  const tc2 = localTypecheck([modelPath]);
  add('5b. local typecheck passes after operator fix', tc2.ok, `${tc2.diagnostics.length} diagnostic(s)`);

  // 6. Local tests (real execution, offline)
  const testBefore = nodeRun(join(repo, 'src'), 'calc.test.mjs');
  add('6. local tests execute offline', testBefore.code === 0 && testBefore.out.includes('CALC_TEST_PASS'), `exit=${testBefore.code}`);

  // Behavioral comparison / runtime replay: refactor calc.mjs, re-run, compare behavior.
  const calcPath = join(repo, 'src', 'calc.mjs');
  writeFile(calcPath, readFileSync(calcPath, 'utf8') + '\nexport function sub(a, b) { return a - b; }\n');
  const testAfter = nodeRun(join(repo, 'src'), 'calc.test.mjs');
  add('6b. behavioral comparison after refactor (behavior preserved)', testAfter.code === 0 && testAfter.out.includes('CALC_TEST_PASS'), 'add(2,3)===5 unchanged');

  // 7. Patch + diff creation
  const patch = createPatch(repo);
  add('7. patch and diff creation', patch.includes('diff --git') && patch.includes('label') && patch.includes('sub'), `${patch.split('\n').length} diff lines`);

  // 8. Proof-manifest generation
  const manifest = {
    schemaVersion: '1.0.0',
    generatedOffline: true,
    providerTokenRequired: false,
    externalNetworkUsed: false,
    networkAttempts,
    steps: checks.map((c) => ({ name: c.name, pass: c.pass })),
    fixtureRoot: 'REDACTED',
    artifacts: { modelHash: fileHash(modelPath), patchHash: sha256Text(patch) },
    mode: 'LOCAL_DEGRADED',
  };
  add('8. proof-manifest generation', typeof manifest.artifacts.patchHash === 'string' && manifest.artifacts.patchHash.length === 64, `patchHash=${manifest.artifacts.patchHash.slice(0, 12)}…`);

  // 9. Rollback (git-backed) — working tree returns to baseline
  rollback(repo);
  const modelRestored = readFileSync(modelPath, 'utf8');
  const gitStatus = execFileSync('git', ['status', '--porcelain'], { cwd: repo, encoding: 'utf8' });
  add('9. rollback restores baseline (no residue)', !modelRestored.includes('label') && gitStatus.trim() === '' && !existsSync(join(repo, 'src', 'greet.ts')), 'tree clean, label removed');

  // 9b. Git-less patch/rollback via filesystem snapshot (no git dependency)
  const snap = snapshotRepository(repo);
  const calcPath2 = join(repo, 'src', 'calc.mjs');
  writeFile(calcPath2, readFileSync(calcPath2, 'utf8') + '\nexport function mul(a, b) { return a * b; }\n');
  const snapDiff = snapshotDiff(repo, snap);
  restoreSnapshot(repo, snap);
  const calcRestored = readFileSync(calcPath2, 'utf8');
  add('9b. git-less snapshot patch/diff + rollback (no git dependency)', snapDiff.includes('mul') && !calcRestored.includes('mul'), 'snapshot diff non-empty; restored');

  // 10. Truthful degraded status when no local model configured
  const report = registry.report(ctx, false /* no local model */, true /* git present */);
  add('10. truthful degraded status (no local model → LOCAL_DEGRADED, external DISABLED)', report.mode === 'LOCAL_DEGRADED' && report.externalLane !== 'AVAILABLE_OPTIONAL' && report.providerTokenRequired === false, `mode=${report.mode} externalLane=${report.externalLane}`);

  // Sovereignty invariants
  add('S1. external lane disabled by policy (offline, tokens unset)', boundary.externalLane === 'DISABLED_BY_POLICY' && boundary.providerTokenPresent === false, `lane=${boundary.externalLane}`);
  add('S2. no hidden local→external fallback', boundary.hiddenFallbackAllowed === false && registry.select({ kind: 'GENERATE', intent: 'x', template: 't' }, ctx)?.requiresExternalNetwork === false, '');
  add('S3. no outbound network attempted during the entire proof', networkAttempts === 0, `attempts=${networkAttempts}`);

  finish();
}

function finish(): void {
  (globalThis as { fetch: unknown }).fetch = originalFetch;
  const passed = checks.filter((c) => c.pass).length;
  const failed = checks.length - passed;
  const report = { proof: failed === 0 ? 'LOCAL_CODING_SOVEREIGNTY_PROOF_PASS' : 'LOCAL_CODING_SOVEREIGNTY_PROOF_FAIL', passed, failed, checks };
  try { mkdirSync('artifacts/proofs', { recursive: true }); writeFileSync('artifacts/proofs/local-coding-sovereignty-proof.json', JSON.stringify(report, null, 2)); } catch { /* noop */ }
  console.log(`\n${passed}/${checks.length} checks passed → ${report.proof}\n`);
  if (failed > 0) process.exit(1);
}

try { main(); } catch (e) { (globalThis as { fetch: unknown }).fetch = originalFetch; console.error('LOCAL_CODING_SOVEREIGNTY_PROOF_ERROR', e); process.exit(1); }
