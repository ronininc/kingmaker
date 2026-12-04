#!/usr/bin/env tsx
// Live demo: stream an OPEN 3D-Tiles tileset through Solomon's governed egress lane (no key). Default is
// a Cesium public sample. Usage: tools/stream-tileset-demo.ts [rootUrl] [maxGeometricError]
import { streamTilesForBbox } from '../server/src/runtime/three-d-tiles-fetch.js';

async function main(): Promise<void> {
  const rootUrl = process.argv[2] ?? 'https://raw.githubusercontent.com/CesiumGS/3d-tiles-samples/main/1.0/TilesetWithDiscreteLOD/tileset.json';
  const maxGE = Number(process.argv[3] ?? '0.5');
  console.log(`streaming ${rootUrl} @ maxGeometricError=${maxGE} (governed egress lane, no key)`);
  const res = await streamTilesForBbox(rootUrl, { west: -180, south: -90, east: 180, north: 90 }, { maxGeometricError: maxGE, maxTiles: 8 });
  console.log(`ok=${res.ok} selected=${res.selected} meshes=${res.meshes.length} errors=${res.errors.length}${res.reason ? ` reason=${res.reason}` : ''}`);
  for (const m of res.meshes) console.log(`  mesh ${m.url} → ${m.byteLength} bytes, glTF magic '${String.fromCharCode(m.glb[0], m.glb[1], m.glb[2], m.glb[3])}'`);
  for (const e of res.errors) console.log(`  err  ${e.url}: ${e.reason}`);
  if (!res.ok || res.meshes.length === 0) process.exit(1);
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
