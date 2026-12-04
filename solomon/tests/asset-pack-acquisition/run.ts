#!/usr/bin/env tsx
// ASSET PACK ACQUISITION PROOF — the CC0 pack ingestion mechanism (Kenney/Quaternius). Deterministic,
// no network: a synthetic extracted pack dir is ingested and its meshes register as 'acquired' with
// the pack's licence. LICENCE-GATED: a non-CC0/commercial-clean licence is refused (never registered).

import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.SOLOMON_DATA_DIR = mkdtempSync(join(tmpdir(), 'asset-pack-'));

let n = 0;
function check(id: string, cond: boolean, detail: string): void { if (!cond) throw new Error(`${id} failed: ${detail}`); n += 1; console.log(`PASS ${id} ${detail}`); }

async function main(): Promise<void> {
  const { initDb } = await import('../../server/src/storage/db.js');
  initDb();
  const store = await import('../../server/src/runtime/render-asset-store.js');
  const acq = await import('../../server/src/runtime/asset-pack-acquisition.js');

  // ── 1. SOURCES CATALOG ───────────────────────────────────────────────────────
  check('SRC-01', acq.CC0_ASSET_PACK_SOURCES.length >= 4 && acq.CC0_ASSET_PACK_SOURCES.every((s) => /CC0/i.test(s.license)), 'CC0 asset-pack sources (Kenney/Quaternius) are declared, all CC0');
  check('SRC-02', acq.resolveAssetPackSource('kenney-city-kit')?.license === 'CC0-1.0' && acq.resolveAssetPackSource('nope') === null, 'a source resolves to its recorded licence; an unknown id → null');

  // ── 2. INGEST an extracted pack dir → registered 'acquired' ─────────────────
  const packDir = mkdtempSync(join(tmpdir(), 'pack-extracted-'));
  writeFileSync(join(packDir, 'building-a.glb'), Buffer.from('glTF-fake-a')); // a real pack has real meshes;
  writeFileSync(join(packDir, 'building-b.glb'), Buffer.from('glTF-fake-b')); // ingestion just needs the files.
  mkdirSync(join(packDir, 'sub'));
  writeFileSync(join(packDir, 'sub', 'building-c.gltf'), Buffer.from('gltf-fake-c'));

  const r = acq.ingestAssetPackDir(packDir, { source: 'kenney-city-kit', category: 'building', tagPrefix: 'kenney-city' });
  check('INGEST-01', r.ok === true && r.ingested.length === 3 && r.license === 'CC0-1.0', `ingests all 3 meshes (incl. nested) with the CC0 licence, got ${r.ingested.length}`);
  const first = store.getAsset(r.ingested[0].id);
  check('INGEST-02', first?.provenance === 'acquired' && (first?.format === 'glb' || first?.format === 'gltf') && first?.license === 'CC0-1.0' && first?.category === 'building', 'an ingested mesh is registered acquired, CC0, in its category');
  check('INGEST-03', acq.ingestAssetPackDir(packDir, { source: 'kenney-city-kit', category: 'building', limit: 1 }).ingested.length === 1, 'a limit bounds how many are ingested');

  // ── 3. LICENCE GATE ─────────────────────────────────────────────────────────
  check('GATE-01', acq.ingestAssetPackDir(packDir, { license: 'GPL-3.0', category: 'building' }).ok === false, 'a non-CC0/commercial-clean licence is REFUSED — nothing registered without a permissive licence');
  check('GATE-02', acq.ingestAssetPackDir('/nonexistent-pack', { source: 'kenney-city-kit', category: 'building' }).ok === false, 'a missing pack directory is refused honestly');

  // ── 4. PER-FILE CLASSIFY — a mixed kit files street-detail apart from buildings ─
  check('CLASSIFY-00', acq.classifyKenneyCityMesh('detail-awning-wide') === 'streetfurniture' && acq.classifyKenneyCityMesh('building-skyscraper-a') === 'building' && acq.classifyKenneyCityMesh('low-detail-building-c') === 'building', 'the Kenney classifier: awning/overhang/parasol → streetfurniture, every *building* → building');
  const mixed = mkdtempSync(join(tmpdir(), 'pack-mixed-'));
  writeFileSync(join(mixed, 'building-a.glb'), Buffer.from('glTF-fake-bldg'));
  writeFileSync(join(mixed, 'detail-awning.glb'), Buffer.from('glTF-fake-awn'));
  const cres = acq.ingestAssetPackDir(mixed, { source: 'kenney-city-kit', category: 'building', classify: acq.classifyKenneyCityMesh, tagPrefix: 'kc' });
  check('CLASSIFY-01', cres.ok === true && store.getAsset('kc--building-a')?.category === 'building', 'a building-* mesh files under building');
  check('CLASSIFY-02', store.getAsset('kc--detail-awning')?.category === 'streetfurniture', 'a detail-awning mesh files under streetfurniture — never in the building pool a footprint draws from');

  // ── 5. GLB BOUNDS — dims read from POSITION accessor min/max, no Blender ──────
  const json = JSON.stringify({ accessors: [{ min: [-1, -2, -3], max: [1, 4, 3] }], meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }] });
  let jsonBuf = Buffer.from(json, 'utf8');
  while (jsonBuf.length % 4 !== 0) jsonBuf = Buffer.concat([jsonBuf, Buffer.from(' ')]);
  const header = Buffer.alloc(12); header.writeUInt32LE(0x46546c67, 0); header.writeUInt32LE(2, 4); header.writeUInt32LE(12 + 8 + jsonBuf.length, 8);
  const chunkHdr = Buffer.alloc(8); chunkHdr.writeUInt32LE(jsonBuf.length, 0); chunkHdr.writeUInt32LE(0x4e4f534a, 4);
  const glbPath = join(mixed, 'shaped.glb');
  writeFileSync(glbPath, Buffer.concat([header, chunkHdr, jsonBuf]));
  const dims = acq.readGlbBounds(glbPath);
  check('BOUNDS-01', !!dims && dims[0] === 2 && dims[1] === 6 && dims[2] === 6, `reads bbox dims [2,6,6] from a glb's POSITION accessor, got ${JSON.stringify(dims)}`);
  check('BOUNDS-02', acq.readGlbBounds(join(mixed, 'building-a.glb')) === null, 'a non-glTF file yields null dims (never a fabricated size)');

  console.log(`\nASSET PACK ACQUISITION: ${n}/${n} passed — CC0 packs ingest as 'acquired', licence-gated, per-file classified, dims-read.`);
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
