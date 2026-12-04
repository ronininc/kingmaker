#!/usr/bin/env tsx
// DEMO — the DIMOS camera-independent map, made visible. Simulate a walk-through of a synthetic room:
// four camera poses each detect the same furniture with per-frame jitter. Integrating those noisy
// multi-pose observations yields ONE clean landmark per object (camera-independence), which we render
// as a 3D map through the Blender scene lane. 40 noisy detections in → 10 crisp landmarks out.

import { initDb } from '../server/src/storage/db.js';
import { openSpatialMemory, type Vec3 } from '../server/src/runtime/dimos-spatial-memory.js';
import { produceSceneMedia } from '../server/src/runtime/scene-media-producer.js';
import { sceneObjectsFromLandmarks } from '../server/src/runtime/world-render-bridges.js';

// The demo simulates detections; the render styling now lives in the reusable DIMOS→render bridge.
const KIND: Record<string, { scale: [number, number, number] }> = {
  table: { scale: [1.4, 0.9, 0.38] }, chair: { scale: [0.45, 0.45, 0.5] }, sofa: { scale: [2.1, 0.9, 0.42] },
  desk: { scale: [1.5, 0.8, 0.4] }, door: { scale: [0.16, 1.0, 1.05] }, plant: { scale: [0.5, 0.5, 0.75] },
};

// Ground-truth furniture in an ~8×8 m room (x, y at floor).
const ROOM: Array<{ label: string; x: number; y: number }> = [
  { label: 'table', x: 0, y: 0 },
  { label: 'chair', x: 1.3, y: 0 }, { label: 'chair', x: -1.3, y: 0 },
  { label: 'chair', x: 0, y: 1.3 }, { label: 'chair', x: 0, y: -1.3 },
  { label: 'sofa', x: -3, y: 2.4 },
  { label: 'desk', x: 3, y: -2.2 },
  { label: 'door', x: 0, y: -4 },
  { label: 'plant', x: 3.4, y: 3.4 },
  { label: 'plant', x: -3.6, y: -3.2 },
];
const POSES: Vec3[] = [[5, 5, 1.5], [-5, 5, 1.5], [-5, -5, 1.5], [5, -5, 1.5]];

async function main(): Promise<void> {
  initDb();
  const mem = openSpatialMemory('demo-room', { persist: false });

  // Deterministic jitter (seeded LCG), ±0.15 m — well inside the 0.5 m association radius.
  let s = 987654321;
  const jit = (): number => { s = (s * 1103515245 + 12345) & 0x7fffffff; return ((s / 0x7fffffff) - 0.5) * 0.3; };

  let detections = 0;
  POSES.forEach((camPos, i) => {
    const dets = ROOM.map((f) => {
      const sz = KIND[f.label].scale[2];
      detections += 1;
      return { label: f.label, position: [f.x + jit(), f.y + jit(), sz] as Vec3, confidence: 0.55 };
    });
    mem.integrate({ pose: { position: camPos, t: 100 + i }, detections: dets });
  });

  const landmarks = mem.all();
  console.log(`${detections} noisy detections across ${POSES.length} poses → ${landmarks.length} fused landmarks`);
  const perObs = landmarks.map((l) => l.observationCount);
  console.log(`observations per landmark: min ${Math.min(...perObs)}, max ${Math.max(...perObs)} (each object seen from every pose)`);

  // Feed the DIMOS map through the reusable render bridge (label styling + ground-set lives there).
  const objects = sceneObjectsFromLandmarks(landmarks);

  const res = await produceSceneMedia({ subject: 'DIMOS room map', format: 'image' } as never, { objects, width: 1600, height: 900, provenance: 'DIMOS camera-independent map' });
  console.log(`status: ${res.productionStatus}`);
  if (res.artifact) console.log(`artifact: ${res.artifact.artifactPath}`);
  if (res.failureReason) console.log(`reason: ${res.failureReason}`);
  if (res.productionStatus !== 'PRODUCED') process.exit(1);
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
