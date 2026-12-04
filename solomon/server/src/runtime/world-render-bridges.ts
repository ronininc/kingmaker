// WORLD RENDER BRIDGES — feed the two new world sources into the render lane, so #3 (live 3D-Tiles) and
// #4 (DIMOS local map) end at pixels, not data structures.
//
//   • sceneObjectsFromLandmarks() — a DIMOS spatial-memory map → the render lane's WorkerObject[]
//     primitives (a labelled, coloured, ground-set box per landmark), consumed by produceSceneMedia.
//     Pure: landmarks in, primitives out. This is the DIMOS → render seam.
//   • writeStreamedTilesToDisk() — the .glb bytes streamed from a live 3D-Tiles source
//     (three-d-tiles-fetch.streamTilesForBbox) → real files on disk, the input the Blender glb-import
//     render path (render_glb_preview.py) consumes. This is the 3D-Tiles → render seam.
//
// Both are thin, honest adapters over shapes that already exist; neither invents geometry.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join, basename } from 'node:path';
import type { WorkerObject } from './scene-media-producer.js';
import type { Landmark } from './dimos-spatial-memory.js';
import type { FetchedMesh } from './three-d-tiles-fetch.js';
import { findAssets, type AssetCategory } from './render-asset-store.js';
import { recenterTiles, geodeticToEcef, type Vec3 } from './three-d-tiles-transform.js';
import type { CityScene } from './geospatial-scene-adapter.js';

/** FNV-1a — stable hash so mesh selection + yaw are deterministic across runs. */
function hashString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

/** Per-label render styling for DIMOS landmarks: colour + box half-extents (metres). A label with no
 *  entry falls back to a neutral grey cube, so any class renders (never dropped). */
interface LabelStyle { color: [number, number, number]; scale: [number, number, number]; }
const LANDMARK_STYLES: Record<string, LabelStyle> = {
  table: { color: [0.52, 0.36, 0.20], scale: [1.4, 0.9, 0.38] },
  chair: { color: [0.22, 0.42, 0.80], scale: [0.45, 0.45, 0.5] },
  sofa: { color: [0.24, 0.58, 0.32], scale: [2.1, 0.9, 0.42] },
  desk: { color: [0.82, 0.52, 0.20], scale: [1.5, 0.8, 0.4] },
  door: { color: [0.60, 0.60, 0.62], scale: [0.16, 1.0, 1.05] },
  plant: { color: [0.12, 0.34, 0.16], scale: [0.5, 0.5, 0.75] },
  wall: { color: [0.80, 0.79, 0.76], scale: [2.0, 0.12, 1.4] },
  cabinet: { color: [0.46, 0.32, 0.22], scale: [0.9, 0.5, 1.0] },
};
const DEFAULT_STYLE: LabelStyle = { color: [0.66, 0.66, 0.68], scale: [0.6, 0.6, 0.6] };

export interface LandmarkSceneOptions {
  /** Only include landmarks at or above this fused confidence (0..1). Default 0 (all). */
  minConfidence?: number;
}

/**
 * Convert a DIMOS spatial-memory map into render-lane WorkerObject primitives — one styled, ground-set
 * box per landmark. Pure. Feeds straight into produceSceneMedia({ objects }). Confidence-filterable so a
 * caller can render only well-established landmarks.
 */
export function sceneObjectsFromLandmarks(landmarks: Landmark[], options: LandmarkSceneOptions = {}): WorkerObject[] {
  const minConfidence = options.minConfidence ?? 0;
  const out: WorkerObject[] = [];
  for (const lm of Array.isArray(landmarks) ? landmarks : []) {
    if (!lm || !Array.isArray(lm.position) || lm.position.length < 3) continue;
    if (lm.confidence < minConfidence) continue;
    const style = LANDMARK_STYLES[lm.label] ?? DEFAULT_STYLE;
    // Sit the box on the ground: its centre z is at least its half-height, so it never sinks below z=0.
    const z = Math.max(lm.position[2], style.scale[2]);
    out.push({ kind: 'cube', name: `${lm.label}:${lm.id}`, position: [lm.position[0], lm.position[1], z], scale: style.scale, color: style.color });
  }
  return out;
}

// ── DIMOS landmarks → REAL library meshes (upgrade the boxes) ──────────────────────────────────────
// The #2 placement pattern, generalised to room classes: map each landmark's label to a library
// category + name tokens, pick a real mesh deterministically, and emit a placement item that the
// Blender placement renderer imports at the landmark's position. HONEST FALLBACK: a class the library
// has no mesh for (or an empty store) stays a styled primitive box — never a wrong or missing object.

interface LandmarkClass { category: AssetCategory; tokens: string[]; }
const LANDMARK_ASSET_MAP: Record<string, LandmarkClass> = {
  chair: { category: 'furniture', tokens: ['chair'] },
  table: { category: 'furniture', tokens: ['table'] },
  sofa: { category: 'furniture', tokens: ['sofa'] },
  desk: { category: 'furniture', tokens: ['desk'] },
  door: { category: 'furniture', tokens: ['doorway', 'door'] },
  plant: { category: 'furniture', tokens: ['plant'] },
  cabinet: { category: 'furniture', tokens: ['cabinet', 'bookcase'] },
  bed: { category: 'furniture', tokens: ['bed'] },
  bench: { category: 'furniture', tokens: ['bench'] },
  lamp: { category: 'furniture', tokens: ['lamp'] },
  television: { category: 'furniture', tokens: ['television'] },
  tv: { category: 'furniture', tokens: ['television'] },
  stool: { category: 'furniture', tokens: ['stool'] },
  rug: { category: 'furniture', tokens: ['rug'] },
  person: { category: 'character', tokens: [] },
  tree: { category: 'vegetation', tokens: ['tree'] },
};

/** A placeable item for the Blender placement renderer: a real mesh (assetPath) OR a coloured box.
 *  When `matrix` is set (16-float column-major), the renderer applies it as the mesh's world transform
 *  verbatim (the 3D-Tiles case), ignoring position/size/yaw. */
export interface PlacedItem {
  name: string;
  position: [number, number, number];
  size: [number, number, number];
  yaw: number;
  assetPath?: string;
  color?: [number, number, number];
  matrix?: number[];
}

export interface AssignLandmarkAssetsResult {
  items: PlacedItem[];
  /** How many landmarks got a real library mesh. */
  assigned: number;
  total: number;
}

/**
 * Resolve each DIMOS landmark to a REAL library mesh where one exists for its class, else a styled box.
 * Deterministic (stable mesh pick + yaw per landmark). Reads the render store; returns placement items
 * for render_placement.py. A landmark whose class the library can't serve keeps its primitive box, so
 * the scene is always complete and never mislabels an object.
 */
export function assignLandmarkAssets(landmarks: Landmark[], options: LandmarkSceneOptions = {}): AssignLandmarkAssetsResult {
  const minConfidence = options.minConfidence ?? 0;
  const items: PlacedItem[] = [];
  let assigned = 0;
  const poolCache = new Map<string, string[]>();

  const poolFor = (label: string): string[] => {
    if (poolCache.has(label)) return poolCache.get(label) as string[];
    const cls = LANDMARK_ASSET_MAP[label];
    let paths: string[] = [];
    if (cls) {
      paths = findAssets({ category: cls.category, limit: 500 })
        .filter((a) => (a.format === 'glb' || a.format === 'gltf') && typeof a.sourcePath === 'string' && a.sourcePath.length > 0)
        .filter((a) => cls.tokens.length === 0 || cls.tokens.some((t) => a.name.toLowerCase().includes(t)))
        .map((a) => a.sourcePath as string)
        .sort();
    }
    poolCache.set(label, paths);
    return paths;
  };

  for (const lm of Array.isArray(landmarks) ? landmarks : []) {
    if (!lm || !Array.isArray(lm.position) || lm.position.length < 3 || lm.confidence < minConfidence) continue;
    const style = LANDMARK_STYLES[lm.label] ?? DEFAULT_STYLE;
    const h = hashString(`${lm.label}#${lm.id}`);
    const yaw = (h % 360) * (Math.PI / 180);
    const pool = poolFor(lm.label);
    const item: PlacedItem = {
      name: `${lm.label}:${lm.id}`,
      position: [lm.position[0], lm.position[1], lm.position[2]],
      size: style.scale,
      yaw,
    };
    if (pool.length > 0) { item.assetPath = pool[h % pool.length]; assigned += 1; }
    else item.color = style.color;
    items.push(item);
  }
  return { items, assigned, total: items.length };
}

/** Write a placement spec (from assignLandmarkAssets) to JSON for render_placement.py. */
export function writePlacementSpec(items: PlacedItem[], path: string): string {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, JSON.stringify({ items }, null, 0));
  return path;
}

export interface WrittenTile {
  path: string;
  url: string;
  byteLength: number;
}

/**
 * Write streamed 3D-Tiles meshes to disk AND compute each tile's recentered, ENU-upright placement
 * matrix (three-d-tiles-transform.recenterTiles), so several ECEF-positioned tiles render at correct
 * relative positions near Blender's origin instead of collapsing at 6.37e6 m. Returns placement items
 * (assetPath + matrix) for render_placement.py. Empty payloads are skipped (never a zero-byte tile).
 */
export function placeStreamedTiles(meshes: FetchedMesh[], dir: string, opts: { originEcef?: Vec3 } = {}): { items: PlacedItem[]; written: WrittenTile[]; originEcef: [number, number, number] } {
  const written = writeStreamedTilesToDisk(meshes, dir);
  const byUrl = new Map((Array.isArray(meshes) ? meshes : []).map((m) => [m.url, m]));
  const usable = written.map((w) => byUrl.get(w.url)).filter((m): m is FetchedMesh => !!m);
  const rec = recenterTiles(usable.map((m) => ({ worldTransform: m.worldTransform, rtcCenter: m.rtcCenter })), opts.originEcef ? { originEcef: opts.originEcef } : {});
  const items: PlacedItem[] = written.map((w, i) => ({
    name: `tile:${i}`,
    position: [0, 0, 0],
    size: [1, 1, 1],
    yaw: 0,
    assetPath: w.path,
    matrix: rec.placements[i]?.localMatrix,
  }));
  return { items, written, originEcef: rec.originEcef };
}

/**
 * Co-register streamed 3D-Tiles with a geo_city CityScene: recenter the tiles about the city's OWN
 * projection origin (real-metre mode), so the photogrammetry tiles land in the same frame as the OSM
 * footprints. Returns the geo_city `tiles` payload ({assetPath, matrix}) to pass to produceCityMedia.
 * When the city has no origin (fit-to-view mode) the tiles recenter about their own centroid.
 */
export function cityTilesFromStreamed(meshes: FetchedMesh[], city: Pick<CityScene, 'origin'>, dir: string): { tiles: Array<{ assetPath: string; matrix?: number[] }>; written: WrittenTile[]; originEcef: [number, number, number] } {
  const originEcef = city.origin ? geodeticToEcef((city.origin.lat * Math.PI) / 180, (city.origin.lon * Math.PI) / 180) : undefined;
  const { items, written, originEcef: used } = placeStreamedTiles(meshes, dir, originEcef ? { originEcef } : {});
  return { tiles: items.map((it) => ({ assetPath: it.assetPath as string, matrix: it.matrix })), written, originEcef: used };
}

/** Turn a URL/name into a filesystem-safe stem. */
function safeStem(url: string): string {
  const base = basename(url.split('?')[0].split('#')[0]) || 'tile';
  return base.replace(/\.(b3dm|glb|gltf|json)$/i, '').replace(/[^a-z0-9._-]/gi, '-').slice(0, 60) || 'tile';
}

/**
 * Write streamed 3D-Tiles meshes (the .glb bytes from streamTilesForBbox) to real files under `dir` and
 * return their paths — the input the Blender glb-import render path consumes. Skips any empty payload
 * (never writes a zero-byte "mesh"). Deterministic filenames (index + source stem) so a re-run overwrites
 * rather than piling up.
 */
export function writeStreamedTilesToDisk(meshes: FetchedMesh[], dir: string): WrittenTile[] {
  mkdirSync(dir, { recursive: true });
  const out: WrittenTile[] = [];
  (Array.isArray(meshes) ? meshes : []).forEach((m, i) => {
    if (!m || !m.glb || m.glb.length === 0) return;
    const path = join(dir, `tile-${i}-${safeStem(m.url)}.glb`);
    writeFileSync(path, Buffer.from(m.glb));
    out.push({ path, url: m.url, byteLength: m.glb.length });
  });
  return out;
}
