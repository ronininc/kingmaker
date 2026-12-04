// COMMITTED OFFLINE BUILDINGS FIXTURE — the bytes the world lane serves when Online Mode is off.
//
// The world lane fails CLOSED, never fake-live: under SAFE_LOCAL / OFFLINE no OSM socket is opened,
// so `acquireBuildingsEvidence` serves THIS committed sample and marks it provenance BOUNDED_FIXTURE.
// It is a small, honest stand-in — a handful of real-shaped downtown footprints with a mix of
// measured and estimated heights so the render still shows the honest measured-vs-estimated tint —
// NOT the live geometry of whatever place was asked for. The lane's narration says so plainly when
// it serves this rather than a live pull; nothing here is presented as the real requested place.
//
// This mirrors the committed submarine-cable fixture the geospatial evidence renderer bundles: the
// runtime never fabricates geometry, it serves either a live governed pull or these exact bytes.

import type { BuildingGeoJson, BuildingFeature } from './gods-eye-osm-buildings.js';
import type { RoadGeoJson, RoadFeature } from './gods-eye-osm-roads.js';

const OSM_ATTRIBUTION = '© OpenStreetMap contributors';

/** A closed square footprint (~0.0004°) anchored at (lat, lon), as a GeoJSON Polygon ring. */
function footprint(lat: number, lon: number): BuildingFeature['geometry'] {
  const d = 0.0004;
  return {
    type: 'Polygon',
    coordinates: [[
      [lon, lat],
      [lon + d, lat],
      [lon + d, lat + d],
      [lon, lat + d],
      [lon, lat],
    ]],
  };
}

function building(
  id: number,
  name: string,
  lat: number,
  lon: number,
  heightMeters: number,
  heightSource: BuildingFeature['properties']['heightSource'],
  levels: number | null,
): BuildingFeature {
  return {
    type: 'Feature',
    geometry: footprint(lat, lon),
    properties: { osm_type: 'way', osm_id: id, name, building: 'yes', isPart: false, heightMeters, levels, heightSource, attribution: OSM_ATTRIBUTION },
  };
}

/** The committed offline buildings sample (a few downtown blocks; heights mix measured + estimated). */
export const WORLD_BUILDINGS_FIXTURE: BuildingGeoJson = {
  type: 'FeatureCollection',
  metadata: {
    layer: 'buildings',
    source: 'osm-overpass',
    license: 'ODbL 1.0',
    attribution: OSM_ATTRIBUTION,
    commercialOutputOk: true,
    provenance: 'BOUNDED_FIXTURE',
    note: 'Committed offline buildings sample served when Online Mode is off. A small honest stand-in, not the live geometry of the requested place.',
    featureCount: 4,
    measuredHeights: 2,
    estimatedHeights: 2,
  },
  features: [
    building(9_000_001, 'Sample Tower', 33.4484, -112.0740, 80, 'measured', null),
    building(9_000_002, 'Sample Block', 33.4489, -112.0735, 6 * 3.2, 'levels-estimate', 6),
    building(9_000_003, 'Sample Shop', 33.4480, -112.0733, 6.4, 'default-estimate', null),
    building(9_000_004, 'Sample Hall', 33.4486, -112.0746, 24, 'measured', null),
  ],
};

// WHERE THE FIXTURE ACTUALLY IS. The footprints above are real downtown Phoenix coordinates,
// so this sample is an honest stand-in for exactly ONE place: that one. Serving it under any
// other place's name renders Phoenix and calls it London — which is what the operator saw.
// The world lane consults this before it will render fixture geometry for an asked place.
export const WORLD_FIXTURE_PLACE = { name: 'downtown Phoenix', latitude: 33.4484, longitude: -112.0740 } as const;

// ~0.05° ≈ 5.5 km: wide enough that any geocode of "Phoenix" / "downtown Phoenix" lands inside,
// tight enough that no other city can. Deliberately a crude box — this is a "is it THIS place"
// check, not a distance measurement, and a cheap comparison cannot drift.
const FIXTURE_PLACE_TOLERANCE_DEG = 0.05;

/** Is this coordinate the place the committed fixture actually depicts? */
export function isWorldFixturePlace(latitude: number, longitude: number): boolean {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return false;
  return Math.abs(latitude - WORLD_FIXTURE_PLACE.latitude) <= FIXTURE_PLACE_TOLERANCE_DEG
    && Math.abs(longitude - WORLD_FIXTURE_PLACE.longitude) <= FIXTURE_PLACE_TOLERANCE_DEG;
}

function road(id: number, name: string, highway: string, widthMeters: number, coords: Array<[number, number]>): RoadFeature {
  return {
    type: 'Feature',
    geometry: { type: 'LineString', coordinates: coords },
    properties: { osm_id: id, highway, name, widthMeters, attribution: OSM_ATTRIBUTION },
  };
}

/** The committed offline roads sample — a small grid framing the fixture blocks, served alongside the
 *  buildings fixture when a live pull is unavailable so the offline render still reads as a place. */
export const WORLD_ROADS_FIXTURE: RoadGeoJson = {
  type: 'FeatureCollection',
  metadata: {
    layer: 'roads',
    source: 'osm-overpass',
    license: 'ODbL 1.0',
    attribution: OSM_ATTRIBUTION,
    commercialOutputOk: true,
    provenance: 'BOUNDED_FIXTURE',
    note: 'Committed offline roads sample served when Online Mode is off or the live pull fails.',
    featureCount: 4,
  },
  features: [
    road(9_100_001, 'N 1st Ave', 'secondary', 16, [[-112.0742, 33.4478], [-112.0742, 33.4492]]),
    road(9_100_002, 'N 1st St', 'residential', 8, [[-112.0733, 33.4478], [-112.0733, 33.4492]]),
    road(9_100_003, 'W Adams St', 'secondary', 14, [[-112.0748, 33.4483], [-112.0730, 33.4483]]),
    road(9_100_004, 'W Washington St', 'residential', 8, [[-112.0748, 33.4489], [-112.0730, 33.4489]]),
  ],
};
