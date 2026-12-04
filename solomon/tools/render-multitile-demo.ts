#!/usr/bin/env tsx
// Live demo: stream a MULTI-TILE tileset (building via a per-tile ECEF transform + a nested city grid
// via RTC_CENTER), recenter all tiles about a shared origin into the ENU frame, and render them together.
// Proves multi-tile ECEF placement — several tiles at correct relative positions, not collapsed at 6.37e6 m.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { streamTilesForBbox } from '../server/src/runtime/three-d-tiles-fetch.js';
import { placeStreamedTiles, writePlacementSpec } from '../server/src/runtime/world-render-bridges.js';
import { resolveBlenderBin } from '../server/src/runtime/render-asset-authoring.js';

async function main(): Promise<void> {
  const rootUrl = process.argv[2] ?? 'https://raw.githubusercontent.com/CesiumGS/3d-tiles-samples/main/1.0/TilesetWithRequestVolume/tileset.json';
  const maxGE = Number(process.argv[3] ?? '0');
  console.log(`streaming ${rootUrl} @ maxGeometricError=${maxGE}`);
  const res = await streamTilesForBbox(rootUrl, { west: -180, south: -90, east: 180, north: 90 }, { maxGeometricError: maxGE, maxTiles: 16 });
  console.log(`ok=${res.ok} selected=${res.selected} meshes=${res.meshes.length} errors=${res.errors.length}${res.reason ? ` reason=${res.reason}` : ''}`);
  for (const m of res.meshes) console.log(`  mesh ${m.url.split('/').slice(-1)[0]} ${m.byteLength}B rtc=${m.rtcCenter ? 'yes' : 'no'} tf=${m.worldTransform[12] !== 0 || m.worldTransform[13] !== 0 ? 'yes' : 'identity'}`);
  for (const e of res.errors) console.log(`  err ${e.url.split('/').slice(-1)[0]}: ${e.reason}`);
  if (!res.ok || res.meshes.length === 0) process.exit(1);

  const workDir = join(process.cwd(), 'data', 'render-assets', 'multitile');
  const { items, originEcef } = placeStreamedTiles(res.meshes, workDir);
  console.log(`recentered ${items.length} tiles about ECEF origin [${originEcef.map((v) => v.toFixed(0)).join(', ')}]`);

  mkdirSync(workDir, { recursive: true });
  const specPath = writePlacementSpec(items, join(workDir, 'placement.json'));

  const blender = resolveBlenderBin();
  if (!blender) { console.log('Blender not found — spec written:', specPath); return; }
  const outDir = join(process.cwd(), 'data', 'evidence-screenshots');
  mkdirSync(outDir, { recursive: true });
  const output = join(outDir, 'multitile-ecef.png');
  const script = join(process.cwd(), 'server', 'voice-sidecar', 'render_placement.py');
  const run = spawnSync(blender, ['--background', '--factory-startup', '--python', script, '--', '--spec', specPath, '--output', output], { encoding: 'utf8', timeout: 240_000 });
  const marker = /SOLOMON_PLACEMENT real=(\d+) box=(\d+)/.exec(String(run.stdout ?? ''));
  if (run.status === 0) console.log(`rendered → ${output}${marker ? ` (${marker[0]})` : ''}`);
  else { console.log(`render failed (exit ${run.status}): ${String(run.stderr ?? '').slice(0, 300)}`); process.exit(1); }
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
