// GOD'S EYE TERRAIN — materialize the registered `reearth-terrain` source into a real, elevation-
// bearing heightfield, so Spatial moves past a flat 2-D OSM label toward true 3-D geo.
//
// WHY THIS EXISTS. `reearth-terrain` is a registered God's Eye data source
// (GODS_EYE_DATA_PROVENANCE in gods-eye-provider.ts) — CC BY 4.0 mesh / EGM2008 (NGA public-domain)
// geoid, keyless, commercial-output-OK. But it was *paperwork*: an attribution row with no code path
// that turned a `[lon, lat, zoom]` request into geometry. Every other layer (points, cable runs,
// building footprints) already flows through geospatial-scene-adapter.ts into the Blender worker's
// WorkerObject[] shape; terrain had no such path, so a God's Eye scene was flat — a labelled canvas,
// never real relief. This module is that path: request → terrain tile → sampled heightfield, which
// geospatial-scene-adapter.sceneObjectsFromTerrain then extrudes into elevation-bearing columns.
//
// TWO PROVENANCE LANES, BOTH HONEST.
//   1. REAL DECODE (network-gated). Re:Earth / Mapterhorn serve terrain-RGB raster tiles: elevation
//      is encoded in the R/G/B channels of a PNG (Terrarium and Mapbox encodings are both supported
//      here — the actual, standard inverse formulas, not an approximation). `decodeTerrainRgbTile`
//      and `materializeTerrainTileFromRgb` are the real path. Fetching the PNG needs the network and
//      a raster decoder (the box), so the tile SOURCE is injected, never invented here: with no
//      source the call returns a GATED result. The proof injects a deterministic in-memory tile to
//      exercise the real decode offline.
//   2. SYNTHETIC (offline, deterministic, clearly labelled). `syntheticElevationSampler` is a pure
//      function of (lon, lat) producing a smooth, plausible ridge/valley field — so the whole
//      pipeline (request → heightfield → geometry) runs and is unit-proved with no network, and is
//      tagged provenance='SYNTHETIC_ELEVATION' so it can never be mistaken for measured terrain.
//
// The heightfield carries the reearth-terrain registry row's attribution/license so the materialized
// geometry stays bound to its declared source — the registered source is now actually rendered.
//
// PURE: no I/O, no clock. Slippy-tile math and the RGB decode are deterministic functions of input.

import { GODS_EYE_DATA_PROVENANCE, type GodsEyeDataSource } from './gods-eye-provider.js';

/** The registered terrain source id in GODS_EYE_DATA_PROVENANCE. */
export const REEARTH_TERRAIN_SOURCE_ID = 'reearth-terrain';

/** The registry row for the terrain source — the attribution/licence the materialized heightfield
 *  inherits, proving the geometry is bound to its declared, registered source (not a free-floating
 *  fabrication). Returns undefined only if the row is ever removed from the ledger. */
export function reearthTerrainSource(): GodsEyeDataSource | undefined {
  return GODS_EYE_DATA_PROVENANCE.find((source) => source.id === REEARTH_TERRAIN_SOURCE_ID);
}

// ── SLIPPY-TILE MATH (Web Mercator, standard OSM/XYZ scheme) ────────────────────────────────────
// A `[lon, lat, zoom]` request maps to exactly one raster tile (z, x, y), and a tile maps back to a
// geographic bounding box. These are the canonical formulas terrain-RGB tile servers use; pure and
// exact, no projection library, no network.

export interface SlippyTile {
  z: number;
  x: number;
  y: number;
}

/** Geographic bounds of a region, degrees. west/east in [-180,180], south/north in [-85.0511,85.0511]
 *  (the Web Mercator latitude limit). */
export interface GeoBounds {
  west: number;
  south: number;
  east: number;
  north: number;
}

/** Web Mercator latitude limit (the poles are unbounded in Mercator; tiles clamp here). */
const MERCATOR_LAT_LIMIT = 85.05112877980659;

function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 0;
  return Math.min(22, Math.max(0, Math.floor(zoom)));
}

/** [lon, lat, zoom] → the slippy tile (z, x, y) containing that coordinate. */
export function lonLatToTile(lon: number, lat: number, zoom: number): SlippyTile {
  const z = clampZoom(zoom);
  const n = 2 ** z;
  const clampedLon = Math.min(180, Math.max(-180, lon));
  const clampedLat = Math.min(MERCATOR_LAT_LIMIT, Math.max(-MERCATOR_LAT_LIMIT, lat));
  const latRad = (clampedLat * Math.PI) / 180;
  const x = Math.min(n - 1, Math.max(0, Math.floor(((clampedLon + 180) / 360) * n)));
  const y = Math.min(
    n - 1,
    Math.max(0, Math.floor(((1 - Math.asinh(Math.tan(latRad)) / Math.PI) / 2) * n)),
  );
  return { z, x, y };
}

/** The NW-corner latitude (degrees) of tile row `y` at zoom `z`. */
function tileYToLat(y: number, z: number): number {
  const n = 2 ** z;
  const latRad = Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n)));
  return (latRad * 180) / Math.PI;
}

/** The geographic bounding box of a slippy tile. */
export function tileBounds(tile: SlippyTile): GeoBounds {
  const n = 2 ** tile.z;
  const west = (tile.x / n) * 360 - 180;
  const east = ((tile.x + 1) / n) * 360 - 180;
  const north = tileYToLat(tile.y, tile.z);
  const south = tileYToLat(tile.y + 1, tile.z);
  return { west, south, east, north };
}

// ── TERRAIN-RGB DECODE (the real path) ──────────────────────────────────────────────────────────
// Terrain-RGB tiles pack elevation into a colour image. Two encodings dominate; both are supported
// exactly (the standard inverse formulas). Re:Earth / Mapterhorn serve terrarium-style tiles; a
// Mapbox-style source is also common, so both are first-class. The EGM2008 geoid the registry notes
// is the VERTICAL DATUM of the values — it does not change the channel decode.

export type TerrainRgbEncoding = 'terrarium' | 'mapbox';

/** Decode one RGB pixel to elevation in metres. Terrarium: (R*256 + G + B/256) - 32768.
 *  Mapbox: -10000 + (R*65536 + G*256 + B) * 0.1. These are the exact, standard formulas. */
export function decodeElevationMeters(r: number, g: number, b: number, encoding: TerrainRgbEncoding = 'terrarium'): number {
  const R = clampByte(r), G = clampByte(g), B = clampByte(b);
  if (encoding === 'mapbox') return -10000 + (R * 65536 + G * 256 + B) * 0.1;
  return R * 256 + G + B / 256 - 32768;
}

/** Encode an elevation (metres) back into an RGB pixel — the exact inverse of decodeElevationMeters.
 *  Used to synthesize deterministic terrain-RGB tiles for offline proofs, and by any caller that
 *  needs to round-trip elevation through the raster encoding. */
export function encodeElevationMeters(meters: number, encoding: TerrainRgbEncoding = 'terrarium'): [number, number, number] {
  if (encoding === 'mapbox') {
    const v = Math.round((meters + 10000) / 0.1); // 0.1 m resolution
    const packed = Math.min(0xffffff, Math.max(0, v));
    return [(packed >> 16) & 0xff, (packed >> 8) & 0xff, packed & 0xff];
  }
  // Terrarium: value = round((meters + 32768) * 256) spread across R (256 m), G (1 m), B (1/256 m).
  const total = Math.min(0xffffff, Math.max(0, Math.round((meters + 32768) * 256)));
  const r = (total >> 16) & 0xff;
  const g = (total >> 8) & 0xff;
  const b = total & 0xff;
  return [r, g, b];
}

function clampByte(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(255, Math.max(0, Math.round(value)));
}

/** A raw terrain-RGB tile: a `width`×`height` grid of pixels in row-major RGBA order (4 bytes/pixel,
 *  the shape a decoded PNG yields). This is what an injected tile SOURCE returns. */
export interface TerrainRgbTile {
  width: number;
  height: number;
  /** Row-major RGBA, length === width*height*4. */
  rgba: Uint8Array | number[];
  encoding?: TerrainRgbEncoding;
}

/** Decode a full terrain-RGB tile into a row-major grid of elevation samples (metres). Pure. */
export function decodeTerrainRgbTile(tile: TerrainRgbTile): { rows: number; cols: number; elevations: number[] } {
  const cols = Math.max(0, Math.floor(tile.width));
  const rows = Math.max(0, Math.floor(tile.height));
  const encoding = tile.encoding ?? 'terrarium';
  const elevations: number[] = [];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const p = (row * cols + col) * 4;
      elevations.push(decodeElevationMeters(Number(tile.rgba[p]), Number(tile.rgba[p + 1]), Number(tile.rgba[p + 2]), encoding));
    }
  }
  return { rows, cols, elevations };
}

// ── HEIGHTFIELD — the materialized terrain, ready for the scene adapter ──────────────────────────

export type TerrainProvenance = 'REAL_TERRAIN_RGB' | 'SYNTHETIC_ELEVATION';

/** One sampled ground point: its real [lon, lat] and the elevation there (metres). */
export interface TerrainSample {
  lon: number;
  lat: number;
  elevationMeters: number;
}

/**
 * A materialized terrain tile: a row-major grid of elevation samples over a tile's geographic bounds,
 * plus the relief statistics and the source provenance. This is the honest intermediate between a
 * `[lon, lat, zoom]` request and elevation-bearing WorkerObject geometry — it carries REAL varying
 * elevation, never a single flat value (unless the terrain itself is genuinely flat).
 */
export interface TerrainHeightfield {
  tile: SlippyTile;
  bounds: GeoBounds;
  rows: number;
  cols: number;
  /** Row-major, length === rows*cols. */
  samples: TerrainSample[];
  minElevationMeters: number;
  maxElevationMeters: number;
  /** max - min: the vertical relief across the tile. Zero ⇒ genuinely flat (honest, not fabricated). */
  reliefMeters: number;
  provenance: TerrainProvenance;
  /** The registered source's attribution/licence, so the materialized geometry stays bound to it. */
  attribution: string;
  license: string;
  commercialOutputOk: boolean;
}

/** A pure elevation lookup: (lon, lat) → metres. The synthetic sampler and any injected real sampler
 *  share this shape, so the request→heightfield path is identical regardless of source. */
export type TerrainElevationSampler = (lon: number, lat: number) => number;

/**
 * A DETERMINISTIC synthetic elevation field — a smooth ridge/valley surface as a pure function of
 * (lon, lat). Not real terrain: it exists so the full pipeline runs and is unit-proved offline, and
 * any heightfield built from it is tagged SYNTHETIC_ELEVATION. The field is smooth and continuous so
 * neighbouring samples differ (real relief the scene adapter can extrude), and bounded to plausible
 * land elevations (~0–2000 m).
 */
export const syntheticElevationSampler: TerrainElevationSampler = (lon, lat) => {
  const a = Math.sin(lon * 0.6) * Math.cos(lat * 0.6);
  const b = Math.sin(lat * 1.7 + 0.5);
  const c = Math.cos(lon * 2.3 - lat * 1.1);
  const base = 900 + 620 * a + 240 * b + 160 * c;
  return Math.max(0, base);
};

export interface MaterializeTerrainOptions {
  /** Grid resolution per axis (samples = resolution²). Default 16 (256 samples — legible relief,
   *  well inside the scene object budget). Clamped to [2, 64]. */
  resolution?: number;
}

function normalizeResolution(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) return 16;
  return Math.min(64, Math.max(2, value));
}

function reliefStats(samples: TerrainSample[]): { min: number; max: number } {
  let min = Infinity, max = -Infinity;
  for (const s of samples) {
    if (s.elevationMeters < min) min = s.elevationMeters;
    if (s.elevationMeters > max) max = s.elevationMeters;
  }
  if (!Number.isFinite(min)) { min = 0; max = 0; }
  return { min, max };
}

function terrainProvenanceFields(provenance: TerrainProvenance): Pick<TerrainHeightfield, 'attribution' | 'license' | 'commercialOutputOk'> {
  const source = reearthTerrainSource();
  return {
    attribution: source?.attribution ?? 'Re:Earth Terrain',
    license: source?.license ?? 'CC BY 4.0',
    // A synthetic field is never a commercial-output claim about the real source's data.
    commercialOutputOk: provenance === 'REAL_TERRAIN_RGB' ? (source?.commercialOutputOk ?? false) : true,
  };
}

/**
 * Materialize a terrain tile for a `[lon, lat, zoom]` request from an injected elevation SAMPLER.
 * The request resolves to a slippy tile; a `resolution²` grid is sampled evenly across the tile's
 * real geographic bounds; each sample's elevation comes from `sampler(lon, lat)`. Pure. Use the
 * `syntheticElevationSampler` for a deterministic offline field, or inject a real one.
 */
export function materializeTerrainTile(
  request: { lon: number; lat: number; zoom: number },
  sampler: TerrainElevationSampler = syntheticElevationSampler,
  options: MaterializeTerrainOptions = {},
  provenance: TerrainProvenance = 'SYNTHETIC_ELEVATION',
): TerrainHeightfield {
  const resolution = normalizeResolution(options.resolution);
  const tile = lonLatToTile(request.lon, request.lat, request.zoom);
  const bounds = tileBounds(tile);
  const samples: TerrainSample[] = [];
  // Sample cell CENTRES across the tile: (row+0.5)/resolution keeps every sample strictly inside the
  // tile's bounds and gives an even grid a downstream mesh can extrude.
  for (let row = 0; row < resolution; row++) {
    const fy = (row + 0.5) / resolution;
    const lat = bounds.north + (bounds.south - bounds.north) * fy;
    for (let col = 0; col < resolution; col++) {
      const fx = (col + 0.5) / resolution;
      const lon = bounds.west + (bounds.east - bounds.west) * fx;
      const raw = sampler(lon, lat);
      samples.push({ lon, lat, elevationMeters: Number.isFinite(raw) ? raw : 0 });
    }
  }
  const { min, max } = reliefStats(samples);
  return {
    tile,
    bounds,
    rows: resolution,
    cols: resolution,
    samples,
    minElevationMeters: min,
    maxElevationMeters: max,
    reliefMeters: max - min,
    provenance,
    ...terrainProvenanceFields(provenance),
  };
}

/** The result of a REAL terrain-tile materialization: either a heightfield, or a GATED marker when no
 *  tile source is available (the network/box wall — never a fabricated tile). */
export type TerrainTileOutcome =
  | { status: 'MATERIALIZED'; heightfield: TerrainHeightfield }
  | { status: 'GATED'; reason: string; tile: SlippyTile };

/** An injected terrain-RGB tile SOURCE: (z, x, y) → raw tile pixels, or null when unavailable. This
 *  is the seam a real network/raster fetch plugs into — it is NEVER implemented here (that needs the
 *  box + network), so the default is "no source" and the outcome is GATED. */
export type TerrainRgbTileSource = (tile: SlippyTile) => TerrainRgbTile | null;

/**
 * Materialize a terrain tile for a `[lon, lat, zoom]` request from a real terrain-RGB tile SOURCE.
 * The request resolves to a slippy tile; the source is asked for that tile's raster; the raster is
 * decoded (the real Terrarium/Mapbox inverse) into an elevation grid mapped onto the tile's bounds.
 * With no source (or a source that returns null) the outcome is GATED — the honest state on a host
 * without the network/raster path, never a fabricated flat tile. Pure given the source.
 */
export function materializeTerrainTileFromRgb(
  request: { lon: number; lat: number; zoom: number },
  tileSource: TerrainRgbTileSource | null,
): TerrainTileOutcome {
  const tile = lonLatToTile(request.lon, request.lat, request.zoom);
  const raw = tileSource ? tileSource(tile) : null;
  if (!raw || !raw.width || !raw.height) {
    return { status: 'GATED', reason: 'no terrain-RGB tile source available (real streamed tiles need the network + a raster decoder)', tile };
  }
  const bounds = tileBounds(tile);
  const { rows, cols, elevations } = decodeTerrainRgbTile(raw);
  const samples: TerrainSample[] = [];
  for (let row = 0; row < rows; row++) {
    // Pixel row 0 is the tile's NORTH edge; map row centre back to a latitude within bounds.
    const fy = (row + 0.5) / rows;
    const lat = bounds.north + (bounds.south - bounds.north) * fy;
    for (let col = 0; col < cols; col++) {
      const fx = (col + 0.5) / cols;
      const lon = bounds.west + (bounds.east - bounds.west) * fx;
      samples.push({ lon, lat, elevationMeters: elevations[row * cols + col] });
    }
  }
  const { min, max } = reliefStats(samples);
  return {
    status: 'MATERIALIZED',
    heightfield: {
      tile,
      bounds,
      rows,
      cols,
      samples,
      minElevationMeters: min,
      maxElevationMeters: max,
      reliefMeters: max - min,
      provenance: 'REAL_TERRAIN_RGB',
      ...terrainProvenanceFields('REAL_TERRAIN_RGB'),
    },
  };
}
