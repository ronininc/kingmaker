#!/usr/bin/env tsx
// Live demo: geo_city rendering CONSTRUCTED footprint buildings AND streamed photogrammetry 3D-Tiles in
// ONE co-registered real-metre frame. Streams a real Cesium tileset, derives its origin, builds OSM-style
// footprints around that origin, co-registers the tiles onto it, and renders both together.
import { initDb } from '../server/src/storage/db.js';
import { streamTilesForBbox } from '../server/src/runtime/three-d-tiles-fetch.js';
import { recenterTiles } from '../server/src/runtime/three-d-tiles-transform.js';
import { cityFromLayers } from '../server/src/runtime/geospatial-scene-adapter.js';
import { assignBuildingAssets } from '../server/src/runtime/render-asset-placement.js';
import { cityTilesFromStreamed } from '../server/src/runtime/world-render-bridges.js';
import { produceCityMedia } from '../server/src/runtime/scene-media-producer.js';
import { join } from 'node:path';

const DEG = Math.PI / 180;

function ringAround(lonC: number, latC: number, eastM: number, northM: number, halfM: number) {
  const mPerLon = 111320 * Math.cos(latC * DEG), mPerLat = 111320;
  const lon = lonC + eastM / mPerLon, lat = latC + northM / mPerLat;
  const hLon = halfM / mPerLon, hLat = halfM / mPerLat;
  const ring = [[lon - hLon, lat - hLat], [lon + hLon, lat - hLat], [lon + hLon, lat + hLat], [lon - hLon, lat + hLat], [lon - hLon, lat - hLat]];
  return { type: 'Feature', geometry: { type: 'Polygon', coordinates: [ring] }, properties: { building: 'yes', heightMeters: 18 + ((Math.abs(eastM + northM) * 7) % 40), heightSource: 'measured' } };
}

async function main(): Promise<void> {
  initDb();
  const rootUrl = 'https://raw.githubusercontent.com/CesiumGS/3d-tiles-samples/main/1.0/TilesetWithRequestVolume/tileset.json';
  const res = await streamTilesForBbox(rootUrl, { west: -180, south: -90, east: 180, north: 90 }, { maxGeometricError: 0, maxTiles: 16 });
  console.log(`streamed ${res.meshes.length} tiles, ${res.errors.length} errors`);
  if (res.meshes.length === 0) { console.log('no tiles:', res.reason); process.exit(1); }

  // Origin = the tiles' own location.
  const rec = recenterTiles(res.meshes.map((m) => ({ worldTransform: m.worldTransform, rtcCenter: m.rtcCenter })));
  const originLonLat = { lat: rec.origin.lat / DEG, lon: rec.origin.lon / DEG };
  console.log(`tiles origin ≈ ${originLonLat.lat.toFixed(4)}, ${originLonLat.lon.toFixed(4)}`);

  // OSM-style footprints in a ring ~60–130 m around the photogrammetry cluster (co-registered frame).
  const offsets: Array<[number, number]> = [[80, 0], [-80, 20], [30, 90], [-40, -80], [110, -60], [-120, 40], [0, -120], [70, 120]];
  const buildings = { type: 'FeatureCollection', features: offsets.map(([e, n]) => ringAround(originLonLat.lon, originLonLat.lat, e, n, 12)) };
  let city = cityFromLayers({ buildings: buildings as never }, { realMetres: true, originLonLat });
  city = assignBuildingAssets(city).city; // real Kenney building meshes on the footprints
  console.log(`${city.buildings.length} constructed footprint buildings around the tiles`);

  const workDir = join(process.cwd(), 'data', 'render-assets', 'geocity-tiles');
  const { tiles } = cityTilesFromStreamed(res.meshes, city, workDir);
  console.log(`co-registered ${tiles.length} photogrammetry tiles into the geo_city frame`);

  const out = await produceCityMedia(city, { tiles, width: 1600, height: 900, provenance: 'geo_city + live 3D-Tiles' });
  console.log(`status: ${out.productionStatus}`);
  if (out.artifact) console.log(`artifact: ${out.artifact.artifactPath}`);
  if (out.failureReason) console.log(`reason: ${out.failureReason}`);
  if (out.productionStatus !== 'PRODUCED') process.exit(1);
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
