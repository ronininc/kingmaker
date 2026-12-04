#!/usr/bin/env tsx
// RENDER ASSET LIBRARY PROOF — the construction-first parts library, housed in Solomon's own local
// SQLite DB. The base catalog seeds idempotently, is retrievable by category + tag, and an authored/
// acquired UPGRADE of a base id is never clobbered by a later re-seed (so real meshes stick).

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.SOLOMON_DATA_DIR = mkdtempSync(join(tmpdir(), 'render-asset-store-'));

let n = 0;
function check(id: string, cond: boolean, detail: string): void { if (!cond) throw new Error(`${id} failed: ${detail}`); n += 1; console.log(`PASS ${id} ${detail}`); }

async function main(): Promise<void> {
  const { initDb } = await import('../../server/src/storage/db.js');
  initDb(); // the local SQLite spine (the server calls this at boot)
  const store = await import('../../server/src/runtime/render-asset-store.js');

  // ── 1. SEED (idempotent) ─────────────────────────────────────────────────────
  const first = store.seedBaseAssets();
  check('SEED-01', first.inserted === store.BASE_ASSET_COUNT && store.BASE_ASSET_COUNT >= 15, `first seed inserts the whole base catalog (${store.BASE_ASSET_COUNT}), got ${first.inserted}`);
  const second = store.seedBaseAssets();
  check('SEED-02', second.inserted === 0, 'a re-seed inserts nothing (idempotent — safe to call at boot)');

  // ── 2. RETRIEVAL ─────────────────────────────────────────────────────────────
  const tower = store.getAsset('bldg-tower-glass');
  check('GET-01', !!tower && tower.category === 'building' && tower.tags.includes('glass'), 'a base building is retrievable by id with its tags');
  check('GET-02', store.getAsset('nope') === null, 'a missing id returns null, never a throw');
  check('FIND-01', store.findAssets({ category: 'vehicle' }).length === 3, `all 3 base vehicles are found, got ${store.findAssets({ category: 'vehicle' }).length}`);
  check('FIND-02', store.findAssets({ tag: 'tree' }).length === 2, 'tag search finds both base trees');
  const cats = store.listAssetCategories();
  check('CAT-01', store.ASSET_CATEGORIES.every((c) => cats.some((r) => r.category === c && r.count > 0)), 'every category (world-primitive, building, vehicle, character, vegetation, streetfurniture) is populated');

  // ── 3. UPGRADE to a real mesh is not clobbered by a re-seed ──────────────────
  store.registerAsset({ id: 'bldg-tower-glass', category: 'building', name: 'Glass tower (authored)', format: 'glb', sourcePath: '/assets/tower.glb', provenance: 'authored', tags: ['building', 'tower', 'glass'], meta: {} });
  const upgraded = store.getAsset('bldg-tower-glass');
  check('UPGRADE-01', upgraded?.format === 'glb' && upgraded?.sourcePath === '/assets/tower.glb' && upgraded?.provenance === 'authored', 'a base can be UPGRADED to a real .glb (the sequence)');
  store.seedBaseAssets(); // re-seed must NOT clobber the authored upgrade
  const afterReseed = store.getAsset('bldg-tower-glass');
  check('UPGRADE-02', afterReseed?.format === 'glb' && afterReseed?.provenance === 'authored', 'a later re-seed does NOT clobber the authored/acquired mesh (INSERT OR IGNORE)');

  console.log(`\nRENDER ASSET STORE: ${n}/${n} passed — base parts library housed in the local DB, seeded, queryable, upgrade-safe.`);
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
