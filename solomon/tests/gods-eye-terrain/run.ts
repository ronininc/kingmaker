#!/usr/bin/env tsx
// GOD'S EYE TERRAIN — proof that the REGISTERED-but-inert `reearth-terrain` source is now
// MATERIALIZED: a `[lon, lat, zoom]` request resolves to a real slippy tile, is sampled into a
// heightfield of REAL per-cell elevation, and extrudes through the geospatial-scene adapter into
// elevation-BEARING WorkerObject geometry (varying z) — not a flat 2-D label. Both provenance lanes
// are exercised offline: the deterministic synthetic field AND the real terrain-RGB decode (fed a
// hand-built in-memory tile), plus the honest GATED state when no real tile source exists.
//
// FAILS-BEFORE / PASSES-AFTER: before this change no terrain path existed — `sceneObjectsFromTerrain`
// and the whole gods-eye-terrain module were absent, so a God's Eye scene had NO elevation geometry
// (a flat label). The crux assertion (TERRAIN-GEO-02) is that a relief field yields columns with
// MULTIPLE DISTINCT heights while a genuinely flat field yields uniform columns — the geometry is
// driven by real elevation, which is exactly what could not be produced before.
//
// Pure/offline: no network, no Blender binary, no DB.

import {
  lonLatToTile,
  tileBounds,
  decodeElevationMeters,
  encodeElevationMeters,
  materializeTerrainTile,
  materializeTerrainTileFromRgb,
  syntheticElevationSampler,
  reearthTerrainSource,
  REEARTH_TERRAIN_SOURCE_ID,
  type TerrainRgbTile,
  type TerrainRgbTileSource,
} from '../../server/src/runtime/gods-eye-terrain.js';
import { sceneObjectsFromTerrain } from '../../server/src/runtime/geospatial-scene-adapter.js';
import type { WorkerObject } from '../../server/src/runtime/scene-media-producer.js';
import { createResultsHarness } from '../meta-governance/setup.js';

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

function main(): void {
  const h = createResultsHarness('GOD\'S EYE TERRAIN MATERIALIZATION');
  h.start();

  // ── SLIPPY MATH ────────────────────────────────────────────────────────────────────────────────
  // A well-known reference: OSM tile z=12 for central London (lon 0.0, lat 51.5) is (x=2047/2048…);
  // rather than hard-code a magic tile we prove the invertibility: the tile a coordinate maps to must
  // geographically CONTAIN that coordinate.
  const req = { lon: -122.4194, lat: 37.7749, zoom: 12 }; // San Francisco
  const tile = lonLatToTile(req.lon, req.lat, req.zoom);
  const b = tileBounds(tile);
  h.check(
    'TERRAIN-TILE-01 request resolves to a real slippy tile',
    tile.z === 12 && Number.isInteger(tile.x) && Number.isInteger(tile.y) && tile.x >= 0 && tile.y >= 0,
    `[lon,lat,zoom]=(${req.lon},${req.lat},${req.zoom}) -> tile z${tile.z}/${tile.x}/${tile.y}`,
  );
  h.check(
    'TERRAIN-TILE-02 tile bounds geographically contain the request point',
    req.lon >= b.west && req.lon <= b.east && req.lat <= b.north && req.lat >= b.south,
    `bounds W${b.west.toFixed(3)} E${b.east.toFixed(3)} S${b.south.toFixed(3)} N${b.north.toFixed(3)} contain (${req.lon},${req.lat})`,
  );
  h.check(
    'TERRAIN-TILE-03 zoom increases tile resolution (finer tiles)',
    lonLatToTile(req.lon, req.lat, 14).x > lonLatToTile(req.lon, req.lat, 12).x,
    'a deeper zoom yields a larger tile index (2^z grid) — standard XYZ scheme',
  );

  // ── TERRAIN-RGB DECODE (the real path, exercised offline) ────────────────────────────────────────
  h.check(
    'TERRAIN-RGB-01 terrarium sea-level pixel (128,0,0) decodes to 0 m',
    Math.abs(decodeElevationMeters(128, 0, 0, 'terrarium')) < 1e-6,
    `decode(128,0,0)=${decodeElevationMeters(128, 0, 0, 'terrarium')}`,
  );
  for (const encoding of ['terrarium', 'mapbox'] as const) {
    for (const meters of [0, 12.5, 100, 853.7, 2000, 8600]) {
      const [r, g, bch] = encodeElevationMeters(meters, encoding);
      const back = decodeElevationMeters(r, g, bch, encoding);
      const tol = encoding === 'mapbox' ? 0.06 : 1 / 256 + 1e-6;
      h.check(
        `TERRAIN-RGB-roundtrip-${encoding}-${meters}`,
        Math.abs(back - meters) <= tol,
        `${meters} m -> (${r},${g},${bch}) -> ${back.toFixed(4)} m (tol ${tol.toFixed(4)})`,
      );
    }
  }

  // ── SYNTHETIC MATERIALIZE — request → heightfield with REAL relief ──────────────────────────────
  const field = materializeTerrainTile(req, syntheticElevationSampler, { resolution: 16 });
  h.check(
    'TERRAIN-MAT-01 heightfield grid has the requested resolution',
    field.rows === 16 && field.cols === 16 && field.samples.length === 256,
    `${field.rows}x${field.cols} = ${field.samples.length} samples`,
  );
  h.check(
    'TERRAIN-MAT-02 every sample lies inside the tile bounds (no fabricated coordinate)',
    field.samples.every((s) => s.lon >= b.west && s.lon <= b.east && s.lat >= b.south && s.lat <= b.north),
    'all 256 sample coordinates fall within the resolved tile bounds',
  );
  h.check(
    'TERRAIN-MAT-03 the field carries REAL relief (max > min), not a single flat value',
    field.maxElevationMeters > field.minElevationMeters && field.reliefMeters > 1,
    `min ${field.minElevationMeters.toFixed(1)} m, max ${field.maxElevationMeters.toFixed(1)} m, relief ${field.reliefMeters.toFixed(1)} m`,
  );
  h.check(
    'TERRAIN-MAT-04 synthetic provenance is labelled honestly',
    field.provenance === 'SYNTHETIC_ELEVATION',
    `provenance=${field.provenance}`,
  );
  h.check(
    'TERRAIN-MAT-05 heightfield inherits the REGISTERED reearth-terrain attribution/licence',
    !!reearthTerrainSource() && field.attribution === reearthTerrainSource()!.attribution && field.license === reearthTerrainSource()!.license,
    `bound to '${REEARTH_TERRAIN_SOURCE_ID}': ${field.attribution}`,
  );
  h.check(
    'TERRAIN-MAT-06 materialization is deterministic (same request → identical relief)',
    materializeTerrainTile(req, syntheticElevationSampler, { resolution: 16 }).reliefMeters === field.reliefMeters,
    'a repeat request reproduces the field exactly (pure)',
  );

  // ── REAL TERRAIN-RGB MATERIALIZE — a hand-built deterministic tile, decoded offline ─────────────
  // Build a 4x4 terrain-RGB tile whose rows ramp 0/100/200/300 m, encoded with the real terrarium
  // encoding, then materialize it through the REAL decode path — proving decode recovers the truth.
  const W = 4, H = 4;
  const rgba = new Uint8Array(W * H * 4);
  const rowElevations = [0, 100, 200, 300];
  for (let row = 0; row < H; row++) {
    const [r, g, bch] = encodeElevationMeters(rowElevations[row], 'terrarium');
    for (let col = 0; col < W; col++) {
      const p = (row * W + col) * 4;
      rgba[p] = r; rgba[p + 1] = g; rgba[p + 2] = bch; rgba[p + 3] = 255;
    }
  }
  const builtTile: TerrainRgbTile = { width: W, height: H, rgba, encoding: 'terrarium' };
  const tileSource: TerrainRgbTileSource = () => builtTile;
  const outcome = materializeTerrainTileFromRgb(req, tileSource);
  h.check(
    'TERRAIN-REAL-01 an available terrain-RGB tile source materializes a heightfield',
    outcome.status === 'MATERIALIZED',
    `status=${outcome.status}`,
  );
  if (outcome.status === 'MATERIALIZED') {
    const hf = outcome.heightfield;
    h.check(
      'TERRAIN-REAL-02 the real decode recovers the encoded elevations (0..300 m ramp)',
      Math.abs(hf.minElevationMeters - 0) < 0.01 && Math.abs(hf.maxElevationMeters - 300) < 0.01,
      `min ${hf.minElevationMeters.toFixed(3)} m, max ${hf.maxElevationMeters.toFixed(3)} m`,
    );
    h.check(
      'TERRAIN-REAL-03 real path is labelled REAL_TERRAIN_RGB + carries the registered source terms',
      hf.provenance === 'REAL_TERRAIN_RGB' && hf.commercialOutputOk === (reearthTerrainSource()?.commercialOutputOk ?? false),
      `provenance=${hf.provenance}, commercialOutputOk=${hf.commercialOutputOk}`,
    );
  }

  // ── GATED — the honest hardware/network wall, never a fabricated tile ───────────────────────────
  const gated = materializeTerrainTileFromRgb(req, null);
  h.check(
    'TERRAIN-GATE-01 no tile source → GATED (honest), never a fabricated flat tile',
    gated.status === 'GATED' && typeof gated.reason === 'string' && gated.reason.length > 0,
    `status=${gated.status} — real streamed tiles + raster decode need the box/network`,
  );

  // ── THE CRUX: ELEVATION-BEARING GEOMETRY, NOT A FLAT LABEL ───────────────────────────────────────
  const columns = sceneObjectsFromTerrain(field);
  h.check(
    'TERRAIN-GEO-01 a terrain request yields WorkerObject geometry (the scene-graph shape)',
    Array.isArray(columns) && columns.length > 0 && columns.every(isValidWorkerObject),
    `${columns.length} valid WorkerObject columns`,
  );
  const heights = columns.map((c) => Number(c.position[2].toFixed(4)));
  const distinctHeights = new Set(heights).size;
  h.check(
    'TERRAIN-GEO-02 geometry is ELEVATION-BEARING — columns take MANY distinct heights (not a flat sheet)',
    distinctHeights > 5,
    `${distinctHeights} distinct column heights across the relief field (a flat label would have exactly 1)`,
  );
  h.check(
    'TERRAIN-GEO-03 every column rests on the ground plane (base at z=0: position.z === scale.z)',
    columns.every((c) => Math.abs(c.position[2] - c.scale[2]) < 1e-9),
    'each column base sits on z=0 and its top follows the terrain surface',
  );
  h.check(
    'TERRAIN-GEO-04 every column stays inside the Blender worker bounds (pos ±50, scale [0.05,10])',
    columns.every((c) => c.position.every((v) => Math.abs(v) <= 50) && c.scale.every((v) => v >= 0.05 && v <= 10)),
    'no column is silently clamped by the worker — fit-to-view keeps it in-bounds',
  );
  // Column height tracks elevation: the tallest column must sit at (near) the max-elevation sample.
  let maxSampleIdx = 0;
  for (let i = 1; i < field.samples.length; i++) if (field.samples[i].elevationMeters > field.samples[maxSampleIdx].elevationMeters) maxSampleIdx = i;
  const tallest = columns.reduce((a, c) => (c.position[2] > a.position[2] ? c : a), columns[0]);
  h.check(
    'TERRAIN-GEO-05 the tallest column corresponds to the highest-elevation sample',
    tallest.name === `terrain-${maxSampleIdx}`,
    `tallest column ${tallest.name} == highest sample terrain-${maxSampleIdx}`,
  );

  // ── CONTRAST: a genuinely FLAT field yields uniform columns — geometry is elevation-DRIVEN, honest.
  const flatField = materializeTerrainTile(req, () => 500, { resolution: 8 });
  const flatColumns = sceneObjectsFromTerrain(flatField);
  const flatDistinct = new Set(flatColumns.map((c) => Number(c.position[2].toFixed(4)))).size;
  h.check(
    'TERRAIN-GEO-06 a flat elevation field yields UNIFORM columns (no fabricated relief)',
    flatField.reliefMeters === 0 && flatColumns.length > 0 && flatDistinct === 1,
    `flat field relief=${flatField.reliefMeters} m -> ${flatDistinct} distinct column height (honest flat terrain)`,
  );

  // ── DEGENERATE INPUT — empty heightfield → empty geometry, never a throw ─────────────────────────
  const emptyGeom = sceneObjectsFromTerrain({ ...field, samples: [], rows: 0, cols: 0, reliefMeters: 0 });
  h.check(
    'TERRAIN-GEO-07 an empty heightfield degrades to empty geometry (no throw, no fabrication)',
    Array.isArray(emptyGeom) && emptyGeom.length === 0,
    'zero samples -> zero columns',
  );

  h.finish();
}

main();
