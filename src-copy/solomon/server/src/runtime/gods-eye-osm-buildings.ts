// SOVEREIGN OSM BUILDINGS LAYER — Solomon's own building-footprint data, built from
// OpenStreetMap, so a GODS_EYE world source can render a REAL PLACE (its buildings) through the
// construction lane instead of only ocean-spanning cable lines.
//
// WHY THIS EXISTS. The submarine-cable layer (gods-eye-submarine-cables.ts) proved the whole
// governed seam end-to-end — a BOUNDED Overpass response → a pure GeoJSON parse → the
// geospatial→scene adapter → the Blender/Godot lane → the evidence square. But cables are lines
// and points; they never make a place look like a place. A real place is its BUILDINGS: footprints
// with heights. This module is the second concrete layer on the same seam — `building=*` ways and
// relations inside a bbox, turned into a SMALL governed GeoJSON layer under ODbL (commercial-clean
// with attribution, exactly like the cable layer), so the "London 1986" test has real massing to
// construct from.
//
// CONSTRUCTION-FIRST, NOT DIFFUSION. Every building here is an EXPLICIT footprint carrying an
// EXPLICIT height — real geometry the adapter extrudes into a real solid. Nothing is hallucinated.
// Where OSM gives a measured `height`, that is used verbatim; where it gives only
// `building:levels`, the height is a STATED estimate (levels × storey height); where it gives
// neither, a STATED default is used. The provenance of every height travels on the feature
// (`heightSource`) so a render/cite-line can say honestly which buildings are measured and which
// are estimated — prove-before-speak, at the per-building level.
//
// The parse is PURE: Overpass JSON in, GeoJSON out, no network and no clock — unit-testable against
// a captured fixture, and it keeps the fetch (gods-eye-geospatial-fetch.ts) and the render honest
// about where the bytes came from. It reuses the same OverpassResponse/OverpassElement shape the
// cable parser already defines, so both layers speak the one Overpass dialect.

import {
  OSM_ATTRIBUTION,
  OSM_CABLE_LICENSE as OSM_ODBL_LICENSE,
  type OverpassElement,
  type OverpassResponse,
} from './gods-eye-submarine-cables.js';
import { overpassDateSetting } from './gods-eye-temporal.js';

/** Typical storey height in metres, used ONLY to estimate a height from `building:levels` when no
 *  measured `height` tag exists. A stated convention, not a claim of per-building accuracy. */
export const METERS_PER_LEVEL = 3.2;

/** Fallback height in metres for a building that carries neither `height` nor `building:levels`.
 *  Two storeys — deliberately modest so an unknown-height building never fabricates a tower. */
export const DEFAULT_BUILDING_HEIGHT_M = METERS_PER_LEVEL * 2;

/** Floor/ceiling for any derived height, so a malformed or hostile tag (a 5,000 m "building",
 *  a zero, a negative) can never produce absurd or invisible massing downstream. */
const MIN_BUILDING_HEIGHT_M = 2;
const MAX_BUILDING_HEIGHT_M = 900; // ~ the tallest real structures on Earth; anything above is a bad tag.

/** Typical height in metres by OSM `building` class, used ONLY when a building carries no measured or
 *  levels-derived height. A STATED per-purpose estimate (an office reads taller than a house), far
 *  closer than a flat 2-storey default — still an estimate, marked 'type-default' and tinted as one. */
const TYPE_DEFAULT_HEIGHT_M: Record<string, number> = {
  office: 24, commercial: 14, retail: 7, supermarket: 8, kiosk: 3,
  apartments: 18, residential: 12, dormitory: 18, hotel: 30,
  house: 6, detached: 6, semidetached_house: 6, terrace: 8, bungalow: 4, cabin: 4,
  tower: 60, skyscraper: 120, hospital: 28, university: 20, college: 18, school: 9,
  church: 20, cathedral: 45, chapel: 10, mosque: 18, temple: 15, civic: 15,
  government: 20, public: 15, courthouse: 22, bank: 16, theatre: 18, cinema: 14,
  parking: 12, garage: 3, garages: 3, carport: 3, shed: 3, hut: 3, roof: 3,
  industrial: 10, warehouse: 11, manufacture: 12, hangar: 14, factory: 12,
  stadium: 28, grandstand: 16, sports_hall: 12, train_station: 14, transportation: 12,
};

/** Where a building's height came from — carried per-feature so a render can say so honestly. Only
 *  'measured' (an explicit height/building:height tag) counts as a real measurement; every other
 *  source is an estimate and is tinted distinctly on the render. */
export type BuildingHeightSource = 'measured' | 'est-tag' | 'levels-estimate' | 'type-default' | 'default-estimate';

export interface BuildingFeatureProperties {
  osm_type: 'way' | 'relation';
  osm_id: number;
  name: string | null;
  /** OSM `building` (or `building:part`) tag value ('yes', 'residential', 'commercial', 'church', …). */
  building: string;
  /** TRUE when this feature is an OSM `building:part` element (a tower/podium piece that carries the
   *  real height of a complex building), not a base building footprint. */
  isPart: boolean;
  /** Metres. Measured when heightSource === 'measured'; otherwise a STATED estimate. */
  heightMeters: number;
  /** Storeys when known (from `building:levels`), else null. */
  levels: number | null;
  heightSource: BuildingHeightSource;
  attribution: string;
}

export interface BuildingFeature {
  type: 'Feature';
  /** A closed footprint ring. Polygon coordinates are [ [ [lon,lat], … ] ] (one outer ring). */
  geometry: { type: 'Polygon'; coordinates: Array<Array<[number, number]>> };
  properties: BuildingFeatureProperties;
}

export interface BuildingGeoJson {
  type: 'FeatureCollection';
  metadata: {
    layer: 'buildings';
    source: 'osm-overpass';
    license: string;
    attribution: string;
    commercialOutputOk: true;
    /** Present on a committed BOUNDED_FIXTURE so a consumer sees the bytes are local, not a live pull. */
    provenance?: string;
    note: string;
    featureCount: number;
    /** How many footprints carry a MEASURED height vs an estimate — for an honest render legend. */
    measuredHeights: number;
    estimatedHeights: number;
  };
  features: BuildingFeature[];
}

/** A bounding box in Overpass order: south, west, north, east. Mirrors gods-eye-geospatial-fetch. */
export type BuildingsBoundingBox = [number, number, number, number];

/**
 * Build a BOUNDED Overpass query for building footprints inside a bbox. `out geom` returns inline
 * geometry so no second round-trip is needed; the limit caps the response size. Both ways
 * (simple buildings) and relations (multipolygon buildings with courtyards) are requested; the
 * parser reads the outer ring of each.
 */
export function buildingsOverpassQuery(bbox: BuildingsBoundingBox, limit = 12000, date?: string): string {
  const [south, west, north, east] = bbox;
  const box = `${south},${west},${north},${east}`;
  // A validated `[date:"…"]` setting (4-D attic data) queries OSM as of that instant; '' when no date.
  return [
    `[out:json][timeout:60]${overpassDateSetting(date)};`,
    '(',
    `  way["building"](${box});`,
    `  relation["building"]["type"="multipolygon"](${box});`,
    // building:part elements carry the REAL height of complex buildings (towers/podiums) under the
    // Simple-3D-Buildings schema — fetch them so a downtown skyline is measured, not defaulted flat.
    `  way["building:part"](${box});`,
    ');',
    `out geom ${limit};`,
  ].join('\n');
}

function tagString(tags: Record<string, string> | undefined, key: string): string | null {
  const value = tags?.[key];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** A coordinate pair is valid only when both parts are finite and in range. GeoJSON is [lon, lat]. */
function toLonLat(point: { lat: number; lon: number } | undefined): [number, number] | null {
  if (!point) return null;
  const { lat, lon } = point;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  return [lon, lat];
}

/** Parse a leading number out of an OSM measurement tag ("18", "18 m", "18.5m"), or null. OSM
 *  `height` is metres by convention; a value with explicit feet ("59'") is rejected rather than
 *  silently misread as metres. */
function parseMeters(raw: string | null): number | null {
  if (raw === null) return null;
  if (/['′]|\bft\b|\bfeet\b/i.test(raw)) return null; // feet units: don't guess a conversion, drop to estimate.
  const match = /^\s*(-?\d+(?:\.\d+)?)/.exec(raw);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}

function clampHeight(meters: number): number {
  if (!Number.isFinite(meters)) return DEFAULT_BUILDING_HEIGHT_M;
  return Math.min(MAX_BUILDING_HEIGHT_M, Math.max(MIN_BUILDING_HEIGHT_M, meters));
}

/** Resolve a building's height and the PROVENANCE of that height, in priority order (best data first):
 *  measured `height`/`building:height` → `est_height` tag → `building:levels`(+`roof:levels`) estimate →
 *  per-type default by `building` class → stated flat default. Never guesses silently; only the first
 *  branch counts as 'measured'. */
function resolveHeight(
  tags: Record<string, string> | undefined,
  buildingClass: string,
): { heightMeters: number; levels: number | null; heightSource: BuildingHeightSource } {
  const measured = parseMeters(tagString(tags, 'height')) ?? parseMeters(tagString(tags, 'building:height'));
  const est = parseMeters(tagString(tags, 'est_height'));
  const levelsRaw = parseMeters(tagString(tags, 'building:levels'));
  const roofRaw = parseMeters(tagString(tags, 'roof:levels'));
  const levels = levelsRaw !== null && levelsRaw > 0 ? Math.round(levelsRaw) : null;
  const roofLevels = roofRaw !== null && roofRaw > 0 ? Math.round(roofRaw) : 0;

  if (measured !== null && measured > 0) {
    return { heightMeters: clampHeight(measured), levels, heightSource: 'measured' };
  }
  if (est !== null && est > 0) {
    return { heightMeters: clampHeight(est), levels, heightSource: 'est-tag' };
  }
  if (levels !== null) {
    return { heightMeters: clampHeight((levels + roofLevels) * METERS_PER_LEVEL), levels, heightSource: 'levels-estimate' };
  }
  const typeHeight = TYPE_DEFAULT_HEIGHT_M[buildingClass];
  if (typeHeight !== undefined) {
    return { heightMeters: clampHeight(typeHeight), levels: null, heightSource: 'type-default' };
  }
  return { heightMeters: DEFAULT_BUILDING_HEIGHT_M, levels: null, heightSource: 'default-estimate' };
}

/** Build a CLOSED footprint ring from an ordered [lon,lat] chain. A ring needs at least 3 distinct
 *  vertices; the first vertex is repeated at the end so the polygon is well-formed. Returns null
 *  when the geometry is too thin to be a footprint (dropped, never padded with invented points). */
function closedRing(chain: Array<[number, number]>): Array<[number, number]> | null {
  const distinct: Array<[number, number]> = [];
  for (const pair of chain) {
    const previous = distinct[distinct.length - 1];
    if (!previous || previous[0] !== pair[0] || previous[1] !== pair[1]) distinct.push(pair);
  }
  // If the source already closed the ring, drop the duplicate last point before the count check.
  if (distinct.length >= 2) {
    const first = distinct[0];
    const last = distinct[distinct.length - 1];
    if (first[0] === last[0] && first[1] === last[1]) distinct.pop();
  }
  if (distinct.length < 3) return null;
  return [...distinct, distinct[0]];
}

function lonLatChain(geometry: Array<{ lat: number; lon: number }> | undefined): Array<[number, number]> {
  if (!Array.isArray(geometry)) return [];
  const coords: Array<[number, number]> = [];
  for (const point of geometry) {
    const pair = toLonLat(point);
    if (pair) coords.push(pair);
  }
  return coords;
}

/** The outer ring of a way, or of a multipolygon relation's `outer` members (the first usable one). */
function outerRingOf(element: OverpassElement): Array<[number, number]> | null {
  if (element.type === 'way') return closedRing(lonLatChain(element.geometry));
  if (element.type === 'relation') {
    for (const member of element.members ?? []) {
      if (member.type === 'way' && (member.role === 'outer' || !member.role)) {
        const ring = closedRing(lonLatChain(member.geometry));
        if (ring) return ring;
      }
    }
  }
  return null;
}

function propsFor(element: OverpassElement, isPart: boolean, buildingClass: string): BuildingFeatureProperties {
  const { heightMeters, levels, heightSource } = resolveHeight(element.tags, buildingClass);
  return {
    osm_type: element.type as 'way' | 'relation',
    osm_id: element.id,
    name: tagString(element.tags, 'name'),
    building: buildingClass,
    isPart,
    heightMeters,
    levels,
    heightSource,
    attribution: OSM_ATTRIBUTION,
  };
}

/**
 * Parse a BOUNDED Overpass response into a governed GeoJSON buildings layer. Pure: elements that do
 * not carry a usable footprint ring are dropped rather than guessed, and every feature carries the
 * ODbL + OSM attribution plus its own height provenance so a render can draw an honest cite-line.
 */
export function parseOverpassBuildingsToGeoJson(
  response: OverpassResponse,
  options: { note?: string } = {},
): BuildingGeoJson {
  const elements = Array.isArray(response?.elements) ? response.elements : [];
  const features: BuildingFeature[] = [];
  let measuredHeights = 0;
  let estimatedHeights = 0;

  for (const element of elements) {
    if (element.type !== 'way' && element.type !== 'relation') continue;
    const buildingTag = tagString(element.tags, 'building');
    const partTag = tagString(element.tags, 'building:part');
    if (buildingTag === null && partTag === null) continue; // only real buildings / building parts
    const isPart = buildingTag === null && partTag !== null;
    const buildingClass = buildingTag ?? partTag ?? 'yes';
    const ring = outerRingOf(element);
    if (!ring) continue; // no usable footprint — drop, never invent one
    const properties = propsFor(element, isPart, buildingClass);
    // A pure building:part's whole purpose is to carry a real height; one WITHOUT a real/levels height
    // would only add an overlapping default slab, so drop it (never a defaulted part).
    if (isPart && properties.heightSource !== 'measured' && properties.heightSource !== 'est-tag' && properties.heightSource !== 'levels-estimate') continue;
    if (properties.heightSource === 'measured') measuredHeights += 1;
    else estimatedHeights += 1;
    features.push({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [ring] }, properties });
  }

  return {
    type: 'FeatureCollection',
    metadata: {
      layer: 'buildings',
      source: 'osm-overpass',
      license: OSM_ODBL_LICENSE,
      attribution: OSM_ATTRIBUTION,
      commercialOutputOk: true,
      note: options.note ?? 'Sovereign buildings layer built from OpenStreetMap building footprints (building=*). Heights are measured where OSM records them and STATED estimates otherwise. Commercial-clean under ODbL with attribution.',
      featureCount: features.length,
      measuredHeights,
      estimatedHeights,
    },
    features,
  };
}

/** Count footprints and height provenance — used by the render legend and the unit test. */
export function summariseBuildingsLayer(layer: BuildingGeoJson): { buildings: number; measured: number; estimated: number } {
  return {
    buildings: layer.features.length,
    measured: layer.metadata.measuredHeights,
    estimated: layer.metadata.estimatedHeights,
  };
}
