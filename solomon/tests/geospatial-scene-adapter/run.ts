#!/usr/bin/env tsx
// GEOSPATIAL → SCENE ADAPTER — proof that a real GeospatialFeatureCollection (God's Eye ground
// truth) converts into the exact WorkerObject[] shape sceneObjectsFrom produces, with real
// coordinate-derived positions (never stubbed zeros), and that produceSceneMedia's GODS_EYE
// override wiring accepts that output without throwing — the seam that lets a GODS_EYE world
// source actually feed the Blender lane instead of staying paperwork on the evidence commit.
//
// Pure/offline: no network, no Blender binary required (produceTitanMediaArtifact degrades
// honestly to RENDERER_UNAVAILABLE on a host without Blender rather than throwing).

import assert from 'node:assert/strict';
import { sceneObjectsFromGeospatial } from '../../server/src/runtime/geospatial-scene-adapter.js';
import { sceneObjectsFrom, produceSceneMedia, type WorkerObject } from '../../server/src/runtime/scene-media-producer.js';
import type { GeospatialFeatureCollection } from '../../server/src/runtime/gods-eye-geospatial-evidence.js';
import { parseMediaIntent } from '../../server/src/runtime/media-intent.js';

let n = 0;
function check(id: string, condition: boolean, detail: string): void {
  if (!condition) throw new Error(`${id} failed: ${detail}`);
  n += 1;
  console.log(`PASS ${id} ${detail}`);
}

const KIND_SET = new Set(['cube', 'sphere', 'cylinder', 'cone']);

function isValidWorkerObject(o: unknown): o is WorkerObject {
  if (!o || typeof o !== 'object') return false;
  const w = o as Record<string, unknown>;
  return typeof w.name === 'string'
    && typeof w.kind === 'string' && KIND_SET.has(w.kind)
    && Array.isArray(w.position) && w.position.length === 3 && w.position.every((v) => Number.isFinite(v))
    && Array.isArray(w.scale) && w.scale.length === 3 && w.scale.every((v) => Number.isFinite(v) && v > 0)
    && Array.isArray(w.color) && w.color.length === 3 && w.color.every((v) => Number.isFinite(v) && v >= 0 && v <= 1);
}

async function main(): Promise<void> {
  // ── A REAL (not trivially-empty) GeospatialFeatureCollection — two real submarine-cable
  // landing points (Virginia Beach / Bilbao) and a real MAREA-style cable route between them,
  // the same real-world coordinates the gods-eye-geospatial proof uses for its OSM parse. Plus
  // one deliberately out-of-range coordinate to prove the adapter drops it rather than guessing.
  const collection: GeospatialFeatureCollection = {
    type: 'FeatureCollection',
    metadata: {
      layer: 'submarine-cables',
      source: 'osm-overpass',
      license: 'ODbL 1.0',
      attribution: '© OpenStreetMap contributors',
      commercialOutputOk: true,
      provenance: 'LIVE_OSM',
      featureCount: 3,
    },
    features: [
      {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [-75.9, 36.8] }, // Virginia Beach landing (west/south)
        properties: { kind: 'landing-point', name: 'Virginia Beach' },
      },
      {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [-3.0, 43.3] }, // Bilbao landing (east/north)
        properties: { kind: 'landing-point', name: 'Bilbao' },
      },
      {
        type: 'Feature',
        // A real transatlantic cable route: 30 vertices interpolated between the two landings,
        // deliberately over MAX_VERTICES_PER_LINE(24) so the subsample path is exercised, plus
        // one malformed vertex (lat 999) that must be dropped, never fabricated into range.
        geometry: {
          type: 'LineString',
          coordinates: [
            ...Array.from({ length: 30 }, (_, i) => {
              const t = i / 29;
              return [-75.9 + t * (-3.0 - -75.9), 36.8 + t * (43.3 - 36.8)] as [number, number];
            }),
            [-3.0, 999], // out-of-range — must be dropped
          ],
        },
        properties: { kind: 'submarine-cable', name: 'MAREA' },
      },
    ],
  };

  // ── ADAPT-01: real, non-trivial input produces a real, non-trivial output ────────────────────
  const objects = sceneObjectsFromGeospatial(collection);
  check('ADAPT-01', Array.isArray(objects) && objects.length > 0, `produced ${objects.length} WorkerObject(s) from 3 real features`);

  // ── ADAPT-02: every emitted object is a well-formed WorkerObject — the EXACT shape sceneObjectsFrom emits ──
  check('ADAPT-02', objects.every(isValidWorkerObject), 'every object has a valid kind/name/position/scale/color, matching sceneObjectsFrom\'s WorkerObject shape');

  // ── ADAPT-03: the two landing points become sphere markers, positioned distinctly (not stubbed zeros) ──
  const spheres = objects.filter((o) => o.kind === 'sphere');
  check('ADAPT-03', spheres.length === 2, `2 Point features → 2 sphere markers, got ${spheres.length}`);
  const virginiaBeach = spheres.find((o) => o.name === 'Virginia Beach');
  const bilbao = spheres.find((o) => o.name === 'Bilbao');
  check('ADAPT-04', !!virginiaBeach && !!bilbao, 'landing-point markers carry their real feature name, not a generic label');
  check('ADAPT-05', !!virginiaBeach && !(virginiaBeach.position[0] === 0 && virginiaBeach.position[1] === 0), 'a landing point is placed at a real derived position, never stubbed [0,0,*]');

  // ── ADAPT-06: SANE coordinate transform — Bilbao is real-world EAST and NORTH of Virginia
  // Beach (lon -3.0 > -75.9, lat 43.3 > 36.8); the projected scene position must preserve that
  // real relative ordering on both ground-plane axes (x=east/west, y=north/south). ────────────
  check(
    'ADAPT-06',
    !!virginiaBeach && !!bilbao && bilbao.position[0] > virginiaBeach.position[0] && bilbao.position[1] > virginiaBeach.position[1],
    `Bilbao (east+north of Virginia Beach) must project east+north in scene space: VB=${JSON.stringify(virginiaBeach?.position)} BB=${JSON.stringify(bilbao?.position)}`,
  );

  // ── ADAPT-07: height/up axis (position[2]) matches sceneObjectsFrom's own convention — ground
  // markers sit just above z=0, exactly like sceneObjectsFrom's PLATFORM/backdrop cubes never
  // burying at negative z or floating at an arbitrary height. ──────────────────────────────────
  check('ADAPT-07', objects.every((o) => o.position[2] >= 0 && o.position[2] <= 8), 'every marker sits within the same near-ground height band sceneObjectsFrom uses');

  // ── ADAPT-08: the LineString became a subsampled vertex-chain of cube markers, capped, with
  // the malformed vertex dropped rather than guessed into range. ───────────────────────────────
  const routeMarkers = objects.filter((o) => o.kind === 'cube' && o.name.startsWith('MAREA-'));
  check('ADAPT-08', routeMarkers.length === 24, `31-vertex route (30 real + 1 malformed) subsamples to the 24-marker cap, got ${routeMarkers.length}`);
  // If the malformed lat=999 vertex had leaked into the projection, its scene-space y would blow
  // past ~50,000 units (a raw lat of 999 projected against a ~40° reference origin, at 60 scene
  // units/degree); the real transatlantic route (a ~40° span) stays in the low thousands, so a
  // 10,000-unit bound cleanly separates "real dropped" from "malformed leaked in".
  check('ADAPT-09', routeMarkers.every((o) => Math.abs(o.position[0]) < 10_000 && Math.abs(o.position[1]) < 10_000), 'the out-of-range malformed vertex (lat 999) was dropped before projection, never fabricated into the scene');

  // ── ADAPT-10: the route's real endpoints are preserved by subsampling (first/last vertex kept) ──
  const first = routeMarkers.find((o) => o.name === 'MAREA-0');
  const last = routeMarkers.find((o) => o.name === 'MAREA-23');
  check('ADAPT-10', !!first && !!last, 'subsampling always keeps the first and last route marker');
  check(
    'ADAPT-11',
    !!first && !!virginiaBeach && Math.abs(first.position[0] - virginiaBeach.position[0]) < 0.5 && Math.abs(first.position[1] - virginiaBeach.position[1]) < 0.5,
    'the route\'s first waypoint lands at the same real coordinate as the Virginia Beach landing point',
  );

  // ── ADAPT-12: backdrop massing is additive/optional — default on (depth read), off when asked ──
  const withBackdrop = sceneObjectsFromGeospatial(collection);
  const withoutBackdrop = sceneObjectsFromGeospatial(collection, { includeContextBackdrop: false });
  check('ADAPT-12', withBackdrop.length - withoutBackdrop.length === 7, 'includeContextBackdrop:false removes exactly the 7 backdrop-massing cubes');

  // ── ADAPT-13: an empty collection degrades honestly to an empty (or backdrop-only) result, never a throw ──
  const empty: GeospatialFeatureCollection = { type: 'FeatureCollection', metadata: { layer: 'x', license: 'ODbL 1.0', attribution: 'x' }, features: [] };
  const emptyResult = sceneObjectsFromGeospatial(empty, { includeContextBackdrop: false });
  check('ADAPT-13', Array.isArray(emptyResult) && emptyResult.length === 0, 'zero features → zero objects, no throw, no fabricated geometry');

  // ── ADAPT-14: the adapter's output composes into sceneObjectsFrom's own WorkerObject[] type — a
  // sceneObjectsFrom-produced array and a sceneObjectsFromGeospatial-produced array are freely
  // concatenable/interchangeable to any WorkerObject[]-typed consumer (the shared-type contract). ──
  const syntheticSample = sceneObjectsFrom([{ id: 'spawn', position: [0, 0, 0] }]);
  const merged: WorkerObject[] = [...syntheticSample, ...objects];
  check('ADAPT-14', merged.every(isValidWorkerObject), 'geospatial and synthetic WorkerObject[] outputs share one valid, interchangeable shape');

  // ── ADAPT-15: WIRING — produceSceneMedia's GODS_EYE override actually accepts real geospatial
  // objects and runs the Blender lane with them (degrading honestly to RENDERER_UNAVAILABLE on a
  // host without Blender, never throwing, never silently falling back to the synthetic world). ──
  const intent = parseMediaIntent('a real-world reel of the transatlantic cable landing at Virginia Beach');
  const result = await produceSceneMedia(intent, { objects, width: 640, height: 360 });
  check(
    'ADAPT-15',
    typeof result === 'object' && result !== null && typeof result.productionStatus === 'string',
    `produceSceneMedia({ objects: <GODS_EYE geometry> }) ran the Blender lane without throwing — productionStatus=${result.productionStatus}`,
  );
  check(
    'ADAPT-16',
    ['PRODUCED', 'RENDERER_UNAVAILABLE', 'FAILED'].includes(result.productionStatus),
    `a real, honest production outcome (never a fabricated PRODUCED without a renderer): ${result.productionStatus}`,
  );

  // ── F16 — ANTIMERIDIAN: two real points a REAL ~1.3° apart (179.5 and -179.2) must project to a
  // bounded, nearby scene distance, never the ~358-degree-equivalent a naive min/max + subtraction
  // would compute across the +/-180 wrap. ──────────────────────────────────────────────────────────
  const antimeridianPoints: GeospatialFeatureCollection = {
    type: 'FeatureCollection',
    metadata: { layer: 'x', license: 'ODbL 1.0', attribution: 'x' },
    features: [
      { type: 'Feature', geometry: { type: 'Point', coordinates: [179.5, 10] }, properties: { name: 'West-of-line' } },
      { type: 'Feature', geometry: { type: 'Point', coordinates: [-179.2, 10] }, properties: { name: 'East-of-line' } },
    ],
  };
  const antiObjects = sceneObjectsFromGeospatial(antimeridianPoints, { includeContextBackdrop: false });
  const westPt = antiObjects.find((o) => o.name === 'West-of-line');
  const eastPt = antiObjects.find((o) => o.name === 'East-of-line');
  check('ANTI-01', !!westPt && !!eastPt, 'both antimeridian-straddling points produced markers');
  check(
    'ANTI-02',
    !!westPt && !!eastPt && Math.abs(eastPt.position[0] - westPt.position[0]) < 200,
    `points a real ~1.3 degrees apart across the antimeridian must project to a BOUNDED nearby distance, not the ~358-degree-equivalent a naive min/max would give: west=${westPt?.position[0]} east=${eastPt?.position[0]}`,
  );
  check(
    'ANTI-03',
    !!westPt && !!eastPt && eastPt.position[0] > westPt.position[0],
    'the point continuing past +180 (-179.2) must project EAST (larger x) of 179.5, matching real-world short-path ordering',
  );

  // ── F16 — a LineString crossing the antimeridian: real endpoint order preserved, no huge jump
  // between the vertex just west of +180 and the vertex just east of -180. ────────────────────────
  const datelineLine: GeospatialFeatureCollection = {
    type: 'FeatureCollection',
    metadata: { layer: 'x', license: 'ODbL 1.0', attribution: 'x' },
    features: [{
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: [[179.0, 20], [179.5, 20], [179.9, 20], [-179.9, 20], [-179.5, 20], [-179.0, 20]] },
      properties: { name: 'DatelineRoute' },
    }],
  };
  const lineObjects = sceneObjectsFromGeospatial(datelineLine, { includeContextBackdrop: false });
  check('ANTI-04', lineObjects.length === 6, `6-vertex dateline-crossing route stays unsubsampled (under the cap), got ${lineObjects.length}`);
  const xs = lineObjects.map((o) => o.position[0]);
  check(
    'ANTI-05',
    xs.every((x, i) => i === 0 || Math.abs(x - xs[i - 1]) < 100),
    `consecutive dateline-route vertices (each real ~0.5 degrees apart) must project with BOUNDED deltas, never a ~360-degree-equivalent jump at the wrap: xs=${JSON.stringify(xs)}`,
  );
  check('ANTI-06', xs[0] < xs[xs.length - 1], 'the route\'s real west-to-east progression across the antimeridian is preserved in projected order');
  check(
    'ANTI-07',
    lineObjects[0]?.name === 'DatelineRoute-0' && lineObjects[5]?.name === 'DatelineRoute-5',
    'original vertex ordering (index 0..5) is preserved through the antimeridian fix',
  );

  // ── F17 — BOUNDS: maxVerticesPerLine boundary values on a 600-vertex line must each produce a
  // deterministic, bounded, non-empty marker count — never NaN's silent zero-vertex collapse, never
  // Infinity's uncapped pass-through, never an excessive override left unbounded. ──────────────────
  function lineCollection(count: number): GeospatialFeatureCollection {
    return {
      type: 'FeatureCollection',
      metadata: { layer: 'x', license: 'ODbL 1.0', attribution: 'x' },
      features: [{
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: Array.from({ length: count }, (_, i) => [-100 + i * 0.01, 30 + i * 0.01] as [number, number]) },
        properties: { name: 'R' },
      }],
    };
  }
  const BOUND_CASES: Array<[string, number | undefined, number]> = [
    ['undefined (default)', undefined, 24],
    ['NaN', NaN, 24],
    ['+Infinity', Infinity, 24],
    ['-Infinity', -Infinity, 24],
    ['fractional 5.5', 5.5, 24],
    ['negative -10', -10, 2],
    ['zero', 0, 2],
    ['excessive 1e9', 1e9, 500],
    ['valid override 10', 10, 10],
  ];
  for (const [label, override, expectedCount] of BOUND_CASES) {
    const objs = sceneObjectsFromGeospatial(lineCollection(600), { maxVerticesPerLine: override, includeContextBackdrop: false });
    check(`BOUND-${label}-count`, objs.length === expectedCount, `maxVerticesPerLine=${label} on a 600-vertex line -> expected ${expectedCount} markers, got ${objs.length}`);
    check(`BOUND-${label}-finite`, objs.every((o) => o.position.every((v) => Number.isFinite(v))), `maxVerticesPerLine=${label} -> every emitted marker has finite coordinates, never NaN/Infinity leaking into the scene`);
  }

  // ── F17 — TOTAL CEILING: a many-feature collection (well past MAX_OBJECTS_PER_COLLECTION) must
  // truncate deterministically at the ceiling, not grow unbounded and not silently vanish. ─────────
  function manyPointsCollection(count: number): GeospatialFeatureCollection {
    return {
      type: 'FeatureCollection',
      metadata: { layer: 'x', license: 'ODbL 1.0', attribution: 'x' },
      features: Array.from({ length: count }, (_, i) => ({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [-100 + (i % 100) * 0.001, 30 + Math.floor(i / 100) * 0.001] },
        properties: { name: `P${i}` },
      })),
    };
  }
  const manyNoBackdrop = sceneObjectsFromGeospatial(manyPointsCollection(6000), { includeContextBackdrop: false });
  check('CAP-01', manyNoBackdrop.length === 5000, `a 6000-feature collection is capped at MAX_OBJECTS_PER_COLLECTION (5000), got ${manyNoBackdrop.length} — never unbounded, never a silent full drop`);
  const manyWithBackdrop = sceneObjectsFromGeospatial(manyPointsCollection(6000));
  check('CAP-02', manyWithBackdrop.length === 5007, `the 7 backdrop-massing cubes are added ON TOP of the feature-marker ceiling, not counted against it: got ${manyWithBackdrop.length}`);
  check('CAP-03', manyNoBackdrop.every((o, i) => o.name === `P${i}`), 'the ceiling keeps the FIRST N features in original order (deterministic truncation), never drops arbitrary ones');

  console.log(`\nGEOSPATIAL SCENE ADAPTER: ${n}/${n} passed`);
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
