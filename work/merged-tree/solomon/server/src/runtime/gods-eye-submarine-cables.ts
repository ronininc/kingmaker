// SOVEREIGN SUBMARINE-CABLE LAYER — Solomon's own submarine-cable data, built from
// OpenStreetMap instead of the excluded TeleGeography dataset.
//
// WHY THIS EXISTS. The upstream God's Eye submarine-cable layer draws from TeleGeography
// (CC BY-NC-SA 3.0 — NonCommercial), which the scrub excludes: its bytes may not flow into a
// sold deliverable, so it is not vendored at all (gods-eye-provider.ts records it as the
// output-restricted `telegeography-cables` source with a sovereign build target). This module
// IS that build target: it turns a BOUNDED OpenStreetMap Overpass response — `route=submarine_cable`
// runs plus their landing points — into a SMALL governed GeoJSON layer under ODbL, which is
// commercial-clean with attribution. The capability stops renting the restricted dataset.
//
// The parse is PURE: Overpass JSON in, GeoJSON out, no network and no clock. That keeps it
// unit-testable against a captured fixture and keeps the fetch (gods-eye-geospatial-fetch.ts)
// and the render (app geospatial evidence renderer) honest about where the bytes came from.

export const OSM_ATTRIBUTION = '© OpenStreetMap contributors';
export const OSM_CABLE_LICENSE = 'ODbL 1.0';

/** One Overpass element as returned by `out geom`. Ways/relations carry inline geometry. */
export interface OverpassElement {
  type: 'node' | 'way' | 'relation';
  id: number;
  tags?: Record<string, string>;
  lat?: number;
  lon?: number;
  geometry?: Array<{ lat: number; lon: number }>;
  members?: Array<{ type: string; ref: number; role?: string; geometry?: Array<{ lat: number; lon: number }> }>;
}

export interface OverpassResponse {
  elements?: OverpassElement[];
}

export type CableFeatureKind = 'submarine-cable' | 'landing-point';

export interface CableFeatureProperties {
  osm_type: 'node' | 'way' | 'relation';
  osm_id: number;
  kind: CableFeatureKind;
  name: string | null;
  operator: string | null;
  cable: string | null;
  attribution: string;
}

export interface GeoJsonFeature {
  type: 'Feature';
  geometry:
    | { type: 'Point'; coordinates: [number, number] }
    | { type: 'LineString'; coordinates: Array<[number, number]> }
    | { type: 'MultiLineString'; coordinates: Array<Array<[number, number]>> };
  properties: CableFeatureProperties;
}

export interface CableGeoJson {
  type: 'FeatureCollection';
  /** Provenance carried at the top level so any consumer sees the ODbL terms + attribution. */
  metadata: {
    layer: 'submarine-cables';
    source: 'osm-overpass';
    license: string;
    attribution: string;
    commercialOutputOk: true;
    note: string;
    featureCount: number;
  };
  features: GeoJsonFeature[];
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

function lineFromGeometry(geometry: Array<{ lat: number; lon: number }> | undefined): Array<[number, number]> {
  if (!Array.isArray(geometry)) return [];
  const coords: Array<[number, number]> = [];
  for (const point of geometry) {
    const pair = toLonLat(point);
    if (pair) coords.push(pair);
  }
  return coords;
}

function propsFor(element: OverpassElement, kind: CableFeatureKind): CableFeatureProperties {
  return {
    osm_type: element.type,
    osm_id: element.id,
    kind,
    name: tagString(element.tags, 'name'),
    operator: tagString(element.tags, 'operator'),
    cable: tagString(element.tags, 'cable') ?? tagString(element.tags, 'communication:submarine_cable'),
    attribution: OSM_ATTRIBUTION,
  };
}

function isLandingPoint(element: OverpassElement): boolean {
  return element.type === 'node'
    && (tagString(element.tags, 'landing_point') === 'yes' || tagString(element.tags, 'submarine_cable') === 'landing_point');
}

function isCableRun(element: OverpassElement): boolean {
  const route = tagString(element.tags, 'route');
  const manMade = tagString(element.tags, 'man_made');
  return route === 'submarine_cable' || manMade === 'submarine_cable';
}

/**
 * Parse a BOUNDED Overpass response into a governed GeoJSON submarine-cable layer. Pure:
 * elements that do not carry usable geometry are dropped rather than guessed, and the result
 * always carries the ODbL + OSM attribution so a render can draw the cite-line honestly.
 */
export function parseOverpassCablesToGeoJson(
  response: OverpassResponse,
  options: { note?: string } = {},
): CableGeoJson {
  const elements = Array.isArray(response?.elements) ? response.elements : [];
  const features: GeoJsonFeature[] = [];

  for (const element of elements) {
    if (element.type === 'node' && isLandingPoint(element)) {
      const pair = toLonLat({ lat: element.lat as number, lon: element.lon as number });
      if (!pair) continue;
      features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: pair }, properties: propsFor(element, 'landing-point') });
      continue;
    }

    if (element.type === 'way' && isCableRun(element)) {
      const line = lineFromGeometry(element.geometry);
      if (line.length < 2) continue; // a single point is not a cable run
      features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: line }, properties: propsFor(element, 'submarine-cable') });
      continue;
    }

    if (element.type === 'relation' && isCableRun(element)) {
      const lines: Array<Array<[number, number]>> = [];
      for (const member of element.members ?? []) {
        const line = lineFromGeometry(member.geometry);
        if (line.length >= 2) lines.push(line);
      }
      if (lines.length === 0) continue;
      features.push({ type: 'Feature', geometry: { type: 'MultiLineString', coordinates: lines }, properties: propsFor(element, 'submarine-cable') });
    }
  }

  return {
    type: 'FeatureCollection',
    metadata: {
      layer: 'submarine-cables',
      source: 'osm-overpass',
      license: OSM_CABLE_LICENSE,
      attribution: OSM_ATTRIBUTION,
      commercialOutputOk: true,
      note: options.note ?? 'Sovereign submarine-cable layer built from OpenStreetMap (route=submarine_cable + landing points). Commercial-clean under ODbL with attribution.',
      featureCount: features.length,
    },
    features,
  };
}

/** Count features by kind — used by the render legend and the unit test. */
export function summariseCableLayer(layer: CableGeoJson): { cables: number; landingPoints: number } {
  let cables = 0;
  let landingPoints = 0;
  for (const feature of layer.features) {
    if (feature.properties.kind === 'submarine-cable') cables += 1;
    else if (feature.properties.kind === 'landing-point') landingPoints += 1;
  }
  return { cables, landingPoints };
}
