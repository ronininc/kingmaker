#!/usr/bin/env tsx
/**
 * GAME-ASSET CATALOG SUITE
 * Proves the deterministic spec/registry that drives the procedural game-asset
 * pipeline (server/voice-sidecar/blender_game_asset_worker.py):
 *   - every catalog type is well-formed (category, budget, pivot, materials, params)
 *   - resolveAssetSpec defaults, clamps to bounds, rounds ints, and is deterministic
 *   - unknown object types throw loudly
 *   - the catalog covers all five asset categories (proves generality)
 *   - the catalog's object types match the worker's builder set
 *
 * Run: cd server && npx tsx ../tests/game-asset-catalog/run.ts
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import {
  GAME_ASSET_CATALOG,
  listObjectTypes,
  listByCategory,
  getCatalogEntry,
  resolveAssetSpec,
  type AssetCategory,
} from '../../server/src/runtime/game-asset-catalog.js';

interface R { test: string; pass: boolean; detail: string; }
const results: R[] = [];
function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? '✓' : '✗'} ${test}: ${detail}`);
}

function main(): void {
  console.log('\n===========================================================');
  console.log('  GAME-ASSET CATALOG SUITE');
  console.log('===========================================================\n');

  const types = listObjectTypes();
  check('GAC-01 catalog is non-empty', types.length >= 6, `${types.length} object types: ${types.join(', ')}`);

  // ── GAC-02: every entry is well-formed ──
  const validCats: AssetCategory[] = ['prop', 'architecture', 'nature', 'mechanical', 'weapon'];
  for (const t of types) {
    const e = getCatalogEntry(t)!;
    const ok =
      e.objectType === t &&
      validCats.includes(e.category) &&
      e.polyBudget > 0 &&
      (e.pivot === 'base' || e.pivot === 'center') &&
      e.materials.length >= 1 &&
      e.params.length >= 1 &&
      e.params.every((p) => typeof p.key === 'string' && p.key.length > 0);
    check(`GAC-02 ${t} well-formed`, ok, `cat=${e.category} budget=${e.polyBudget} pivot=${e.pivot} mats=${e.materials.length} params=${e.params.length}`);
  }

  // ── GAC-03: every entry carries the shared seed param ──
  for (const t of types) {
    const e = getCatalogEntry(t)!;
    check(`GAC-03 ${t} has seed`, e.params.some((p) => p.key === 'seed'), 'seed param present');
  }

  // ── GAC-04: number/int params declare finite bounds with def inside [min,max] ──
  for (const t of types) {
    const e = getCatalogEntry(t)!;
    for (const p of e.params) {
      if (p.kind === 'number' || p.kind === 'int') {
        const d = Number(p.def);
        const ok = Number.isFinite(p.min!) && Number.isFinite(p.max!) && p.min! <= p.max! && d >= p.min! && d <= p.max!;
        check(`GAC-04 ${t}.${p.key} bounds`, ok, `def=${d} in [${p.min},${p.max}]`);
      }
    }
  }

  // ── GAC-05: resolve defaults for empty params ──
  {
    const spec = resolveAssetSpec('crate');
    const e = getCatalogEntry('crate')!;
    const allDefaulted = e.params.every((p) => spec.params[p.key] === p.def);
    check('GAC-05 defaults applied', allDefaulted, `crate params = ${JSON.stringify(spec.params)}`);
    check('GAC-05 no clamp/ignore on defaults', spec.clampedKeys.length === 0 && spec.ignoredKeys.length === 0, `clamped=${spec.clampedKeys.length} ignored=${spec.ignoredKeys.length}`);
  }

  // ── GAC-06: clamp above/below bounds ──
  {
    const spec = resolveAssetSpec('crate', { width: 99, height: -5, planks: 100 });
    check('GAC-06 clamp width high', spec.params.width === 1.6, `width=${spec.params.width}`);
    check('GAC-06 clamp height low', spec.params.height === 0.4, `height=${spec.params.height}`);
    check('GAC-06 clamp planks high', spec.params.planks === 6, `planks=${spec.params.planks}`);
    check('GAC-06 clampedKeys reported', spec.clampedKeys.includes('width') && spec.clampedKeys.includes('height') && spec.clampedKeys.includes('planks'), `clamped=${spec.clampedKeys.join(',')}`);
  }

  // ── GAC-07: int rounding ──
  {
    const spec = resolveAssetSpec('barrel', { staves: 20.7 });
    check('GAC-07 int rounds', spec.params.staves === 21, `staves=${spec.params.staves}`);
    check('GAC-07 int type', Number.isInteger(spec.params.staves as number), `isInteger=${Number.isInteger(spec.params.staves as number)}`);
  }

  // ── GAC-08: bad values fall back to default (not NaN) ──
  {
    const spec = resolveAssetSpec('rock', { radius: 'not-a-number', subdivisions: null });
    check('GAC-08 bad number -> default', spec.params.radius === 0.7, `radius=${spec.params.radius}`);
    check('GAC-08 null -> default', spec.params.subdivisions === 2, `subdivisions=${spec.params.subdivisions}`);
  }

  // ── GAC-09: unknown keys ignored (reported, not injected) ──
  {
    const spec = resolveAssetSpec('sword', { bladeLength: 1.2, nonsense: 5, evil: 'x' });
    check('GAC-09 known kept', spec.params.bladeLength === 1.2, `bladeLength=${spec.params.bladeLength}`);
    check('GAC-09 unknown not injected', !('nonsense' in spec.params) && !('evil' in spec.params), `keys=${Object.keys(spec.params).join(',')}`);
    check('GAC-09 ignoredKeys reported', spec.ignoredKeys.includes('nonsense') && spec.ignoredKeys.includes('evil'), `ignored=${spec.ignoredKeys.join(',')}`);
  }

  // ── GAC-10: unknown object type throws ──
  {
    let threw = false;
    try { resolveAssetSpec('spaceship_xyz'); } catch { threw = true; }
    check('GAC-10 unknown type throws', threw, 'resolveAssetSpec("spaceship_xyz") threw');
  }

  // ── GAC-11: deterministic (same in -> same out) ──
  {
    const a = JSON.stringify(resolveAssetSpec('tree', { trunkHeight: 2.1, canopyBlobs: 5 }).params);
    const b = JSON.stringify(resolveAssetSpec('tree', { trunkHeight: 2.1, canopyBlobs: 5 }).params);
    check('GAC-11 deterministic', a === b, 'identical resolution across calls');
  }

  // ── GAC-12: all five categories covered (generality) ──
  for (const cat of validCats) {
    const inCat = listByCategory(cat);
    check(`GAC-12 category ${cat} covered`, inCat.length >= 1, `${inCat.length}: ${inCat.join(', ')}`);
  }

  // ── GAC-13: resolved spec carries category/pivot/budget/materials from the entry ──
  {
    const spec = resolveAssetSpec('scifi_crate');
    const e = getCatalogEntry('scifi_crate')!;
    check('GAC-13 spec carries metadata', spec.category === e.category && spec.pivot === e.pivot && spec.polyBudget === e.polyBudget && spec.materials.length === e.materials.length, `cat=${spec.category} pivot=${spec.pivot} budget=${spec.polyBudget}`);
  }

  // ── GAC-14: catalog object types == worker builder set (BUILDERS dict) ──
  {
    const here = dirname(fileURLToPath(import.meta.url));
    const workerPath = resolve(here, '../../server/voice-sidecar/blender_game_asset_worker.py');
    const src = readFileSync(workerPath, 'utf8');
    const block = src.slice(src.indexOf('BUILDERS = {'), src.indexOf('}', src.indexOf('BUILDERS = {')));
    const builderTypes = Array.from(block.matchAll(/"([a-z_]+)":\s*build_/g)).map((match) => match[1]).sort();
    const catalogTypes = listObjectTypes().slice().sort();
    check('GAC-14 catalog matches worker builders', JSON.stringify(builderTypes) === JSON.stringify(catalogTypes), `worker=[${builderTypes.join(',')}] catalog=[${catalogTypes.join(',')}]`);
  }

  // ── summary ──
  const passed = results.filter((r) => r.pass).length;
  const failed = results.length - passed;
  console.log(`\n-----------------------------------------------------------`);
  console.log(`  ${passed}/${results.length} passed, ${failed} failed`);
  console.log(`-----------------------------------------------------------\n`);
  if (failed > 0) {
    for (const r of results.filter((x) => !x.pass)) console.log(`  FAIL ${r.test}: ${r.detail}`);
    process.exit(1);
  }
}

main();
