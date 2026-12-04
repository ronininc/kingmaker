#!/usr/bin/env tsx
// Probe the 3D Tiles parser against REAL data (a Cesium sample tileset + b3dm). Usage:
//   npm run ... tools/probe-3dtiles.ts <tileset.json> <content.b3dm>
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { parseTileset, selectTilesForBbox, parseB3dm, tileContentKind } from '../server/src/runtime/three-d-tiles.js';
import { readGlbBounds } from '../server/src/runtime/asset-pack-acquisition.js';

const [tilesetPath, b3dmPath] = process.argv.slice(2);

const ts = parseTileset(readFileSync(tilesetPath, 'utf8'));
console.log('TILESET parsed:', !!ts, '| geometricError:', ts?.geometricError, '| root children:', ts?.root.children?.length ?? 0, '| root bv:', ts ? Object.keys(ts.root.boundingVolume) : []);
if (ts) {
  const world = { west: -180, south: -90, east: 180, north: 90 };
  for (const ge of [2, 0.5, 0.05, 0]) {
    const uris = selectTilesForBbox(ts, world, { maxGeometricError: ge }).map((s) => s.uri);
    console.log(`  LOD maxGeometricError=${ge} → ${uris.length} tile(s): ${uris.join(', ')}`);
  }
}

const raw = readFileSync(b3dmPath);
console.log('\nCONTENT kind:', tileContentKind(raw));
const b = parseB3dm(raw);
if (b) {
  const glbMagic = String.fromCharCode(b.glb[0], b.glb[1], b.glb[2], b.glb[3]);
  console.log('B3DM parsed | version:', b.version, '| byteLength:', b.byteLength, '| embedded glb:', b.glb.length, 'bytes | glb magic:', glbMagic, '| rtcCenter:', b.rtcCenter);
  const tmpGlb = join(dirname(b3dmPath), 'extracted-from-b3dm.glb');
  writeFileSync(tmpGlb, b.glb);
  console.log('  wrote extracted glb →', tmpGlb, '| POSITION bbox dims:', readGlbBounds(tmpGlb));
} else {
  console.log('B3DM parse FAILED');
}
