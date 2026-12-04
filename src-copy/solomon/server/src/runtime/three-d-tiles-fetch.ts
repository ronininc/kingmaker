// 3D TILES LIVE FETCH — wire the key-independent parser (three-d-tiles.ts) to Solomon's ONE governed
// egress lane (native-web-fetch.ts), so an OPEN tileset can be streamed for real without a key and
// without a second road to the internet. tileset.json goes through the JSON lane, b3dm/glb content
// through the new binary lane (fetchPublicBytes) — both DNS-pinned, SSRF-screened, redirect-governed,
// egress-scanned, Online-Mode-gated. The flow: fetch root tileset → select tiles for a bbox at a target
// LOD → resolve each content URI against the tileset URL → fetch it → extract its .glb. Nested external
// tilesets (a tile whose content is another tileset.json) are expanded to a bounded depth. Every failure
// is recorded per-tile, never swallowed; nothing is fabricated.

import { fetchPublicJson, fetchPublicBytes } from './native-web-fetch.js';
import { parseTileset, selectTilesForBbox, extractGlbFromTileContent, parseB3dm, tileContentKind, type GeoBbox } from './three-d-tiles.js';
import type { Mat4, Vec3 } from './three-d-tiles-transform.js';

/** Injectable transport so the streamer is fully testable offline. The default wraps the governed lane. */
export interface TilesetTransport {
  getText(url: string): Promise<{ ok: boolean; status?: number; text?: string; reason?: string }>;
  getBytes(url: string): Promise<{ ok: boolean; status?: number; bytes?: Uint8Array; truncated?: boolean; reason?: string }>;
}

const DEFAULT_TILE_MAX_BYTES = 48 * 1024 * 1024;

/** The default transport: Solomon's governed egress lane (fetchPublicJson / fetchPublicBytes). */
export const governedTilesetTransport: TilesetTransport = {
  async getText(url) {
    const out = await fetchPublicJson(url, { reason: '3d-tiles tileset fetch' });
    return out.ok ? { ok: true, status: out.status, text: out.body } : { ok: false, status: out.status, reason: out.reason };
  },
  async getBytes(url) {
    const out = await fetchPublicBytes(url, { reason: '3d-tiles content fetch', maxBytes: DEFAULT_TILE_MAX_BYTES });
    if (!out.ok) return { ok: false, status: out.status, reason: out.reason };
    return { ok: true, status: out.status, bytes: out.bytes ?? new Uint8Array(0), truncated: out.truncated };
  },
};

/** Resolve a (possibly relative) tile content URI against the tileset's own URL. */
export function resolveContentUrl(tilesetUrl: string, uri: string): string {
  return new URL(uri, tilesetUrl).toString();
}

export interface FetchedMesh {
  /** The resolved content URL the mesh came from. */
  url: string;
  geometricError: number;
  glb: Uint8Array;
  byteLength: number;
  /** Composed world transform (root→tile), ECEF — for multi-tile placement (three-d-tiles-transform.ts). */
  worldTransform: Mat4;
  /** b3dm RTC_CENTER if present (mesh vertices are relative to it), else null. */
  rtcCenter: Vec3 | null;
}

export interface StreamTilesResult {
  ok: boolean;
  reason?: string;
  /** Content tiles selected for the bbox/LOD (before fetch), across all expanded tilesets. */
  selected: number;
  meshes: FetchedMesh[];
  errors: Array<{ url: string; reason: string }>;
}

export interface StreamTilesOptions {
  maxGeometricError: number;
  /** Hard cap on fetched content tiles. Default 64. */
  maxTiles?: number;
  /** How many levels of nested external tileset.json to expand. Default 3. */
  maxTilesetDepth?: number;
  transport?: TilesetTransport;
}

/** Fetch + parse a tileset.json through the governed lane. */
export async function fetchTileset(url: string, transport: TilesetTransport = governedTilesetTransport): Promise<{ ok: boolean; tileset?: ReturnType<typeof parseTileset>; reason?: string }> {
  const res = await transport.getText(url);
  if (!res.ok || typeof res.text !== 'string') return { ok: false, reason: res.reason ?? `tileset fetch failed (status ${res.status ?? '?'})` };
  const tileset = parseTileset(res.text);
  if (!tileset) return { ok: false, reason: 'tileset.json did not parse to a valid root tile' };
  return { ok: true, tileset };
}

const isJsonUri = (u: string): boolean => /\.json(\?|#|$)/i.test(u);

/**
 * Stream the content meshes for a geographic bbox at a target LOD from a live OPEN tileset, over the
 * governed egress lane. Region-volume tiles outside the bbox are pruned; each selected content tile is
 * fetched and its .glb extracted (b3dm unwrapped, direct-glTF passed through); nested external tilesets
 * are expanded to maxTilesetDepth. Bounded by maxTiles. Per-tile failures are recorded, never fatal.
 */
export async function streamTilesForBbox(rootUrl: string, bbox: GeoBbox, options: StreamTilesOptions): Promise<StreamTilesResult> {
  const transport = options.transport ?? governedTilesetTransport;
  const maxTiles = Number.isInteger(options.maxTiles) && (options.maxTiles as number) > 0 ? (options.maxTiles as number) : 64;
  const maxDepth = Number.isInteger(options.maxTilesetDepth) && (options.maxTilesetDepth as number) >= 0 ? (options.maxTilesetDepth as number) : 3;

  const meshes: FetchedMesh[] = [];
  const errors: Array<{ url: string; reason: string }> = [];
  let selectedCount = 0;

  const root = await fetchTileset(rootUrl, transport);
  if (!root.ok || !root.tileset) return { ok: false, reason: root.reason, selected: 0, meshes, errors };

  const walk = async (tilesetUrl: string, tileset: NonNullable<ReturnType<typeof parseTileset>>, depth: number, base: Mat4 | undefined): Promise<void> => {
    const selected = selectTilesForBbox(tileset, bbox, { maxGeometricError: options.maxGeometricError, maxTiles, baseTransform: base });
    selectedCount += selected.length;
    for (const sel of selected) {
      if (meshes.length >= maxTiles) return;
      const contentUrl = resolveContentUrl(tilesetUrl, sel.uri);
      if (isJsonUri(contentUrl)) {
        if (depth <= 0) { errors.push({ url: contentUrl, reason: 'nested tileset beyond maxTilesetDepth' }); continue; }
        const sub = await fetchTileset(contentUrl, transport);
        if (!sub.ok || !sub.tileset) { errors.push({ url: contentUrl, reason: sub.reason ?? 'nested tileset failed' }); continue; }
        // The nested tileset's tiles inherit this tile's composed world transform.
        await walk(contentUrl, sub.tileset, depth - 1, sel.worldTransform);
        continue;
      }
      const got = await transport.getBytes(contentUrl);
      if (!got.ok || !got.bytes) { errors.push({ url: contentUrl, reason: got.reason ?? `content fetch failed (status ${got.status ?? '?'})` }); continue; }
      if (got.truncated) { errors.push({ url: contentUrl, reason: 'content exceeded the byte cap and was truncated — a partial binary is not a usable mesh' }); continue; }
      // Parse b3dm ourselves so we keep its RTC_CENTER (needed to place the mesh); direct glTF has none.
      const kind = tileContentKind(got.bytes);
      let glb: Uint8Array | null = null;
      let rtcCenter: Vec3 | null = null;
      if (kind === 'b3dm') { const b = parseB3dm(got.bytes); if (b) { glb = b.glb; rtcCenter = b.rtcCenter; } }
      else if (kind === 'gltf') { glb = extractGlbFromTileContent(got.bytes); }
      if (!glb) { errors.push({ url: contentUrl, reason: 'unsupported tile content (not b3dm/glTF) or parse failure' }); continue; }
      meshes.push({ url: contentUrl, geometricError: sel.geometricError, glb, byteLength: glb.length, worldTransform: sel.worldTransform, rtcCenter });
    }
  };

  await walk(rootUrl, root.tileset, maxDepth, undefined);
  return { ok: true, selected: selectedCount, meshes, errors };
}
