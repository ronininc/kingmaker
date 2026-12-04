// GEOSPATIAL TILE CACHE — the streaming spine's working set. A viewed area is fetched ONCE and then
// served from disk, so panning back is instant, an Overpass outage doesn't break the view, and the
// world runs offline once an area is warm. This is the spatial instance of the compaction doctrine:
// never materialize the planet — hold only the tiles in (and just beyond) view.
//
// A "tile" is a fixed-degree grid cell. Any request bbox snaps to its cell, so nearby requests share
// one cache entry and "neighbours" are well-defined (the 8 adjacent cells) — that is what makes
// predictive prefetch ("stream ahead of the camera") a simple, bounded operation.
//
// The cache holds only PUBLIC map data (OSM), keyed by cell — no user data, viewer-agnostic. Entries
// carry a timestamp; a fresh entry is served directly, a STALE entry is still served when the live
// pull fails (better a day-old real map than a fabricated one), always reported honestly.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { getGeospatialCacheDir } from '../utils/runtime-paths.js';
import { getGovernanceStorage } from '../storage/db.js';

/** Grid cell size in degrees. ~0.008° ≈ a downtown-block view (matches bboxAround's span), so one
 *  place-request is about one tile and the 8 neighbours cover a walk in any direction. */
export const DEFAULT_TILE_SIZE_DEG = 0.008;
/** Freshness window. OSM changes slowly; a day-old cached view is still a faithful map. */
export const DEFAULT_TILE_TTL_MS = 24 * 60 * 60 * 1000;

export interface Tile {
  x: number;
  y: number;
  sizeDeg: number;
  /** Overpass-order bbox [south, west, north, east] of this cell. */
  bbox: [number, number, number, number];
}

/** The tile at integer grid coords (x = lon cell, y = lat cell). */
export function tileAt(x: number, y: number, sizeDeg: number = DEFAULT_TILE_SIZE_DEG): Tile {
  const west = x * sizeDeg;
  const south = y * sizeDeg;
  return { x, y, sizeDeg, bbox: [south, west, south + sizeDeg, west + sizeDeg] };
}

/** Snap any request bbox to the grid cell containing its centre — the tile that view maps to. */
export function tileForBbox(bbox: [number, number, number, number], sizeDeg: number = DEFAULT_TILE_SIZE_DEG): Tile {
  const centerLat = (bbox[0] + bbox[2]) / 2;
  const centerLon = (bbox[1] + bbox[3]) / 2;
  return tileAt(Math.floor(centerLon / sizeDeg), Math.floor(centerLat / sizeDeg), sizeDeg);
}

/** The 8 grid cells around a tile — the predictive-prefetch ring ("stream ahead of the camera"). */
export function neighborTiles(tile: Tile): Tile[] {
  const out: Tile[] = [];
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      if (dx === 0 && dy === 0) continue;
      out.push(tileAt(tile.x + dx, tile.y + dy, tile.sizeDeg));
    }
  }
  return out;
}

/** The 4 orthogonal (N/S/E/W) neighbours — the conservative prefetch ring, gentle on the tile source
 *  (the diagonals are reachable via two orthogonal hops as the camera moves). */
export function orthogonalNeighborTiles(tile: Tile): Tile[] {
  return [
    tileAt(tile.x - 1, tile.y, tile.sizeDeg),
    tileAt(tile.x + 1, tile.y, tile.sizeDeg),
    tileAt(tile.x, tile.y - 1, tile.sizeDeg),
    tileAt(tile.x, tile.y + 1, tile.sizeDeg),
  ];
}

/** Cache key for a layer's data in a tile (+ optional date for the 4-D/time layer). */
export function tileCacheKey(layer: string, tile: Tile, date?: string): string {
  const base = `${layer}/${tile.sizeDeg}/${tile.x}_${tile.y}`;
  return date ? `${base}/${date}` : base;
}

export interface TileCacheResult {
  hit: boolean;
  data?: unknown;
  ageMs?: number;
  /** TRUE when the entry is older than the TTL — still returned, but the caller reports it as stale. */
  stale?: boolean;
}

export interface GeospatialTileCache {
  get(key: string): TileCacheResult;
  put(key: string, data: unknown): void;
}

interface CacheOptions {
  ttlMs?: number;
  /** Injectable clock for deterministic tests. */
  now?: () => number;
}

/** Disk-backed cache under the geospatial-cache dir. One JSON file per key (content-addressed name). */
export function createDiskTileCache(opts: CacheOptions & { dir?: string } = {}): GeospatialTileCache {
  const ttlMs = opts.ttlMs ?? DEFAULT_TILE_TTL_MS;
  const now = opts.now ?? Date.now;
  const dir = opts.dir ?? getGeospatialCacheDir();
  const fileFor = (key: string): string => join(dir, `${createHash('sha1').update(key).digest('hex')}.json`);
  return {
    get(key: string): TileCacheResult {
      const file = fileFor(key);
      if (!existsSync(file)) return { hit: false };
      try {
        const parsed = JSON.parse(readFileSync(file, 'utf8')) as { cachedAt?: number; data?: unknown };
        if (typeof parsed?.cachedAt !== 'number') return { hit: false };
        const ageMs = Math.max(0, now() - parsed.cachedAt);
        return { hit: true, data: parsed.data, ageMs, stale: ageMs > ttlMs };
      } catch {
        return { hit: false };
      }
    },
    put(key: string, data: unknown): void {
      try {
        mkdirSync(dir, { recursive: true });
        writeFileSync(fileFor(key), JSON.stringify({ cachedAt: now(), data }), 'utf8');
      } catch {
        // A cache write is best-effort; failing to persist must never break the live turn.
      }
    },
  };
}

/**
 * SQLite-backed cache on Solomon's own local governance DB — the same architecture as the other
 * knowledge stores (learned-search, MemPalace), not loose files. A viewed tile is housed IN Solomon's
 * database (owned, queryable, one place), survives restarts, and is served without a socket. Fail-OPEN:
 * any storage error yields a miss / no-op so the cache never breaks the live turn.
 */
export function createSqliteTileCache(opts: CacheOptions = {}): GeospatialTileCache {
  const ttlMs = opts.ttlMs ?? DEFAULT_TILE_TTL_MS;
  const now = opts.now ?? Date.now;
  const ensure = (db: DatabaseSync): void => {
    db.prepare(`CREATE TABLE IF NOT EXISTS geospatial_tile_cache (
      cache_key TEXT PRIMARY KEY,
      data_json TEXT NOT NULL,
      cached_at INTEGER NOT NULL
    )`).run();
  };
  return {
    get(key: string): TileCacheResult {
      try {
        return getGovernanceStorage().transaction('geoTileCache.get', (db): TileCacheResult => {
          ensure(db);
          const row = db.prepare(`SELECT data_json, cached_at FROM geospatial_tile_cache WHERE cache_key = ?`).get(key) as { data_json?: string; cached_at?: number } | undefined;
          if (!row || typeof row.data_json !== 'string') return { hit: false };
          const ageMs = Math.max(0, now() - Number(row.cached_at));
          try { return { hit: true, data: JSON.parse(row.data_json), ageMs, stale: ageMs > ttlMs }; } catch { return { hit: false }; }
        });
      } catch {
        return { hit: false };
      }
    },
    put(key: string, data: unknown): void {
      try {
        getGovernanceStorage().transaction('geoTileCache.put', (db): null => {
          ensure(db);
          db.prepare(`INSERT OR REPLACE INTO geospatial_tile_cache (cache_key, data_json, cached_at) VALUES (?, ?, ?)`).run(key, JSON.stringify(data), now());
          return null;
        });
      } catch {
        // fail-open: a cache write is an enhancement, never a dependency.
      }
    },
  };
}

/** In-memory cache — for tests and short-lived processes; same contract, no disk. */
export function createMemoryTileCache(opts: CacheOptions = {}): GeospatialTileCache {
  const ttlMs = opts.ttlMs ?? DEFAULT_TILE_TTL_MS;
  const now = opts.now ?? Date.now;
  const store = new Map<string, { cachedAt: number; data: unknown }>();
  return {
    get(key: string): TileCacheResult {
      const entry = store.get(key);
      if (!entry) return { hit: false };
      const ageMs = Math.max(0, now() - entry.cachedAt);
      return { hit: true, data: entry.data, ageMs, stale: ageMs > ttlMs };
    },
    put(key: string, data: unknown): void {
      store.set(key, { cachedAt: now(), data });
    },
  };
}
