#!/usr/bin/env tsx
// 3D TILES PROOF — the key-independent parser. Deterministic, no network: a synthetic b3dm (a real glb
// wrapped in a b3dm container) is parsed back to the exact embedded glb + its RTC center; content-kind
// detection covers b3dm / direct-glTF / unsupported; a synthetic tileset is traversed with geographic
// region PRUNING and geometricError LOD selection; and the keyed Google source reports UNAVAILABLE with
// no key in the vault (parser ready regardless) — the honest gate.

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.SOLOMON_DATA_DIR = mkdtempSync(join(tmpdir(), 'three-d-tiles-'));

let n = 0;
function check(id: string, cond: boolean, detail: string): void { if (!cond) throw new Error(`${id} failed: ${detail}`); n += 1; console.log(`PASS ${id} ${detail}`); }

const DEG = Math.PI / 180;
function toRadRegion(w: number, s: number, e: number, nth: number): number[] { return [w * DEG, s * DEG, e * DEG, nth * DEG, 0, 60]; }

function minimalGlb(): Buffer {
  const json = JSON.stringify({ accessors: [{ min: [-1, -2, -3], max: [1, 4, 3] }], meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }] });
  let jsonBuf = Buffer.from(json, 'utf8');
  while (jsonBuf.length % 4 !== 0) jsonBuf = Buffer.concat([jsonBuf, Buffer.from(' ')]);
  const header = Buffer.alloc(12); header.writeUInt32LE(0x46546c67, 0); header.writeUInt32LE(2, 4); header.writeUInt32LE(12 + 8 + jsonBuf.length, 8);
  const chunkHdr = Buffer.alloc(8); chunkHdr.writeUInt32LE(jsonBuf.length, 0); chunkHdr.writeUInt32LE(0x4e4f534a, 4);
  return Buffer.concat([header, chunkHdr, jsonBuf]);
}

function wrapB3dm(glb: Buffer): Buffer {
  const ft = Buffer.from(JSON.stringify({ BATCH_LENGTH: 0, RTC_CENTER: [10, 20, 30] }), 'utf8');
  const header = Buffer.alloc(28);
  header.write('b3dm', 0, 'ascii');
  header.writeUInt32LE(1, 4);                       // version
  header.writeUInt32LE(28 + ft.length + glb.length, 8); // byteLength
  header.writeUInt32LE(ft.length, 12);              // featureTable JSON length
  header.writeUInt32LE(0, 16); header.writeUInt32LE(0, 20); header.writeUInt32LE(0, 24);
  return Buffer.concat([header, ft, glb]);
}

async function main(): Promise<void> {
  const { initDb } = await import('../../server/src/storage/db.js');
  initDb();
  const t = await import('../../server/src/runtime/three-d-tiles.js');
  const g = await import('../../server/src/runtime/google-3d-tiles.js');

  const glb = minimalGlb();
  const b3dm = wrapB3dm(glb);

  // ── 1. b3dm PARSE ────────────────────────────────────────────────────────────
  const parsed = t.parseB3dm(b3dm);
  check('B3DM-01', parsed !== null && parsed.version === 1, 'a b3dm parses (magic + version)');
  check('B3DM-02', !!parsed && Buffer.from(parsed.glb).equals(glb), 'the embedded .glb is extracted byte-for-byte');
  check('B3DM-03', !!parsed && Array.isArray(parsed.rtcCenter) && parsed.rtcCenter[0] === 10 && parsed.rtcCenter[2] === 30, 'RTC_CENTER is read from the feature table');
  check('B3DM-04', t.parseB3dm(Buffer.from('not a b3dm at all')) === null, 'a non-b3dm buffer is refused (null)');

  // ── 2. CONTENT KIND / GLB EXTRACTION ─────────────────────────────────────────
  check('CONTENT-01', t.tileContentKind(b3dm) === 'b3dm' && t.tileContentKind(glb) === 'gltf', 'content kind detects b3dm vs direct glTF');
  const pnts = Buffer.concat([Buffer.from('pnts', 'ascii'), Buffer.alloc(24)]);
  check('CONTENT-02', t.tileContentKind(pnts) === 'unsupported' && t.extractGlbFromTileContent(pnts) === null, 'an unsupported container (pnts) is refused, not guessed');
  check('CONTENT-03', !!t.extractGlbFromTileContent(b3dm) && Buffer.from(t.extractGlbFromTileContent(b3dm) as Uint8Array).equals(glb), 'extractGlbFromTileContent unwraps a b3dm to its glb');
  check('CONTENT-04', t.extractGlbFromTileContent(glb) === glb || Buffer.from(t.extractGlbFromTileContent(glb) as Uint8Array).equals(glb), 'direct glTF content passes through unchanged');

  // ── 3. TILESET TRAVERSAL (region prune + geometricError LOD) ─────────────────
  const tileset = t.parseTileset({
    asset: { version: '1.0' }, geometricError: 500,
    root: {
      boundingVolume: { region: toRadRegion(-112.10, 33.40, -112.00, 33.50) },
      geometricError: 500, refine: 'REPLACE', content: { uri: 'root.b3dm' },
      children: [
        { boundingVolume: { region: toRadRegion(-112.08, 33.42, -112.06, 33.44) }, geometricError: 8, content: { uri: 'inside.b3dm' } },
        { boundingVolume: { region: toRadRegion(-111.00, 34.00, -110.90, 34.10) }, geometricError: 8, content: { uri: 'outside.b3dm' } },
      ],
    },
  });
  check('TILESET-01', tileset !== null && tileset.root.children!.length === 2, 'a tileset parses to its root + children');
  check('TILESET-02', t.parseTileset({ asset: {} }) === null, 'a tileset with no valid root is refused');

  const bbox = { west: -112.09, south: 33.41, east: -112.05, north: 33.45 };
  const fine = t.selectTilesForBbox(tileset!, bbox, { maxGeometricError: 50 }).map((s) => s.uri);
  check('SELECT-01', fine.length === 1 && fine[0] === 'inside.b3dm', `fine LOD refines to the in-bbox child only (region prune drops the far tile), got ${JSON.stringify(fine)}`);
  const coarse = t.selectTilesForBbox(tileset!, bbox, { maxGeometricError: 1000 }).map((s) => s.uri);
  check('SELECT-02', coarse.length === 1 && coarse[0] === 'root.b3dm', `coarse LOD stops at the root tile (geometricError under threshold), got ${JSON.stringify(coarse)}`);

  // ── 4. KEYED GOOGLE GATE — no key ⇒ live unavailable, parser still ready ──────
  const status = g.google3dTilesLiveStatus();
  check('GATE-01', status.available === false && status.hasKey === false, 'with no vault key, live Google 3D Tiles is UNAVAILABLE');
  check('GATE-02', /parser is ready/i.test(status.reason) && status.rootUrlTemplate.startsWith('https://tile.googleapis.com'), 'the gate is honest: parser ready, real Google root URL template, no key interpolated');

  console.log(`\n3D TILES: ${n}/${n} passed — key-independent b3dm + tileset parser (region prune + LOD), keyed Google fetch honestly gated.`);
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
