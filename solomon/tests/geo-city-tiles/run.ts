#!/usr/bin/env tsx
// GEO_CITY + 3D-TILES CO-REGISTRATION PROOF — the wire that puts streamed photogrammetry tiles in the
// SAME frame as the OSM footprints. Deterministic. The invariant: a building footprint at lon/lat P
// (projected real-metre about origin O) and a 3D-Tiles tile whose ECEF is geodeticToEcef(P), recentered
// about geodeticToEcef(O), land at the SAME local (east, north). Plus: real-metre mode is 1 unit/metre
// and exposes the origin; cityTilesFromStreamed emits a placement matrix per tile.

let n = 0;
function check(id: string, cond: boolean, detail: string): void { if (!cond) throw new Error(`${id} failed: ${detail}`); n += 1; console.log(`PASS ${id} ${detail}`); }

const DEG = Math.PI / 180;
function squareBuilding(lon: number, lat: number, halfDeg: number, name: string) {
  const ring = [[lon - halfDeg, lat - halfDeg], [lon + halfDeg, lat - halfDeg], [lon + halfDeg, lat + halfDeg], [lon - halfDeg, lat + halfDeg], [lon - halfDeg, lat - halfDeg]];
  return { type: 'Feature', geometry: { type: 'Polygon', coordinates: [ring] }, properties: { name, building: 'yes', heightMeters: 20, heightSource: 'measured' } };
}
// bbox centre — robust to the ring's duplicated closing vertex (a plain average would skew to it).
const centroid = (fp: Array<[number, number]>): [number, number] => {
  const xs = fp.map((p) => p[0]), ys = fp.map((p) => p[1]);
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
};

async function main(): Promise<void> {
  const adapter = await import('../../server/src/runtime/geospatial-scene-adapter.js');
  const tf = await import('../../server/src/runtime/three-d-tiles-transform.js');
  const bridges = await import('../../server/src/runtime/world-render-bridges.js');

  const O = { lat: 39.9, lon: -75.6 };            // origin (near the Cesium sample's ECEF location)
  const eastM = 100;                               // put a second building ~100 m east
  const dLon = eastM / (111320 * Math.cos(O.lat * DEG));
  const P = { lat: O.lat, lon: O.lon + dLon };

  const buildings = { type: 'FeatureCollection', features: [squareBuilding(O.lon, O.lat, 0.00005, 'origin-bldg'), squareBuilding(P.lon, P.lat, 0.00005, 'east-bldg')] };
  const city = adapter.cityFromLayers({ buildings: buildings as never }, { realMetres: true, originLonLat: O });

  check('REALM-01', city.unitsPerMeter === 1 && !!city.origin && Math.abs(city.origin.lon - O.lon) < 1e-9, 'real-metre mode: 1 unit/metre, origin exposed = the given origin');
  const eastBldg = city.buildings.find((b) => b.name === 'east-bldg')!;
  const ec = centroid(eastBldg.footprint);
  check('REALM-02', Math.abs(ec[0] - 100) < 1 && Math.abs(ec[1]) < 1, `the east building's footprint sits ~100 m east, 0 north, got (${ec[0].toFixed(2)}, ${ec[1].toFixed(2)})`);

  // A 3D-Tiles tile at ECEF(P), recentered about ECEF(O), must land at the SAME local spot.
  const ecefP = tf.geodeticToEcef(P.lat * DEG, P.lon * DEG);
  const ecefO = tf.geodeticToEcef(O.lat * DEG, O.lon * DEG);
  const rec = tf.recenterTiles([{ worldTransform: tf.translationMat4(ecefP), rtcCenter: null }], { originEcef: ecefO });
  const tileLocal = tf.transformPoint(rec.placements[0].localMatrix, [0, 0, 0]);
  check('COREG-01', Math.abs(tileLocal[0] - ec[0]) < 2 && Math.abs(tileLocal[1] - ec[1]) < 2, `the tile at the same lon/lat co-registers with the footprint (Δ<2 m), tile=(${tileLocal[0].toFixed(2)}, ${tileLocal[1].toFixed(2)}) footprint=(${ec[0].toFixed(2)}, ${ec[1].toFixed(2)})`);
  check('COREG-02', Math.abs(tileLocal[2]) < 1, 'the tile sits on the local ground plane (up ≈ 0)');

  // cityTilesFromStreamed emits a per-tile placement matrix, recentered on the CITY origin.
  const fakeMesh = { url: 'https://ex/east.b3dm', geometricError: 0, glb: new Uint8Array(Buffer.from('glTF' + 'x'.repeat(20))), byteLength: 24, worldTransform: tf.translationMat4(ecefP), rtcCenter: null };
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'geo-tiles-'));
  const out = bridges.cityTilesFromStreamed([fakeMesh as never], city, dir);
  check('WIRE-01', out.tiles.length === 1 && Array.isArray(out.tiles[0].matrix) && out.tiles[0].matrix!.length === 16, 'cityTilesFromStreamed emits a 16-float placement matrix per tile');
  const wiredLocal = tf.transformPoint(out.tiles[0].matrix as number[], [0, 0, 0]);
  check('WIRE-02', Math.abs(wiredLocal[0] - ec[0]) < 2 && Math.abs(wiredLocal[1] - ec[1]) < 2, 'the wired tile matrix co-registers with the footprint about the city origin');

  console.log(`\nGEO_CITY + 3D-TILES: ${n}/${n} passed — footprints + photogrammetry tiles co-register in one real-metre frame.`);
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
