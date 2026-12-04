// RENDER ASSET PLACEMENT — the seam where the construction lane pulls a REAL library mesh onto each
// building footprint instead of extruding a flat prism. This is what turns "real footprints as boxes"
// into "real footprints as recognisable buildings": for each CityBuilding it deterministically selects
// an acquired/authored building mesh from the render store and stamps its .glb path onto the building;
// the geo_city Blender preset then imports that mesh once and instances it, fitted to the footprint
// bbox and the building's real height.
//
// DETERMINISTIC — selection is a pure hash of the building's identity, so the same city always maps to
// the same meshes (stable, reproducible renders that a test can assert). HONEST FALLBACK — if the store
// holds no real building meshes yet (only procedural seeds, or nothing acquired), NOTHING is assigned
// and every building falls back to its prism. The lane never invents a mesh it does not actually have.

import { findAssets } from './render-asset-store.js';
import type { AssetCategory } from './render-asset-store.js';
import type { CityScene, CityBuilding } from './geospatial-scene-adapter.js';

/** FNV-1a — a small, stable string hash so selection is deterministic across runs and processes. */
function hashString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export interface AssignAssetsResult {
  /** A NEW CityScene with assetPath stamped on each building (or the input unchanged on fallback). */
  city: CityScene;
  /** How many buildings received a real mesh. */
  assigned: number;
  /** How many distinct real meshes were available to draw from (0 ⇒ everything falls back to prisms). */
  poolSize: number;
}

export interface AssignAssetsOptions {
  /** Library category to place on buildings. Default 'building'. */
  category?: AssetCategory;
  /** Cap on distinct meshes pulled from the store. Default 500. */
  poolLimit?: number;
}

/** Proportion tier of a building or a mesh, by aspect = height / max(footprint width, depth). Matching
 *  a building's tier to a mesh's tier keeps a tall plot from getting a squat mesh stretched skyward. */
type ShapeTier = 'tall' | 'mid' | 'low';
function tierOf(aspect: number): ShapeTier {
  if (aspect >= 2.0) return 'tall';
  if (aspect < 0.8) return 'low';
  return 'mid';
}

/** Footprint bbox span (worker-space units). Degenerate footprints fall back to a unit square. */
function footprintSpan(footprint: Array<[number, number]>): { w: number; d: number } {
  let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
  for (const p of footprint) {
    if (!Array.isArray(p) || p.length < 2) continue;
    const [x, y] = p;
    if (x < minx) minx = x; if (x > maxx) maxx = x;
    if (y < miny) miny = y; if (y > maxy) maxy = y;
  }
  if (!Number.isFinite(minx)) return { w: 1, d: 1 };
  return { w: Math.max(1e-3, maxx - minx), d: Math.max(1e-3, maxy - miny) };
}

/** A mesh's aspect from its recorded glTF dims [dx, dy, dz] (Y up): height / max(width, depth). A mesh
 *  with no dims is treated as neutral (mid, aspect 1). */
function meshAspect(dims: unknown): number {
  if (!Array.isArray(dims) || dims.length < 3) return 1.0;
  const [dx, dy, dz] = dims.map(Number);
  const foot = Math.max(dx, dz);
  return foot > 1e-6 && Number.isFinite(dy) ? dy / foot : 1.0;
}

/**
 * Enrich a CityScene by stamping a real library .glb onto each building. Selection is SHAPE-MATCHED and
 * deterministic: each building and each mesh is bucketed into a proportion tier (tall/mid/low), and a
 * building draws — by a stable hash — from its own tier (so a tower gets a tall mesh, a wide low-rise a
 * squat one), keeping variety within the tier. If a building's tier has no mesh, it falls back to the
 * whole pool. Returns a NEW CityScene (input never mutated); returns the city UNCHANGED (assigned: 0)
 * when the store has no real building meshes, so the preset draws honest prisms rather than a fake mesh.
 */
export function assignBuildingAssets(city: CityScene, options: AssignAssetsOptions = {}): AssignAssetsResult {
  const buildings = Array.isArray(city?.buildings) ? city.buildings : [];
  const assets = findAssets({ category: options.category ?? 'building', limit: options.poolLimit ?? 500 })
    .filter((a) => (a.format === 'glb' || a.format === 'gltf') && typeof a.sourcePath === 'string' && a.sourcePath.length > 0);
  if (assets.length === 0 || buildings.length === 0) {
    return { city, assigned: 0, poolSize: assets.length };
  }

  const allPaths = assets.map((a) => a.sourcePath as string);
  const byTier: Record<ShapeTier, string[]> = { tall: [], mid: [], low: [] };
  for (const a of assets) byTier[tierOf(meshAspect((a.meta as Record<string, unknown> | undefined)?.dims))].push(a.sourcePath as string);

  const enriched: CityBuilding[] = buildings.map((b, i) => {
    const { w, d } = footprintSpan(b.footprint);
    const targetTier = tierOf(b.height / Math.max(w, d, 1e-6));
    const bucket = byTier[targetTier].length > 0 ? byTier[targetTier] : allPaths;
    return { ...b, assetPath: bucket[hashString(`${b.name}#${i}`) % bucket.length] };
  });
  return { city: { ...city, buildings: enriched }, assigned: enriched.length, poolSize: assets.length };
}
