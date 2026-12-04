#!/usr/bin/env tsx
// Live demo: stream an OPEN 3D-Tiles tileset through the governed egress lane, write its meshes via the
// render bridge, and RENDER them through the Blender glb-import lane. Proves #3 ends at pixels.
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { streamTilesForBbox } from '../server/src/runtime/three-d-tiles-fetch.js';
import { writeStreamedTilesToDisk } from '../server/src/runtime/world-render-bridges.js';
import { resolveBlenderBin } from '../server/src/runtime/render-asset-authoring.js';

async function main(): Promise<void> {
  const rootUrl = process.argv[2] ?? 'https://raw.githubusercontent.com/CesiumGS/3d-tiles-samples/main/1.0/TilesetWithDiscreteLOD/tileset.json';
  const maxGE = Number(process.argv[3] ?? '0.5');
  console.log(`streaming ${rootUrl} @ maxGeometricError=${maxGE}`);
  const res = await streamTilesForBbox(rootUrl, { west: -180, south: -90, east: 180, north: 90 }, { maxGeometricError: maxGE, maxTiles: 8 });
  console.log(`ok=${res.ok} selected=${res.selected} meshes=${res.meshes.length} errors=${res.errors.length}${res.reason ? ` reason=${res.reason}` : ''}`);
  if (!res.ok || res.meshes.length === 0) { for (const e of res.errors) console.log(`  err ${e.url}: ${e.reason}`); process.exit(1); }

  const workDir = join(process.cwd(), 'data', 'render-assets', 'streamed-tiles');
  const written = writeStreamedTilesToDisk(res.meshes, workDir);
  written.forEach((w) => console.log(`  wrote ${w.path} (${w.byteLength} bytes)`));

  const blender = resolveBlenderBin();
  if (!blender) { console.log('Blender not found — meshes written but not rendered.'); return; }
  const outDir = join(process.cwd(), 'data', 'evidence-screenshots');
  mkdirSync(outDir, { recursive: true });
  const output = join(outDir, 'streamed-tiles-preview.png');
  const script = join(process.cwd(), 'server', 'voice-sidecar', 'render_glb_preview.py');
  const inputArgs = written.flatMap((w) => ['--input', w.path]);
  const run = spawnSync(blender, ['--background', '--factory-startup', '--python', script, '--', ...inputArgs, '--output', output], { encoding: 'utf8', timeout: 180_000 });
  if (run.status === 0) console.log(`rendered → ${output}`);
  else { console.log(`render failed (exit ${run.status}): ${String(run.stderr ?? '').slice(0, 300)}`); process.exit(1); }
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
