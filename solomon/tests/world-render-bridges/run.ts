#!/usr/bin/env tsx
// WORLD RENDER BRIDGES PROOF — the two seams that carry #3 (live 3D-Tiles) and #4 (DIMOS map) into the
// render lane. Deterministic, no Blender, no network: DIMOS landmarks map to styled render primitives
// (label colour/scale, ground-set, confidence-filtered, unknown-label fallback), and streamed tile
// bytes write to real files (empty payloads skipped).

import { mkdtempSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.SOLOMON_DATA_DIR = mkdtempSync(join(tmpdir(), 'render-bridges-'));

let n = 0;
function check(id: string, cond: boolean, detail: string): void { if (!cond) throw new Error(`${id} failed: ${detail}`); n += 1; console.log(`PASS ${id} ${detail}`); }

type Vec3 = [number, number, number];
function landmark(id: string, label: string, position: Vec3, confidence = 0.9): {
  id: string; label: string; position: Vec3; extent: null; confidence: number; observationCount: number; firstSeen: number; lastSeen: number;
} {
  return { id, label, position, extent: null, confidence, observationCount: 3, firstSeen: 0, lastSeen: 1 };
}

async function main(): Promise<void> {
  const b = await import('../../server/src/runtime/world-render-bridges.js');

  // ── 1. DIMOS landmarks → render primitives ───────────────────────────────────
  const landmarks = [
    landmark('room-l0', 'chair', [1, 2, 0.1]),
    landmark('room-l1', 'table', [0, 0, 0.1]),
    landmark('room-l2', 'sasquatch', [3, 3, 0.1]), // unknown label → default style
    landmark('room-l3', 'plant', [5, 5, 0.1], 0.2), // low confidence
  ];
  const objs = b.sceneObjectsFromLandmarks(landmarks as never);
  check('DIMOS-01', objs.length === 4 && objs.every((o) => o.kind === 'cube'), `one primitive per landmark, got ${objs.length}`);
  const chair = objs.find((o) => o.name.startsWith('chair:'))!;
  check('DIMOS-02', chair.color[2] > chair.color[0] && chair.position[0] === 1 && chair.position[1] === 2, 'chair keeps its position and gets its (bluish) label colour');
  check('DIMOS-03', chair.position[2] >= chair.scale[2], 'the box is set on the ground (centre z ≥ half-height), never sunk');
  const unknown = objs.find((o) => o.name.startsWith('sasquatch:'))!;
  check('DIMOS-04', Math.abs(unknown.color[0] - unknown.color[2]) < 0.05, 'an unknown label falls back to a neutral grey cube (never dropped)');
  const filtered = b.sceneObjectsFromLandmarks(landmarks as never, { minConfidence: 0.5 });
  check('DIMOS-05', filtered.length === 3 && !filtered.some((o) => o.name.startsWith('plant:')), 'minConfidence drops the low-confidence landmark');

  // ── 2. Streamed 3D-Tiles meshes → files on disk ─────────────────────────────
  const dir = mkdtempSync(join(tmpdir(), 'tiles-render-'));
  const glbA = new Uint8Array(Buffer.from('glTF' + 'A'.repeat(40)));
  const glbB = new Uint8Array(Buffer.from('glTF' + 'B'.repeat(80)));
  const meshes = [
    { url: 'https://ex.test/a/dragon_medium.b3dm', geometricError: 0.5, glb: glbA, byteLength: glbA.length },
    { url: 'https://ex.test/a/near.b3dm', geometricError: 0.5, glb: glbB, byteLength: glbB.length },
    { url: 'https://ex.test/a/empty.b3dm', geometricError: 0.5, glb: new Uint8Array(0), byteLength: 0 }, // skipped
  ];
  const written = b.writeStreamedTilesToDisk(meshes as never, dir);
  check('TILES-01', written.length === 2, `two non-empty meshes written, the empty one skipped, got ${written.length}`);
  check('TILES-02', written.every((w) => existsSync(w.path) && statSync(w.path).size === w.byteLength), 'each file exists on disk with the reported byte length');
  check('TILES-03', /dragon_medium/.test(written[0].path) && written[0].path.endsWith('.glb'), 'the filename carries the source stem and a .glb extension');
  check('TILES-04', b.writeStreamedTilesToDisk([] as never, dir).length === 0, 'no meshes ⇒ nothing written (honest empty result)');

  // ── 3. DIMOS landmarks → REAL library meshes (upgrade), honest fallback ──────
  const { initDb } = await import('../../server/src/storage/db.js');
  initDb();
  const store = await import('../../server/src/runtime/render-asset-store.js');
  for (const nm of ['chair', 'chairDesk', 'table', 'tableRound', 'loungeSofa']) {
    store.registerAsset({ id: `kenney-furniture--${nm.toLowerCase()}`, category: 'furniture', name: nm, format: 'glb', sourcePath: `/tmp/furniture/${nm}.glb`, provenance: 'acquired', license: 'CC0-1.0', tags: ['furniture', 'cc0'] });
  }
  const roomLandmarks = [
    landmark('r0', 'chair', [1, 0, 0.1]),
    landmark('r1', 'table', [0, 0, 0.1]),
    landmark('r2', 'sofa', [-2, 1, 0.1]),
    landmark('r3', 'kettle', [3, 3, 0.1]), // no library class → fallback box
  ];
  const asg = b.assignLandmarkAssets(roomLandmarks as never);
  const byName = (label: string) => asg.items.find((it) => it.name.startsWith(`${label}:`))!;
  check('ASSIGN-01', asg.assigned === 3 && asg.total === 4, `3 of 4 landmarks got a real mesh (kettle has no class), got assigned=${asg.assigned}`);
  check('ASSIGN-02', /furniture\/(chair|chairDesk)\.glb$/i.test(byName('chair').assetPath ?? '') && /furniture\/table/i.test(byName('table').assetPath ?? '') && /loungeSofa/i.test(byName('sofa').assetPath ?? ''), 'each class resolves to a name-matched real mesh (chair→chair, table→table, sofa→loungeSofa)');
  check('ASSIGN-03', byName('kettle').assetPath === undefined && Array.isArray(byName('kettle').color), 'an unserved class keeps a coloured primitive box (honest fallback)');
  const asg2 = b.assignLandmarkAssets(roomLandmarks as never);
  check('ASSIGN-04', asg.items.map((i) => i.assetPath ?? i.color!.join(',')).join('|') === asg2.items.map((i) => i.assetPath ?? i.color!.join(',')).join('|'), 'selection is deterministic across calls');

  console.log(`\nWORLD RENDER BRIDGES: ${n}/${n} passed — DIMOS→primitives, DIMOS→real meshes (fallback-safe), streamed 3D-Tiles→glb files.`);
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
