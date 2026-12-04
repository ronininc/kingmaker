// SHADER ASSET LIBRARY — the THIRD construction-first store (after render meshes + code parts): a
// MemPalace/SQLite catalog of vetted, permissively-licensed .wgsl effect modules the compositor layers
// over a Titan-constructed frame. "The library is the work": preloaded, correct shader effects composed
// as-we-go, so richer imagery costs a shader pass, not a render farm. Licence-gated on write (same bar as
// the mesh + code stores). Effects use a resolution convention: the tokens __W__ / __H__ in the WGSL are
// replaced with the render dimensions by the compositor (vgpu-shader-render.ts).

import type { DatabaseSync } from 'node:sqlite';
import { getGovernanceStorage } from '../storage/db.js';
import { PERMISSIVE_LICENSE } from './code-asset-store.js';

export type ShaderEffectCategory = 'grain' | 'vignette' | 'scanlines' | 'glow' | 'grade' | 'generative' | 'blur' | 'aberration' | 'depth-of-field' | 'sharpen' | 'tonemap';
export const SHADER_EFFECT_CATEGORIES: readonly ShaderEffectCategory[] = ['grain', 'vignette', 'scanlines', 'glow', 'grade', 'generative', 'blur', 'aberration', 'depth-of-field', 'sharpen', 'tonemap'];

/** How the rendered effect layer composites over the constructed base frame. */
export type ShaderBlend = 'over' | 'screen' | 'multiply' | 'add' | 'alpha';
/** overlay = self-contained layer composited over the frame (works today). post = must SAMPLE the source
 *  frame in-shader (chromatic aberration, blur) — needs the texture-input binding, a documented next step. */
export type ShaderMode = 'overlay' | 'post';

export interface ShaderAsset {
  id: string;
  name: string;
  category: ShaderEffectCategory;
  capability: string;
  /** Fullscreen WGSL effect source (@fragment fn main(@builtin(position) pos: vec4f) -> @location(0) vec4f).
   *  May use the tokens __W__ / __H__ for render width/height. */
  wgsl: string;
  blend: ShaderBlend;
  mode: ShaderMode;
  /** Tunable uniforms: each is a WGSL struct field the compositor can `set()`. `default` is used when a
   *  caller doesn't override; min/max document the sane dial range. */
  params: Array<{ name: string; purpose: string; default: number; min?: number; max?: number }>;
  provenance: 'authored' | 'acquired';
  license: string;
  tags: string[];
  createdAt: number;
}

function ensure(db: DatabaseSync): void {
  db.prepare(`CREATE TABLE IF NOT EXISTS shader_asset (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, category TEXT NOT NULL, capability TEXT NOT NULL,
    wgsl TEXT NOT NULL, blend TEXT NOT NULL, mode TEXT NOT NULL, params_json TEXT NOT NULL,
    provenance TEXT NOT NULL, license TEXT NOT NULL, tags_json TEXT NOT NULL, created_at INTEGER NOT NULL
  )`).run();
  db.prepare(`CREATE INDEX IF NOT EXISTS shader_asset_category ON shader_asset (category)`).run();
  db.prepare(`CREATE INDEX IF NOT EXISTS shader_asset_capability ON shader_asset (capability)`).run();
}

function rowTo(row: Record<string, unknown>): ShaderAsset {
  let params: ShaderAsset['params'] = []; let tags: string[] = [];
  try { const p = JSON.parse(String(row.params_json ?? '[]')); if (Array.isArray(p)) params = p; } catch { /* ignore */ }
  try { const t = JSON.parse(String(row.tags_json ?? '[]')); if (Array.isArray(t)) tags = t.map(String); } catch { /* ignore */ }
  return {
    id: String(row.id), name: String(row.name), category: String(row.category) as ShaderEffectCategory,
    capability: String(row.capability), wgsl: String(row.wgsl), blend: String(row.blend) as ShaderBlend,
    mode: String(row.mode) as ShaderMode, params, provenance: String(row.provenance) as ShaderAsset['provenance'],
    license: String(row.license), tags, createdAt: Number(row.created_at),
  };
}

export interface RegisterShaderAssetInput {
  id: string; name: string; category: ShaderEffectCategory; capability: string; wgsl: string;
  blend: ShaderBlend; mode?: ShaderMode; params?: Array<{ name: string; purpose: string; default: number; min?: number; max?: number }>;
  provenance: 'authored' | 'acquired'; license: string; tags?: string[]; createdAt?: number;
}

/** Register (or replace) a shader effect. LICENCE-GATED + shape-gated (needs real WGSL with a @fragment
 *  entry). Fail-open on storage error. */
export function registerShaderAsset(input: RegisterShaderAssetInput): { stored: boolean; reason?: string } {
  if (!input.id || !SHADER_EFFECT_CATEGORIES.includes(input.category)) return { stored: false, reason: 'missing id or unknown category' };
  if (!PERMISSIVE_LICENSE.test(String(input.license ?? '').trim())) return { stored: false, reason: `non-permissive licence: "${input.license}"` };
  if (!input.wgsl || !/@fragment/.test(input.wgsl)) return { stored: false, reason: 'a shader must carry WGSL with a @fragment entry' };
  try {
    return getGovernanceStorage().transaction('shaderAsset.register', (db) => {
      ensure(db);
      db.prepare(`INSERT OR REPLACE INTO shader_asset (id, name, category, capability, wgsl, blend, mode, params_json, provenance, license, tags_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        input.id, input.name, input.category, input.capability, input.wgsl, input.blend, input.mode ?? 'overlay',
        JSON.stringify(input.params ?? []), input.provenance, input.license, JSON.stringify(input.tags ?? []), input.createdAt ?? Date.now());
      return { stored: true };
    });
  } catch { return { stored: false, reason: 'storage error' }; }
}

export function getShaderAsset(id: string): ShaderAsset | null {
  if (!id) return null;
  try {
    return getGovernanceStorage().transaction('shaderAsset.get', (db): ShaderAsset | null => {
      ensure(db);
      const row = db.prepare(`SELECT * FROM shader_asset WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
      return row ? rowTo(row) : null;
    });
  } catch { return null; }
}

export function findShaderAssets(query: { category?: ShaderEffectCategory; capability?: string; mode?: ShaderMode; tag?: string; limit?: number } = {}): ShaderAsset[] {
  const limit = Number.isInteger(query.limit) && (query.limit as number) > 0 ? Math.min(query.limit as number, 500) : 200;
  try {
    return getGovernanceStorage().transaction('shaderAsset.find', (db): ShaderAsset[] => {
      ensure(db);
      const where: string[] = []; const args: Array<string | number> = [];
      if (query.category) { where.push('category = ?'); args.push(query.category); }
      if (query.capability) { where.push('capability = ?'); args.push(query.capability); }
      if (query.mode) { where.push('mode = ?'); args.push(query.mode); }
      const rows = db.prepare(`SELECT * FROM shader_asset ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY name LIMIT ?`).all(...args, limit) as Array<Record<string, unknown>>;
      const assets = rows.map(rowTo);
      const tag = query.tag?.trim().toLowerCase();
      return tag ? assets.filter((a) => a.tags.some((t) => t.toLowerCase() === tag)) : assets;
    });
  } catch { return []; }
}

export function listShaderCapabilities(): Array<{ capability: string; category: ShaderEffectCategory; count: number }> {
  try {
    return getGovernanceStorage().transaction('shaderAsset.capabilities', (db) => {
      ensure(db);
      const rows = db.prepare(`SELECT capability, category, COUNT(*) AS n FROM shader_asset GROUP BY capability, category ORDER BY capability`).all() as Array<{ capability?: string; category?: string; n?: number }>;
      return rows.map((r) => ({ capability: String(r.capability), category: String(r.category) as ShaderEffectCategory, count: Number(r.n) }));
    });
  } catch { return []; }
}
