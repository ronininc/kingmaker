// CRM WALL BASEMAP — the real metro geography under the Command Wall's pins (baked around the
// operator's own merchants; the frame is DATA — env override → the committed asset's own bbox →
// this device's home — never a hardcoded city).
// The wall renders a REAL game-style city map (the operator's reference: Mirror's Edge
// Catalyst — light ground, pale geometry, alert colors loudest) — but it must NEVER depend
// on a live fetch: the map is baked ONCE from OpenStreetMap into a committed static asset
// (server/assets/crm-wall/phoenix-metro-basemap.geojson) and read from disk thereafter.
//
//   SOURCE: OpenStreetMap via the Overpass API (https://overpass-api.de/api/interpreter).
//   LICENSE: ODbL 1.0 — attribution "© OpenStreetMap contributors" is carried in the asset
//   metadata and MUST be rendered on the map itself (the wall component draws the cite-line).
//
// REFRESH IS A SEAM, NOT A CRON: POST /api/merchant/crm/wall/basemap/refresh (ROOT-gated)
// re-fetches through Solomon's governed egress lane and rewrites the asset + refreshedAt.
// No background downloads, ever — the 8GB idle surface stays offline-first by construction.
//
// Simplification is aggressive and stated: ways of the same road class are JOINED into
// chains, Douglas-Peucker'd (grid arterials collapse to a handful of vertices), and
// quantized to 4 decimals (~10 m — ≪1 px at metro scale). Tiny ponds are dropped by a named
// area threshold. Nothing is invented; only real OSM geometry, thinned.

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getRuntimeRoot } from '../utils/runtime-paths.js';
import { OSM_ATTRIBUTION, type OverpassElement, type OverpassResponse } from './gods-eye-submarine-cables.js';
import { governedGeospatialJsonFetch, type GeospatialJsonFetcher } from './gods-eye-geospatial-fetch.js';
import { homeBoundingBox, resolveDeviceHomeLocationSync, type DeviceHomeLocation } from './device-location.js';

// ── Frame ────────────────────────────────────────────────────────────────────────────────
export interface BasemapBbox { south: number; west: number; north: number; east: number }

/** Parse "south,west,north,east". */
export function parseBboxEnv(raw: string | undefined | null): BasemapBbox | null {
  const parts = String(raw ?? '').split(',').map((p) => Number(p.trim()));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return null;
  const [south, west, north, east] = parts;
  return south < north && west < east ? { south, west, north, east } : null;
}

/**
 * The frame a (re)bake covers. LOCATION AGNOSTIC — no city is baked into code:
 *   1. SOLOMON_CRM_WALL_BBOX ("s,w,n,e") — the operator's explicit frame;
 *   2. the committed asset's OWN bbox — a refresh re-bakes the area the merchants are already in;
 *   3. a metro-sized box around THIS DEVICE's home (device-location.ts).
 * null → nothing to bake around (the refresh says so instead of inventing a city).
 */
export function crmWallBasemapBbox(env: NodeJS.ProcessEnv = process.env, home: () => DeviceHomeLocation = () => resolveDeviceHomeLocationSync({ env })): BasemapBbox | null {
  const explicit = parseBboxEnv(env.SOLOMON_CRM_WALL_BBOX);
  if (explicit) return explicit;
  const current = readCrmWallBasemap();
  if (current.ok) {
    const [west, south, east, north] = current.basemap.metadata.bbox ?? [];
    if ([west, south, east, north].every((n) => Number.isFinite(n)) && south < north && west < east) return { south, west, north, east };
  }
  return homeBoundingBox(home());
}

export const OVERPASS_ENDPOINT = 'https://overpass-api.de/api/interpreter';
export const BASEMAP_LICENSE = 'ODbL 1.0';
/** Staleness horizon: past this the wall shows the quiet "say refresh" line. Not a cron. */
export const BASEMAP_STALE_DAYS = 90;

/** Downtown/district cores that get real building footprints (the low-poly-city clusters).
 *  Small boxes on purpose — full-metro footprints would blow the <3 MB asset budget; the
 *  clusters give the Catalyst massing where the eye lands. [south, west, north, east]. */
export const BUILDING_CLUSTERS: ReadonlyArray<{ name: string; box: [number, number, number, number] }> = [
  { name: 'downtown-midtown phoenix', box: [33.437, -112.085, 33.478, -112.063] },
  { name: 'tempe mill/asu', box: [33.414, -111.949, 33.433, -111.925] },
  { name: 'old town scottsdale', box: [33.486, -111.934, 33.502, -111.916] },
  { name: 'downtown mesa', box: [33.408, -111.845, 33.422, -111.82] },
  { name: 'downtown chandler', box: [33.298, -111.847, 33.31, -111.834] },
  { name: 'downtown glendale', box: [33.532, -112.192, 33.545, -112.176] },
  { name: 'westgate', box: [33.525, -112.268, 33.54, -112.25] },
  { name: 'downtown gilbert', box: [33.346, -111.795, 33.356, -111.784] },
];

// ── Asset shape ──────────────────────────────────────────────────────────────────────────
export type LonLat = [number, number];

export interface BasemapRoadProps { layer: 'road'; highway: 'motorway' | 'trunk' | 'primary' | 'secondary'; ref?: string }
export interface BasemapWaterProps { layer: 'water' }
export interface BasemapWaterwayProps { layer: 'waterway'; waterway: 'river' | 'canal' }
export interface BasemapBoundaryProps { layer: 'boundary'; name: string }
export interface BasemapBuildingProps { layer: 'building'; levels?: number }
export type BasemapProps = BasemapRoadProps | BasemapWaterProps | BasemapWaterwayProps | BasemapBoundaryProps | BasemapBuildingProps;

export interface BasemapFeature {
  type: 'Feature';
  geometry:
    | { type: 'LineString'; coordinates: LonLat[] }
    | { type: 'Polygon'; coordinates: LonLat[][] };
  properties: BasemapProps;
}

export interface CrmWallBasemap {
  type: 'FeatureCollection';
  metadata: {
    source: 'osm-overpass';
    endpoint: string;
    license: string;
    attribution: string;
    /** [west, south, east, north] */
    bbox: [number, number, number, number];
    refreshedAt: string;
    counts: { road: number; water: number; waterway: number; boundary: number; building: number };
    note: string;
  };
  features: BasemapFeature[];
}

// ── Asset location ───────────────────────────────────────────────────────────────────────
// The module runs from THREE layouts and the asset must resolve in all of them, or the
// packaged app ships a wall with no geography (an honest BASEMAP_ASSET_MISSING, but broken):
//   server/src/runtime/*.ts                 → server/assets            (dev via tsx)
//   server/dist/server/src/runtime/*.js     → server/assets            (tsc build; rootDir is the repo)
//   <runtime>/server/index.mjs (esbuild)    → <runtime>/server/assets  (desktop bundle; build-desktop-assets.mjs copies it)
// SOLOMON_RUNTIME_ROOT (the packaged runtime home) is the last fallback; an explicit
// SOLOMON_CRM_WALL_BASEMAP_PATH wins outright (tests point it at a scratch file).
const ASSET_REL = join('assets', 'crm-wall', 'phoenix-metro-basemap.geojson');
function resolveAssetPath(): string {
  const override = (process.env.SOLOMON_CRM_WALL_BASEMAP_PATH ?? '').trim();
  if (override) return resolve(override);
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(here, '..', '..', ASSET_REL),
    resolve(here, '..', '..', '..', '..', ASSET_REL),
    resolve(here, ASSET_REL),
    join(getRuntimeRoot(), ASSET_REL),
    join(getRuntimeRoot(), 'server', ASSET_REL),
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0];
}
const ASSET_PATH = resolveAssetPath();

export function crmWallBasemapAssetPath(): string { return ASSET_PATH; }

// ── Overpass queries (build/seed + refresh use the SAME three) ──────────────────────────
export function basemapOverpassQueries(bbox: BasemapBbox): { roads: string; water: string; boundaries: string; buildings: string } {
  const { south, west, north, east } = bbox;
  const box = `${south},${west},${north},${east}`;
  // Only the curated district clusters that sit INSIDE this frame (the table is data, not a default).
  const clusters = BUILDING_CLUSTERS.filter(({ box: [s, w, n, e] }) => s >= south && n <= north && w >= west && e <= east);
  const buildingClauses = clusters.map(({ box: b }) => `way["building"](${b.join(',')});`).join('');
  return {
    roads: `[out:json][timeout:180];way["highway"~"^(motorway|trunk|primary|secondary)$"](${box});out geom;`,
    water: `[out:json][timeout:180];(way["natural"="water"](${box});way["waterway"~"^(river|canal)$"](${box}););out geom;`,
    boundaries: `[out:json][timeout:180];relation["boundary"="administrative"]["admin_level"="8"](${box});out geom;`,
    buildings: `[out:json][timeout:180];(${buildingClauses});out geom;`,
  };
}

// ── Geometry: quantize + Douglas-Peucker + chain joining ────────────────────────────────
/** Simplification constants — stated, not tuned per call. Degrees; 0.0001° ≈ 10 m. */
const QUANT_DECIMALS = 4;
const ROAD_TOLERANCE = 0.0003;      // ~30 m — grid arterials collapse to straight runs
const WATERWAY_TOLERANCE = 0.0004;  // ~40 m
const WATER_TOLERANCE = 0.0003;     // ~30 m ring outline
const BOUNDARY_TOLERANCE = 0.0012;  // ~120 m — city outlines only need their silhouette
const MIN_WATER_AREA_DEG2 = 3e-6;   // ≈ 0.03 km² — drops backyard/golf ponds, keeps lakes
const BUILDING_QUANT_DECIMALS = 5;  // ~1 m — footprints are small; 4 decimals would mangle them
const BUILDING_TOLERANCE = 0.00003; // ~3 m — keeps the massing silhouette, sheds vertices
const MIN_BUILDING_AREA_DEG2 = 3e-8;   // ≈ 300 m² — commercial masses, not sheds and houses

function quantizeChain(points: LonLat[], decimals = QUANT_DECIMALS): LonLat[] {
  const factor = 10 ** decimals;
  const out: LonLat[] = [];
  for (const [lon, lat] of points) {
    const q: LonLat = [Math.round(lon * factor) / factor, Math.round(lat * factor) / factor];
    const prev = out[out.length - 1];
    if (!prev || prev[0] !== q[0] || prev[1] !== q[1]) out.push(q);
  }
  return out;
}

function perpDistSq(p: LonLat, a: LonLat, b: LonLat): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) { const ex = p[0] - a[0]; const ey = p[1] - a[1]; return ex * ex + ey * ey; }
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq));
  const ex = p[0] - (a[0] + t * dx);
  const ey = p[1] - (a[1] + t * dy);
  return ex * ex + ey * ey;
}

/** Iterative Douglas-Peucker (stack, not recursion — chains can run to thousands of points). */
export function simplifyChain(points: LonLat[], tolerance: number): LonLat[] {
  if (points.length <= 2) return points.slice();
  const tolSq = tolerance * tolerance;
  const keep = new Uint8Array(points.length);
  keep[0] = 1; keep[points.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, points.length - 1]];
  while (stack.length > 0) {
    const [start, end] = stack.pop()!;
    let maxDist = -1; let maxIndex = -1;
    for (let i = start + 1; i < end; i++) {
      const dist = perpDistSq(points[i], points[start], points[end]);
      if (dist > maxDist) { maxDist = dist; maxIndex = i; }
    }
    if (maxDist > tolSq && maxIndex > 0) {
      keep[maxIndex] = 1;
      stack.push([start, maxIndex], [maxIndex, end]);
    }
  }
  const out: LonLat[] = [];
  for (let i = 0; i < points.length; i++) if (keep[i]) out.push(points[i]);
  return out;
}

function ringAreaDeg2(ring: LonLat[]): number {
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    sum += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  }
  return Math.abs(sum / 2);
}

function chainOf(element: OverpassElement): LonLat[] {
  const geometry = Array.isArray(element.geometry) ? element.geometry : [];
  const out: LonLat[] = [];
  for (const point of geometry) {
    if (!point || !Number.isFinite(point.lat) || !Number.isFinite(point.lon)) continue;
    out.push([point.lon, point.lat]);
  }
  return out;
}

function endpointKey(point: LonLat): string { return `${point[0].toFixed(5)},${point[1].toFixed(5)}`; }

interface RawRoad { chain: LonLat[]; highway: BasemapRoadProps['highway']; ref: string | null; used: boolean }

/** Join contiguous same-class ways into long chains so Douglas-Peucker can collapse a
 *  10-mile straight arterial (40 OSM ways) into a couple of vertices. Junctions where more
 *  than two same-class ways meet stay cut — joining is only ever through degree-2 nodes. */
function joinRoadChains(roads: RawRoad[]): RawRoad[] {
  const byEndpoint = new Map<string, number[]>();
  roads.forEach((road, index) => {
    for (const point of [road.chain[0], road.chain[road.chain.length - 1]]) {
      const key = `${road.highway}|${endpointKey(point)}`;
      const list = byEndpoint.get(key);
      if (list) list.push(index); else byEndpoint.set(key, [index]);
    }
  });
  const joined: RawRoad[] = [];
  for (let seed = 0; seed < roads.length; seed++) {
    if (roads[seed].used) continue;
    roads[seed].used = true;
    let chain = roads[seed].chain.slice();
    const { highway } = roads[seed];
    let ref = roads[seed].ref;
    // Extend in both directions through degree-2 endpoints of the same class.
    for (const direction of ['tail', 'head'] as const) {
      for (;;) {
        const tip = direction === 'tail' ? chain[chain.length - 1] : chain[0];
        const candidates = (byEndpoint.get(`${highway}|${endpointKey(tip)}`) ?? []).filter((i) => !roads[i].used);
        if (candidates.length !== 1) break;
        const next = roads[candidates[0]];
        next.used = true;
        const tipKey = endpointKey(tip);
        let piece = next.chain.slice();
        if (endpointKey(piece[0]) !== tipKey) piece.reverse();
        if (endpointKey(piece[0]) !== tipKey) break; // malformed adjacency — stop honestly
        piece = piece.slice(1);
        chain = direction === 'tail' ? [...chain, ...piece] : [...piece.reverse(), ...chain];
        if (!ref && next.ref) ref = next.ref;
      }
    }
    joined.push({ chain, highway, ref, used: true });
  }
  return joined;
}

// ── Parse: raw Overpass responses → the committed basemap ───────────────────────────────
const ROAD_CLASSES = new Set(['motorway', 'trunk', 'primary', 'secondary']);

export function buildBasemapFromOverpass(
  roadsResponse: OverpassResponse,
  waterResponse: OverpassResponse,
  boundariesResponse: OverpassResponse,
  buildingsResponse: OverpassResponse,
  refreshedAt: string,
  bbox: BasemapBbox,
): CrmWallBasemap {
  const features: BasemapFeature[] = [];
  const counts = { road: 0, water: 0, waterway: 0, boundary: 0, building: 0 };

  // Water polygons + waterway lines (boundaries drawn first-under in the renderer, but the
  // asset orders water → road so a dumb painter's loop already stacks correctly).
  const waterwayRaw: Array<{ chain: LonLat[]; waterway: 'river' | 'canal' }> = [];
  for (const element of waterResponse.elements ?? []) {
    if (element.type !== 'way') continue;
    const chain = chainOf(element);
    if (chain.length < 2) continue;
    const natural = element.tags?.natural;
    const waterway = element.tags?.waterway;
    if (natural === 'water') {
      const closed = chain.length >= 4
        && chain[0][0] === chain[chain.length - 1][0] && chain[0][1] === chain[chain.length - 1][1];
      if (!closed) continue;
      if (ringAreaDeg2(chain) < MIN_WATER_AREA_DEG2) continue;
      let ring = quantizeChain(simplifyChain(chain, WATER_TOLERANCE));
      if (ring.length < 3) continue;
      const first = ring[0]; const last = ring[ring.length - 1];
      if (first[0] !== last[0] || first[1] !== last[1]) ring = [...ring, [first[0], first[1]]];
      if (ring.length < 4) continue;
      features.push({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [ring] }, properties: { layer: 'water' } });
      counts.water += 1;
    } else if (waterway === 'river' || waterway === 'canal') {
      waterwayRaw.push({ chain, waterway });
    }
  }
  for (const { chain, waterway } of waterwayRaw) {
    const simplified = quantizeChain(simplifyChain(chain, WATERWAY_TOLERANCE));
    if (simplified.length < 2) continue;
    features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: simplified }, properties: { layer: 'waterway', waterway } });
    counts.waterway += 1;
  }

  // City boundaries: stitch outer-role member ways into rings, then simplify hard.
  for (const element of boundariesResponse.elements ?? []) {
    if (element.type !== 'relation') continue;
    const name = element.tags?.name?.trim();
    if (!name) continue;
    const segments: LonLat[][] = [];
    for (const member of element.members ?? []) {
      if (member.type !== 'way' || (member.role && member.role !== 'outer')) continue;
      const chain = (member.geometry ?? [])
        .filter((p) => p && Number.isFinite(p.lat) && Number.isFinite(p.lon))
        .map((p): LonLat => [p.lon, p.lat]);
      if (chain.length >= 2) segments.push(chain);
    }
    for (const ring of stitchRings(segments)) {
      let simplified = quantizeChain(simplifyChain(ring, BOUNDARY_TOLERANCE));
      if (simplified.length < 3) continue;
      const first = simplified[0]; const last = simplified[simplified.length - 1];
      if (first[0] !== last[0] || first[1] !== last[1]) simplified = [...simplified, [first[0], first[1]]];
      if (simplified.length < 4) continue;
      features.push({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [simplified] }, properties: { layer: 'boundary', name } });
      counts.boundary += 1;
    }
  }

  // Buildings: only inside the declared district clusters (the parse is authoritative even
  // when the raw fetch overshoots a box), only real footprints, tiny structures dropped.
  for (const element of buildingsResponse.elements ?? []) {
    if (element.type !== 'way' || !element.tags?.building) continue;
    const chain = chainOf(element);
    const closed = chain.length >= 4
      && chain[0][0] === chain[chain.length - 1][0] && chain[0][1] === chain[chain.length - 1][1];
    if (!closed) continue;
    let cLon = 0; let cLat = 0;
    for (const [lon, lat] of chain) { cLon += lon; cLat += lat; }
    cLon /= chain.length; cLat /= chain.length;
    const inCluster = BUILDING_CLUSTERS.some(({ box: [s, w, n, e] }) => cLat >= s && cLat <= n && cLon >= w && cLon <= e);
    if (!inCluster) continue;
    if (ringAreaDeg2(chain) < MIN_BUILDING_AREA_DEG2) continue;
    let ring = quantizeChain(simplifyChain(chain, BUILDING_TOLERANCE), BUILDING_QUANT_DECIMALS);
    if (ring.length < 3) continue;
    const first = ring[0]; const last = ring[ring.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1]) ring = [...ring, [first[0], first[1]]];
    if (ring.length < 4) continue;
    const properties: BasemapBuildingProps = { layer: 'building' };
    const levelsRaw = Number.parseFloat(element.tags['building:levels'] ?? '');
    if (Number.isFinite(levelsRaw) && levelsRaw >= 1) properties.levels = Math.min(80, Math.round(levelsRaw));
    features.push({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [ring] }, properties });
    counts.building += 1;
  }

  // Roads: collect → join chains → simplify → quantize.
  const rawRoads: RawRoad[] = [];
  for (const element of roadsResponse.elements ?? []) {
    if (element.type !== 'way') continue;
    const highway = element.tags?.highway;
    if (!highway || !ROAD_CLASSES.has(highway)) continue;
    const chain = chainOf(element);
    if (chain.length < 2) continue;
    const ref = element.tags?.ref?.trim() || null;
    rawRoads.push({ chain, highway: highway as BasemapRoadProps['highway'], ref, used: false });
  }
  for (const road of joinRoadChains(rawRoads)) {
    const simplified = quantizeChain(simplifyChain(road.chain, ROAD_TOLERANCE));
    if (simplified.length < 2) continue;
    const properties: BasemapRoadProps = { layer: 'road', highway: road.highway };
    // refs only where a shield helps legibility (freeway net), not on every arterial
    if (road.ref && (road.highway === 'motorway' || road.highway === 'trunk')) properties.ref = road.ref;
    features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: simplified }, properties });
    counts.road += 1;
  }

  return {
    type: 'FeatureCollection',
    metadata: {
      source: 'osm-overpass',
      endpoint: OVERPASS_ENDPOINT,
      license: BASEMAP_LICENSE,
      attribution: OSM_ATTRIBUTION,
      bbox: [bbox.west, bbox.south, bbox.east, bbox.north],
      refreshedAt,
      counts,
      note: 'Metro basemap baked from OpenStreetMap (Overpass). Roads joined + Douglas-Peucker-simplified + 4-decimal quantized; ponds under ~0.03 km² and structures under ~120 m² dropped; building footprints only inside the declared district clusters. Rendered offline by the CRM Command Wall.',
    },
    features,
  };
}

/** Stitch boundary member ways into closed rings by shared endpoints. Unclosable leftovers
 *  are DROPPED (a partial city outline would lie about the border), never force-closed
 *  unless the gap is a single segment's join point. */
function stitchRings(segments: LonLat[][]): LonLat[][] {
  const rings: LonLat[][] = [];
  const pool = segments.map((s) => ({ chain: s, used: false }));
  for (let seed = 0; seed < pool.length; seed++) {
    if (pool[seed].used) continue;
    pool[seed].used = true;
    let ring = pool[seed].chain.slice();
    let guard = pool.length + 1;
    while (guard-- > 0) {
      const head = ring[0]; const tail = ring[ring.length - 1];
      if (endpointKey(head) === endpointKey(tail) && ring.length >= 4) break;
      const tailKey = endpointKey(tail);
      const nextIndex = pool.findIndex((p) => !p.used
        && (endpointKey(p.chain[0]) === tailKey || endpointKey(p.chain[p.chain.length - 1]) === tailKey));
      if (nextIndex < 0) break;
      pool[nextIndex].used = true;
      let piece = pool[nextIndex].chain.slice();
      if (endpointKey(piece[0]) !== tailKey) piece.reverse();
      ring = [...ring, ...piece.slice(1)];
    }
    const closed = endpointKey(ring[0]) === endpointKey(ring[ring.length - 1]) && ring.length >= 4;
    if (closed) rings.push(ring);
  }
  return rings;
}

// ── Asset IO ─────────────────────────────────────────────────────────────────────────────
export interface BasemapReadResult {
  ok: true;
  basemap: CrmWallBasemap;
  bytes: number;
}
export interface BasemapReadFailure {
  ok: false;
  /** Named failure — the wall renders this line instead of pretending geography exists. */
  error: 'BASEMAP_ASSET_MISSING' | 'BASEMAP_ASSET_CORRUPT';
  detail: string;
}

export function readCrmWallBasemap(): BasemapReadResult | BasemapReadFailure {
  if (!existsSync(ASSET_PATH)) {
    return { ok: false, error: 'BASEMAP_ASSET_MISSING', detail: `expected committed asset at ${ASSET_PATH}` };
  }
  try {
    const raw = readFileSync(ASSET_PATH, 'utf8');
    const parsed = JSON.parse(raw) as CrmWallBasemap;
    if (parsed?.type !== 'FeatureCollection' || !Array.isArray(parsed.features) || !parsed.metadata?.refreshedAt) {
      return { ok: false, error: 'BASEMAP_ASSET_CORRUPT', detail: 'asset is not a CrmWallBasemap FeatureCollection' };
    }
    return { ok: true, basemap: parsed, bytes: statSync(ASSET_PATH).size };
  } catch (error) {
    return { ok: false, error: 'BASEMAP_ASSET_CORRUPT', detail: error instanceof Error ? error.message : String(error) };
  }
}

export function writeCrmWallBasemap(basemap: CrmWallBasemap): { bytes: number; path: string } {
  mkdirSync(dirname(ASSET_PATH), { recursive: true });
  const body = JSON.stringify(basemap);
  writeFileSync(ASSET_PATH, body);
  return { bytes: Buffer.byteLength(body), path: ASSET_PATH };
}

// ── Refresh seam (ROOT route calls this; NEVER scheduled) ───────────────────────────────
export interface BasemapRefreshResult {
  refreshedAt: string;
  bytes: number;
  counts: CrmWallBasemap['metadata']['counts'];
}

export async function refreshCrmWallBasemap(
  fetcher: GeospatialJsonFetcher = governedGeospatialJsonFetch,
): Promise<BasemapRefreshResult> {
  const bbox = crmWallBasemapBbox();
  if (!bbox) throw new Error('BASEMAP_REFRESH_NO_FRAME: no SOLOMON_CRM_WALL_BBOX, no committed asset and no device home location to bake around');
  const queries = basemapOverpassQueries(bbox);
  const fetchOne = async (label: string, query: string): Promise<OverpassResponse> => {
    const result = await fetcher({
      url: OVERPASS_ENDPOINT,
      method: 'POST',
      body: `data=${encodeURIComponent(query)}`,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      reason: `crm-wall basemap refresh (${label})`,
    });
    if (!result.ok || !result.json) {
      throw new Error(`BASEMAP_REFRESH_FETCH_FAILED:${label}:${result.error ?? `status ${result.status}`}`);
    }
    return result.json as OverpassResponse;
  };
  // Sequential on purpose — Overpass rate-limits parallel queries from one origin.
  const roads = await fetchOne('roads', queries.roads);
  const water = await fetchOne('water', queries.water);
  const boundaries = await fetchOne('boundaries', queries.boundaries);
  const buildings = await fetchOne('buildings', queries.buildings);
  const refreshedAt = new Date().toISOString();
  const basemap = buildBasemapFromOverpass(roads, water, boundaries, buildings, refreshedAt, bbox);
  if (basemap.features.length === 0) {
    // An empty rebuild would blank the wall's geography — keep the committed asset instead.
    throw new Error('BASEMAP_REFRESH_EMPTY: Overpass returned no usable features; existing asset left untouched');
  }
  const { bytes } = writeCrmWallBasemap(basemap);
  return { refreshedAt, bytes, counts: basemap.metadata.counts };
}
