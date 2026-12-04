// ASSET PACK ACQUISITION — the second supply path for the render library's real payload: ingest
// CC0 / commercial-clean 3-D asset packs (Kenney, Quaternius, …) as 'acquired' base meshes.
//
// The mechanism is deterministic + local: given a directory of EXTRACTED glTF/glb files (a pack the
// operator or a governed download step unpacked), it scans for meshes and registers each in the asset
// store with provenance 'acquired' and the pack's license, so they join the "as-we-go" layering. The
// SOURCES catalog below names the packs + their licenses so acquisition targets are explicit and every
// ingested mesh carries a real, recorded licence — never an unattributed asset.
//
// HONEST BOUNDARY: this ingests EXTRACTED files. The download+unpack of a specific remote pack is a
// thin, format-specific step (a governed archive fetch + unzip) layered on top; the licence gate is
// here so nothing without a recorded CC0/commercial-clean licence is registered.

import { existsSync, statSync, readdirSync, readFileSync } from 'node:fs';
import { join, extname, basename, resolve } from 'node:path';
import { registerAsset, type AssetCategory } from './render-asset-store.js';

/**
 * Read a .glb's bounding-box dimensions [dx, dy, dz] in the mesh's own glTF axes (Y up) by unioning
 * the POSITION accessors' required min/max, WITHOUT importing it into Blender. Used to record each
 * mesh's proportions at ingest so placement can pick a mesh whose shape matches a footprint (a tall
 * tower for a tall plot) instead of stretching a squat mesh. Approximation: node transforms are not
 * applied (Kenney/Quaternius kit pieces are near-identity), so this is a selection hint, not the exact
 * fit — the Blender lane still measures the real imported dimensions when it places the mesh. Returns
 * null for a .gltf (external buffers), a malformed glb, or a mesh with no POSITION bounds.
 */
export function readGlbBounds(path: string): [number, number, number] | null {
  try {
    const buf = readFileSync(path);
    if (buf.length < 20 || buf.readUInt32LE(0) !== 0x46546c67) return null; // 'glTF' magic
    const chunkLen = buf.readUInt32LE(12);
    if (buf.readUInt32LE(16) !== 0x4e4f534a) return null; // first chunk must be 'JSON'
    const json = JSON.parse(buf.subarray(20, 20 + chunkLen).toString('utf8')) as {
      accessors?: Array<{ min?: number[]; max?: number[] }>;
      meshes?: Array<{ primitives?: Array<{ attributes?: { POSITION?: number } }> }>;
    };
    const accessors = Array.isArray(json.accessors) ? json.accessors : [];
    const meshes = Array.isArray(json.meshes) ? json.meshes : [];
    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    let found = false;
    for (const mesh of meshes) {
      for (const prim of mesh.primitives ?? []) {
        const idx = prim.attributes?.POSITION;
        const acc = Number.isInteger(idx) ? accessors[idx as number] : undefined;
        if (acc && Array.isArray(acc.min) && Array.isArray(acc.max) && acc.min.length >= 3 && acc.max.length >= 3) {
          minX = Math.min(minX, acc.min[0]); minY = Math.min(minY, acc.min[1]); minZ = Math.min(minZ, acc.min[2]);
          maxX = Math.max(maxX, acc.max[0]); maxY = Math.max(maxY, acc.max[1]); maxZ = Math.max(maxZ, acc.max[2]);
          found = true;
        }
      }
    }
    if (!found) return null;
    return [maxX - minX, maxY - minY, maxZ - minZ];
  } catch {
    return null;
  }
}

/** Classify a Kenney City-Kit mesh from its filename: the awning/overhang/parasol pieces are street
 *  furniture, not buildings — so they never land in the building pool a footprint draws from. Everything
 *  else in the kit (building-*, building-skyscraper-*, low-detail-building-*) is a building. */
export function classifyKenneyCityMesh(stem: string): AssetCategory {
  return /awning|overhang|parasol/i.test(stem) ? 'streetfurniture' : 'building';
}

export interface AssetPackSource {
  id: string;
  name: string;
  /** Where the pack is published (asset/attribution page). */
  url: string;
  homepage: string;
  /** Direct archive (.zip) URL for the governed downloader. Only set once verified reachable + CC0;
   *  a source without one is declared-but-not-yet-wired (the download step refuses it honestly). */
  downloadUrl?: string;
  /** Default category the pack's meshes are filed under by the download+ingest wrapper. */
  category: AssetCategory;
  /** Id/tag prefix for the pack's ingested meshes. */
  tagPrefix: string;
  /** Optional per-file category classifier (from the mesh filename stem). When set, each mesh is filed
   *  under classify(stem) instead of the pack's default `category` — so a mixed kit (buildings +
   *  street-detail pieces) lands in the right pools. Absent ⇒ every mesh uses `category`. */
  classify?: (stem: string) => AssetCategory;
  /** SPDX licence id — only CC0 / commercial-clean packs are listed. */
  license: string;
}

/** Declared CC0 / commercial-clean asset-pack sources. Ingested meshes carry the matching licence.
 *  The three Kenney kits carry verified direct .zip URLs (self-hosted on kenney.nl, content-type
 *  application/zip, CC0 stated on the asset page). The Quaternius packs are declared but not yet wired
 *  with a direct URL (their downloads route off-site); the download step refuses them until one lands. */
export const CC0_ASSET_PACK_SOURCES: readonly AssetPackSource[] = [
  { id: 'kenney-city-kit', name: 'Kenney — City Kit (Commercial)', url: 'https://kenney.nl/assets/city-kit-commercial', homepage: 'https://kenney.nl', downloadUrl: 'https://kenney.nl/media/pages/assets/city-kit-commercial/a742d900eb-1753115042/kenney_city-kit-commercial_2.1.zip', category: 'building', tagPrefix: 'kenney-city', classify: classifyKenneyCityMesh, license: 'CC0-1.0' },
  { id: 'kenney-car-kit', name: 'Kenney — Car Kit', url: 'https://kenney.nl/assets/car-kit', homepage: 'https://kenney.nl', downloadUrl: 'https://kenney.nl/media/pages/assets/car-kit/1a312ec241-1775131960/kenney_car-kit.zip', category: 'vehicle', tagPrefix: 'kenney-car', license: 'CC0-1.0' },
  { id: 'kenney-nature-kit', name: 'Kenney — Nature Kit', url: 'https://kenney.nl/assets/nature-kit', homepage: 'https://kenney.nl', downloadUrl: 'https://kenney.nl/media/pages/assets/nature-kit/37ac38a37b-1677698939/kenney_nature-kit.zip', category: 'vegetation', tagPrefix: 'kenney-nature', license: 'CC0-1.0' },
  { id: 'kenney-furniture-kit', name: 'Kenney — Furniture Kit', url: 'https://kenney.nl/assets/furniture-kit', homepage: 'https://kenney.nl', downloadUrl: 'https://kenney.nl/media/pages/assets/furniture-kit/440e0608a4-1677580847/kenney_furniture-kit.zip', category: 'furniture', tagPrefix: 'kenney-furniture', license: 'CC0-1.0' },
  { id: 'quaternius-ultimate-buildings', name: 'Quaternius — Ultimate Modular Buildings', url: 'https://quaternius.com/packs/ultimatemodularmen.html', homepage: 'https://quaternius.com', category: 'building', tagPrefix: 'quaternius-buildings', license: 'CC0-1.0' },
  { id: 'quaternius-cars', name: 'Quaternius — Cars', url: 'https://quaternius.com/packs/cars.html', homepage: 'https://quaternius.com', category: 'vehicle', tagPrefix: 'quaternius-cars', license: 'CC0-1.0' },
  { id: 'quaternius-nature', name: 'Quaternius — Stylized Nature', url: 'https://quaternius.com/packs/stylizednature.html', homepage: 'https://quaternius.com', category: 'vegetation', tagPrefix: 'quaternius-nature', license: 'CC0-1.0' },
] as const;

export function resolveAssetPackSource(id: string): AssetPackSource | null {
  return CC0_ASSET_PACK_SOURCES.find((s) => s.id === id) ?? null;
}

const MESH_EXTS = new Set(['.glb', '.gltf']);

/** Recursively collect glTF/glb files under a directory (bounded depth so a hostile tree can't spin). */
function collectMeshes(dir: string, out: string[] = [], depth = 0): string[] {
  if (depth > 6 || out.length >= 5000) return out;
  let entries: string[] = [];
  try { entries = readdirSync(dir); } catch { return out; }
  for (const entry of entries) {
    const full = join(dir, entry);
    let isDir = false;
    try { isDir = statSync(full).isDirectory(); } catch { continue; }
    if (isDir) collectMeshes(full, out, depth + 1);
    else if (MESH_EXTS.has(extname(entry).toLowerCase())) out.push(full);
  }
  return out;
}

export interface IngestOptions {
  /** A declared source id (its licence + name are used), OR an explicit license below. */
  source?: string;
  /** Explicit SPDX licence when not using a declared source. Only CC0/commercial-clean is accepted. */
  license?: string;
  /** The category to file the pack's meshes under (the fallback when no `classify` is given). */
  category: AssetCategory;
  /** Optional per-file classifier (from the mesh filename stem) — overrides `category` per mesh. */
  classify?: (stem: string) => AssetCategory;
  /** Prefix for generated asset ids + a tag (defaults to the source id). */
  tagPrefix?: string;
  limit?: number;
}

const COMMERCIAL_CLEAN = /^(CC0-1\.0|CC0|Unlicense|MIT|Apache-2\.0|CC-BY-4\.0)$/i;

export interface IngestResult {
  ok: boolean;
  reason?: string;
  license: string | null;
  ingested: Array<{ id: string; path: string }>;
  scanned: number;
}

/**
 * Ingest a directory of extracted glTF/glb files as 'acquired' base assets. LICENCE-GATED: refuses
 * unless a CC0/commercial-clean licence is resolved (from the declared source or opts.license), so no
 * asset is ever registered without a recorded, permissive licence.
 */
export function ingestAssetPackDir(dir: string, opts: IngestOptions): IngestResult {
  const src = opts.source ? resolveAssetPackSource(opts.source) : null;
  const license = (src?.license ?? opts.license ?? '').trim();
  if (!license || !COMMERCIAL_CLEAN.test(license)) {
    return { ok: false, reason: `Refused: "${license || 'unknown'}" is not a recorded CC0/commercial-clean licence.`, license: license || null, ingested: [], scanned: 0 };
  }
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    return { ok: false, reason: `Pack directory not found: ${dir}`, license, ingested: [], scanned: 0 };
  }
  const prefix = (opts.tagPrefix ?? opts.source ?? 'pack').replace(/[^a-z0-9-]/gi, '-').toLowerCase();
  const meshes = collectMeshes(resolve(dir));
  const limit = Number.isInteger(opts.limit) && (opts.limit as number) > 0 ? (opts.limit as number) : meshes.length;
  const ingested: Array<{ id: string; path: string }> = [];
  for (const path of meshes.slice(0, limit)) {
    if (statSync(path).size <= 0) continue;
    const name = basename(path, extname(path));
    const stem = name.replace(/[^a-z0-9-]/gi, '-').toLowerCase().slice(0, 60);
    const id = `${prefix}--${stem}`;
    const isGlb = extname(path).toLowerCase() !== '.gltf';
    // Per-file category (a mixed kit files its street-detail pieces separately from its buildings) and
    // the mesh's own bbox dimensions (a placement hint so a footprint gets a shape-matched mesh).
    const category = opts.classify ? opts.classify(name) : opts.category;
    const dims = isGlb ? readGlbBounds(path) : null;
    registerAsset({
      id, category, name,
      format: isGlb ? 'glb' : 'gltf',
      sourcePath: path, provenance: 'acquired', license,
      tags: [prefix, category, 'cc0'], meta: { source: opts.source ?? null, ...(dims ? { dims } : {}) },
    });
    ingested.push({ id, path });
  }
  return { ok: true, license, ingested, scanned: meshes.length };
}
