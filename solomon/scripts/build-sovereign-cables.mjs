#!/usr/bin/env node
// BUILD THE SOVEREIGN SUBMARINE-CABLE LAYER — produce the small governed GeoJSON the
// geospatial evidence renderer draws, from OpenStreetMap (ODbL, commercial-clean), NOT
// from the excluded NonCommercial TeleGeography dataset.
//
// Two modes, both HONEST about provenance (recorded in the output's metadata.provenance):
//   • --live : fetch a BOUNDED Overpass response through Solomon's governed egress lane
//              (SSRF-pinned fetchPublicJson, via gods-eye-geospatial-fetch.ts) and parse it.
//   • default/fallback : parse a committed bounded fixture. Used when live OSM egress is
//              unavailable (e.g. this environment's policy denies overpass-api.de). The output
//              says so plainly so no reader mistakes the fixture sample for a live extract.
//
// The parse itself is the same PURE function the unit test covers, imported from the compiled
// server bundle. Build the server first (npm run build:server) so server/dist exists.
//
// Usage: node scripts/build-sovereign-cables.mjs [--live]

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const OUT = join(root, 'app/src/dashboard/evidence-renderers/data/submarine-cables.osm.geojson.json');
const FIXTURE = join(here, 'fixtures/overpass-submarine-cables.sample.json');
const DIST = join(root, 'server/dist/server/src/runtime');

// A modest North-Atlantic bounding box (south, west, north, east) for the --live pull.
const BBOX = [30.0, -80.0, 55.0, 5.0];

async function loadSeam() {
  const parserPath = join(DIST, 'gods-eye-submarine-cables.js');
  const fetchPath = join(DIST, 'gods-eye-geospatial-fetch.js');
  if (!existsSync(parserPath)) {
    throw new Error(`Compiled parser not found at ${parserPath}. Run: npm run build:server`);
  }
  const parser = await import(pathToFileURL(parserPath).href);
  const fetcher = existsSync(fetchPath) ? await import(pathToFileURL(fetchPath).href) : null;
  return { parser, fetcher };
}

async function main() {
  const live = process.argv.includes('--live');
  const { parser, fetcher } = await loadSeam();

  let overpassJson;
  let provenance;
  let note;

  if (live && fetcher) {
    console.log(`Attempting governed live Overpass pull for bbox ${BBOX.join(',')} …`);
    const outcome = await fetcher.fetchSubmarineCables({ bbox: BBOX, limit: 60 });
    if (outcome.ok) {
      overpassJson = outcome.json;
      provenance = 'LIVE_OSM_OVERPASS';
      note = `Live OSM Overpass pull (${outcome.attribution}) for bbox ${BBOX.join(',')}.`;
      console.log('  live pull OK.');
    } else {
      console.warn(`  live pull refused (${outcome.code}: ${outcome.reason}) — falling back to the bounded fixture.`);
    }
  }

  if (!overpassJson) {
    overpassJson = JSON.parse(readFileSync(FIXTURE, 'utf8'));
    provenance = 'BOUNDED_FIXTURE';
    note = 'Live OSM Overpass egress was unavailable; parsed from a bounded, hand-curated Overpass-format fixture of publicly-documented cables. Coordinates are approximate great-circle vertices between well-known landing stations. Regenerate from live OSM with: node scripts/build-sovereign-cables.mjs --live';
  }

  const layer = parser.parseOverpassCablesToGeoJson(overpassJson, { note });
  // Stamp the true provenance so a consumer never mistakes a fixture sample for a live pull.
  layer.metadata.provenance = provenance;
  const summary = parser.summariseCableLayer(layer);

  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(layer, null, 2) + '\n');
  console.log(`\nWrote ${OUT}`);
  console.log(`  provenance=${provenance}  features=${layer.metadata.featureCount} (cables=${summary.cables}, landingPoints=${summary.landingPoints})`);
  console.log(`  license=${layer.metadata.license}  attribution="${layer.metadata.attribution}"`);
}

main().catch((error) => { console.error('build-sovereign-cables failed:', error?.message ?? error); process.exit(1); });
