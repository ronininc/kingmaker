// SOVEREIGN OSM ROADS LAYER — the street network that turns a massing model into a recognizable
// PLACE. A city is legible by its streets as much as its buildings; without them the footprints read
// as a scatter. This is the third concrete layer on the same governed Overpass seam (cables →
// buildings → roads), same ODbL/OSM provenance, same pure-parse discipline.
//
// QUALITY IS NOT TRADED FOR COMPUTE. Every road's FULL vertex chain is kept — no destructive
// subsampling — and the query is bounded by the VIEW (bbox), not by an arbitrary feature count, so
// the whole street network inside the view is rendered. Compute is lowered downstream by MERGING all
// roads into one mesh and by view/LOD streaming, never by discarding streets.
//
// Pure: Overpass JSON in, GeoJSON out, no network, no clock — unit-testable against a fixture.

import {
  OSM_ATTRIBUTION,
  OSM_CABLE_LICENSE as OSM_ODBL_LICENSE,
  type OverpassElement,
  type OverpassResponse,
} from './gods-eye-submarine-cables.js';
import { overpassDateSetting } from './gods-eye-temporal.js';

/** Full road WIDTH in metres by OSM `highway` class — used to draw a ribbon of the right heft so a
 *  motorway reads wider than a footpath. A stated visualization convention, not a survey width. */
const ROAD_WIDTH_BY_CLASS: Record<string, number> = {
  motorway: 24, trunk: 22, motorway_link: 12, trunk_link: 12,
  primary: 16, primary_link: 9,
  secondary: 12, secondary_link: 8,
  tertiary: 9, tertiary_link: 7,
  residential: 7, unclassified: 7, living_street: 6,
  service: 4, track: 4,
  pedestrian: 5, footway: 2.5, path: 2.5, cycleway: 2.5, steps: 2,
};
const DEFAULT_ROAD_WIDTH_M = 6;
/** Clamp so a bad `width` tag can't draw an absurd ribbon. */
const MIN_ROAD_WIDTH_M = 1.5;
const MAX_ROAD_WIDTH_M = 60;

export interface RoadFeatureProperties {
  osm_id: number;
  highway: string;
  name: string | null;
  /** Metres — resolved from an explicit `width`/`lanes` tag when present, else the class default. */
  widthMeters: number;
  attribution: string;
}

export interface RoadFeature {
  type: 'Feature';
  geometry: { type: 'LineString'; coordinates: Array<[number, number]> };
  properties: RoadFeatureProperties;
}

export interface RoadGeoJson {
  type: 'FeatureCollection';
  metadata: {
    layer: 'roads';
    source: 'osm-overpass';
    license: string;
    attribution: string;
    commercialOutputOk: true;
    provenance?: string;
    note: string;
    featureCount: number;
  };
  features: RoadFeature[];
}

export type RoadsBoundingBox = [number, number, number, number];

/**
 * Build a VIEW-bounded Overpass query for the street network inside a bbox. The `limit` is a high
 * SAFETY ceiling, not a quality knob — the bbox is what bounds the working set, so the whole street
 * network in view is returned (downsizing compute by view, never by dropping streets).
 */
export function roadsOverpassQuery(bbox: RoadsBoundingBox, limit = 12000, date?: string): string {
  const [south, west, north, east] = bbox;
  const box = `${south},${west},${north},${east}`;
  return [
    `[out:json][timeout:60]${overpassDateSetting(date)};`,
    `way["highway"](${box});`,
    `out geom ${limit};`,
  ].join('\n');
}

function tagString(tags: Record<string, string> | undefined, key: string): string | null {
  const value = tags?.[key];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function toLonLat(point: { lat: number; lon: number } | undefined): [number, number] | null {
  if (!point) return null;
  const { lat, lon } = point;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  return [lon, lat];
}

/** Keep the FULL vertex chain — a road's shape is its bends; subsampling would trade the quality we
 *  are explicitly preserving. Only out-of-range/malformed points are dropped, never guessed. */
function fullChain(geometry: Array<{ lat: number; lon: number }> | undefined): Array<[number, number]> {
  if (!Array.isArray(geometry)) return [];
  const coords: Array<[number, number]> = [];
  for (const point of geometry) {
    const pair = toLonLat(point);
    if (pair) coords.push(pair);
  }
  return coords;
}

function parseWidthMeters(raw: string | null): number | null {
  if (raw === null) return null;
  const match = /^\s*(-?\d+(?:\.\d+)?)/.exec(raw);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/** Resolve a road's ribbon width: an explicit `width` tag wins, then `lanes`×~3.2 m, then the class
 *  default — always clamped to a sane range. */
function resolveWidth(tags: Record<string, string> | undefined, highway: string): number {
  const explicit = parseWidthMeters(tagString(tags, 'width'));
  if (explicit !== null) return Math.min(MAX_ROAD_WIDTH_M, Math.max(MIN_ROAD_WIDTH_M, explicit));
  const lanes = parseWidthMeters(tagString(tags, 'lanes'));
  if (lanes !== null) return Math.min(MAX_ROAD_WIDTH_M, Math.max(MIN_ROAD_WIDTH_M, lanes * 3.2));
  return ROAD_WIDTH_BY_CLASS[highway] ?? DEFAULT_ROAD_WIDTH_M;
}

/**
 * Parse a BOUNDED Overpass response into a governed GeoJSON roads layer. Pure: highway ways with a
 * usable ≥2-vertex chain become LineStrings carrying the full geometry; everything else is dropped,
 * never guessed. Carries ODbL + OSM attribution so a render draws the cite-line honestly.
 */
export function parseOverpassRoadsToGeoJson(
  response: OverpassResponse,
  options: { note?: string } = {},
): RoadGeoJson {
  const elements = Array.isArray(response?.elements) ? response.elements : [];
  const features: RoadFeature[] = [];

  for (const element of elements) {
    if (element.type !== 'way') continue;
    const highway = tagString(element.tags, 'highway');
    if (!highway) continue;
    const line = fullChain((element as OverpassElement).geometry);
    if (line.length < 2) continue;
    features.push({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: line },
      properties: {
        osm_id: element.id,
        highway,
        name: tagString(element.tags, 'name'),
        widthMeters: resolveWidth(element.tags, highway),
        attribution: OSM_ATTRIBUTION,
      },
    });
  }

  return {
    type: 'FeatureCollection',
    metadata: {
      layer: 'roads',
      source: 'osm-overpass',
      license: OSM_ODBL_LICENSE,
      attribution: OSM_ATTRIBUTION,
      commercialOutputOk: true,
      note: options.note ?? 'Sovereign roads layer built from OpenStreetMap highway ways (full geometry, view-bounded). Commercial-clean under ODbL with attribution.',
      featureCount: features.length,
    },
    features,
  };
}

/** Total road segments across the layer — a compute cue (segments drive the ribbon quad count). */
export function summariseRoadsLayer(layer: RoadGeoJson): { roads: number; segments: number } {
  let segments = 0;
  for (const feature of layer.features) segments += Math.max(0, feature.geometry.coordinates.length - 1);
  return { roads: layer.features.length, segments };
}
