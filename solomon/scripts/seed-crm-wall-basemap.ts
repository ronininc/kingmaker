// SEED THE CRM WALL BASEMAP — the ONE-TIME (or operator-invoked) bake that turns live
// OpenStreetMap data into the committed offline asset the Command Wall renders from.
//
//   npx tsx scripts/seed-crm-wall-basemap.ts
//     → fetches roads/water/boundaries from Overpass and writes
//       server/assets/crm-wall/phoenix-metro-basemap.geojson
//
//   npx tsx scripts/seed-crm-wall-basemap.ts --roads r.json --water w.json --bounds b.json --buildings bl.json
//     → builds from already-downloaded raw Overpass responses (no network).
//
// Source: OpenStreetMap via Overpass (ODbL 1.0, "© OpenStreetMap contributors").
// The runtime NEVER runs this on a schedule — refresh is the ROOT-gated route only.

import { readFileSync } from 'node:fs';
import {
  basemapOverpassQueries,
  buildBasemapFromOverpass,
  crmWallBasemapBbox,
  parseBboxEnv,
  writeCrmWallBasemap,
  OVERPASS_ENDPOINT,
} from '../server/src/runtime/crm-wall-basemap.js';
import type { OverpassResponse } from '../server/src/runtime/gods-eye-submarine-cables.js';

function argValue(flag: string): string | null {
  const index = process.argv.indexOf(flag);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : null;
}

async function fetchOverpass(label: string, query: string): Promise<OverpassResponse> {
  process.stdout.write(`fetching ${label} from ${OVERPASS_ENDPOINT}…\n`);
  const response = await fetch(OVERPASS_ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: `data=${encodeURIComponent(query)}`,
  });
  if (!response.ok) throw new Error(`overpass ${label} failed: HTTP ${response.status}`);
  return (await response.json()) as OverpassResponse;
}

async function main(): Promise<void> {
  // --bbox "s,w,n,e" wins; else the shared frame rule (env → committed asset → device home).
  const bbox = parseBboxEnv(argValue('--bbox')) ?? crmWallBasemapBbox();
  if (!bbox) throw new Error('no frame to bake: pass --bbox "south,west,north,east" or set a device home location');
  const queries = basemapOverpassQueries(bbox);
  const roadsPath = argValue('--roads');
  const waterPath = argValue('--water');
  const boundsPath = argValue('--bounds');
  const buildingsPath = argValue('--buildings');
  const fromFiles = Boolean(roadsPath && waterPath && boundsPath && buildingsPath);

  const roads = fromFiles
    ? (JSON.parse(readFileSync(roadsPath!, 'utf8')) as OverpassResponse)
    : await fetchOverpass('roads', queries.roads);
  const water = fromFiles
    ? (JSON.parse(readFileSync(waterPath!, 'utf8')) as OverpassResponse)
    : await fetchOverpass('water', queries.water);
  const boundaries = fromFiles
    ? (JSON.parse(readFileSync(boundsPath!, 'utf8')) as OverpassResponse)
    : await fetchOverpass('boundaries', queries.boundaries);
  const buildings = fromFiles
    ? (JSON.parse(readFileSync(buildingsPath!, 'utf8')) as OverpassResponse)
    : await fetchOverpass('buildings', queries.buildings);

  const basemap = buildBasemapFromOverpass(roads, water, boundaries, buildings, new Date().toISOString(), bbox);
  if (basemap.features.length === 0) throw new Error('no usable features — refusing to write an empty basemap');
  const { bytes, path } = writeCrmWallBasemap(basemap);
  const { counts } = basemap.metadata;
  process.stdout.write(`wrote ${path}\n`);
  process.stdout.write(`  ${(bytes / 1024 / 1024).toFixed(2)} MB · roads ${counts.road} · water ${counts.water} · waterways ${counts.waterway} · boundaries ${counts.boundary} · buildings ${counts.building}\n`);
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
