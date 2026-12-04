#!/usr/bin/env tsx
// Demo: the DIMOS room map rendered with REAL library furniture meshes (not styled boxes). Simulate a
// multi-pose walk-through → fuse to landmarks → assignLandmarkAssets resolves each class to a real
// Kenney Furniture Kit mesh (honest box fallback for any unserved class) → render_placement.py imports
// and places them. Proves #4 landmarks end at real, recognisable furniture.
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { initDb } from '../server/src/storage/db.js';
import { openSpatialMemory, type Vec3 } from '../server/src/runtime/dimos-spatial-memory.js';
import { assignLandmarkAssets, writePlacementSpec } from '../server/src/runtime/world-render-bridges.js';
import { resolveBlenderBin } from '../server/src/runtime/render-asset-authoring.js';

const ROOM: Array<{ label: string; x: number; y: number }> = [
  { label: 'table', x: 0, y: 0 },
  { label: 'chair', x: 1.3, y: 0 }, { label: 'chair', x: -1.3, y: 0 },
  { label: 'chair', x: 0, y: 1.3 }, { label: 'chair', x: 0, y: -1.3 },
  { label: 'sofa', x: -3.2, y: 2.6 },
  { label: 'desk', x: 3.2, y: -2.4 },
  { label: 'cabinet', x: -4.2, y: -0.5 },
  { label: 'lamp', x: 2.6, y: 2.6 },
  { label: 'plant', x: 3.6, y: 3.6 }, { label: 'plant', x: -3.8, y: -3.2 },
];
const POSES: Vec3[] = [[6, 6, 1.5], [-6, 6, 1.5], [-6, -6, 1.5], [6, -6, 1.5]];

async function main(): Promise<void> {
  initDb();
  const mem = openSpatialMemory('demo-real-room', { persist: false });
  let s = 424242;
  const jit = (): number => { s = (s * 1103515245 + 12345) & 0x7fffffff; return ((s / 0x7fffffff) - 0.5) * 0.3; };
  POSES.forEach((camPos, i) => {
    mem.integrate({ pose: { position: camPos, t: 100 + i }, detections: ROOM.map((f) => ({ label: f.label, position: [f.x + jit(), f.y + jit(), 0.1] as Vec3, confidence: 0.6 })) });
  });

  const landmarks = mem.all();
  const { items, assigned, total } = assignLandmarkAssets(landmarks);
  console.log(`${landmarks.length} landmarks → ${assigned}/${total} placed as REAL library meshes (${total - assigned} box fallback)`);
  const realByClass = new Map<string, number>();
  for (const it of items) if (it.assetPath) realByClass.set(it.name.split(':')[0], (realByClass.get(it.name.split(':')[0]) ?? 0) + 1);
  console.log('real meshes by class:', JSON.stringify(Object.fromEntries(realByClass)));

  const specPath = join(process.cwd(), 'data', 'render-assets', 'dimos-placement.json');
  writePlacementSpec(items, specPath);

  const blender = resolveBlenderBin();
  if (!blender) { console.log('Blender not found — spec written but not rendered:', specPath); return; }
  const outDir = join(process.cwd(), 'data', 'evidence-screenshots');
  mkdirSync(outDir, { recursive: true });
  const output = join(outDir, 'dimos-real-furniture.png');
  const script = join(process.cwd(), 'server', 'voice-sidecar', 'render_placement.py');
  const run = spawnSync(blender, ['--background', '--factory-startup', '--python', script, '--', '--spec', specPath, '--output', output], { encoding: 'utf8', timeout: 240_000 });
  const marker = /SOLOMON_PLACEMENT real=(\d+) box=(\d+)/.exec(String(run.stdout ?? ''));
  if (run.status === 0) console.log(`rendered → ${output}${marker ? ` (${marker[0]})` : ''}`);
  else { console.log(`render failed (exit ${run.status}): ${String(run.stderr ?? '').slice(0, 300)}`); process.exit(1); }
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
