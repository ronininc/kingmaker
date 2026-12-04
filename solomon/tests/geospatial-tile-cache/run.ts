#!/usr/bin/env tsx
// STREAMING SPINE PROOF — the tile cache + predictive prefetch (brief Step 2). No real network: the
// governed acquire path is exercised through an injected fetcher + an in-memory cache with an
// injectable clock, so every branch is deterministic:
//   • a viewed tile is fetched ONCE, then served from cache (no socket) — fixes the Overpass flakiness
//   • offline / a failed live pull serves the CACHED tile (real OSM) instead of the generic fixture
//   • predictive prefetch warms the neighbouring tiles ("stream ahead of the camera")

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// Type-only imports are erased; the VALUE imports are dynamic (inside main) so SOLOMON_DATA_DIR is set
// BEFORE the DB module loads — a static import would hoist above the env assignment and open the DB
// at the wrong path.
import type { GeospatialJsonFetcher } from '../../server/src/runtime/gods-eye-geospatial-fetch.js';

process.env.SOLOMON_DATA_DIR = mkdtempSync(join(tmpdir(), 'tile-cache-'));

let n = 0;
function check(id: string, cond: boolean, detail: string): void { if (!cond) throw new Error(`${id} failed: ${detail}`); n += 1; console.log(`PASS ${id} ${detail}`); }

const bbox: [number, number, number, number] = [33.4444, -112.0788, 33.4524, -112.0692];
const sample = { elements: [
  { type: 'way', id: 1, tags: { building: 'yes', height: '30' }, geometry: [{ lat: 33.448, lon: -112.074 }, { lat: 33.448, lon: -112.0737 }, { lat: 33.4483, lon: -112.0737 }, { lat: 33.4483, lon: -112.074 }] },
] };

async function main(): Promise<void> {
  const { initDb } = await import('../../server/src/storage/db.js');
  initDb(); // the local SQLite spine (server calls at boot); the SQLite cache fail-opens without it
  const {
    tileForBbox, tileAt, neighborTiles, orthogonalNeighborTiles, tileCacheKey, createMemoryTileCache,
    createSqliteTileCache, DEFAULT_TILE_TTL_MS,
  } = await import('../../server/src/runtime/geospatial-tile-cache.js');
  const { acquireBuildingsEvidence } = await import('../../server/src/runtime/gods-eye-geospatial-evidence.js');
  const { prefetchWorldNeighbors } = await import('../../server/src/runtime/world-scene-lane.js');
  const { WORLD_BUILDINGS_FIXTURE, WORLD_ROADS_FIXTURE } = await import('../../server/src/runtime/gods-eye-world-fixture.js');

  // ── 1. TILE GRID ─────────────────────────────────────────────────────────────
  const tile = tileForBbox(bbox);
  check('TILE-01', neighborTiles(tile).length === 8 && orthogonalNeighborTiles(tile).length === 4, 'a tile has 8 neighbours (4 orthogonal for the prefetch ring)');
  check('TILE-02', tileForBbox(tileAt(tile.x, tile.y).bbox).x === tile.x && tileForBbox(tile.bbox).y === tile.y, 'a bbox snaps to a stable grid cell (nearby views share one cache entry)');
  check('TILE-03', tileCacheKey('buildings', tile) !== tileCacheKey('roads', tile) && tileCacheKey('buildings', tile, '2010-01-01') !== tileCacheKey('buildings', tile), 'cache keys separate layer and date');

  // ── 2. CACHE freshness ───────────────────────────────────────────────────────
  let clock = 1_000_000;
  const mem = createMemoryTileCache({ now: () => clock });
  check('CACHE-01', mem.get('k').hit === false, 'a miss reports hit:false');
  mem.put('k', { v: 1 });
  check('CACHE-02', mem.get('k').hit === true && mem.get('k').stale === false, 'a fresh entry is a non-stale hit');
  clock += DEFAULT_TILE_TTL_MS + 1;
  check('CACHE-03', mem.get('k').hit === true && mem.get('k').stale === true, 'past the TTL the entry is a STALE hit (still returned, marked stale)');

  // ── 2b. SQLite-backed cache (housed in Solomon's OWN local DB, MemPalace architecture) ─────────
  let sqClock = 5_000_000;
  const sq = createSqliteTileCache({ now: () => sqClock });
  sq.put('sqkey', { hello: 'world' });
  const sqHit = sq.get('sqkey');
  check('SQLITE-01', sqHit.hit === true && (sqHit.data as { hello?: string }).hello === 'world' && sqHit.stale === false, "a tile round-trips through Solomon's local SQLite DB");
  sqClock += DEFAULT_TILE_TTL_MS + 1;
  check('SQLITE-02', sq.get('sqkey').stale === true && sq.get('nope').hit === false, 'the SQLite cache reports staleness past TTL and a miss for an unknown key');

  // ── 3. ACQUIRE + CACHE (governed path, injected fetcher — no socket) ─────────
  const saved = { mode: process.env.SOLOMON_MODE, safe: process.env.SOLOMON_SAFE_LOCAL, off: process.env.SOLOMON_OFFLINE, ch: process.env.SOLOMON_APPROVED_OUTBOUND_CHANNELS, prof: process.env.SOLOMON_DEPLOYMENT_PROFILE };
  const setE = (k: keyof typeof saved, v: string | undefined) => { if (v === undefined) delete (process.env as Record<string, string | undefined>)[k === 'mode' ? 'SOLOMON_MODE' : k === 'safe' ? 'SOLOMON_SAFE_LOCAL' : k === 'off' ? 'SOLOMON_OFFLINE' : k === 'ch' ? 'SOLOMON_APPROVED_OUTBOUND_CHANNELS' : 'SOLOMON_DEPLOYMENT_PROFILE']; else (process.env as Record<string, string>)[k === 'mode' ? 'SOLOMON_MODE' : k === 'safe' ? 'SOLOMON_SAFE_LOCAL' : k === 'off' ? 'SOLOMON_OFFLINE' : k === 'ch' ? 'SOLOMON_APPROVED_OUTBOUND_CHANNELS' : 'SOLOMON_DEPLOYMENT_PROFILE'] = v; };
  const standard = () => { setE('safe', undefined); setE('off', undefined); setE('prof', undefined); setE('mode', 'standard'); setE('ch', 'rest'); };
  const offline = () => { setE('mode', undefined); setE('ch', undefined); setE('off', '1'); };
  try {
    const cache = createMemoryTileCache({ now: () => clock });
    let calls = 0;
    const okFetch: GeospatialJsonFetcher = async () => { calls += 1; return { ok: true, status: 200, json: sample }; };
    const failFetch: GeospatialJsonFetcher = async () => { calls += 1; return { ok: false, status: 504, error: 'overpass 504' }; };

    // (A) MISS → LIVE, warms the cache.
    clock = 2_000_000; standard();
    const live1 = await acquireBuildingsEvidence({ bbox, boundedFixture: WORLD_BUILDINGS_FIXTURE, cache, fetchJson: okFetch });
    check('ACQ-01', live1.provenance === 'LIVE_OSM' && live1.live === true && calls === 1, 'a cold view fetches LIVE and calls the source once');
    check('ACQ-02', cache.get(tileCacheKey('buildings', tileForBbox(bbox))).hit === true, 'the live pull WARMED the view tile in the cache');

    // (B) HIT → CACHED, no socket.
    calls = 0;
    const cached = await acquireBuildingsEvidence({ bbox, boundedFixture: WORLD_BUILDINGS_FIXTURE, cache, fetchJson: okFetch });
    check('ACQ-03', cached.provenance === 'CACHED_OSM' && cached.live === false && calls === 0, 'a warm view is served from cache with NO source call (fixes the Overpass flakiness)');

    // (C) OFFLINE + warm cache → CACHED (real OSM), not the fixture.
    calls = 0; offline();
    const offCached = await acquireBuildingsEvidence({ bbox, boundedFixture: WORLD_BUILDINGS_FIXTURE, cache, fetchJson: okFetch });
    check('ACQ-04', offCached.provenance === 'CACHED_OSM' && calls === 0, 'OFFLINE with a warm tile serves the CACHED real OSM (works offline once warm), never a socket');

    // (D) OFFLINE + empty cache → BOUNDED_FIXTURE.
    const off2 = await acquireBuildingsEvidence({ bbox: [10, 10, 10.008, 10.008], boundedFixture: WORLD_BUILDINGS_FIXTURE, cache: createMemoryTileCache({ now: () => clock }), fetchJson: okFetch });
    check('ACQ-05', off2.provenance === 'BOUNDED_FIXTURE', 'OFFLINE with an empty cache still falls to the committed fixture');

    // (E) STANDARD + STALE cache + failed pull → tries live (past TTL), fails, serves the cached OSM.
    clock += DEFAULT_TILE_TTL_MS + 10_000; standard(); calls = 0;
    const degraded = await acquireBuildingsEvidence({ bbox, boundedFixture: WORLD_BUILDINGS_FIXTURE, cache, fetchJson: failFetch });
    check('ACQ-06', degraded.provenance === 'CACHED_OSM' && calls === 1, 'a stale tile + a FAILED live pull (504) serves the cached OSM, not the fixture — the flakiness is absorbed');

    // (F) STANDARD + failed pull + empty cache → BOUNDED_FIXTURE.
    const degradedEmpty = await acquireBuildingsEvidence({ bbox: [20, 20, 20.008, 20.008], boundedFixture: WORLD_BUILDINGS_FIXTURE, cache: createMemoryTileCache({ now: () => clock }), fetchJson: failFetch });
    check('ACQ-07', degradedEmpty.provenance === 'BOUNDED_FIXTURE', 'a failed pull with NO cache still degrades honestly to the fixture');

    // ── 4. PREDICTIVE PREFETCH ─────────────────────────────────────────────────
    const pcache = createMemoryTileCache({ now: () => clock });
    let pcalls = 0;
    const spy: GeospatialJsonFetcher = async () => { pcalls += 1; return { ok: true, status: 200, json: sample }; };
    await prefetchWorldNeighbors(bbox, pcache, WORLD_BUILDINGS_FIXTURE, WORLD_ROADS_FIXTURE, spy);
    const neigh = orthogonalNeighborTiles(tileForBbox(bbox));
    const warmed = neigh.every((t) => pcache.get(tileCacheKey('buildings', t)).hit && pcache.get(tileCacheKey('roads', t)).hit);
    check('PREFETCH-01', warmed, 'prefetch warmed ALL 4 orthogonal neighbour tiles (buildings + roads)');
    check('PREFETCH-02', pcalls === 8, `prefetch made exactly 8 governed fetches (4 tiles × 2 layers), got ${pcalls}`);
  } finally {
    setE('mode', saved.mode); setE('safe', saved.safe); setE('off', saved.off); setE('ch', saved.ch); setE('prof', saved.prof);
  }

  console.log(`\nGEOSPATIAL TILE CACHE: ${n}/${n} passed — the streaming spine caches views + prefetches neighbours, governed and honest.`);
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
