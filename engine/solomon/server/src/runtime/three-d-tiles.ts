// 3D TILES INGESTION — the key-independent parser for OGC 3D Tiles: turn a tileset hierarchy + its
// b3dm/glTF tile content into real meshes the construction lane can place. This is the biggest
// fidelity source at global scale (real photogrammetry buildings + terrain), and it is SOURCE-AGNOSTIC:
// the same parser reads an open city tileset (Cesium ion samples, municipal open-data 3D Tiles) or, once
// a key is supplied, Google Photorealistic 3D Tiles. Nothing here fetches — it is PURE (bytes/JSON in,
// structured geometry out), so the live, keyed Google fetch (see google-3d-tiles.ts) stays a separate,
// governed, vault-gated concern and this core is fully testable offline.
//
// TWO HALVES:
//   • parseB3dm / extractGlbFromTileContent — a tile's CONTENT (b3dm container, or direct glTF for
//     3D Tiles 1.1) → the embedded .glb bytes, which feed the same asset/placement lane as the CC0 packs.
//   • parseTileset / selectTilesForBbox — the tileset HIERARCHY → the tiles to draw for a target region
//     at a target level of detail (geometricError). This IS the streaming selection for the world lane.

import { identityMat4, multiplyMat4, type Mat4 } from './three-d-tiles-transform.js';

// ── TILE CONTENT (b3dm / glTF) ─────────────────────────────────────────────────────────────────────

function asBytes(input: Uint8Array | ArrayBuffer): Uint8Array {
  return input instanceof Uint8Array ? input : new Uint8Array(input);
}

/** The 4-char magic at `offset` (e.g. 'b3dm', 'glTF', 'pnts'). */
function magic(bytes: Uint8Array, offset = 0): string {
  if (bytes.length < offset + 4) return '';
  return String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
}

function readJsonSlice(bytes: Uint8Array, offset: number, length: number): Record<string, unknown> {
  if (length <= 0 || offset + length > bytes.length) return {};
  try {
    const text = new TextDecoder().decode(bytes.subarray(offset, offset + length));
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export interface B3dmResult {
  version: number;
  byteLength: number;
  featureTable: Record<string, unknown>;
  batchTable: Record<string, unknown>;
  /** RTC (relative-to-center) origin from the feature table, if present — the tile's world offset. */
  rtcCenter: [number, number, number] | null;
  /** The embedded glTF-binary payload (starts with the 'glTF' magic). */
  glb: Uint8Array;
}

/**
 * Parse a Batched 3D Model (.b3dm) container into its tables + embedded .glb. The b3dm layout is a
 * 28-byte header (magic, version, byteLength, then the 4 table byte-lengths) followed by the feature
 * table, batch table, and the glTF-binary body. Returns null for a non-b3dm or truncated buffer —
 * never a fabricated mesh.
 */
export function parseB3dm(input: Uint8Array | ArrayBuffer): B3dmResult | null {
  const bytes = asBytes(input);
  if (bytes.length < 28 || magic(bytes) !== 'b3dm') return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint32(4, true);
  const declaredLen = view.getUint32(8, true);
  const ftJsonLen = view.getUint32(12, true);
  const ftBinLen = view.getUint32(16, true);
  const btJsonLen = view.getUint32(20, true);
  const btBinLen = view.getUint32(24, true);

  let offset = 28;
  const featureTable = readJsonSlice(bytes, offset, ftJsonLen);
  offset += ftJsonLen + ftBinLen;
  const batchTable = readJsonSlice(bytes, offset, btJsonLen);
  offset += btJsonLen + btBinLen;

  const end = declaredLen > offset && declaredLen <= bytes.length ? declaredLen : bytes.length;
  if (offset > bytes.length) return null;
  const glb = bytes.subarray(offset, end);
  const rtc = featureTable.RTC_CENTER;
  const rtcCenter = Array.isArray(rtc) && rtc.length >= 3 && rtc.every((v) => typeof v === 'number')
    ? [rtc[0], rtc[1], rtc[2]] as [number, number, number]
    : null;
  return { version, byteLength: end, featureTable, batchTable, rtcCenter, glb };
}

export type TileContentKind = 'b3dm' | 'gltf' | 'unsupported';

/** The container kind of a tile-content buffer. i3dm/pnts/cmpt are recognised but unsupported here. */
export function tileContentKind(input: Uint8Array | ArrayBuffer): TileContentKind {
  const m = magic(asBytes(input));
  if (m === 'b3dm') return 'b3dm';
  if (m === 'glTF') return 'gltf';
  return 'unsupported';
}

/**
 * Extract the .glb payload from any supported tile content: a b3dm container yields its embedded glTF-
 * binary; a direct glTF-binary (3D Tiles 1.1 content) is returned as-is. Returns null for an unsupported
 * container (i3dm/pnts/cmpt) or garbage — honest, never a guessed mesh.
 */
export function extractGlbFromTileContent(input: Uint8Array | ArrayBuffer): Uint8Array | null {
  const bytes = asBytes(input);
  const kind = tileContentKind(bytes);
  if (kind === 'b3dm') return parseB3dm(bytes)?.glb ?? null;
  if (kind === 'gltf') return bytes;
  return null;
}

// ── TILESET HIERARCHY ──────────────────────────────────────────────────────────────────────────────

export interface BoundingVolume {
  /** [west, south, east, north, minHeight, maxHeight] in RADIANS (the clean geographic case). */
  region?: number[];
  /** [cx,cy,cz, hx…] oriented box in the tile frame (ECEF) — traversed but not geo-pruned here. */
  box?: number[];
  /** [cx,cy,cz,radius] sphere in the tile frame — traversed but not geo-pruned here. */
  sphere?: number[];
}

export interface Tile {
  boundingVolume: BoundingVolume;
  geometricError: number;
  refine?: 'ADD' | 'REPLACE' | string;
  content?: { uri?: string; url?: string };
  children?: Tile[];
  transform?: number[];
}

export interface Tileset {
  asset?: { version?: string };
  geometricError: number;
  root: Tile;
}

/** A geographic bounding box in DEGREES. */
export interface GeoBbox { west: number; south: number; east: number; north: number; }

/**
 * Validate + normalise a tileset (from JSON text or an object). Returns null if it lacks the required
 * root tile with a bounding volume, so a malformed tileset is refused rather than half-traversed.
 */
export function parseTileset(input: string | Record<string, unknown>): Tileset | null {
  let obj: Record<string, unknown>;
  try {
    obj = typeof input === 'string' ? JSON.parse(input) : input;
  } catch {
    return null;
  }
  if (!obj || typeof obj !== 'object') return null;
  const root = obj.root as Tile | undefined;
  if (!root || typeof root !== 'object' || !root.boundingVolume || typeof root.boundingVolume !== 'object') return null;
  const geometricError = typeof obj.geometricError === 'number' ? obj.geometricError : (typeof root.geometricError === 'number' ? root.geometricError : 0);
  return { asset: obj.asset as Tileset['asset'], geometricError, root };
}

const RAD2DEG = 180 / Math.PI;

/** A region bounding volume → a degrees GeoBbox, or null for a non-region (box/sphere) volume. */
export function regionToBbox(volume: BoundingVolume): GeoBbox | null {
  const r = volume.region;
  if (!Array.isArray(r) || r.length < 4 || !r.slice(0, 4).every((v) => typeof v === 'number')) return null;
  return { west: r[0] * RAD2DEG, south: r[1] * RAD2DEG, east: r[2] * RAD2DEG, north: r[3] * RAD2DEG };
}

function bboxIntersects(a: GeoBbox, b: GeoBbox): boolean {
  return a.west <= b.east && a.east >= b.west && a.south <= b.north && a.north >= b.south;
}

export interface SelectedTile {
  uri: string;
  geometricError: number;
  /** The tile's geographic bbox when it has a region volume; null for box/sphere volumes. */
  region: GeoBbox | null;
  /** Composed world transform (root→tile), column-major ECEF. Identity where no tile set a transform.
   *  Used by the multi-tile placement math (three-d-tiles-transform.ts) to position tiles correctly. */
  worldTransform: Mat4;
}

export interface SelectTilesOptions {
  /** Refine (descend) while a tile's geometricError exceeds this — smaller ⇒ higher detail. */
  maxGeometricError: number;
  /** Hard cap on selected tiles, so a deep tileset can't blow the budget. Default 4096. */
  maxTiles?: number;
  /** Transform to compose the root onto — used when this tileset is a nested external tileset, so its
   *  tiles inherit the parent tile's world transform. Default identity. */
  baseTransform?: Mat4;
}

/**
 * Walk a tileset and select the content tiles to draw for `bbox` at the requested level of detail.
 * Region volumes are geographically PRUNED (a tile whose region misses the bbox — and its subtree — is
 * skipped); box/sphere volumes are traversed WITHOUT geographic pruning (a documented approximation:
 * their ECEF intersection is a follow-on), so LOD selection still works for a Google-style box tileset,
 * just without tight geographic culling. REPLACE refinement descends to children; ADD also keeps the
 * refined tile's own content. Pure: tileset in, selection out.
 */
export function selectTilesForBbox(tileset: Tileset, bbox: GeoBbox, options: SelectTilesOptions): SelectedTile[] {
  const maxTiles = Number.isInteger(options.maxTiles) && (options.maxTiles as number) > 0 ? (options.maxTiles as number) : 4096;
  const out: SelectedTile[] = [];

  const validTransform = (t: unknown): Mat4 | null => (Array.isArray(t) && t.length === 16 && t.every((v) => typeof v === 'number')) ? (t as Mat4) : null;

  const walk = (tile: Tile, inheritedRefine: 'ADD' | 'REPLACE', accumulated: Mat4): void => {
    if (out.length >= maxTiles || !tile || typeof tile !== 'object') return;
    const region = regionToBbox(tile.boundingVolume ?? {});
    if (region && !bboxIntersects(region, bbox)) return; // prune this tile + its whole subtree

    // Compose this tile's transform onto the inherited one (root→tile), so content is placed in ECEF.
    const own = validTransform(tile.transform);
    const worldTransform = own ? multiplyMat4(accumulated, own) : accumulated;

    const refine = (String(tile.refine ?? inheritedRefine).toUpperCase() === 'ADD') ? 'ADD' : 'REPLACE';
    const geometricError = typeof tile.geometricError === 'number' ? tile.geometricError : 0;
    const uri = tile.content?.uri ?? tile.content?.url;
    const children = Array.isArray(tile.children) ? tile.children : [];
    const needsRefine = geometricError > options.maxGeometricError && children.length > 0;

    if (!needsRefine) {
      if (uri) out.push({ uri, geometricError, region, worldTransform });
      return;
    }
    if (refine === 'ADD' && uri) out.push({ uri, geometricError, region, worldTransform });
    for (const child of children) walk(child, refine, worldTransform);
  };

  const base = (Array.isArray(options.baseTransform) && options.baseTransform.length === 16) ? options.baseTransform : identityMat4();
  walk(tileset.root, 'REPLACE', base);
  return out;
}
