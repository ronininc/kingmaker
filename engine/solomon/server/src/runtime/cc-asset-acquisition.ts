// CC / CC0 ASSET ACQUISITION CATALOG — the descriptor layer for the photoreal render lane's real payload:
// where the REAL 3-D models and HDRI environments come from, under which licence, and how a governed,
// operator-gated download step would reach each one. This is the "know the source before you fetch it"
// half of the pipeline; the actual render is server/voice-sidecar/blender_asset_render_worker.py, which
// consumes a model .glb + an .hdr that were downloaded beforehand.
//
// HONEST BOUNDARY — this module is PURE: descriptors + deterministic URL builders only. It performs NO
// network I/O and triggers NO download. Acquisition stays operator-gated (the L4 egress guard + an
// explicit go), so nothing here reaches out on its own. The URL builders reproduce the verified,
// keyless URL shapes so the download step (and its tests) have one authoritative place to form a URL.

/** What kind of asset a source supplies. */
export type CcAssetKind = 'hdri' | 'model';

/** How the operator-gated download step must authenticate against the source. */
export type CcAcquisitionMode = 'keyless' | 'token-required';

/** A declared CC/CC0 asset source. Descriptor only — reaching it is a separate, governed step. */
export interface CcAssetSource {
  /** Stable id used by the download step + tests. */
  id: string;
  /** Human name. */
  name: string;
  /** Whether this source supplies models or HDRIs. */
  kind: CcAssetKind;
  /** Publisher. */
  provider: string;
  /** Attribution / browse page. */
  homepage: string;
  /** Discovery/listing API endpoint — a descriptor for the governed step to query; NEVER called here. */
  apiUrl?: string;
  /**
   * Licence family the source publishes under. Poly Haven is uniformly CC0; the Khronos sample models
   * are per-model (mostly CC-BY-4.0 or CC0) so the download step must read each model's own LICENSE and
   * record it (as the CarConcept proof does: CC-BY-4.0, © Darmstadt Graphics Group / Eric Chadwick).
   */
  license: string;
  /** Keyless sources can be fetched directly; token-required ones need an operator-supplied API token. */
  mode: CcAcquisitionMode;
  /** The boundary note — e.g. Sketchfab-CC needs a token even for CC-licensed downloadable models. */
  note?: string;
}

/** Poly Haven texture/HDRI resolutions. */
export type HdriResolution = '1k' | '2k' | '4k' | '8k';

const HDRI_RESOLUTIONS: readonly HdriResolution[] = ['1k', '2k', '4k', '8k'] as const;

/** Poly Haven CDN + API bases (the file host and the metadata API are distinct hosts). */
export const POLY_HAVEN_CDN_BASE = 'https://dl.polyhaven.org/file/ph-assets';
export const POLY_HAVEN_API_BASE = 'https://api.polyhaven.com';

/** Khronos glTF-Sample-Assets raw base (the `main` branch of the public GitHub repo). */
export const KHRONOS_SAMPLE_ASSETS_BASE =
  'https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/main';

/** Poly Haven slugs are lowercase words joined by underscores, e.g. `brown_photostudio_01`. */
const POLY_HAVEN_SLUG = /^[a-z0-9]+(?:_[a-z0-9]+)*$/;
/** Khronos model directory names are CamelCase alphanumerics, e.g. `CarConcept`, `ToyCar`. */
const KHRONOS_MODEL_NAME = /^[A-Za-z0-9]+$/;

/**
 * Build the verified keyless CDN URL for a Poly Haven HDRI at a given resolution. Pure + deterministic;
 * throws on a malformed slug/resolution so a bad input can never form a surprising URL.
 *
 * resolveHdriUrl('brown_photostudio_01', '2k')
 *   → https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/2k/brown_photostudio_01_2k.hdr
 */
export function resolveHdriUrl(slug: string, res: HdriResolution = '2k'): string {
  if (!POLY_HAVEN_SLUG.test(slug)) throw new Error(`invalid Poly Haven HDRI slug: ${JSON.stringify(slug)}`);
  if (!HDRI_RESOLUTIONS.includes(res)) throw new Error(`invalid HDRI resolution: ${JSON.stringify(res)}`);
  return `${POLY_HAVEN_CDN_BASE}/HDRIs/hdr/${res}/${slug}_${res}.hdr`;
}

/** Build the Poly Haven metadata `files` endpoint for an asset — a descriptor the governed step may
 *  query to discover exact file URLs. Pure; performs no request. */
export function resolveHdriFilesApiUrl(slug: string): string {
  if (!POLY_HAVEN_SLUG.test(slug)) throw new Error(`invalid Poly Haven HDRI slug: ${JSON.stringify(slug)}`);
  return `${POLY_HAVEN_API_BASE}/files/${slug}`;
}

/**
 * Build the verified keyless raw URL for a Khronos glTF-Sample-Assets model (glTF-Binary / .glb). Pure +
 * deterministic; throws on a malformed name.
 *
 * resolveKhronosModelUrl('CarConcept')
 *   → https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/main/Models/CarConcept/glTF-Binary/CarConcept.glb
 */
export function resolveKhronosModelUrl(name: string): string {
  if (!KHRONOS_MODEL_NAME.test(name)) throw new Error(`invalid Khronos model name: ${JSON.stringify(name)}`);
  return `${KHRONOS_SAMPLE_ASSETS_BASE}/Models/${name}/glTF-Binary/${name}.glb`;
}

/** Build the raw URL for a Khronos model's README (where its per-model LICENSE/attribution lives). The
 *  download step must read + record this before registering an acquired model. Pure; no request. */
export function resolveKhronosModelReadmeUrl(name: string): string {
  if (!KHRONOS_MODEL_NAME.test(name)) throw new Error(`invalid Khronos model name: ${JSON.stringify(name)}`);
  return `${KHRONOS_SAMPLE_ASSETS_BASE}/Models/${name}/README.md`;
}

/** The declared CC/CC0 asset sources for the photoreal render lane. Descriptors only. */
export const CC_ASSET_SOURCES: readonly CcAssetSource[] = [
  {
    id: 'polyhaven-hdris',
    name: 'Poly Haven — HDRIs',
    kind: 'hdri',
    provider: 'Poly Haven',
    homepage: 'https://polyhaven.com/hdris',
    apiUrl: `${POLY_HAVEN_API_BASE}/assets?type=hdris`,
    license: 'CC0-1.0',
    mode: 'keyless',
    note: 'Uniformly CC0. Keyless CDN — form file URLs with resolveHdriUrl(slug, res).',
  },
  {
    id: 'khronos-gltf-sample-models',
    name: 'Khronos — glTF Sample Assets (Models)',
    kind: 'model',
    provider: 'Khronos Group',
    homepage: 'https://github.com/KhronosGroup/glTF-Sample-Assets',
    apiUrl: `${KHRONOS_SAMPLE_ASSETS_BASE}/Models/model-index.json`,
    license: 'per-model (mostly CC-BY-4.0 or CC0 — read each model LICENSE)',
    mode: 'keyless',
    note: 'Keyless raw GitHub. Per-model licence: read resolveKhronosModelReadmeUrl(name) and record it (e.g. CarConcept = CC-BY-4.0).',
  },
  {
    id: 'sketchfab-cc',
    name: 'Sketchfab — CC-licensed downloadable models',
    kind: 'model',
    provider: 'Sketchfab',
    homepage: 'https://sketchfab.com/features/free-3d-models',
    apiUrl: 'https://api.sketchfab.com/v3/models',
    license: 'per-model (CC-BY / CC0 among others — read each model licence)',
    mode: 'token-required',
    note: 'Even CC-licensed downloads require an operator-supplied Sketchfab API token; the download step refuses this source until a token is provided.',
  },
] as const;

/** All declared sources (descriptors only — no network). */
export function listAssetSources(): readonly CcAssetSource[] {
  return CC_ASSET_SOURCES;
}

/** Resolve a declared source by id, or null. */
export function resolveAssetSource(id: string): CcAssetSource | null {
  return CC_ASSET_SOURCES.find((s) => s.id === id) ?? null;
}

/** Sources of a given kind (e.g. every HDRI source, every model source). */
export function listAssetSourcesByKind(kind: CcAssetKind): readonly CcAssetSource[] {
  return CC_ASSET_SOURCES.filter((s) => s.kind === kind);
}
