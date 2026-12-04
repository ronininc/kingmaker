// ASSET PACK DOWNLOAD — the governed download+unpack step that puts REAL CC0 meshes on the shelf.
//
// This is the thin, format-specific layer on top of ingestAssetPackDir (which ingests an already-
// EXTRACTED directory): given a declared CC0 source, it fetches the source's direct .zip over HTTPS,
// verifies it's really a zip, unpacks it, then hands the extracted dir to the licence-gated ingest so
// each glTF/glb lands as an 'acquired' base asset. Two governance rails:
//   • SSRF PIN — the archive host must be on ALLOWED_ARCHIVE_HOSTS (the CC0 publishers) and HTTPS.
//   • LICENCE GATE — inherited from ingestAssetPackDir; nothing registers without a recorded CC0 licence.
// Fail-closed + honest: a blocked host, a non-200, a non-zip body, an unzip failure, or an empty unpack
// all refuse and register nothing — never a faked or unattributed mesh.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { getRenderAssetsDir } from '../utils/runtime-paths.js';
import { resolveAssetPackSource, ingestAssetPackDir, type IngestResult } from './asset-pack-acquisition.js';

/** Hosts the downloader may reach — the CC0 asset publishers only (SSRF pin). HTTPS is also required. */
export const ALLOWED_ARCHIVE_HOSTS: readonly string[] = [
  'kenney.nl',
  'github.com',
  'raw.githubusercontent.com',
  'objects.githubusercontent.com',
  'quaternius.com',
];

/** True iff `rawUrl` is an https URL whose host is (or is a subdomain of) an allow-listed publisher. */
export function isAllowedArchiveHost(rawUrl: string): boolean {
  let u: URL;
  try { u = new URL(rawUrl); } catch { return false; }
  if (u.protocol !== 'https:') return false;
  const host = u.hostname.toLowerCase();
  return ALLOWED_ARCHIVE_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
}

export interface DownloadResult {
  ok: boolean;
  reason?: string;
  url: string;
  bytes: number;
  path: string | null;
}

const DEFAULT_MAX_BYTES = 250 * 1024 * 1024;

/** Fetch an allow-listed https archive to `destPath`, verifying a zip magic number. Fail-closed. */
export async function downloadArchive(
  url: string,
  destPath: string,
  opts: { timeoutMs?: number; maxBytes?: number } = {},
): Promise<DownloadResult> {
  if (!isAllowedArchiveHost(url)) {
    return { ok: false, reason: `blocked host (not an allow-listed CC0 publisher / not https): ${url}`, url, bytes: 0, path: null };
  }
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 120_000);
  try {
    const res = await fetch(url, { signal: controller.signal, redirect: 'follow' });
    if (!res.ok) return { ok: false, reason: `HTTP ${res.status}`, url, bytes: 0, path: null };
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0) return { ok: false, reason: 'empty response body', url, bytes: 0, path: null };
    if (buf.length > maxBytes) return { ok: false, reason: `archive too large (${buf.length} > ${maxBytes} bytes)`, url, bytes: buf.length, path: null };
    // Zip local-file-header magic 'PK\x03\x04' (or empty-archive 'PK\x05\x06'): reject anything else
    // (an HTML error page, a Drive interstitial, …) so we never unzip a non-archive.
    if (!(buf[0] === 0x50 && buf[1] === 0x4b)) {
      return { ok: false, reason: 'response is not a zip archive (bad magic)', url, bytes: buf.length, path: null };
    }
    mkdirSync(dirname(destPath), { recursive: true });
    writeFileSync(destPath, buf);
    return { ok: true, url, bytes: buf.length, path: destPath };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err), url, bytes: 0, path: null };
  } finally {
    clearTimeout(timer);
  }
}

/** Unpack a zip into `destDir` via the system `unzip`. Fail-closed on a non-zero exit. */
export function unpackZip(zipPath: string, destDir: string): { ok: boolean; reason?: string } {
  if (!existsSync(zipPath)) return { ok: false, reason: `zip not found: ${zipPath}` };
  mkdirSync(destDir, { recursive: true });
  const run = spawnSync('unzip', ['-o', '-q', zipPath, '-d', destDir], { encoding: 'utf8', timeout: 180_000 });
  if (run.status !== 0) return { ok: false, reason: `unzip exit ${run.status}: ${String(run.stderr ?? '').slice(0, 200)}` };
  return { ok: true };
}

export interface DownloadIngestResult {
  ok: boolean;
  reason?: string;
  source: string;
  bytes: number;
  ingest: IngestResult | null;
}

/**
 * Download a declared CC0 source's archive, unpack it, and ingest the extracted meshes as 'acquired'.
 * Refuses honestly if the source is unknown, has no wired downloadUrl, the host is blocked, the body is
 * not a zip, unpack fails, or the licence gate rejects — registering nothing in any of those cases.
 */
export async function downloadAndIngestPack(
  sourceId: string,
  opts: { limit?: number; keepArchive?: boolean; baseDir?: string } = {},
): Promise<DownloadIngestResult> {
  const src = resolveAssetPackSource(sourceId);
  if (!src) return { ok: false, reason: `unknown source: ${sourceId}`, source: sourceId, bytes: 0, ingest: null };
  if (!src.downloadUrl) {
    return { ok: false, reason: `source has no direct downloadUrl (declared, not yet wired): ${sourceId}`, source: sourceId, bytes: 0, ingest: null };
  }
  const root = join(opts.baseDir ?? getRenderAssetsDir(), 'packs', sourceId);
  const zipPath = join(root, 'archive.zip');
  const extractDir = join(root, 'extracted');

  const dl = await downloadArchive(src.downloadUrl, zipPath);
  if (!dl.ok) return { ok: false, reason: `download failed: ${dl.reason}`, source: sourceId, bytes: dl.bytes, ingest: null };

  const un = unpackZip(zipPath, extractDir);
  if (!un.ok) return { ok: false, reason: `unpack failed: ${un.reason}`, source: sourceId, bytes: dl.bytes, ingest: null };

  const ingest = ingestAssetPackDir(extractDir, { source: sourceId, category: src.category, classify: src.classify, tagPrefix: src.tagPrefix, limit: opts.limit });
  if (!opts.keepArchive) { try { rmSync(zipPath); } catch { /* leaving the archive is harmless */ } }
  return { ok: ingest.ok, reason: ingest.ok ? undefined : ingest.reason, source: sourceId, bytes: dl.bytes, ingest };
}
