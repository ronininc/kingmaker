#!/usr/bin/env tsx
// DEMO — prove the library→construction wire end-to-end: build a small city, stamp REAL library meshes
// onto its footprints (assignBuildingAssets, reading the acquired store), and render it through the
// Blender geo_city preset. The output PNG shows real Kenney buildings on the plots instead of prisms.

import { initDb } from '../server/src/storage/db.js';
import { assignBuildingAssets } from '../server/src/runtime/render-asset-placement.js';
import { produceCityMedia } from '../server/src/runtime/scene-media-producer.js';
import type { CityScene, CityBuilding, CityRoad } from '../server/src/runtime/geospatial-scene-adapter.js';

function rect(cx: number, cy: number, w: number, d: number): Array<[number, number]> {
  const hw = w / 2, hd = d / 2;
  return [[cx - hw, cy - hd], [cx + hw, cy - hd], [cx + hw, cy + hd], [cx - hw, cy + hd]];
}

async function main(): Promise<void> {
  initDb();

  const N = 3, gap = 15;
  const buildings: CityBuilding[] = [];
  let idx = 0;
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      const cx = (c - 1) * gap, cy = (r - 1) * gap;
      const w = 6 + ((idx * 3) % 5), d = 6 + ((idx * 2) % 4);
      const tall = (r === 1 && c === 1) || idx % 4 === 0;
      const height = tall ? 34 + (idx % 3) * 8 : 8 + (idx % 3) * 3;
      buildings.push({ name: `b${idx}`, footprint: rect(cx, cy, w, d), height, color: [0.7, 0.69, 0.66], metallic: 0.05, roughness: 0.7, measured: true });
      idx += 1;
    }
  }
  const roads: CityRoad[] = [
    { name: 'main', highway: 'primary', polyline: [[-32, 0], [32, 0]], widthUnits: 1.3 },
    { name: 'cross', highway: 'secondary', polyline: [[0, -32], [0, 32]], widthUnits: 1.0 },
  ];
  const city: CityScene = { buildings, roads, bounds: { minX: -32, minY: -32, maxX: 32, maxY: 32 }, measuredHeights: buildings.length, estimatedHeights: 0 };

  const { city: placed, assigned, poolSize } = assignBuildingAssets(city);
  console.log(`placed ${assigned}/${buildings.length} buildings from a pool of ${poolSize} real library meshes`);
  const distinct = new Set(placed.buildings.map((b) => b.assetPath));
  console.log(`distinct meshes used: ${distinct.size}`);

  const res = await produceCityMedia(placed, { width: 1600, height: 900, provenance: 'demo:real-library-meshes' });
  console.log(`status: ${res.productionStatus}`);
  if (res.artifact) console.log(`artifact: ${res.artifact.artifactPath}`);
  if (res.failureReason) console.log(`reason: ${res.failureReason}`);
  if (res.productionStatus !== 'PRODUCED') process.exit(1);
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
