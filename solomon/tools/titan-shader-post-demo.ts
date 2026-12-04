#!/usr/bin/env tsx
// Prove task 1: shader-post wired INTO the real Titan lane (produceCityMedia → produceTitanMediaArtifact
// → Blender render → shader-post → graded artifact). Off by default; here we opt in.
import { initDb } from '../server/src/storage/db.js';
import { seedBaseShaderAssets } from '../server/src/runtime/shader-asset-seed.js';
import { assignBuildingAssets } from '../server/src/runtime/render-asset-placement.js';
import { produceCityMedia } from '../server/src/runtime/scene-media-producer.js';
import type { CityScene, CityBuilding } from '../server/src/runtime/geospatial-scene-adapter.js';

function rect(cx: number, cy: number, w: number, d: number): Array<[number, number]> {
  const hw = w / 2, hd = d / 2;
  return [[cx - hw, cy - hd], [cx + hw, cy - hd], [cx + hw, cy + hd], [cx - hw, cy + hd]];
}

async function main(): Promise<void> {
  initDb();
  seedBaseShaderAssets();
  const buildings: CityBuilding[] = [];
  let i = 0;
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    const cx = (c - 1) * 15, cy = (r - 1) * 15;
    const tall = (r === 1 && c === 1) || i % 4 === 0;
    buildings.push({ name: `b${i}`, footprint: rect(cx, cy, 6 + (i % 4), 6 + (i % 3)), height: tall ? 34 + (i % 3) * 8 : 8 + (i % 3) * 3, color: [0.7, 0.69, 0.66], metallic: 0.05, roughness: 0.7, measured: true });
    i++;
  }
  const city: CityScene = { buildings, roads: [], bounds: { minX: -32, minY: -32, maxX: 32, maxY: 32 }, measuredHeights: buildings.length, estimatedHeights: 0 };
  const placed = assignBuildingAssets(city).city;

  console.log('produceCityMedia with shaderPost: [grade, vignette, glow] @ standard …');
  const t0 = Date.now();
  const res = await produceCityMedia(placed, { shaderPost: { effects: ['fx-grade-teal-orange', 'fx-vignette', 'fx-glow'], quality: 'standard' }, provenance: 'demo:titan+shaderpost' });
  console.log(`status: ${res.productionStatus} · ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  if (res.artifact) console.log(`artifact: ${res.artifact.artifactPath}`);
  console.log(`renderEngine: ${res.artifact?.renderEngine}`);
  if (res.shaderPost) { console.log(`shaderPost → tier=${res.shaderPost.tier} applied=[${res.shaderPost.applied.join(', ')}]${res.shaderPost.reason ? ' reason=' + res.shaderPost.reason : ''}`); for (const s of res.shaderPost.skipped) console.log(`  skipped ${s.id}: ${s.reason}`); }
  else console.log('shaderPost: (not run)');
  if (res.productionStatus !== 'PRODUCED') process.exit(1);
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
