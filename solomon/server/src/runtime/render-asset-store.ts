// RENDER ASSET LIBRARY — Solomon's own local catalog of BASE render assets, housed in the governance
// SQLite DB (MemPalace architecture, like the other knowledge stores). This is the "the library is
// the work" half of construction-first: preloaded generic parts — world primitives, building shells,
// vehicles, characters, vegetation, street furniture — that the media lane LAYERS together ("as-we-go")
// instead of finding or generating them per turn. Looking a base up (O(1) DB read) is far cheaper than
// generating one, and it gives a consistent high-quality starting point, so this both LOWERS COMPUTE
// and RAISES quality.
//
// HONEST STATE: this pass ships the DB + retrieval + a SEEDED base catalog. The seeds are
// `procedural-seed` placeholders (a primitive kind + approximate dimensions) so the library exists and
// is queryable today; each is UPGRADED to a real .glb (provenance 'acquired'/'authored') as the
// high-quality mesh sets are acquired/authored — the big sequence. The store never fabricates: an
// asset with no real mesh reports format 'procedural' so a consumer knows it is a placeholder.

import type { DatabaseSync } from 'node:sqlite';
import { getGovernanceStorage } from '../storage/db.js';

export type AssetCategory =
  | 'world-primitive'
  | 'building'
  | 'vehicle'
  | 'character'
  | 'vegetation'
  | 'streetfurniture'
  | 'furniture';

export const ASSET_CATEGORIES: readonly AssetCategory[] = ['world-primitive', 'building', 'vehicle', 'character', 'vegetation', 'streetfurniture', 'furniture'];

export type AssetProvenance = 'authored' | 'acquired' | 'procedural-seed';

export interface RenderAsset {
  id: string;
  category: AssetCategory;
  name: string;
  /** 'glb'/'gltf' once a real mesh exists; 'procedural' for a seed placeholder built from a primitive. */
  format: 'glb' | 'gltf' | 'procedural';
  /** Local path to the mesh, or null for a procedural placeholder. */
  sourcePath: string | null;
  /** For a procedural placeholder: the primitive kind the worker builds ('box','cylinder','prism',…). */
  proceduralKind: string | null;
  provenance: AssetProvenance;
  license: string | null;
  tags: string[];
  meta: Record<string, unknown>;
  createdAt: number;
}

function ensure(db: DatabaseSync): void {
  db.prepare(`CREATE TABLE IF NOT EXISTS render_asset (
    id TEXT PRIMARY KEY,
    category TEXT NOT NULL,
    name TEXT NOT NULL,
    format TEXT NOT NULL,
    source_path TEXT,
    procedural_kind TEXT,
    provenance TEXT NOT NULL,
    license TEXT,
    tags_json TEXT NOT NULL,
    meta_json TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`).run();
  db.prepare(`CREATE INDEX IF NOT EXISTS render_asset_category ON render_asset (category)`).run();
}

function rowToAsset(row: Record<string, unknown>): RenderAsset {
  let tags: string[] = [];
  let meta: Record<string, unknown> = {};
  try { const t = JSON.parse(String(row.tags_json ?? '[]')); if (Array.isArray(t)) tags = t.map(String); } catch { /* ignore */ }
  try { const m = JSON.parse(String(row.meta_json ?? '{}')); if (m && typeof m === 'object') meta = m as Record<string, unknown>; } catch { /* ignore */ }
  return {
    id: String(row.id),
    category: String(row.category) as AssetCategory,
    name: String(row.name),
    format: String(row.format) as RenderAsset['format'],
    sourcePath: row.source_path == null ? null : String(row.source_path),
    proceduralKind: row.procedural_kind == null ? null : String(row.procedural_kind),
    provenance: String(row.provenance) as AssetProvenance,
    license: row.license == null ? null : String(row.license),
    tags,
    meta,
    createdAt: Number(row.created_at),
  };
}

export interface RegisterAssetInput {
  id: string;
  category: AssetCategory;
  name: string;
  format: 'glb' | 'gltf' | 'procedural';
  sourcePath?: string | null;
  proceduralKind?: string | null;
  provenance: AssetProvenance;
  license?: string | null;
  tags?: string[];
  meta?: Record<string, unknown>;
  createdAt?: number;
}

/** Register (or replace) a base asset. Fail-open: a storage error yields stored:false, never a throw. */
export function registerAsset(input: RegisterAssetInput): { stored: boolean } {
  if (!input.id || !ASSET_CATEGORIES.includes(input.category)) return { stored: false };
  try {
    return getGovernanceStorage().transaction('renderAsset.register', (db) => {
      ensure(db);
      db.prepare(
        `INSERT OR REPLACE INTO render_asset (id, category, name, format, source_path, procedural_kind, provenance, license, tags_json, meta_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        input.id, input.category, input.name, input.format,
        input.sourcePath ?? null, input.proceduralKind ?? null, input.provenance, input.license ?? null,
        JSON.stringify(input.tags ?? []), JSON.stringify(input.meta ?? {}), input.createdAt ?? Date.now(),
      );
      return { stored: true };
    });
  } catch {
    return { stored: false };
  }
}

export function getAsset(id: string): RenderAsset | null {
  if (!id) return null;
  try {
    return getGovernanceStorage().transaction('renderAsset.get', (db): RenderAsset | null => {
      ensure(db);
      const row = db.prepare(`SELECT * FROM render_asset WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
      return row ? rowToAsset(row) : null;
    });
  } catch {
    return null;
  }
}

/** Look up base assets to layer — by category and/or tag. This is the seam the construction lane uses
 *  to pull a preloaded part ("give me a sedan") instead of generating one on the fly. */
export function findAssets(query: { category?: AssetCategory; tag?: string; limit?: number } = {}): RenderAsset[] {
  const limit = Number.isInteger(query.limit) && (query.limit as number) > 0 ? Math.min(query.limit as number, 500) : 200;
  try {
    return getGovernanceStorage().transaction('renderAsset.find', (db): RenderAsset[] => {
      ensure(db);
      const rows = query.category
        ? db.prepare(`SELECT * FROM render_asset WHERE category = ? ORDER BY name LIMIT ?`).all(query.category, limit)
        : db.prepare(`SELECT * FROM render_asset ORDER BY category, name LIMIT ?`).all(limit);
      const assets = (rows as Array<Record<string, unknown>>).map(rowToAsset);
      const tag = query.tag?.trim().toLowerCase();
      return tag ? assets.filter((a) => a.tags.some((t) => t.toLowerCase() === tag)) : assets;
    });
  } catch {
    return [];
  }
}

export function listAssetCategories(): Array<{ category: AssetCategory; count: number }> {
  try {
    return getGovernanceStorage().transaction('renderAsset.categories', (db) => {
      ensure(db);
      const rows = db.prepare(`SELECT category, COUNT(*) AS n FROM render_asset GROUP BY category`).all() as Array<{ category?: string; n?: number }>;
      return rows.map((r) => ({ category: String(r.category) as AssetCategory, count: Number(r.n) }));
    });
  } catch {
    return [];
  }
}

// ── THE SEED BASE CATALOG ────────────────────────────────────────────────────────────────────────
// The starter parts library: generic base designs across every category, so the "as-we-go" layering
// has a consistent set to pull and recombine from turn one. These are procedural-seed placeholders
// (a primitive kind + approx metre dimensions) — each is upgraded to a real .glb as the high-quality
// mesh sets are acquired/authored. `dims` is [x, y, z] in metres; `layers` names the parts a real
// asset composes from (documenting the recombination the upgrade will use).
const BASE_ASSETS: RegisterAssetInput[] = [
  // world primitives — the raw polygons everything else layers on.
  { id: 'prim-box', category: 'world-primitive', name: 'Box', format: 'procedural', proceduralKind: 'box', provenance: 'procedural-seed', tags: ['primitive'], meta: { dims: [1, 1, 1] } },
  { id: 'prim-cylinder', category: 'world-primitive', name: 'Cylinder', format: 'procedural', proceduralKind: 'cylinder', provenance: 'procedural-seed', tags: ['primitive'], meta: { dims: [1, 1, 1] } },
  { id: 'prim-prism', category: 'world-primitive', name: 'Prism (extruded footprint)', format: 'procedural', proceduralKind: 'prism', provenance: 'procedural-seed', tags: ['primitive', 'building'], meta: {} },
  { id: 'prim-plane', category: 'world-primitive', name: 'Ground plane', format: 'procedural', proceduralKind: 'plane', provenance: 'procedural-seed', tags: ['primitive', 'ground'], meta: {} },
  { id: 'prim-cone', category: 'world-primitive', name: 'Cone (roof/tree)', format: 'procedural', proceduralKind: 'cone', provenance: 'procedural-seed', tags: ['primitive', 'roof'], meta: {} },
  // buildings — shells the geo lane extrudes; upgraded to detailed façade meshes later.
  { id: 'bldg-lowrise', category: 'building', name: 'Low-rise block', format: 'procedural', proceduralKind: 'prism', provenance: 'procedural-seed', tags: ['building', 'lowrise', 'concrete'], meta: { dims: [18, 18, 8], layers: ['footprint', 'flat-roof'] } },
  { id: 'bldg-midrise', category: 'building', name: 'Mid-rise slab', format: 'procedural', proceduralKind: 'prism', provenance: 'procedural-seed', tags: ['building', 'midrise', 'concrete'], meta: { dims: [24, 18, 22], layers: ['podium', 'body'] } },
  { id: 'bldg-tower-glass', category: 'building', name: 'Glass tower', format: 'procedural', proceduralKind: 'prism', provenance: 'procedural-seed', tags: ['building', 'tower', 'glass', 'office'], meta: { dims: [30, 30, 120], layers: ['core', 'curtain-wall', 'crown'] } },
  { id: 'bldg-house-gable', category: 'building', name: 'Gable house', format: 'procedural', proceduralKind: 'prism', provenance: 'procedural-seed', tags: ['building', 'house', 'residential', 'brick'], meta: { dims: [9, 12, 6], layers: ['walls', 'gable-roof'] } },
  { id: 'bldg-warehouse', category: 'building', name: 'Warehouse', format: 'procedural', proceduralKind: 'box', provenance: 'procedural-seed', tags: ['building', 'industrial', 'metal'], meta: { dims: [40, 60, 11], layers: ['shell', 'roof'] } },
  // vehicles — layered onto streets.
  { id: 'veh-sedan', category: 'vehicle', name: 'Sedan car', format: 'procedural', proceduralKind: 'box', provenance: 'procedural-seed', tags: ['vehicle', 'car'], meta: { dims: [1.8, 4.6, 1.5], layers: ['body', 'cabin', 'wheels'] } },
  { id: 'veh-bus', category: 'vehicle', name: 'City bus', format: 'procedural', proceduralKind: 'box', provenance: 'procedural-seed', tags: ['vehicle', 'bus', 'transit'], meta: { dims: [2.5, 12, 3.2], layers: ['body', 'windows', 'wheels'] } },
  { id: 'veh-truck', category: 'vehicle', name: 'Box truck', format: 'procedural', proceduralKind: 'box', provenance: 'procedural-seed', tags: ['vehicle', 'truck'], meta: { dims: [2.5, 8, 3.5], layers: ['cab', 'box', 'wheels'] } },
  // characters — generic base figures; upgraded to rigged SSS meshes on a GPU box.
  { id: 'char-humanoid', category: 'character', name: 'Generic humanoid', format: 'procedural', proceduralKind: 'capsule', provenance: 'procedural-seed', tags: ['character', 'humanoid'], meta: { height: 1.75, layers: ['body', 'head', 'limbs'] } },
  { id: 'char-worker', category: 'character', name: 'Worker (hi-vis)', format: 'procedural', proceduralKind: 'capsule', provenance: 'procedural-seed', tags: ['character', 'humanoid', 'worker'], meta: { height: 1.8, layers: ['body', 'head', 'vest'] } },
  // vegetation + street furniture — the small parts that make a place feel inhabited.
  { id: 'veg-tree-broadleaf', category: 'vegetation', name: 'Broadleaf tree', format: 'procedural', proceduralKind: 'sphere-on-cylinder', provenance: 'procedural-seed', tags: ['vegetation', 'tree'], meta: { height: 8, layers: ['trunk', 'canopy'] } },
  { id: 'veg-tree-conifer', category: 'vegetation', name: 'Conifer tree', format: 'procedural', proceduralKind: 'cone', provenance: 'procedural-seed', tags: ['vegetation', 'tree'], meta: { height: 10, layers: ['trunk', 'cone'] } },
  { id: 'sf-streetlight', category: 'streetfurniture', name: 'Street light', format: 'procedural', proceduralKind: 'cylinder', provenance: 'procedural-seed', tags: ['streetfurniture', 'light'], meta: { height: 9, layers: ['pole', 'arm', 'lamp'] } },
  { id: 'sf-bench', category: 'streetfurniture', name: 'Bench', format: 'procedural', proceduralKind: 'box', provenance: 'procedural-seed', tags: ['streetfurniture', 'seating'], meta: { dims: [0.6, 1.8, 0.8] } },
  // indoor furniture — the room-scale parts a DIMOS local map lays out; upgraded to real .glb by the
  // Kenney Furniture Kit acquisition (render-asset-placement / world-render-bridges).
  { id: 'furn-chair', category: 'furniture', name: 'Chair', format: 'procedural', proceduralKind: 'box', provenance: 'procedural-seed', tags: ['furniture', 'chair', 'seating'], meta: { dims: [0.5, 0.5, 0.9], layers: ['seat', 'back', 'legs'] } },
  { id: 'furn-table', category: 'furniture', name: 'Table', format: 'procedural', proceduralKind: 'box', provenance: 'procedural-seed', tags: ['furniture', 'table'], meta: { dims: [1.4, 0.9, 0.75], layers: ['top', 'legs'] } },
  { id: 'furn-sofa', category: 'furniture', name: 'Sofa', format: 'procedural', proceduralKind: 'box', provenance: 'procedural-seed', tags: ['furniture', 'sofa', 'seating'], meta: { dims: [2.1, 0.9, 0.85], layers: ['base', 'back', 'arms'] } },
];

export const BASE_ASSET_COUNT = BASE_ASSETS.length;

/**
 * Seed the base catalog if an entry is missing (idempotent — safe to call at boot). Uses INSERT OR
 * IGNORE so a later authored/acquired upgrade of the same id is NOT clobbered by a re-seed.
 */
export function seedBaseAssets(now: number = Date.now()): { inserted: number } {
  try {
    return getGovernanceStorage().transaction('renderAsset.seed', (db) => {
      ensure(db);
      const stmt = db.prepare(
        `INSERT OR IGNORE INTO render_asset (id, category, name, format, source_path, procedural_kind, provenance, license, tags_json, meta_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      let inserted = 0;
      for (const a of BASE_ASSETS) {
        const info = stmt.run(a.id, a.category, a.name, a.format, a.sourcePath ?? null, a.proceduralKind ?? null, a.provenance, a.license ?? null, JSON.stringify(a.tags ?? []), JSON.stringify(a.meta ?? {}), now);
        inserted += Number(info.changes) || 0;
      }
      return { inserted };
    });
  } catch {
    return { inserted: 0 };
  }
}
