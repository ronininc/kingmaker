// GEOSPATIAL → SCENE adapter — the seam that lets a GODS_EYE world source actually feed real
// Blender geometry through the existing scene/media pipeline, instead of God's Eye evidence
// staying paperwork (a `reason` string and a `layer` name attached to the commit) while the
// scene graph is filled by the synthetic generateGameWorld regardless of world source.
//
// WHY THIS EXISTS. `sceneObjectsFrom` (scene-media-producer.ts) already turns a GENERATED game
// world graph into the Blender worker's WorkerObject[] shape. `acquireGeospatialEvidence`
// (gods-eye-geospatial-evidence.ts) already turns a real place into a governed
// GeospatialFeatureCollection (real OSM lon/lat geometry — submarine cables today, any bounded
// GeoJSON layer structurally). Nothing converted the SECOND into the FIRST's output shape, so a
// GODS_EYE world source had no path to real geometry — this module is that path.
//
// COORDINATE CONVENTION (matches sceneObjectsFrom / the Blender worker exactly — see
// server/voice-sidecar/blender_titan_worker.py: `location = bounded_vector(item.get("position"), ...)`
// fed straight into `bpy.ops.*.add(location=...)`, i.e. Blender's native Z-up axis order):
//   position[0] (x), position[1] (y) — the ground plane, Z-up worker-space.
//   position[2] (z) — height/up, exactly like sceneObjectsFrom's SUBJECT bump (`(z || 1) + 0.7`)
//   and its backdrop massing (`z: 6.5`).
// Real-world lon/lat is NOT worker-space, so it is projected through a local equirectangular
// flattening centered on the feature collection's own bounding-box center — the only projection
// that is both a pure function of the input (no external projection library, no network) and
// accurate at the bounded, sub-continental scale God's Eye bboxes are drawn at (Overpass calls
// are bbox-limited; see gods-eye-geospatial-fetch.ts).
//
// The adapter is PURE: GeospatialFeatureCollection in, WorkerObject[] out, no I/O, no clock.

import type { GeospatialFeatureCollection } from './gods-eye-geospatial-evidence.js';
import type { WorkerObject } from './scene-media-producer.js';
import type { BuildingGeoJson, BuildingFeature } from './gods-eye-osm-buildings.js';
import type { RoadGeoJson } from './gods-eye-osm-roads.js';
import type { TerrainHeightfield } from './gods-eye-terrain.js';

/** Scene units per degree of longitude/latitude at the collection's own reference latitude.
 *  Chosen so a typical city-scale God's Eye bbox (~0.1°-0.5° across) lands inside the same
 *  legible footprint sceneObjectsFrom already uses for its backdrop massing (roughly ±20 units) —
 *  a visualization scale, not a claim of physical-unit accuracy. */
const SCENE_UNITS_PER_DEGREE = 60;

/** Ground-plane marker for a real landing-point / point-of-interest feature — amber, distinct from
 *  sceneObjectsFrom's SUBJECT orange so a real-evidence marker and a synthetic subject never read
 *  as the same thing on one canvas. */
const LANDING_POINT_COLOR: [number, number, number] = [0.98, 0.78, 0.16];
/** Vertex-chain marker color for a line/route feature (a submarine cable run, a road, a boundary) —
 *  a cool, undersea-cable blue so linear ground-truth geometry reads distinctly from both the
 *  landing-point markers and sceneObjectsFrom's warm SUBJECT/PLATFORM palette. */
const ROUTE_VERTEX_COLOR: [number, number, number] = [0.16, 0.58, 0.94];
/** Backdrop massing so a geospatial scene reads with depth instead of floating on a void — same
 *  role as sceneObjectsFrom's CONTEXT cubes, distinct dark-slate tone kept local to this adapter
 *  since it composes a different (real-world) scene, not the generated game world. */
const GEO_CONTEXT_COLOR: [number, number, number] = [0.06, 0.08, 0.12];

/** A vertex chain longer than this is subsampled evenly so one very long real-world route (a
 *  cable spanning an ocean) cannot blow the object budget of one scene. This is the DEFAULT and
 *  also the fallback for an invalid caller override — see normalizeMaxVerticesPerLine. */
const MAX_VERTICES_PER_LINE = 24;

/** Hard ceiling on `options.maxVerticesPerLine`, independent of anything a caller passes in. NaN,
 *  +/-Infinity, and absurdly large finite overrides must never be able to disable or blow past this
 *  per-feature budget — see normalizeMaxVerticesPerLine. */
const MAX_VERTICES_PER_LINE_HARD_CAP = 500;

/** Hard ceiling on the TOTAL number of feature-derived markers (point spheres + line/polygon vertex
 *  cubes) one call emits, regardless of how many features the collection carries. Per-feature
 *  subsampling alone bounds any ONE feature but not a collection with many features, each individually
 *  under its cap — this bounds the sum. The backdrop-massing cubes are appended afterward and are not
 *  subject to this ceiling (a small, fixed, non-scaling cost). */
const MAX_OBJECTS_PER_COLLECTION = 5_000;

/**
 * Normalize a caller-supplied `maxVerticesPerLine` override to a finite integer within
 * [2, MAX_VERTICES_PER_LINE_HARD_CAP]. NaN, +/-Infinity, a fractional value, or anything non-numeric
 * falls back to the built-in default (MAX_VERTICES_PER_LINE) — never silently emits zero vertices,
 * which is what `Math.max(2, NaN)` used to do (NaN propagates through every comparison, so
 * subsampleVertices's own loop bound became NaN and produced an empty chain). A non-positive value
 * floors at 2 (a chain's first and last vertex, the minimum subsampleVertices ever keeps); a value
 * above the hard cap is clamped to it rather than left unbounded (Infinity used to disable the cap
 * entirely, since `points.length <= Infinity` is always true).
 */
function normalizeMaxVerticesPerLine(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) return MAX_VERTICES_PER_LINE;
  if (value < 2) return 2;
  if (value > MAX_VERTICES_PER_LINE_HARD_CAP) return MAX_VERTICES_PER_LINE_HARD_CAP;
  return value;
}

interface LooseGeoJsonGeometry {
  type?: unknown;
  coordinates?: unknown;
}

interface LooseGeoJsonFeature {
  type?: unknown;
  geometry?: LooseGeoJsonGeometry | null;
  properties?: Record<string, unknown> | null;
}

function isFiniteLonLat(candidate: unknown): candidate is [number, number] {
  if (!Array.isArray(candidate) || candidate.length < 2) return false;
  const [lon, lat] = candidate;
  return typeof lon === 'number' && typeof lat === 'number'
    && Number.isFinite(lon) && Number.isFinite(lat)
    && lon >= -180 && lon <= 180 && lat >= -90 && lat <= 90;
}

/** Recursively flattens ANY GeoJSON coordinates array (Point/LineString/Polygon/MultiLineString/
 *  MultiPolygon/MultiPoint — nesting depth varies by type) down to the [lon, lat] pairs it carries,
 *  in original order. Out-of-range or malformed pairs are dropped, never guessed. */
function flattenLonLatPairs(coordinates: unknown, out: Array<[number, number]> = []): Array<[number, number]> {
  if (isFiniteLonLat(coordinates)) { out.push([coordinates[0], coordinates[1]]); return out; }
  if (Array.isArray(coordinates)) for (const entry of coordinates) flattenLonLatPairs(entry, out);
  return out;
}

/** Every [lon, lat] vertex any feature in the collection carries — used only to find the
 *  projection's reference point (the bbox center), never emitted itself. */
function allLonLatPairs(collection: GeospatialFeatureCollection): Array<[number, number]> {
  const pairs: Array<[number, number]> = [];
  for (const raw of collection.features ?? []) {
    const feature = raw as LooseGeoJsonFeature;
    if (feature?.geometry?.coordinates !== undefined) flattenLonLatPairs(feature.geometry.coordinates, pairs);
  }
  return pairs;
}

/** Shortest signed angular delta from `ref` to `lon`, wrapped into (-180, 180]. Plain subtraction
 *  (`lon - ref`) is correct everywhere EXCEPT across the antimeridian, where two features at, say,
 *  +179.5 and -179.2 are really only ~1.3° apart but a naive difference reads ~358.7°. Whenever the
 *  raw difference is already within ±180° this returns exactly that difference (bit-identical to the
 *  old plain-subtraction behavior), so ordinary non-wrapping collections are unaffected. */
function wrappedLonDelta(lon: number, ref: number): number {
  let delta = (lon - ref) % 360;
  if (delta > 180) delta -= 360;
  else if (delta < -180) delta += 360;
  return delta;
}

/** The bounding-box center of every coordinate the collection carries — the local projection's
 *  reference point, so the scene is centered on the evidence rather than on the globe's origin.
 *  Longitude is resolved in CIRCULAR space: every pair's longitude is first unwrapped relative to
 *  the first pair's own longitude (the shortest-delta anchor), so a collection straddling the
 *  antimeridian (features near +179 and -179) is measured as the narrow span it really is, never
 *  the ~358-degree span an ordinary min/max would compute across the wrap. Feature/vertex order is
 *  untouched — this only changes how the reference point's longitude is computed. */
function referenceOrigin(pairs: Array<[number, number]>): { lon: number; lat: number } {
  if (pairs.length === 0) return { lon: 0, lat: 0 };
  const lonAnchor = pairs[0][0];
  let minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity;
  for (const [lon, lat] of pairs) {
    const unwrappedLon = lonAnchor + wrappedLonDelta(lon, lonAnchor);
    if (unwrappedLon < minLon) minLon = unwrappedLon;
    if (unwrappedLon > maxLon) maxLon = unwrappedLon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }
  return { lon: (minLon + maxLon) / 2, lat: (minLat + maxLat) / 2 };
}

/** Local equirectangular projection: [lon, lat] → worker-space [x, y], centered on `origin`, with
 *  longitude scaled by cos(reference latitude) so the projection stays locally correct (equal scene
 *  units per real distance on both axes) at the reference point rather than distorting east-west.
 *  Longitude uses the wrapped (shortest-path) delta to `origin.lon`, so a feature on the far side of
 *  the antimeridian from the origin still projects to a small, nearby offset instead of ballooning
 *  out to a ~358-degree-equivalent distance. */
function projectToSceneGround(lon: number, lat: number, origin: { lon: number; lat: number }): [number, number] {
  const latScale = Math.cos((origin.lat * Math.PI) / 180);
  const x = wrappedLonDelta(lon, origin.lon) * SCENE_UNITS_PER_DEGREE * (Number.isFinite(latScale) ? latScale : 1);
  const y = (lat - origin.lat) * SCENE_UNITS_PER_DEGREE;
  return [x, y];
}

/** Evenly subsample a vertex chain down to at most `maxCount` points, always keeping the first and
 *  last vertex so a route's real endpoints are never dropped. */
function subsampleVertices(points: Array<[number, number]>, maxCount: number): Array<[number, number]> {
  if (points.length <= maxCount) return points;
  const step = (points.length - 1) / (maxCount - 1);
  const sampled: Array<[number, number]> = [];
  for (let i = 0; i < maxCount; i++) sampled.push(points[Math.round(i * step)]);
  return sampled;
}

export interface SceneObjectsFromGeospatialOptions {
  /** Cap on emitted vertex markers per line/polygon-ring feature. Default MAX_VERTICES_PER_LINE.
   *  Normalized by normalizeMaxVerticesPerLine: NaN/Infinity/fractional/non-numeric falls back to
   *  the default, negative/zero floors at 2, and anything above MAX_VERTICES_PER_LINE_HARD_CAP is
   *  clamped to it — an invalid or hostile override can never disable or blow past the per-feature
   *  cap. See also MAX_OBJECTS_PER_COLLECTION, a separate ceiling on the collection-wide total. */
  maxVerticesPerLine?: number;
  /** Emit the backdrop-massing context cubes sceneObjectsFrom also adds, so a geospatial scene reads
   *  with depth instead of floating on a void. Default true. */
  includeContextBackdrop?: boolean;
}

/**
 * Convert a governed `GeospatialFeatureCollection` (real OSM/God's Eye ground-truth geometry) into
 * the exact `WorkerObject[]` shape `sceneObjectsFrom` produces, so a GODS_EYE world source feeds
 * the SAME Blender lane a synthetic WORLD_GEN scene does — real positions derived from the
 * features' real [lon, lat] coordinates, never stubbed zeros.
 *
 * Point geometry (e.g. a submarine-cable landing point) becomes one sphere marker. Line/polygon
 * geometry (e.g. a cable run) becomes a subsampled chain of small cube markers along its real
 * vertices — WorkerObject carries no rotation, so a route is drawn as its true waypoints rather
 * than a rotated box that would misrepresent a diagonal segment's orientation. Every position is a
 * pure function of the feature's own coordinates; nothing here fabricates geometry the feature did
 * not carry.
 */
export function sceneObjectsFromGeospatial(
  collection: GeospatialFeatureCollection,
  options: SceneObjectsFromGeospatialOptions = {},
): WorkerObject[] {
  const maxVerticesPerLine = normalizeMaxVerticesPerLine(options.maxVerticesPerLine);
  const includeContextBackdrop = options.includeContextBackdrop !== false;
  const objects: WorkerObject[] = [];

  const origin = referenceOrigin(allLonLatPairs(collection));
  const features = Array.isArray(collection.features) ? collection.features : [];

  // MAX_OBJECTS_PER_COLLECTION bounds the SUM across every feature — the per-feature
  // maxVerticesPerLine cap alone cannot stop a collection with many features (each individually
  // under its own cap) from producing an unbounded total object count.
  for (const [featureIndex, raw] of features.entries()) {
    if (objects.length >= MAX_OBJECTS_PER_COLLECTION) break;
    const feature = raw as LooseGeoJsonFeature;
    const geometry = feature?.geometry;
    if (!geometry || typeof geometry !== 'object') continue;
    const geometryType = String(geometry.type ?? '');
    const properties = (feature.properties ?? {}) as Record<string, unknown>;
    const label = typeof properties.name === 'string' && properties.name.trim() ? properties.name.trim() : null;

    if (geometryType === 'Point') {
      const pair = flattenLonLatPairs(geometry.coordinates)[0];
      if (!pair) continue;
      const [x, y] = projectToSceneGround(pair[0], pair[1], origin);
      objects.push({
        kind: 'sphere',
        name: label ?? `geo-point-${featureIndex}`,
        position: [x, y, 0.5],
        scale: [0.45, 0.45, 0.45],
        color: LANDING_POINT_COLOR,
      });
      continue;
    }

    // LineString / MultiLineString / Polygon / MultiPolygon / MultiPoint: draw the feature's real
    // waypoints as a chain of small ground markers (subsampled so one long route stays bounded).
    const vertices = subsampleVertices(flattenLonLatPairs(geometry.coordinates), maxVerticesPerLine);
    for (const [vertexIndex, [lon, lat]] of vertices.entries()) {
      if (objects.length >= MAX_OBJECTS_PER_COLLECTION) break;
      const [x, y] = projectToSceneGround(lon, lat, origin);
      objects.push({
        kind: 'cube',
        name: `${label ?? `geo-route-${featureIndex}`}-${vertexIndex}`,
        position: [x, y, 0.15],
        scale: [0.3, 0.3, 0.18],
        color: ROUTE_VERTEX_COLOR,
      });
    }
  }

  if (includeContextBackdrop) {
    for (let b = 0; b < 7; b++) {
      objects.push({
        kind: 'cube',
        name: `geo-context-${b}`,
        position: [-16 + b * 5, 13 + ((b % 2) * 5), 6.5],
        scale: [2.3, 2.3, 7 + (b % 3) * 2.5],
        color: GEO_CONTEXT_COLOR,
      });
    }
  }

  return objects;
}

// ── BUILDINGS → EXTRUDED MASSING ──────────────────────────────────────────────
// A submarine cable is a line; a real PLACE is its buildings. sceneObjectsFromGeospatial draws a
// polygon as a chain of tiny vertex cubes (an outline) — correct for a cable run, wrong for a
// building, which must read as a SOLID of the right footprint and the right height. This path
// extrudes each OSM building footprint into ONE box: real footprint → x/y size and position, real
// (or honestly-estimated) height → z size, resting on the Blender worker's ground plane at z=0.
//
// SCALE MODEL — FIT-TO-VIEW WITH FAITHFUL PROPORTIONS. sceneObjectsFromGeospatial's continental
// SCENE_UNITS_PER_DEGREE=60 would shrink a city block to sub-unit dust — and the Blender worker
// clamps any scale below 0.05 to nothing (blender_titan_worker.py bounds scale∈[0.05,10],
// position∈[-50,50]). So buildings use their OWN projection: the collection's bbox is scaled to
// fill a legible footprint (±BUILDING_TARGET_HALF_FOOTPRINT units), and the SAME units-per-metre is
// applied to BOTH the footprint and the height — so a 200 m tower stays four times a 50 m block.
// Absolute size is a render convenience (arbitrary in any engine); the RATIOS and the footprint
// shape are physically faithful — that is the honest meaning of "real scale" here.
//
// HONEST MASSING — MEASURED vs ESTIMATED. OSM records a measured `height` for some buildings and
// only `building:levels` (or nothing) for others; the parser tags each feature's `heightSource`.
// This adapter renders estimated-height massing in a visibly DIFFERENT tone, so the evidence square
// never presents a guessed skyline as measured ground truth. (prove-before-speak, per building.)

/** Metres per degree of latitude — constant everywhere (the meridian is ~40,075 km / 360°). */
const METERS_PER_DEGREE_LAT = 111_320;
/** The collection's bbox is scaled to fill roughly this half-extent in scene units. Kept well
 *  inside the worker's ±50 position clamp so an edge building never gets silently clamped inward. */
const BUILDING_TARGET_HALF_FOOTPRINT = 34;
/** Floor on the real-world half-extent used to derive units-per-metre, so ONE tiny building (or a
 *  cluster a few metres across) does not blow the scale up until it clips the ±10 scale clamp. */
const MIN_COLLECTION_HALF_EXTENT_M = 20;
/** Blender worker scale bounds (blender_titan_worker.py: bounded_vector(scale, …, 0.05, 10.0)). A
 *  box scaled outside this is silently clamped by the worker, so the adapter clamps here first and
 *  keeps position tied to the (clamped) half-height, so every building still rests exactly on z=0. */
const WORKER_MIN_SCALE = 0.05;
const WORKER_MAX_SCALE = 10;
const WORKER_MAX_POSITION = 50;

/** Massing tone for a building whose height OSM actually measured — warm concrete. */
const BUILDING_MEASURED_COLOR: [number, number, number] = [0.74, 0.70, 0.63];
/** Massing tone for a building whose height is a STATED estimate (levels-derived or default) — a
 *  cooler, ghosted slate so an estimated skyline reads as visibly distinct from measured massing.
 *  This is the honest-distinction default; tune the two tones to taste. */
const BUILDING_ESTIMATED_COLOR: [number, number, number] = [0.34, 0.40, 0.50];

function clamp(value: number, low: number, high: number): number {
  if (!Number.isFinite(value)) return low;
  return Math.min(high, Math.max(low, value));
}

/** One building reduced to the metric quantities extrusion needs: footprint centre + span in metres
 *  (relative to the collection origin) and its resolved height. A pure projection of the feature. */
interface BuildingMetrics {
  centerXM: number;
  centerYM: number;
  widthM: number;
  depthM: number;
  heightM: number;
  measured: boolean;
  name: string;
}

/** Project a building's outer ring to local metres about `origin` and reduce it to centre + span.
 *  Returns null when the ring carries no usable vertices (dropped, never faked). */
function buildingMetrics(
  feature: BuildingFeature,
  origin: { lon: number; lat: number },
  metersPerDegreeLon: number,
  index: number,
): BuildingMetrics | null {
  const ring = feature.geometry?.coordinates?.[0];
  if (!Array.isArray(ring) || ring.length === 0) return null;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  let count = 0;
  for (const pair of ring) {
    if (!isFiniteLonLat(pair)) continue;
    const [lon, lat] = pair;
    const mx = wrappedLonDelta(lon, origin.lon) * metersPerDegreeLon;
    const my = (lat - origin.lat) * METERS_PER_DEGREE_LAT;
    if (mx < minX) minX = mx; if (mx > maxX) maxX = mx;
    if (my < minY) minY = my; if (my > maxY) maxY = my;
    count += 1;
  }
  if (count === 0) return null;
  const props = feature.properties;
  return {
    centerXM: (minX + maxX) / 2,
    centerYM: (minY + maxY) / 2,
    widthM: Math.max(0, maxX - minX),
    depthM: Math.max(0, maxY - minY),
    heightM: Number.isFinite(props?.heightMeters) ? props.heightMeters : 0,
    measured: props?.heightSource === 'measured',
    name: (typeof props?.name === 'string' && props.name.trim()) ? props.name.trim() : (props?.building ?? `building-${index}`),
  };
}

export interface SceneObjectsFromBuildingsOptions {
  /** Hard cap on emitted building boxes, regardless of feature count. Default MAX_OBJECTS_PER_COLLECTION. */
  maxBuildings?: number;
}

/**
 * Convert a governed `BuildingGeoJson` (real OSM building footprints + heights) into the exact
 * `WorkerObject[]` shape the Blender worker consumes — ONE extruded box per building, at a
 * fit-to-view scale with faithful proportions, resting on the worker's ground plane. Estimated-height
 * buildings are tinted distinctly from measured ones. Pure: BuildingGeoJson in, WorkerObject[] out,
 * no I/O, no clock. An empty or geometry-less collection yields an empty array (never invented massing).
 */
export function sceneObjectsFromBuildings(
  collection: BuildingGeoJson,
  options: SceneObjectsFromBuildingsOptions = {},
): WorkerObject[] {
  const features = Array.isArray(collection?.features) ? collection.features : [];
  if (features.length === 0) return [];

  const maxBuildings = Number.isInteger(options.maxBuildings) && (options.maxBuildings as number) > 0
    ? Math.min(options.maxBuildings as number, MAX_OBJECTS_PER_COLLECTION)
    : MAX_OBJECTS_PER_COLLECTION;

  const origin = referenceOrigin(allLonLatPairs(collection as unknown as GeospatialFeatureCollection));
  const latScale = Math.cos((origin.lat * Math.PI) / 180);
  const metersPerDegreeLon = METERS_PER_DEGREE_LAT * (Number.isFinite(latScale) && latScale > 0 ? latScale : 1);

  // First pass: project every building to metres and find the collection's real half-extent, so a
  // single units-per-metre both fits the whole place in view AND keeps every building's proportions.
  const metrics: BuildingMetrics[] = [];
  let halfExtentM = 0;
  for (const [index, feature] of features.entries()) {
    const m = buildingMetrics(feature, origin, metersPerDegreeLon, index);
    if (!m) continue;
    metrics.push(m);
    halfExtentM = Math.max(halfExtentM, Math.abs(m.centerXM) + m.widthM / 2, Math.abs(m.centerYM) + m.depthM / 2);
  }
  if (metrics.length === 0) return [];

  const unitsPerMeter = BUILDING_TARGET_HALF_FOOTPRINT / Math.max(halfExtentM, MIN_COLLECTION_HALF_EXTENT_M);

  const objects: WorkerObject[] = [];
  for (const m of metrics) {
    if (objects.length >= maxBuildings) break;
    const halfHeight = clamp((m.heightM * unitsPerMeter) / 2, WORKER_MIN_SCALE, WORKER_MAX_SCALE);
    objects.push({
      kind: 'cube',
      name: m.name,
      // Position z === half-height so the box's base sits exactly on the ground plane (z=0), even
      // after the height was clamped — a clamped tower stays grounded rather than floating/sinking.
      position: [
        clamp(m.centerXM * unitsPerMeter, -WORKER_MAX_POSITION, WORKER_MAX_POSITION),
        clamp(m.centerYM * unitsPerMeter, -WORKER_MAX_POSITION, WORKER_MAX_POSITION),
        halfHeight,
      ],
      scale: [
        clamp((m.widthM * unitsPerMeter) / 2, WORKER_MIN_SCALE, WORKER_MAX_SCALE),
        clamp((m.depthM * unitsPerMeter) / 2, WORKER_MIN_SCALE, WORKER_MAX_SCALE),
        halfHeight,
      ],
      color: m.measured ? BUILDING_MEASURED_COLOR : BUILDING_ESTIMATED_COLOR,
    });
  }
  return objects;
}

// ── BUILDINGS → REAL-FOOTPRINT CITY SCENE (for the geo_city Blender preset) ───────────────────
// sceneObjectsFromBuildings emits ONE axis-aligned BOX per building (its bounding box) — fine for a
// schematic, but it turns an L-shaped tower into a plain slab and reads as scattered boxes. This
// path keeps each building's REAL footprint polygon and its height, so the Blender geo_city preset
// extrudes the true silhouette. Same fit-to-view projection + honest measured/estimated tones; the
// output is a city spec (footprints + heights + bounds), not the generic WorkerObject[] primitive list.

/** Prism height bounds in scene units — a floor so a low shop still has visible mass, a ceiling so a
 *  bad tag can't spear the sky. Proportions between these are faithful (shared units-per-metre). */
const CITY_MIN_HEIGHT_UNITS = 0.4;
const CITY_MAX_HEIGHT_UNITS = 60;

/** A façade material preset — colour + PBR feel, differentiated by building purpose so a downtown
 *  reads as glass towers over concrete mid-rise over brick low-rise (not one white clay), on 8 GB. */
interface Material { color: [number, number, number]; metallic: number; roughness: number; }
const MAT_GLASS: Material = { color: [0.42, 0.55, 0.66], metallic: 0.55, roughness: 0.12 };
const MAT_CONCRETE: Material = { color: [0.70, 0.69, 0.65], metallic: 0.0, roughness: 0.72 };
const MAT_BRICK: Material = { color: [0.55, 0.34, 0.28], metallic: 0.0, roughness: 0.88 };
const MAT_METAL: Material = { color: [0.52, 0.55, 0.58], metallic: 0.45, roughness: 0.38 };
const MAT_STONE: Material = { color: [0.74, 0.71, 0.63], metallic: 0.0, roughness: 0.6 };
const GLASS_TOWER_MIN_M = 45; // any building this tall reads as a glass office tower regardless of tag

const GLASS_CLASS = /office|commercial|tower|skyscraper|hotel|retail_tower|bank|financial/i;
const METAL_CLASS = /industrial|warehouse|hangar|factory|manufacture|depot|storage/i;
const BRICK_CLASS = /house|detached|semidetached|terrace|bungalow|residential|apartments|retail|shop|supermarket|kiosk|dormitory/i;
const STONE_CLASS = /church|cathedral|chapel|mosque|temple|civic|government|public|courthouse|university|college|school|hospital|museum|library|theatre|cinema/i;

/** Classify a façade material from the OSM building class + real height + measured-ness. A tall
 *  building is glass; otherwise the class decides; an estimated-height building is subtly desaturated
 *  so the honest measured-vs-estimated distinction still reads without fighting the material look. */
function buildingMaterial(buildingClass: string, heightMeters: number, measured: boolean): Material {
  let base: Material;
  if (heightMeters >= GLASS_TOWER_MIN_M || GLASS_CLASS.test(buildingClass)) base = MAT_GLASS;
  else if (METAL_CLASS.test(buildingClass)) base = MAT_METAL;
  else if (STONE_CLASS.test(buildingClass)) base = MAT_STONE;
  else if (BRICK_CLASS.test(buildingClass)) base = MAT_BRICK;
  else base = MAT_CONCRETE;
  if (measured) return base;
  // Estimated height → pull the colour 18% toward neutral grey + a touch more matte (an honest
  // "we inferred this one" cue) while keeping the material family recognisable.
  const grey = 0.55;
  const color: [number, number, number] = [
    base.color[0] + (grey - base.color[0]) * 0.18,
    base.color[1] + (grey - base.color[1]) * 0.18,
    base.color[2] + (grey - base.color[2]) * 0.18,
  ];
  return { color, metallic: base.metallic * 0.7, roughness: Math.min(1, base.roughness + 0.06) };
}

export interface CityBuilding {
  name: string;
  /** Real footprint polygon in worker-space [x, y] (fit-to-view projected), one outer ring. */
  footprint: Array<[number, number]>;
  /** Prism height in scene units (from z=0 up), proportional to the building's real height. */
  height: number;
  color: [number, number, number];
  /** PBR feel of the façade material (glass is metallic+smooth, concrete/brick matte). */
  metallic: number;
  roughness: number;
  measured: boolean;
  /** Optional path to a real library .glb to PLACE on this footprint (fitted to the footprint bbox +
   *  real height) instead of extruding a flat prism. Assigned by render-asset-placement from the
   *  acquired/authored asset store; absent ⇒ the geo_city preset falls back to the prism (never a
   *  missing building). Threading it on CityBuilding lets it flow untouched into the geo_city spec. */
  assetPath?: string;
}
export interface CityBounds { minX: number; minY: number; maxX: number; maxY: number; }
/** A street rendered as a flat ground ribbon: real (full) polyline in worker-space + a width. */
export interface CityRoad {
  name: string;
  highway: string;
  polyline: Array<[number, number]>;
  widthUnits: number;
}
export interface CityScene {
  buildings: CityBuilding[];
  roads: CityRoad[];
  bounds: CityBounds;
  measuredHeights: number;
  estimatedHeights: number;
  /** The projection origin (degrees) the scene is centred on — so 3D-Tiles can be recentred on the SAME
   *  point and co-register with the footprints. Present on cityFromLayers output. */
  origin?: { lat: number; lon: number };
  /** Scene units per metre. 1 in real-metre mode (for co-registration with real-metre 3D-Tiles); a
   *  fit-to-view value otherwise. */
  unitsPerMeter?: number;
}

/** Minimum ribbon width so even a footpath stays visible after fit-to-view scaling. */
const ROAD_MIN_WIDTH_UNITS = 0.06;

/**
 * Convert governed buildings AND roads into one CityScene for the Blender geo_city preset, under a
 * SINGLE shared projection so streets and footprints register exactly. Pure: layers in, CityScene
 * out. Full quality is preserved — every footprint ring and every road vertex is kept (no destructive
 * subsampling); the fit-to-view scale bounds the VIEW, not the data. Faithful proportions: the same
 * units-per-metre governs footprint size, building height, and road width.
 */
export interface CityFromLayersOptions {
  /** Project to REAL METRES (unitsPerMeter = 1) instead of fit-to-view — required to co-register with
   *  real-metre 3D-Tiles. The geo_city camera auto-frames, so a real-metre scene renders fine. */
  realMetres?: boolean;
  /** Force the projection origin (degrees) instead of the layers' bbox centre — pass the tiles' origin
   *  so footprints and photogrammetry tiles share one frame. */
  originLonLat?: { lat: number; lon: number };
}

export function cityFromLayers(layers: { buildings: BuildingGeoJson; roads?: RoadGeoJson }, opts: CityFromLayersOptions = {}): CityScene {
  const buildingFeatures = Array.isArray(layers.buildings?.features) ? layers.buildings.features : [];
  const roadFeatures = Array.isArray(layers.roads?.features) ? layers.roads.features : [];

  // Shared projection over the UNION of both layers' coordinates.
  const unionPairs = allLonLatPairs(layers.buildings as unknown as GeospatialFeatureCollection);
  if (layers.roads) unionPairs.push(...allLonLatPairs(layers.roads as unknown as GeospatialFeatureCollection));
  const origin = opts.originLonLat ? { lon: opts.originLonLat.lon, lat: opts.originLonLat.lat } : referenceOrigin(unionPairs);
  const latScale = Math.cos((origin.lat * Math.PI) / 180);
  const metersPerDegreeLon = METERS_PER_DEGREE_LAT * (Number.isFinite(latScale) && latScale > 0 ? latScale : 1);
  const toMeters = (lon: number, lat: number): [number, number] => [
    wrappedLonDelta(lon, origin.lon) * metersPerDegreeLon,
    (lat - origin.lat) * METERS_PER_DEGREE_LAT,
  ];

  let halfExtentM = 0;
  for (const [lon, lat] of unionPairs) {
    const [mx, my] = toMeters(lon, lat);
    halfExtentM = Math.max(halfExtentM, Math.abs(mx), Math.abs(my));
  }
  const unitsPerMeter = opts.realMetres ? 1 : BUILDING_TARGET_HALF_FOOTPRINT / Math.max(halfExtentM, MIN_COLLECTION_HALF_EXTENT_M);

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const track = (x: number, y: number): void => {
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  };

  // Buildings — full footprint rings, faithful heights, honest measured/estimated tint.
  let measuredHeights = 0, estimatedHeights = 0;
  const buildings: CityBuilding[] = [];
  for (const [index, feature] of buildingFeatures.entries()) {
    const ring = feature.geometry?.coordinates?.[0];
    if (!Array.isArray(ring)) continue;
    const footprint: Array<[number, number]> = [];
    for (const pair of ring) {
      if (!isFiniteLonLat(pair)) continue;
      const [mx, my] = toMeters(pair[0], pair[1]);
      const x = mx * unitsPerMeter, y = my * unitsPerMeter;
      footprint.push([x, y]);
      track(x, y);
    }
    if (footprint.length < 3) continue;
    const props = feature.properties;
    const measured = props?.heightSource === 'measured';
    if (measured) measuredHeights += 1; else estimatedHeights += 1;
    const heightMeters = Number.isFinite(props?.heightMeters) ? props.heightMeters : 0;
    const mat = buildingMaterial(typeof props?.building === 'string' ? props.building : 'yes', heightMeters, measured);
    buildings.push({
      name: (typeof props?.name === 'string' && props.name.trim()) ? props.name.trim() : (props?.building ?? `building-${index}`),
      footprint,
      height: clamp(heightMeters * unitsPerMeter, CITY_MIN_HEIGHT_UNITS, opts.realMetres ? 500 : CITY_MAX_HEIGHT_UNITS),
      color: mat.color,
      metallic: mat.metallic,
      roughness: mat.roughness,
      measured,
    });
  }

  // Roads — full polylines, width by class, same projection so they lie under/between the buildings.
  const roads: CityRoad[] = [];
  for (const [index, feature] of roadFeatures.entries()) {
    const line = feature.geometry?.coordinates;
    if (!Array.isArray(line)) continue;
    const polyline: Array<[number, number]> = [];
    for (const pair of line) {
      if (!isFiniteLonLat(pair)) continue;
      const [mx, my] = toMeters(pair[0], pair[1]);
      const x = mx * unitsPerMeter, y = my * unitsPerMeter;
      polyline.push([x, y]);
      track(x, y);
    }
    if (polyline.length < 2) continue;
    const props = feature.properties;
    roads.push({
      name: (typeof props?.name === 'string' && props.name.trim()) ? props.name.trim() : `road-${index}`,
      highway: typeof props?.highway === 'string' ? props.highway : 'road',
      polyline,
      widthUnits: Math.max(ROAD_MIN_WIDTH_UNITS, (Number.isFinite(props?.widthMeters) ? props.widthMeters : 6) * unitsPerMeter),
    });
  }

  if (!Number.isFinite(minX)) { minX = -10; minY = -10; maxX = 10; maxY = 10; }
  return { buildings, roads, bounds: { minX, minY, maxX, maxY }, measuredHeights, estimatedHeights, origin, unitsPerMeter };
}

/** Buildings-only CityScene (no street layer) — a thin wrapper over cityFromLayers. */
export function cityFromBuildings(collection: BuildingGeoJson): CityScene {
  return cityFromLayers({ buildings: collection });
}

// ── TERRAIN HEIGHTFIELD → ELEVATION-BEARING GEOMETRY ──────────────────────────────────────────────
// The point-, line-, and building-paths above draw features that SIT on a ground plane. Terrain is
// the ground plane itself, with relief — the piece that moves God's Eye past a flat 2-D label toward
// true 3-D geo. gods-eye-terrain.ts materializes a `[lon, lat, zoom]` request into a TerrainHeightfield
// (a grid of REAL elevation samples over a slippy tile's bounds); this path extrudes that field into
// the WorkerObject[] the Blender worker consumes — ONE column per grid cell, its height driven by the
// sample's elevation, so the emitted geometry is elevation-BEARING (varying z), not a flat sheet.
//
// PROJECTION. The grid is projected with the SAME faithful, fit-to-view metres approach the building
// path uses (equirectangular about the tile centre, one shared units-per-metre for x and y), so a
// terrain patch reads with correct east-west/north-south proportions.
//
// VERTICAL SCALE — HONEST RELIEF, NOT TRUE VERTICAL. Real relief over one small tile (metres of rise
// over hundreds of metres of ground) is near-invisible at true 1:1 scale and would clamp to the
// worker's scale floor. So elevation is mapped into a legible vertical band by NORMALISING each
// sample across the tile's own [min,max] relief — a relief-visualisation exaggeration, exactly the
// spirit of SCENE_UNITS_PER_DEGREE above (a visualisation scale, not a physical-unit claim). What is
// faithful and load-bearing is that the geometry is DRIVEN by real, per-cell elevation: a genuinely
// flat field yields flat columns; a field with relief yields columns that rise and fall with it. The
// true min/max elevation stays on the heightfield for an honest cite-line.

/** Terrain tile projected to fill this half-extent in scene units (same budget as buildings). */
const TERRAIN_TARGET_HALF_FOOTPRINT = 34;
/** Base column height so even the lowest terrain cell has visible mass (never a zero-scale cell the
 *  worker would clamp away). */
const TERRAIN_BASE_HEIGHT_UNITS = 0.4;
/** Additional height a cell at the tile's MAX elevation gets over the base — the legible relief band
 *  the normalised elevation is mapped into. Kept inside the worker's ±10 scale bound with the base. */
const TERRAIN_RELIEF_UNITS = 9;

/** Low-elevation terrain tone (valley green). */
const TERRAIN_LOW_COLOR: [number, number, number] = [0.24, 0.42, 0.22];
/** High-elevation terrain tone (ridge/exposed-rock tan) — the column colour ramps between the two by
 *  normalised elevation, so relief reads at a glance without claiming measured hypsometric tints. */
const TERRAIN_HIGH_COLOR: [number, number, number] = [0.60, 0.50, 0.36];

export interface SceneObjectsFromTerrainOptions {
  /** Hard cap on emitted terrain columns, regardless of grid size. Default MAX_OBJECTS_PER_COLLECTION. */
  maxColumns?: number;
  /** Multiplier on the relief band (1 = default). >1 exaggerates relief further, <1 flattens it.
   *  Clamped so a column never blows past the worker's scale bound. */
  verticalExaggeration?: number;
}

/**
 * Convert a materialized `TerrainHeightfield` (real, per-cell elevation over a slippy tile) into the
 * exact `WorkerObject[]` the Blender worker consumes — ONE extruded column per grid cell, resting on
 * the worker ground plane (z=0), its height driven by the cell's real elevation so the output is
 * elevation-BEARING geometry, not a flat label. Pure: heightfield in, WorkerObject[] out, no I/O.
 *
 * A genuinely flat field (relief 0) yields uniform base-height columns (honest — flat terrain reads
 * flat, never fabricated relief). An empty/degenerate heightfield yields an empty array.
 */
export function sceneObjectsFromTerrain(
  heightfield: TerrainHeightfield,
  options: SceneObjectsFromTerrainOptions = {},
): WorkerObject[] {
  const samples = Array.isArray(heightfield?.samples) ? heightfield.samples : [];
  if (samples.length === 0) return [];

  const maxColumns = Number.isInteger(options.maxColumns) && (options.maxColumns as number) > 0
    ? Math.min(options.maxColumns as number, MAX_OBJECTS_PER_COLLECTION)
    : MAX_OBJECTS_PER_COLLECTION;
  const exaggeration = Number.isFinite(options.verticalExaggeration) && (options.verticalExaggeration as number) > 0
    ? (options.verticalExaggeration as number)
    : 1;

  // Shared fit-to-view projection over the tile's own sample coordinates (same as the building path).
  const origin = referenceOrigin(samples.map((s) => [s.lon, s.lat] as [number, number]));
  const latScale = Math.cos((origin.lat * Math.PI) / 180);
  const metersPerDegreeLon = METERS_PER_DEGREE_LAT * (Number.isFinite(latScale) && latScale > 0 ? latScale : 1);
  const toMeters = (lon: number, lat: number): [number, number] => [
    wrappedLonDelta(lon, origin.lon) * metersPerDegreeLon,
    (lat - origin.lat) * METERS_PER_DEGREE_LAT,
  ];
  let halfExtentM = 0;
  for (const s of samples) {
    const [mx, my] = toMeters(s.lon, s.lat);
    halfExtentM = Math.max(halfExtentM, Math.abs(mx), Math.abs(my));
  }
  const unitsPerMeter = TERRAIN_TARGET_HALF_FOOTPRINT / Math.max(halfExtentM, MIN_COLLECTION_HALF_EXTENT_M);

  // Per-cell footprint half-size so columns tile the ground without gaps (grid step → cell size).
  const cols = Math.max(1, heightfield.cols || 1);
  const rows = Math.max(1, heightfield.rows || 1);
  const groundSpanX = (halfExtentM * 2) * unitsPerMeter;
  const cellHalf = Math.max(WORKER_MIN_SCALE, (groundSpanX / Math.max(cols, rows)) / 2);

  const relief = Math.max(0, heightfield.reliefMeters || 0);
  const minElev = heightfield.minElevationMeters;

  const objects: WorkerObject[] = [];
  for (const s of samples) {
    if (objects.length >= maxColumns) break;
    const norm = relief > 0 ? clamp((s.elevationMeters - minElev) / relief, 0, 1) : 0;
    const rawHeight = TERRAIN_BASE_HEIGHT_UNITS + norm * TERRAIN_RELIEF_UNITS * exaggeration;
    const halfHeight = clamp(rawHeight / 2, WORKER_MIN_SCALE, WORKER_MAX_SCALE);
    const [mx, my] = toMeters(s.lon, s.lat);
    objects.push({
      kind: 'cube',
      name: `terrain-${objects.length}`,
      // z === halfHeight ⇒ the column's base sits on z=0 and its TOP follows the terrain surface.
      position: [
        clamp(mx * unitsPerMeter, -WORKER_MAX_POSITION, WORKER_MAX_POSITION),
        clamp(my * unitsPerMeter, -WORKER_MAX_POSITION, WORKER_MAX_POSITION),
        halfHeight,
      ],
      scale: [cellHalf, cellHalf, halfHeight],
      color: [
        TERRAIN_LOW_COLOR[0] + (TERRAIN_HIGH_COLOR[0] - TERRAIN_LOW_COLOR[0]) * norm,
        TERRAIN_LOW_COLOR[1] + (TERRAIN_HIGH_COLOR[1] - TERRAIN_LOW_COLOR[1]) * norm,
        TERRAIN_LOW_COLOR[2] + (TERRAIN_HIGH_COLOR[2] - TERRAIN_LOW_COLOR[2]) * norm,
      ],
    });
  }
  return objects;
}

/** Resample a polyline to `n` points evenly spaced BY ARC LENGTH, so a camera driven along it moves
 *  at constant speed regardless of how the source vertices are distributed. Endpoints are preserved. */
function resampleByArcLength(points: Array<[number, number]>, n: number): Array<[number, number]> {
  if (points.length <= 1 || n < 2) return points.slice(0, Math.max(1, n));
  const cum: number[] = [0];
  for (let i = 1; i < points.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
  }
  const total = cum[cum.length - 1];
  if (total <= 0) return [points[0], points[points.length - 1]];
  const out: Array<[number, number]> = [];
  for (let k = 0; k < n; k++) {
    const s = (total * k) / (n - 1);
    let i = 1;
    while (i < cum.length && cum[i] < s) i++;
    const segLen = cum[i] - cum[i - 1];
    const f = segLen <= 1e-9 ? 0 : (s - cum[i - 1]) / segLen;
    const a = points[i - 1], b = points[i] ?? points[i - 1];
    out.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
  }
  return out;
}

/**
 * Derive a street-level camera DRIVE ROUTE from a CityScene: the longest real street (by summed
 * segment length), resampled to smooth constant-speed waypoints in the same worker-space frame as the
 * exported .glb — so the Godot flythrough follows an actual road through the place, not an orbit.
 * Returns [] when there are no usable roads (the caller falls back to the aerial orbit).
 */
export function cameraPathFromCity(city: CityScene, samples = 64): Array<[number, number]> {
  const roads = Array.isArray(city?.roads) ? city.roads : [];
  let best: Array<[number, number]> | null = null;
  let bestLen = 0;
  for (const road of roads) {
    const line = road.polyline;
    if (!Array.isArray(line) || line.length < 2) continue;
    let len = 0;
    for (let i = 1; i < line.length; i++) len += Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]);
    if (len > bestLen) { bestLen = len; best = line; }
  }
  if (!best || bestLen <= 0) return [];
  return resampleByArcLength(best, samples);
}
