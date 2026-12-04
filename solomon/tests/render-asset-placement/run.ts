#!/usr/bin/env tsx
// RENDER ASSET PLACEMENT PROOF — the seam that stamps a real library .glb onto each building. Proves:
// the HONEST FALLBACK (empty store ⇒ city returned unchanged, prisms), DETERMINISTIC selection (same
// city → same meshes), that only REAL meshes (glb/gltf with a sourcePath) enter the pool (procedural
// seeds excluded), and that the input city is never mutated. No Blender, no network — pure store + logic.

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.SOLOMON_DATA_DIR = mkdtempSync(join(tmpdir(), 'asset-place-'));

let n = 0;
function check(id: string, cond: boolean, detail: string): void { if (!cond) throw new Error(`${id} failed: ${detail}`); n += 1; console.log(`PASS ${id} ${detail}`); }

type CityBuilding = { name: string; footprint: Array<[number, number]>; height: number; color: [number, number, number]; metallic: number; roughness: number; measured: boolean; assetPath?: string };
function mkCity(count: number): { buildings: CityBuilding[]; roads: []; bounds: { minX: number; minY: number; maxX: number; maxY: number }; measuredHeights: number; estimatedHeights: number } {
  const buildings: CityBuilding[] = Array.from({ length: count }, (_, i) => ({
    name: `b${i}`, footprint: [[0, 0], [2, 0], [2, 3], [0, 3]], height: 5 + i,
    color: [0.7, 0.7, 0.7], metallic: 0, roughness: 0.72, measured: true,
  }));
  return { buildings, roads: [], bounds: { minX: 0, minY: 0, maxX: 2, maxY: 3 }, measuredHeights: count, estimatedHeights: 0 };
}

async function main(): Promise<void> {
  const { initDb } = await import('../../server/src/storage/db.js');
  initDb();
  const store = await import('../../server/src/runtime/render-asset-store.js');
  const place = await import('../../server/src/runtime/render-asset-placement.js');

  // ── 1. HONEST FALLBACK — empty store ⇒ nothing assigned, city unchanged ───────
  const fb = place.assignBuildingAssets(mkCity(3) as never);
  check('FALLBACK-01', fb.assigned === 0 && fb.poolSize === 0, 'empty store ⇒ assigned 0, poolSize 0');
  check('FALLBACK-02', fb.city.buildings.every((b: CityBuilding) => b.assetPath === undefined), 'no building gets an assetPath — the geo_city preset draws prisms');

  // ── 2. Register 3 REAL building meshes + 1 procedural seed (must be excluded) ─
  for (const id of ['aa', 'bb', 'cc']) {
    store.registerAsset({ id: `test-bldg-${id}`, category: 'building', name: `mesh-${id}`, format: 'glb', sourcePath: `/tmp/library/${id}.glb`, provenance: 'acquired', license: 'CC0-1.0', tags: ['building', 'cc0'] });
  }
  store.registerAsset({ id: 'test-bldg-seed', category: 'building', name: 'seed', format: 'procedural', proceduralKind: 'prism', provenance: 'procedural-seed', tags: ['building'] });

  const r = place.assignBuildingAssets(mkCity(4) as never);
  const realPaths = new Set(['/tmp/library/aa.glb', '/tmp/library/bb.glb', '/tmp/library/cc.glb']);
  check('ASSIGN-01', r.assigned === 4 && r.poolSize === 3, `all 4 buildings assigned from a pool of 3 real meshes (procedural excluded), got assigned=${r.assigned} pool=${r.poolSize}`);
  check('ASSIGN-02', r.city.buildings.every((b: CityBuilding) => typeof b.assetPath === 'string' && realPaths.has(b.assetPath)), 'every assetPath is one of the 3 real .glb paths');
  check('ASSIGN-03', r.city.buildings.every((b: CityBuilding) => b.assetPath !== undefined) && !r.city.buildings.some((b: CityBuilding) => String(b.assetPath).includes('seed')), 'the procedural seed is never placed');

  // ── 3. DETERMINISTIC — same city maps to the same meshes ─────────────────────
  const r2 = place.assignBuildingAssets(mkCity(4) as never);
  const same = r.city.buildings.map((b: CityBuilding) => b.assetPath).join('|') === r2.city.buildings.map((b: CityBuilding) => b.assetPath).join('|');
  check('DET-01', same, 'selection is stable across calls (deterministic hash)');

  // ── 4. PURE — the input city is not mutated; a new object is returned ────────
  const input = mkCity(2);
  const rr = place.assignBuildingAssets(input as never);
  check('PURE-01', input.buildings.every((b) => b.assetPath === undefined) && rr.city !== (input as never), 'the input city is untouched; a new CityScene is returned');

  // ── 5. SHAPE-MATCHED — a tall plot gets a tall mesh, a wide low plot a squat one ─
  store.registerAsset({ id: 'shape-tall', category: 'building', name: 'tall', format: 'glb', sourcePath: '/tmp/library/tall.glb', provenance: 'acquired', license: 'CC0-1.0', tags: ['building'], meta: { dims: [2, 10, 2] } }); // aspect 5 → tall
  store.registerAsset({ id: 'shape-low', category: 'building', name: 'low', format: 'glb', sourcePath: '/tmp/library/low.glb', provenance: 'acquired', license: 'CC0-1.0', tags: ['building'], meta: { dims: [10, 2, 8] } }); // aspect 0.2 → low
  const shapedCity = {
    buildings: [
      { name: 'tower', footprint: [[0, 0], [3, 0], [3, 3], [0, 3]], height: 24, color: [0.7, 0.7, 0.7], metallic: 0, roughness: 0.7, measured: true }, // aspect 8 → tall
      { name: 'shed', footprint: [[0, 0], [12, 0], [12, 10], [0, 10]], height: 4, color: [0.7, 0.7, 0.7], metallic: 0, roughness: 0.7, measured: true }, // aspect 0.33 → low
    ],
    roads: [], bounds: { minX: 0, minY: 0, maxX: 12, maxY: 10 }, measuredHeights: 2, estimatedHeights: 0,
  };
  const shaped = place.assignBuildingAssets(shapedCity as never);
  check('SHAPE-01', shaped.city.buildings[0].assetPath === '/tmp/library/tall.glb', `a tall plot draws from the tall tier, got ${shaped.city.buildings[0].assetPath}`);
  check('SHAPE-02', shaped.city.buildings[1].assetPath === '/tmp/library/low.glb', `a wide low plot draws from the low tier, got ${shaped.city.buildings[1].assetPath}`);

  console.log(`\nRENDER ASSET PLACEMENT: ${n}/${n} passed — real library meshes bound to footprints, shape-matched, deterministic, honest prism fallback.`);
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
