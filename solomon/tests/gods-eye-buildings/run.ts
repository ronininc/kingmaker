#!/usr/bin/env tsx
// Unit proof for the God's Eye BUILDINGS layer — the layer that makes a real PLACE look like a
// place. Four seams, all pure / no network (the fetch lane is exercised through an injected fetcher):
//   1. the sovereign OSM buildings PARSE (Overpass JSON → GeoJSON, honest per-building height source),
//   2. the bounded Overpass buildings QUERY builder,
//   3. the geospatial→scene EXTRUSION (footprint + height → one grounded, proportion-faithful box),
//   4. the posture-gated runtime ACQUISITION (fail-closed to a BOUNDED_FIXTURE, never a faked live).
//
// This is the construction-first core of "render a real place": explicit OSM footprints + real (or
// honestly-estimated) heights → explicit 3-D massing, never diffused, never fabricated.

import {
  parseOverpassBuildingsToGeoJson,
  summariseBuildingsLayer,
  buildingsOverpassQuery,
  METERS_PER_LEVEL,
  DEFAULT_BUILDING_HEIGHT_M,
  type BuildingGeoJson,
} from '../../server/src/runtime/gods-eye-osm-buildings.js';
import { type OverpassResponse } from '../../server/src/runtime/gods-eye-submarine-cables.js';
import {
  fetchOsmBuildings,
  type GeospatialJsonFetcher,
} from '../../server/src/runtime/gods-eye-geospatial-fetch.js';
import { sceneObjectsFromBuildings } from '../../server/src/runtime/geospatial-scene-adapter.js';
import { acquireBuildingsEvidence } from '../../server/src/runtime/gods-eye-geospatial-evidence.js';
import { mkdtempSync } from 'node:fs';
import { join as joinPath } from 'node:path';
import { tmpdir } from 'node:os';

let n = 0;
function check(id: string, condition: boolean, detail: string): void {
  if (!condition) throw new Error(`${id} failed: ${detail}`);
  n += 1;
  console.log(`PASS ${id} ${detail}`);
}

/** A ~0.0003° square footprint (roughly 28–33 m) anchored at (latB, lonB), in Overpass {lat,lon}. */
function square(latB: number, lonB: number): Array<{ lat: number; lon: number }> {
  const d = 0.0003;
  return [
    { lat: latB, lon: lonB },
    { lat: latB, lon: lonB + d },
    { lat: latB + d, lon: lonB + d },
    { lat: latB + d, lon: lonB },
  ];
}

const MEASURED_COLOR = [0.74, 0.70, 0.63];
const ESTIMATED_COLOR = [0.34, 0.40, 0.50];
const sameColor = (a: [number, number, number], b: number[]): boolean => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < 1e-9);

async function main(): Promise<void> {
  // ── The sovereign buildings PARSE (pure) ─────────────────────────────────────
  const sample: OverpassResponse = {
    elements: [
      // A measured-height tower.
      { type: 'way', id: 1, tags: { building: 'yes', name: 'Tower A', height: '30' }, geometry: square(33.4500, -112.0700) },
      // Height estimated from storeys.
      { type: 'way', id: 2, tags: { building: 'residential', name: 'Res B', 'building:levels': '5' }, geometry: square(33.4500, -112.0690) },
      // No height, no levels — stated default.
      { type: 'way', id: 3, tags: { building: 'commercial', name: 'Shop C' }, geometry: square(33.4510, -112.0700) },
      // Height tagged in FEET must be rejected (not misread as metres) → falls to the default.
      { type: 'way', id: 4, tags: { building: 'yes', name: 'Feet D', height: "59'" }, geometry: square(33.4510, -112.0690) },
      // A non-building way is ignored entirely.
      { type: 'way', id: 5, tags: { highway: 'primary' }, geometry: [{ lat: 33.452, lon: -112.070 }, { lat: 33.452, lon: -112.069 }] },
      // A building with a too-thin footprint (2 vertices) is dropped, never padded.
      { type: 'way', id: 6, tags: { building: 'yes', name: 'Thin' }, geometry: [{ lat: 33.4530, lon: -112.0700 }, { lat: 33.4530, lon: -112.0701 }] },
      // A multipolygon building relation → the outer ring becomes the footprint; measured height.
      { type: 'relation', id: 7, tags: { type: 'multipolygon', building: 'yes', name: 'Mall E', height: '120' }, members: [
        { type: 'way', ref: 71, role: 'outer', geometry: square(33.4505, -112.0695) },
        { type: 'way', ref: 72, role: 'inner', geometry: square(33.45055, -112.06945) },
      ] },
      // An absurd height is clamped, not trusted verbatim.
      { type: 'way', id: 8, tags: { building: 'yes', name: 'Mega F', height: '999999' }, geometry: square(33.4495, -112.0695) },
      // A building:part carries the REAL height of a tower (Simple-3D-Buildings) — kept as measured.
      { type: 'way', id: 9, tags: { 'building:part': 'yes', name: 'Tower A Part', height: '140' }, geometry: square(33.4501, -112.0700) },
      // A building:part with NO height would only add an overlapping default slab — dropped.
      { type: 'way', id: 10, tags: { 'building:part': 'yes', name: 'Bare Part' }, geometry: square(33.4502, -112.0701) },
    ],
  };

  const layer = parseOverpassBuildingsToGeoJson(sample);
  const summary = summariseBuildingsLayer(layer);
  const byName = (name: string) => layer.features.find((f) => f.properties.name === name);

  check('PARSE-01', layer.type === 'FeatureCollection' && layer.metadata.layer === 'buildings', 'produces a buildings FeatureCollection');
  check('PARSE-02', summary.buildings === 7, `7 features kept: 6 buildings + 1 building:part with height (highway, thin footprint, height-less part dropped), got ${summary.buildings}`);
  check('PARSE-03', layer.metadata.featureCount === 7, `metadata feature count is 7, got ${layer.metadata.featureCount}`);
  check('PARSE-04', byName('Tower A')?.properties.heightSource === 'measured' && byName('Tower A')?.properties.heightMeters === 30, 'a measured height tag is used verbatim and marked measured');
  check('PARSE-05', byName('Res B')?.properties.heightSource === 'levels-estimate' && byName('Res B')?.properties.heightMeters === 5 * METERS_PER_LEVEL && byName('Res B')?.properties.levels === 5, 'a levels-only building estimates height = levels × storey height');
  check('PARSE-06', byName('Shop C')?.properties.heightSource === 'type-default' && (byName('Shop C')?.properties.heightMeters ?? 0) > DEFAULT_BUILDING_HEIGHT_M, 'a typed building (commercial) with no height gets a per-TYPE default — taller than the flat 2-storey default');
  check('PARSE-07', byName('Feet D')?.properties.heightSource === 'default-estimate' && byName('Feet D')?.properties.heightMeters === DEFAULT_BUILDING_HEIGHT_M, 'a feet-unit height is rejected and an untyped building:yes falls to the flat default');
  check('PARSE-08', byName('Mall E')?.geometry.type === 'Polygon' && byName('Mall E')?.properties.heightSource === 'measured' && byName('Mall E')?.properties.heightMeters === 120, 'a multipolygon relation becomes a Polygon footprint with its measured height');
  check('PARSE-09', byName('Mega F')?.properties.heightMeters === 900, `an absurd height is clamped to the max (900 m), got ${byName('Mega F')?.properties.heightMeters}`);
  check('PARSE-10', summary.measured === 4 && summary.estimated === 3, `4 measured (incl. the tower part) + 3 estimated heights, got ${summary.measured}/${summary.estimated}`);
  check('PARSE-11', layer.metadata.commercialOutputOk === true && /OpenStreetMap/.test(layer.metadata.attribution) && /ODbL/.test(layer.metadata.license), 'the sovereign OSM buildings layer is commercial-clean with ODbL + OSM attribution');
  check('PARSE-12', byName('Tower A')?.geometry.coordinates[0].length === 5 && byName('Tower A')?.geometry.coordinates[0][0][0] === byName('Tower A')?.geometry.coordinates[0][4][0], 'a footprint ring is closed (first vertex repeated at the end), coords are [lon,lat]');
  check('PARSE-13', parseOverpassBuildingsToGeoJson({}).features.length === 0, 'an empty/garbage response yields zero features, never a throw');
  check('PARSE-14', byName('Tower A Part')?.properties.isPart === true && byName('Tower A Part')?.properties.heightSource === 'measured' && byName('Tower A Part')?.properties.heightMeters === 140, 'a building:part with a real height is kept as measured tower massing (recovers the skyline)');
  check('PARSE-15', byName('Bare Part') === undefined, 'a building:part with NO height is dropped (never a defaulted overlapping slab)');

  // ── The bounded Overpass QUERY builder ───────────────────────────────────────
  const q = buildingsOverpassQuery([33.44, -112.08, 33.46, -112.06], 400);
  check('QUERY-01', /way\["building"\]/.test(q) && /relation\["building"\]/.test(q) && /way\["building:part"\]/.test(q), 'query asks for building ways, multipolygon relations, AND building:part (real tower heights)');
  check('QUERY-02', /out geom 400/.test(q) && /\(33\.44,-112\.08,33\.46,-112\.06\)/.test(q), 'query is bounded by the limit and the bbox');

  // ── The geospatial→scene EXTRUSION ───────────────────────────────────────────
  const objects = sceneObjectsFromBuildings(layer);
  check('EXT-01', objects.length === 7 && objects.every((o) => o.kind === 'cube'), `one extruded cube per feature (7 = 6 buildings + 1 tower part), got ${objects.length}`);
  check('EXT-02', objects.every((o) => Math.abs(o.position[2] - o.scale[2]) < 1e-9), 'every box rests exactly on the ground plane (position.z === half-height)');
  check('EXT-03', objects.every((o) => o.scale.every((s) => s >= 0.05 - 1e-9 && s <= 10 + 1e-9)), 'every scale component is within the Blender worker bounds [0.05, 10]');
  check('EXT-04', objects.every((o) => Math.abs(o.position[0]) <= 50 && Math.abs(o.position[1]) <= 50), 'every position is within the Blender worker bound ±50');

  const objByName = (name: string) => objects.find((o) => o.name === name);
  const towerA = objByName('Tower A')!;   // 30 m, measured, unclamped
  const shopC = objByName('Shop C')!;     // 6.4 m, estimated, unclamped
  const megaF = objByName('Mega F')!;     // 900 m, clamps at the ceiling
  const resB = objByName('Res B')!;       // estimated
  const towerHm = byName('Tower A')!.properties.heightMeters;
  const shopHm = byName('Shop C')!.properties.heightMeters;
  check('EXT-05', !!towerA && !!shopC && Math.abs((towerA.scale[2] / shopC.scale[2]) - (towerHm / shopHm)) < 0.05, `height RATIOS are faithful: Tower(${towerHm}m)/Shop(${shopHm}m) ≈ ${(towerHm / shopHm).toFixed(2)}, got ${(towerA.scale[2] / shopC.scale[2]).toFixed(2)}`);
  check('EXT-06', Math.abs(megaF.scale[2] - 10) < 1e-9, 'an over-tall building clamps to the max scale (10) while staying grounded');
  check('EXT-07', sameColor(MEASURED_COLOR, towerA.color) && sameColor(ESTIMATED_COLOR, shopC.color) && !sameColor(towerA.color, shopC.color), 'measured massing is tinted distinctly from estimated massing (honest skyline)');
  check('EXT-08', sameColor(resB.color, shopC.color), 'two estimated-height buildings share the estimated tone');
  check('EXT-09', sceneObjectsFromBuildings({ ...layer, features: [] }).length === 0, 'an empty collection yields no massing (never invented)');

  // ── The governed FETCH convenience (no socket — injected fetcher) ─────────────
  let sawUrl = ''; let sawBody = '';
  const spyFetcher: GeospatialJsonFetcher = async (req) => { sawUrl = req.url; sawBody = req.body ?? ''; return { ok: true, status: 200, json: { elements: [] } }; };
  const fetched = await fetchOsmBuildings({ bbox: [33.44, -112.08, 33.46, -112.06], fetchJson: spyFetcher });
  check('FETCH-01', fetched.ok === true && /interpreter$/.test(sawUrl), 'fetchOsmBuildings targets the Overpass source through the governed seam');
  check('FETCH-02', /building/.test(decodeURIComponent(sawBody)), 'the governed request carries the buildings Overpass query');

  // ── The posture-gated ACQUISITION seam ───────────────────────────────────────
  const boundedFixture = {
    type: 'FeatureCollection' as const,
    metadata: { layer: 'buildings' as const, source: 'osm-overpass' as const, license: 'ODbL 1.0', attribution: '© OpenStreetMap contributors', commercialOutputOk: true as const, provenance: 'BOUNDED_FIXTURE', note: 'committed fixture', featureCount: 1, measuredHeights: 1, estimatedHeights: 0 },
    features: [byName('Tower A')!],
  } satisfies BuildingGeoJson;
  const bbox: [number, number, number, number] = [33.44, -112.08, 33.46, -112.06];

  const savedEnv = {
    SOLOMON_MODE: process.env.SOLOMON_MODE,
    SOLOMON_SAFE_LOCAL: process.env.SOLOMON_SAFE_LOCAL,
    SOLOMON_OFFLINE: process.env.SOLOMON_OFFLINE,
    SOLOMON_APPROVED_OUTBOUND_CHANNELS: process.env.SOLOMON_APPROVED_OUTBOUND_CHANNELS,
    SOLOMON_DEPLOYMENT_PROFILE: process.env.SOLOMON_DEPLOYMENT_PROFILE,
    SOLOMON_DATA_DIR: process.env.SOLOMON_DATA_DIR,
  };
  const setEnv = (key: keyof typeof savedEnv, value: string | undefined): void => {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  };

  try {
    // (A) SAFE_LOCAL → serve the committed fixture; open NO socket.
    setEnv('SOLOMON_OFFLINE', undefined);
    setEnv('SOLOMON_APPROVED_OUTBOUND_CHANNELS', undefined);
    setEnv('SOLOMON_DEPLOYMENT_PROFILE', undefined);
    setEnv('SOLOMON_SAFE_LOCAL', '1');
    setEnv('SOLOMON_MODE', 'safe-local');
    let spiedUrl = '';
    const spy: GeospatialJsonFetcher = async (req) => { spiedUrl = req.url; return { ok: true, status: 200, json: { elements: [] } }; };
    const safe = await acquireBuildingsEvidence({ bbox, boundedFixture, fetchJson: spy });
    check('ACQ-01', safe.networkMode === 'SAFE_LOCAL' && safe.provenance === 'BOUNDED_FIXTURE' && safe.live === false, 'SAFE_LOCAL posture serves the committed BOUNDED_FIXTURE, never a live pull');
    check('ACQ-02', spiedUrl === '' && safe.routedThroughGate === false && /FAIL_CLOSED/.test(safe.reason), 'a posture-blocked turn opens NO socket — the injected fetcher was never called');

    // (B) OFFLINE → same fail-closed degrade.
    setEnv('SOLOMON_SAFE_LOCAL', undefined);
    setEnv('SOLOMON_MODE', undefined);
    setEnv('SOLOMON_OFFLINE', '1');
    spiedUrl = '';
    const off = await acquireBuildingsEvidence({ bbox, boundedFixture, fetchJson: spy });
    check('ACQ-03', off.networkMode === 'OFFLINE' && off.provenance === 'BOUNDED_FIXTURE' && spiedUrl === '', 'OFFLINE posture also serves the fixture with no socket opened');

    // Fresh data dir so isInternetAccessEnabled() defaults ON → STANDARD resolves deterministically.
    const freshDataDir = mkdtempSync(joinPath(tmpdir(), 'gods-eye-buildings-'));
    setEnv('SOLOMON_OFFLINE', undefined);
    setEnv('SOLOMON_SAFE_LOCAL', undefined);
    setEnv('SOLOMON_MODE', 'standard');
    setEnv('SOLOMON_DATA_DIR', freshDataDir);

    // (C) STANDARD but channel unapproved → governed gate refuses → degrade, no socket.
    setEnv('SOLOMON_DEPLOYMENT_PROFILE', 'public-saas');
    setEnv('SOLOMON_APPROVED_OUTBOUND_CHANNELS', undefined);
    spiedUrl = '';
    const refused = await acquireBuildingsEvidence({ bbox, boundedFixture, fetchJson: spy });
    check('ACQ-04', refused.networkMode === 'STANDARD' && refused.provenance === 'BOUNDED_FIXTURE' && refused.routedThroughGate === false && spiedUrl === '' && /refused the "rest" channel/.test(refused.reason), 'STANDARD with the channel unapproved is refused by the governed gate and degrades to the fixture — no socket');

    // (D) STANDARD + approved → route a governed fetch THROUGH the gate (injected fetcher).
    setEnv('SOLOMON_DEPLOYMENT_PROFILE', undefined);
    setEnv('SOLOMON_APPROVED_OUTBOUND_CHANNELS', 'rest');
    spiedUrl = '';
    const liveSpy: GeospatialJsonFetcher = async (req) => { spiedUrl = req.url; return { ok: true, status: 200, json: sample }; };
    const live = await acquireBuildingsEvidence({ bbox, boundedFixture, fetchJson: liveSpy });
    check('ACQ-05', live.networkMode === 'STANDARD' && live.routedThroughGate === true && /interpreter$/.test(spiedUrl), 'STANDARD + approved routes a governed fetch attempt through the gate to the Overpass source');
    check('ACQ-06', live.provenance === 'LIVE_OSM' && live.live === true && live.geojson.metadata.featureCount === 7, 'a successful governed pull is parsed and marked LIVE_OSM (7 features), never a faked live');
    check('ACQ-07', live.geojson !== (boundedFixture as unknown) && /measured/.test(live.reason) && /estimated/.test(live.reason), 'the live layer is freshly parsed and the honest reason reports measured vs estimated counts');

    // (E) STANDARD + approved but the pull FAILS → honest degrade to the fixture.
    spiedUrl = '';
    const failSpy: GeospatialJsonFetcher = async (req) => { spiedUrl = req.url; return { ok: false, status: 503, error: 'overpass 503' }; };
    const degraded = await acquireBuildingsEvidence({ bbox, boundedFixture, fetchJson: failSpy });
    check('ACQ-08', degraded.provenance === 'BOUNDED_FIXTURE' && degraded.live === false && degraded.routedThroughGate === true && /degraded to the committed BOUNDED_FIXTURE/.test(degraded.reason), 'a failed live pull degrades HONESTLY to the fixture — the gate was routed, but no live success is faked');
  } finally {
    setEnv('SOLOMON_MODE', savedEnv.SOLOMON_MODE);
    setEnv('SOLOMON_SAFE_LOCAL', savedEnv.SOLOMON_SAFE_LOCAL);
    setEnv('SOLOMON_OFFLINE', savedEnv.SOLOMON_OFFLINE);
    setEnv('SOLOMON_APPROVED_OUTBOUND_CHANNELS', savedEnv.SOLOMON_APPROVED_OUTBOUND_CHANNELS);
    setEnv('SOLOMON_DEPLOYMENT_PROFILE', savedEnv.SOLOMON_DEPLOYMENT_PROFILE);
    setEnv('SOLOMON_DATA_DIR', savedEnv.SOLOMON_DATA_DIR);
  }

  console.log(`\nGOD'S EYE BUILDINGS: ${n}/${n} passed`);
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
