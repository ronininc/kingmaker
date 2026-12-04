#!/usr/bin/env tsx
// Unit proof for the God's Eye ROADS layer — the street network that makes a place read as a place.
// Pure Overpass-JSON → GeoJSON parse: highway ways kept at FULL geometry (quality preserved, no
// subsampling), width resolved by explicit tag → lanes → class default, non-roads dropped.

import {
  parseOverpassRoadsToGeoJson,
  summariseRoadsLayer,
  roadsOverpassQuery,
} from '../../server/src/runtime/gods-eye-osm-roads.js';
import { type OverpassResponse } from '../../server/src/runtime/gods-eye-submarine-cables.js';

let n = 0;
function check(id: string, condition: boolean, detail: string): void {
  if (!condition) throw new Error(`${id} failed: ${detail}`);
  n += 1;
  console.log(`PASS ${id} ${detail}`);
}

function main(): void {
  const sample: OverpassResponse = {
    elements: [
      // A primary road with an explicit width tag (wins over class).
      { type: 'way', id: 1, tags: { highway: 'primary', name: 'Central Ave', width: '20' }, geometry: [{ lat: 33.44, lon: -112.07 }, { lat: 33.45, lon: -112.07 }, { lat: 33.46, lon: -112.069 }] },
      // A residential road, width from lanes (2 × 3.2).
      { type: 'way', id: 2, tags: { highway: 'residential', name: '1st St', lanes: '2' }, geometry: [{ lat: 33.44, lon: -112.068 }, { lat: 33.45, lon: -112.068 }] },
      // A footway, width from the class default.
      { type: 'way', id: 3, tags: { highway: 'footway' }, geometry: [{ lat: 33.441, lon: -112.071 }, { lat: 33.442, lon: -112.071 }] },
      // A non-highway way is ignored.
      { type: 'way', id: 4, tags: { building: 'yes' }, geometry: [{ lat: 33.44, lon: -112.07 }, { lat: 33.441, lon: -112.07 }] },
      // A one-vertex "road" is dropped (a line needs ≥2 points).
      { type: 'way', id: 5, tags: { highway: 'service' }, geometry: [{ lat: 33.44, lon: -112.07 }] },
      // A node is not a road.
      { type: 'node', id: 6, lat: 33.44, lon: -112.07, tags: { highway: 'crossing' } },
    ],
  };

  const layer = parseOverpassRoadsToGeoJson(sample);
  const summary = summariseRoadsLayer(layer);
  const byName = (name: string) => layer.features.find((f) => f.properties.name === name);

  check('PARSE-01', layer.type === 'FeatureCollection' && layer.metadata.layer === 'roads', 'produces a roads FeatureCollection');
  check('PARSE-02', summary.roads === 3, `3 roads kept (building + 1-vertex + node dropped), got ${summary.roads}`);
  check('PARSE-03', byName('Central Ave')?.geometry.coordinates.length === 3, 'a road keeps its FULL vertex chain (3 points), never subsampled');
  check('PARSE-04', byName('Central Ave')?.properties.widthMeters === 20, 'an explicit width tag is used verbatim');
  check('PARSE-05', Math.abs((byName('1st St')?.properties.widthMeters ?? 0) - 2 * 3.2) < 1e-9, 'a lanes tag estimates width = lanes × 3.2 m');
  check('PARSE-06', (byName('Central Ave')?.geometry.coordinates[0][0] ?? 0) === -112.07, 'coordinates are emitted [lon, lat]');
  check('PARSE-07', byName('1st St')?.properties.highway === 'residential', 'the highway class is carried through');
  check('PARSE-08', summary.segments === 2 + 1 + 1, `total segments = 4 (2+1+1), got ${summary.segments}`);
  check('PARSE-09', layer.metadata.commercialOutputOk === true && /OpenStreetMap/.test(layer.metadata.attribution) && /ODbL/.test(layer.metadata.license), 'commercial-clean under ODbL with OSM attribution');
  check('PARSE-10', parseOverpassRoadsToGeoJson({}).features.length === 0, 'an empty/garbage response yields zero roads, never a throw');

  const q = roadsOverpassQuery([33.44, -112.08, 33.46, -112.06], 12000);
  check('QUERY-01', /way\["highway"\]/.test(q) && /out geom 12000/.test(q), 'query asks for highway ways, view-bounded by a high safety limit');
  check('QUERY-02', /\(33\.44,-112\.08,33\.46,-112\.06\)/.test(q), 'query is bounded to the bbox');

  console.log(`\nGOD'S EYE ROADS: ${n}/${n} passed`);
}

main();
