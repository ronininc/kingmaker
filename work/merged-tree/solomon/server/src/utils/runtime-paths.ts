import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

/**
 * A collision-safe, filesystem-safe path segment for a raw tenant or artifact id. This is the SINGLE source
 * of truth for every fabrication tenant/artifact directory: the write lanes (Manifold + OpenSCAD cad
 * previews, mesh-qualification, robotics, concept previews) AND the import validator (validateTenantStlSource)
 * must derive the SAME segment, or a tenant's own mesh resolves outside its validated storage subtree and is
 * rejected. Character replacement alone is lossy — two distinct raw ids can sanitize to the SAME segment
 * (`acme/a` and `acme-a` → `acme-a`), mapping two tenants into one directory — so a short digest of the RAW
 * id is appended, keeping distinct ids distinct while staying readable and deterministic.
 */
export function safeTenantSegment(value: unknown, fallback: string, cap: number): string {
  const raw = String(value ?? '');
  const readable = (raw || fallback).replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, cap) || fallback;
  const digest = createHash('sha256').update(raw || ` fallback:${fallback}`).digest('hex').slice(0, 12);
  return `${readable}-${digest}`;
}

function resolveMaybeAbsolute(base: string, target: string): string {
  return isAbsolute(target) ? target : resolve(base, target);
}

function ensureDir(path: string): string {
  mkdirSync(path, { recursive: true });
  return path;
}

export function getRuntimeRoot(): string {
  const override = (process.env.SOLOMON_RUNTIME_ROOT ?? '').trim();
  return override ? resolve(override) : process.cwd();
}

export function getDataRoot(): string {
  const override = (process.env.SOLOMON_DATA_DIR ?? '').trim();
  if (override) return ensureDir(resolveMaybeAbsolute(getRuntimeRoot(), override));
  return ensureDir(join(getRuntimeRoot(), 'data'));
}

export function getSqliteDir(): string {
  return ensureDir(join(getDataRoot(), 'sqlite'));
}

export function getLogsDir(): string {
  return ensureDir(join(getDataRoot(), 'logs'));
}

export function getExportsDir(): string {
  return ensureDir(join(getDataRoot(), 'exports'));
}

export function getEvidenceScreenshotsDir(): string {
  return ensureDir(join(getDataRoot(), 'evidence-screenshots'));
}

export function getEvidenceScreenshotWorkDir(): string {
  return ensureDir(join(getDataRoot(), 'evidence-screenshot-work'));
}

export function getUpdatesDir(): string {
  return ensureDir(join(getDataRoot(), 'updates'));
}

export function getNodesDir(): string {
  return ensureDir(join(getDataRoot(), 'nodes'));
}

export function getCodegenProjectsDir(): string {
  return ensureDir(join(getDataRoot(), 'codegen-projects'));
}

// Isolated working COPIES of attached repos — Solomon edits here and shows a diff, so an
// attached repo's own tree is never touched. One dir per edit session.
export function getRepoWorkspacesDir(): string {
  return ensureDir(join(getDataRoot(), 'repo-workspaces'));
}

/** Disk cache for governed geospatial pulls (OSM buildings/roads by view). The streaming spine's
 *  working set: a viewed tile is fetched once, then served from here (survives Overpass outages,
 *  works offline). A viewer-agnostic cache of public map data — no user data. */
export function getGeospatialCacheDir(): string {
  return ensureDir(join(getDataRoot(), 'geospatial-cache'));
}

export function getGeneratedMediaDir(): string {
  return ensureDir(join(getDataRoot(), 'generated-media'));
}

/** The render asset library's mesh store — authored/acquired base .glb parts the construction lane
 *  layers together. The render_asset DB row points here; the meshes live on disk, owned locally. */
export function getRenderAssetsDir(): string {
  return ensureDir(join(getDataRoot(), 'render-assets'));
}

export function getProjectTwinsDir(): string {
  return ensureDir(join(getDataRoot(), 'project-twins'));
}

export function getFabricationPreviewDir(): string {
  return ensureDir(join(getDataRoot(), 'fabrication-previews'));
}

export function getRuntimePayloadBackupDir(): string {
  return ensureDir(join(getUpdatesDir(), 'runtime-backups'));
}

export function getDistributionRoot(): string {
  return ensureDir(join(getDataRoot(), 'distribution'));
}

export function getClientConfigsDir(): string {
  return ensureDir(join(getDistributionRoot(), 'client-configs'));
}

export function getInstanceRegistryDir(): string {
  return ensureDir(join(getDistributionRoot(), 'instances'));
}

export function getDiagnosticsExportsDir(): string {
  return ensureDir(join(getDistributionRoot(), 'diagnostics'));
}

export function getBackupArchivesDir(): string {
  return ensureDir(join(getRuntimeRoot(), '.distribution-archives', 'backups'));
}

export function getMigrationArchivesDir(): string {
  return ensureDir(join(getRuntimeRoot(), '.distribution-archives', 'migrations'));
}

// The secure root holds the seal key and the credential vault. mkdirSync alone honours the
// process umask (typically 0755), so other local users could list and traverse it. Create it
// owner-only (0700) and tighten a pre-existing directory once per process. POSIX only: on
// Windows the directory inherits the per-user %LOCALAPPDATA% ACL and chmod is a no-op.
// (Relocating the secure root per install needs a sealed-secret migration and is deferred.)
const ownerOnlyDirsSecured = new Set<string>();
function ensureOwnerOnlyDir(path: string): string {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32' && !ownerOnlyDirsSecured.has(path)) {
    try { chmodSync(path, 0o700); } catch { /* not the owner (shared override): leave as configured */ }
    ownerOnlyDirsSecured.add(path);
  }
  return path;
}

export function getSecureRoot(): string {
  const override = (process.env.SOLOMON_SECURE_ROOT ?? process.env.SOLOMON_KEYS_ROOT ?? '').trim();
  if (override) return ensureOwnerOnlyDir(resolveMaybeAbsolute(getRuntimeRoot(), override));

  const localAppData = (process.env.LOCALAPPDATA ?? '').trim();
  if (localAppData) {
    return ensureOwnerOnlyDir(join(localAppData, 'SolomonSecure'));
  }

  return ensureOwnerOnlyDir(join(homedir(), '.solomon-secure'));
}

export function getKeysDir(): string {
  return ensureOwnerOnlyDir(join(getSecureRoot(), 'keys'));
}

// The operator's credential vault lives under the SECURE root — physically isolated
// from the governance/app data DB (getDataRoot()/sqlite), so logins/passwords sit in
// their own database, separated from everything else.
export function getVaultDir(): string {
  return ensureOwnerOnlyDir(join(getSecureRoot(), 'vault'));
}

export function getMerchantAssetsDir(): string {
  return ensureDir(join(getDataRoot(), 'merchant-assets'));
}

export function getEnvPath(): string {
  const override = (process.env.SOLOMON_ENV_PATH ?? '').trim();
  return override ? resolveMaybeAbsolute(getRuntimeRoot(), override) : join(getRuntimeRoot(), '.env');
}

export function getFrontendDistPath(): string {
  const override = (process.env.SOLOMON_FRONTEND_DIST ?? '').trim();
  if (override) {
    const resolved = resolveMaybeAbsolute(getRuntimeRoot(), override);
    if (existsSync(resolved)) return resolved;
  }

  const runtimeRoot = getRuntimeRoot();
  const candidates = [
    join(runtimeRoot, 'app', 'dist'),
    join(runtimeRoot, '..', 'app', 'dist'),
  ];

  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0];
}

