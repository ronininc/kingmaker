#!/usr/bin/env tsx
// SHADER ASSET STORE PROOF — the third construction-first library: vetted .wgsl effects, housed, queryable
// by capability, licence- and shape-gated (must carry real @fragment WGSL), idempotent, upgrade-safe.

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.SOLOMON_DATA_DIR = mkdtempSync(join(tmpdir(), 'shader-asset-'));

let n = 0;
function check(id: string, cond: boolean, detail: string): void { if (!cond) throw new Error(`${id} failed: ${detail}`); n += 1; console.log(`PASS ${id} ${detail}`); }

async function main(): Promise<void> {
  const { initDb } = await import('../../server/src/storage/db.js');
  initDb();
  const store = await import('../../server/src/runtime/shader-asset-store.js');
  const seed = await import('../../server/src/runtime/shader-asset-seed.js');

  const first = seed.seedBaseShaderAssets();
  check('SEED-01', first.registered === seed.BASE_SHADER_ASSET_COUNT && first.refused === 0 && seed.BASE_SHADER_ASSET_COUNT >= 5, `seeds the base effect library (${seed.BASE_SHADER_ASSET_COUNT}), got ${first.registered}`);
  seed.seedBaseShaderAssets();
  check('SEED-02', store.findShaderAssets({}).length === seed.BASE_SHADER_ASSET_COUNT, `re-seed idempotent — ${seed.BASE_SHADER_ASSET_COUNT} effects, no duplicates`);

  const vig = store.findShaderAssets({ capability: 'vignette' });
  check('QUERY-01', vig.length === 1 && vig[0].blend === 'multiply' && /@fragment/.test(vig[0].wgsl) && /__W__|__H__/.test(vig[0].wgsl), 'pull "vignette" → one multiply-blend effect with real WGSL + resolution tokens');
  check('QUERY-02', store.findShaderAssets({ category: 'grade' }).length === 2 && store.findShaderAssets({ mode: 'overlay' }).length === 5 && store.findShaderAssets({ mode: 'post' }).length === 6, 'category + mode filters work (2 grade, 5 overlay, 6 post)');
  check('PARAMS-01', vig[0].params.length === 2 && vig[0].params.every((p) => typeof p.default === 'number') && /struct P/.test(vig[0].wgsl) && /p\.edge/.test(vig[0].wgsl), 'vignette exposes tunable params with numeric defaults, driven by a WGSL uniform struct (dialable, not baked)');
  const blur = store.findShaderAssets({ capability: 'blur' });
  check('POST-01', blur.length === 1 && blur[0].mode === 'post' && /texture_2d<f32>/.test(blur[0].wgsl) && /var samp: sampler/.test(blur[0].wgsl) && /textureSample\(src, samp/.test(blur[0].wgsl), 'a source-sampling post effect (blur) binds the base frame as a texture + sampler and reads it');

  check('GATE-01', store.registerShaderAsset({ id: 'x-gpl', name: 'x', category: 'grain', capability: 'x', wgsl: '@fragment fn main()->@location(0) vec4f { return vec4f(1.0); }', blend: 'over', provenance: 'acquired', license: 'GPL-3.0' }).stored === false, 'a non-permissive licence is REFUSED');
  check('GATE-02', store.registerShaderAsset({ id: 'x-nowgsl', name: 'x', category: 'grain', capability: 'x', wgsl: 'not a shader', blend: 'over', provenance: 'authored', license: 'MIT' }).stored === false, 'WGSL without a @fragment entry is refused (no phantom effects)');

  const caps = store.listShaderCapabilities().map((c) => c.capability);
  check('CAPS-01', ['vignette', 'film-grain', 'glow', 'scanlines', 'color-grade'].every((c) => caps.includes(c)), 'the library enumerates its effect capabilities');
  store.registerShaderAsset({ id: 'fx-vignette', name: 'Vignette v2', category: 'vignette', capability: 'vignette', wgsl: '@fragment fn main()->@location(0) vec4f { return vec4f(0.5); } // v2', blend: 'multiply', provenance: 'authored', license: 'authored-by-solomon' });
  check('UPGRADE-01', /v2/.test(store.getShaderAsset('fx-vignette')?.wgsl ?? '') && store.findShaderAssets({ capability: 'vignette' }).length === 1, 'a same-id re-register upgrades in place (no duplicate)');

  console.log(`\nSHADER ASSET STORE: ${n}/${n} passed — vetted .wgsl effect library housed, capability-queryable, licence/shape-gated, upgrade-safe.`);
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
