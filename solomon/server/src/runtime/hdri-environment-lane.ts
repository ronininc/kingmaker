// HDRI ENVIRONMENT LANE — real captured light, which is what makes 3D read as real.
//
// The render lane produced grey boxes under a procedural sky, and the gap to
// something worth showing a customer is not more shader features — it is the
// lighting. An HDRI is a photograph of an actual environment's light in every
// direction, so a surface lit by one picks up the colours, gradients and
// occlusion of a real place. That single change does more than SDFGI, SSIL and
// SSR combined, and it costs nothing per frame: it is a texture lookup.
//
// ── WHY THIS IS THE ENGINES SUPPORTING EACH OTHER ────────────────────────────
//
// This is the operator's architecture made concrete. Titan does not solve
// lighting from first principles; it loads light somebody already captured and
// gave away. Poly Haven publishes 980 of them under CC0 — sell it, modify it,
// redistribute it, no attribution. Nothing about the retrieval is Titan-specific,
// so the same acquisition serves Fabrication and the Twin.
//
// ── RUNTIME LOAD, NOT res:// ─────────────────────────────────────────────────
//
// Godot normally requires assets to be imported before load() works, which a
// generated one-shot project has no chance to do. Verified on this machine
// instead: Image.load_from_file() reads a .hdr from an absolute path with no
// import step, and PanoramaSkyMaterial accepts the resulting texture —
// 2048x1024, format 16, sky applied. That is why this lane hands the renderer a
// filesystem path rather than a project-relative resource.
//
// ── 2K, DELIBERATELY ─────────────────────────────────────────────────────────
//
// Poly Haven publishes up to 24k. A 2k HDR is 4.6MB and 16k is hundreds; on an
// 8GB machine the larger ones are a memory event, and for lighting — as opposed
// to a visible mirrored background — 2k is indistinguishable. 1k is offered for
// when the environment is never directly seen.

import { existsSync, mkdirSync, writeFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const POLYHAVEN_API = 'https://api.polyhaven.com';

export type HdriResolution = '1k' | '2k' | '4k';

export interface HdriRequest {
  /** Poly Haven slug, e.g. "kloofendal_43d_clear_puresky". */
  slug: string;
  resolution?: HdriResolution;
  cacheDir?: string;
  fetchJson?: (url: string) => Promise<{ ok: boolean; status: number; body: string }>;
  fetchBinary?: (url: string) => Promise<{ ok: boolean; status: number; bytes: Uint8Array }>;
}

export type HdriResult =
  | {
      acquired: true;
      path: string;
      slug: string;
      resolution: HdriResolution;
      bytes: number;
      /** CC0 — carried on the asset, not left in a registry nobody re-reads. */
      licence: 'CC0-1.0';
      attributionRequired: false;
      sourceUrl: string;
      cached: boolean;
      note: string;
    }
  | { acquired: false; code: 'NOT_FOUND' | 'NO_SUCH_RESOLUTION' | 'FETCH_FAILED' | 'EMPTY'; reason: string };

/**
 * A few verified-good defaults, so a scene can get real light without the
 * operator having to know Poly Haven's catalogue. Slugs confirmed against the
 * live API rather than remembered.
 */
export const HDRI_PRESETS: Record<string, { slug: string; describes: string }> = {
  overcast: { slug: 'kloofendal_43d_clear_puresky', describes: 'clear daylight sky, neutral and bright' },
  night_city: { slug: 'dikhololo_night', describes: 'night sky, very low ambient — pairs with practical lights' },
  studio: { slug: 'studio_small_09', describes: 'soft studio light, good for product shots' },
  sunset: { slug: 'venice_sunset', describes: 'low warm sun, long shadows' },
};

function defaultCacheDir(): string {
  // os.homedir(): the real per-user profile on Windows too (HOME is unset there — never C:\tmp).
  return join(process.env.HOME || homedir(), '.solomon', 'hdri-cache');
}

async function jsonFetch(url: string): Promise<{ ok: boolean; status: number; body: string }> {
  const r = await fetch(url, { headers: { Accept: 'application/json' } });
  return { ok: r.ok, status: r.status, body: await r.text() };
}

async function binaryFetch(url: string): Promise<{ ok: boolean; status: number; bytes: Uint8Array }> {
  const r = await fetch(url);
  return { ok: r.ok, status: r.status, bytes: new Uint8Array(await r.arrayBuffer()) };
}

/**
 * Acquire an HDRI, from cache when possible. Cached because these are immutable
 * — a Poly Haven slug at a resolution is always the same bytes — and re-fetching
 * 4.6MB per render would be the kind of waste this runtime is built to avoid.
 */
export async function acquireHdri(request: HdriRequest): Promise<HdriResult> {
  const slug = String(request.slug ?? '').trim();
  if (!slug) return { acquired: false, code: 'NOT_FOUND', reason: 'No HDRI was named.' };
  const resolution: HdriResolution = request.resolution ?? '2k';
  const cacheDir = request.cacheDir ?? defaultCacheDir();
  const cached = join(cacheDir, `${slug}_${resolution}.hdr`);
  const sourceUrl = `https://polyhaven.com/a/${slug}`;

  if (existsSync(cached) && statSync(cached).size > 0) {
    return {
      acquired: true, path: cached, slug, resolution, bytes: statSync(cached).size,
      licence: 'CC0-1.0', attributionRequired: false, sourceUrl, cached: true,
      note: `Reused the cached ${resolution} HDRI. Poly Haven assets are immutable, so a cache hit is the same bytes.`,
    };
  }

  const fetchJson = request.fetchJson ?? jsonFetch;
  let files: Record<string, unknown>;
  try {
    const listing = await fetchJson(`${POLYHAVEN_API}/files/${encodeURIComponent(slug)}`);
    if (!listing.ok) return { acquired: false, code: 'NOT_FOUND', reason: `Poly Haven returned HTTP ${listing.status} for "${slug}". Check the slug.` };
    files = JSON.parse(listing.body) as Record<string, unknown>;
  } catch (error) {
    return { acquired: false, code: 'FETCH_FAILED', reason: `Could not read the Poly Haven listing: ${error instanceof Error ? error.message : 'unknown error'}` };
  }

  const hdri = (files.hdri ?? {}) as Record<string, Record<string, { url?: string; size?: number }>>;
  const entry = hdri[resolution]?.hdr;
  if (!entry?.url) {
    const available = Object.keys(hdri).join(', ') || 'none';
    return { acquired: false, code: 'NO_SUCH_RESOLUTION', reason: `"${slug}" has no ${resolution} .hdr. Available: ${available}.` };
  }

  const fetchBinary = request.fetchBinary ?? binaryFetch;
  let bytes: Uint8Array;
  try {
    const download = await fetchBinary(entry.url);
    if (!download.ok) return { acquired: false, code: 'FETCH_FAILED', reason: `Downloading the HDRI returned HTTP ${download.status}.` };
    bytes = download.bytes;
  } catch (error) {
    return { acquired: false, code: 'FETCH_FAILED', reason: `The HDRI download failed: ${error instanceof Error ? error.message : 'unknown error'}` };
  }
  if (bytes.byteLength === 0) return { acquired: false, code: 'EMPTY', reason: 'The HDRI download produced zero bytes, so nothing was cached.' };

  mkdirSync(cacheDir, { recursive: true });
  writeFileSync(cached, bytes);
  return {
    acquired: true, path: cached, slug, resolution, bytes: bytes.byteLength,
    licence: 'CC0-1.0', attributionRequired: false, sourceUrl, cached: false,
    note: `Downloaded the ${resolution} HDRI (${(bytes.byteLength / 1e6).toFixed(1)}MB) and cached it. CC0 — sellable, modifiable, no attribution.`,
  };
}

/**
 * Pick an environment that suits the scene's own light level. A night scene lit
 * by a bright midday sky would contradict the operator's stated intent, which is
 * the kind of quiet override the provenance rules exist to prevent.
 */
export function suggestHdri(keyIntensity: number): { preset: string; slug: string; reason: string } {
  if (keyIntensity <= 500) {
    return { preset: 'night_city', slug: HDRI_PRESETS.night_city!.slug, reason: 'The key is low, so a night environment matches. Bright daylight would contradict the request.' };
  }
  if (keyIntensity <= 1000) {
    return { preset: 'studio', slug: HDRI_PRESETS.studio!.slug, reason: 'A soft studio environment suits a moderate key without imposing a time of day.' };
  }
  if (keyIntensity <= 1800) {
    return { preset: 'sunset', slug: HDRI_PRESETS.sunset!.slug, reason: 'A warm low sun suits this key level and gives long shadows.' };
  }
  return { preset: 'overcast', slug: HDRI_PRESETS.overcast!.slug, reason: 'A bright key implies daylight.' };
}
