#!/usr/bin/env tsx
// DIMOS SPATIAL MEMORY PROOF — the room-scale, camera-independent local map. Deterministic, no sensor.
// Centrepiece: three observations of the SAME object from THREE different poses converge to ONE
// landmark (camera-independence). Plus: label-aware association, spatial near/inBox queries, room-scale
// streaming eviction, a durable + namespaced persistence round-trip, and the honest config-held SLAM gate.

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.SOLOMON_DATA_DIR = mkdtempSync(join(tmpdir(), 'dimos-'));
delete process.env.SOLOMON_SLAM_SENSOR;

let n = 0;
function check(id: string, cond: boolean, detail: string): void { if (!cond) throw new Error(`${id} failed: ${detail}`); n += 1; console.log(`PASS ${id} ${detail}`); }

type Vec3 = [number, number, number];
function obs(t: number, camPos: Vec3, dets: Array<{ label: string; position: Vec3; confidence?: number }>) {
  return { pose: { position: camPos, t }, detections: dets };
}

async function main(): Promise<void> {
  const { initDb } = await import('../../server/src/storage/db.js');
  initDb();
  const d = await import('../../server/src/runtime/dimos-spatial-memory.js');

  // ── 1. CAMERA-INDEPENDENCE — 3 poses see the same chair → ONE landmark ───────
  const mem = d.openSpatialMemory('room-A', { persist: false });
  mem.integrate(obs(10, [0, 0, 0], [{ label: 'chair', position: [1.0, 1.0, 0], confidence: 0.6 }]));
  mem.integrate(obs(20, [5, 0, 0], [{ label: 'chair', position: [1.1, 0.9, 0], confidence: 0.6 }]));
  mem.integrate(obs(30, [0, 5, 0], [{ label: 'chair', position: [0.95, 1.05, 0], confidence: 0.6 }]));
  const chairs = mem.all().filter((l) => l.label === 'chair');
  check('CAMIND-01', chairs.length === 1, `three poses of one chair fuse to a single landmark, got ${chairs.length}`);
  check('CAMIND-02', chairs[0].observationCount === 3, `the landmark carries all 3 observations, got ${chairs[0].observationCount}`);
  check('CAMIND-03', Math.abs(chairs[0].position[0] - 1.016) < 0.05 && Math.abs(chairs[0].position[1] - 0.983) < 0.05, `its position is the running mean of the three sightings, got ${JSON.stringify(chairs[0].position.map((v) => +v.toFixed(3)))}`);
  check('CAMIND-04', chairs[0].confidence > 0.6, `weak repeat sightings reinforce confidence (noisy-OR), got ${chairs[0].confidence.toFixed(3)}`);

  // ── 2. ASSOCIATION IS LABEL-AWARE + DISTANCE-BOUNDED ─────────────────────────
  mem.integrate(obs(40, [0, 0, 0], [{ label: 'table', position: [1.0, 1.0, 0] }]));      // same spot, other class
  mem.integrate(obs(50, [0, 0, 0], [{ label: 'chair', position: [8.0, 8.0, 0] }]));      // far chair
  check('ASSOC-01', mem.all().filter((l) => l.label === 'table').length === 1 && mem.all().filter((l) => l.label === 'chair').length === 2, 'a different class at the same spot is a NEW landmark; a far chair is a second chair (label + radius bounded)');

  // ── 3. SPATIAL QUERIES ───────────────────────────────────────────────────────
  const near = mem.near([1, 1, 0], 1.0).map((l) => l.label).sort();
  check('QUERY-01', near.length === 2 && near[0] === 'chair' && near[1] === 'table', `near([1,1,0],1m) returns the chair + table at that spot, not the far chair, got ${JSON.stringify(near)}`);
  const box = { min: [-1, -1, -1] as Vec3, max: [3, 3, 1] as Vec3 };
  check('QUERY-02', mem.inBox(box).length === 2, `inBox around the origin holds 2 landmarks (the far chair at (8,8) is outside), got ${mem.inBox(box).length}`);

  // ── 4. ROOM-SCALE STREAMING — evict the active set outside a region ──────────
  const evicted = mem.evictOutsideBox(box);
  check('STREAM-01', evicted === 1 && mem.all().length === 2, `evictOutsideBox drops the out-of-region chair from the active map, got evicted=${evicted} remaining=${mem.all().length}`);

  // ── 5. PERSISTENCE round-trip + NAMESPACE isolation ──────────────────────────
  const p1 = d.openSpatialMemory('site-42', { persist: true });
  p1.integrate(obs(100, [0, 0, 0], [{ label: 'door', position: [2, 0, 0], confidence: 0.7 }]));
  p1.integrate(obs(110, [1, 0, 0], [{ label: 'door', position: [2.05, 0.02, 0], confidence: 0.7 }]));
  const reopened = d.openSpatialMemory('site-42', { persist: true });
  const doors = reopened.all().filter((l) => l.label === 'door');
  check('PERSIST-01', doors.length === 1 && doors[0].observationCount === 2, `a reopened space hydrates the durable landmark with its fused history, got ${JSON.stringify(doors.map((l) => l.observationCount))}`);
  const otherSpace = d.openSpatialMemory('site-99', { persist: true });
  check('PERSIST-02', otherSpace.all().length === 0, 'a different space sees none of site-42\'s landmarks (namespaced, no cross-contamination)');

  // ── 6. SLAM SENSOR GATE — honest config-hold, no faked point cloud ───────────
  const held = d.resolveSlamSource({} as NodeJS.ProcessEnv);
  check('SLAM-01', held.available === false && held.code === 'CONFIG_HOLD' && /no synthetic point cloud/i.test(held.reason), 'with no sensor configured, the SLAM source is honestly config-held');
  const ready = d.resolveSlamSource({ SOLOMON_SLAM_SENSOR: 'realsense-d435' } as unknown as NodeJS.ProcessEnv);
  check('SLAM-02', ready.available === true && ready.code === 'READY', 'a configured sensor resolves READY (its observations flow into the same map)');

  console.log(`\nDIMOS SPATIAL MEMORY: ${n}/${n} passed — camera-independent room-scale map: fuse, query, stream, persist (namespaced), sensor honestly gated.`);
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
