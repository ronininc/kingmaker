// Files into Google Drive by voice — which files on this Mac the words name (read-only).
//
// "the backup files on my desktop" → the files directly on ~/Desktop whose names carry every word ("backup" matches
// Ronin-programs-code-backup-2026-10-08.zip). No place named → Desktop, Downloads and Documents. Top level only: the
// owner names files he can see, never a sweep of his home.
//
// Never selectable, whatever the words: anything outside the home folder, ~/Library, any dot-file or dot-folder (that
// covers ~/.solomon-secure, ~/.ssh, .env), a symlink that leads elsewhere, and anything that looks like a key, a
// password or credentials file (by name, and for small files by content). A match that is a secret is reported as
// held back, never offered. The safety rules for paths are the file-cleanup lane's own (files/safety.ts).
import { lstat, open, readdir, realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { protectedReason, type CleanupRoots } from '../files/safety.js';
import { nameTokens, type DriveLocation, type DriveRequest } from './request.js';

export interface SourceFile {
  path: string;
  name: string;
  size: number;
  mtimeMs: number;
  ino: number;
  dev: number;
  /** Where it is, as spoken ("your Desktop"). */
  where: string;
  /** The real path of the folder it was found in. */
  placeReal?: string | null;
}

export interface SourceSearch {
  matches: SourceFile[];
  /** Names that matched but look like keys/credentials: never offered. */
  secrets: string[];
  /** Folders that matched (this lane uploads files). */
  folders: string[];
  searched: string[];
}

export const PLACE_LABEL: Record<DriveLocation, string> = { desktop: 'your Desktop', downloads: 'Downloads', documents: 'Documents', home: 'your home folder' };
const PLACE_DIR: Record<DriveLocation, string> = { desktop: 'Desktop', downloads: 'Downloads', documents: 'Documents', home: '' };
const MAX_ENTRIES = 2_000;

/** A file name that is a key, a password store or credentials. Conservative: a false positive only means "not offered". */
const SECRET_NAME = /^\.env|\.env$|\.env\.|\.(?:pem|p12|pfx|p8|jks|keystore|kdbx|kdb|keychain|keychain-db|gpg|pgp|asc|ovpn|ppk|der|crt|cer|csr|age)$|^id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?$|(?:^|[^a-z])(?:secrets?|credentials?|passwords?|passwd|vault|api[-_ ]?keys?|access[-_ ]?keys?|tokens?|private[-_ ]?keys?|service[-_ ]?account|recovery[-_ ]?(?:codes?|keys?)|seed[-_ ]?phrase|mnemonic)(?:[^a-z]|$)|solomon[-_ ]?secure|\.npmrc$|\.netrc$|\.pgpass$|htpasswd/i;
const SECRET_CONTENT = /-----BEGIN [A-Z ]*PRIVATE KEY-----|-----BEGIN OPENSSH PRIVATE KEY-----|-----BEGIN PGP PRIVATE KEY BLOCK-----|^\s*(?:export\s+)?[A-Z0-9_]*(?:SECRET|TOKEN|API_?KEY|PASSWORD|PASSWD|PRIVATE_KEY|ACCESS_KEY)[A-Z0-9_]*\s*=\s*\S+/m;
const SNIFF_BYTES = 64 * 1024;

export function looksSecretName(name: string): boolean { return SECRET_NAME.test(String(name ?? '')); }

/** Small files are read (first 64 KB) for private-key blocks and KEY=value secrets. A .key that is a zip (Keynote) is not a key. */
export async function looksSecretContent(path: string, size: number): Promise<boolean> {
  if (size > 4 * 1024 * 1024) return false;
  let fh: Awaited<ReturnType<typeof open>> | null = null;
  try {
    fh = await open(path, 'r');
    const buf = Buffer.alloc(Math.min(SNIFF_BYTES, size));
    await fh.read(buf, 0, buf.length, 0);
    if (buf.length >= 2 && buf[0] === 0x50 && buf[1] === 0x4b) return false; // a zip container
    return SECRET_CONTENT.test(buf.toString('utf8'));
  } catch {
    return true; // unreadable: not offered
  } finally {
    await fh?.close().catch(() => undefined);
  }
}

function wordMatches(subject: string[], name: string): boolean {
  if (!subject.length) return false;
  const toks = nameTokens(name);
  return subject.every((s) => toks.some((t) => t.startsWith(s) || (s.length >= 4 && t.includes(s))));
}

/**
 * Why this path is never uploaded, or null. `placeReal` is the real path of the folder it was found in: a Desktop that
 * iCloud keeps under ~/Library/Mobile Documents is still the Desktop, but a link that leads anywhere else is judged by
 * where it leads (~/.solomon-secure, ~/Library, outside the home: refused).
 */
export async function sourceRefusal(path: string, roots: CleanupRoots, placeReal: string | null = null): Promise<string | null> {
  const fixed = protectedReason(path, roots);
  if (fixed) return fixed;
  let real: string;
  try { real = await realpath(path); } catch { return 'gone'; }
  if (real !== path) {
    const inPlace = placeReal !== null && real.startsWith(`${placeReal}/`);
    if (inPlace) {
      if (real.slice(placeReal!.length + 1).split('/').some((p) => p.startsWith('.'))) return 'a hidden file';
    } else {
      const viaLink = protectedReason(real, roots);
      if (viaLink) return `a link to ${viaLink}`;
    }
  }
  const name = path.split('/').pop() ?? '';
  if (looksSecretName(name)) return 'a key or credentials file';
  return null;
}

export async function describeSource(path: string, roots: CleanupRoots, where: string, placeReal: string | null = null): Promise<SourceFile | { refused: string; name: string } | null> {
  const name = path.split('/').pop() ?? '';
  let st;
  try { st = await lstat(path); } catch { return null; }
  if (st.isSymbolicLink()) {
    try { st = await stat(path); } catch { return null; }
  }
  if (!st.isFile()) return null;
  const refused = await sourceRefusal(path, roots, placeReal);
  if (refused) return { refused, name };
  if (await looksSecretContent(path, st.size)) return { refused: 'a key or credentials file', name };
  return { path, name, size: st.size, mtimeMs: st.mtimeMs, ino: Number(st.ino), dev: Number(st.dev), where, placeReal };
}

/** The files the request names, in the place it names (or Desktop, Downloads and Documents). */
export async function findSources(req: Pick<DriveRequest, 'subject' | 'location'>, roots: CleanupRoots): Promise<SourceSearch> {
  const places: DriveLocation[] = req.location ? [req.location] : ['desktop', 'downloads', 'documents'];
  const out: SourceSearch = { matches: [], secrets: [], folders: [], searched: [] };
  for (const place of places) {
    const dir = PLACE_DIR[place] ? join(roots.home, PLACE_DIR[place]) : roots.home;
    let entries: import('node:fs').Dirent[];
    try { entries = (await readdir(dir, { withFileTypes: true })).slice(0, MAX_ENTRIES); } catch { continue; }
    const placeReal = await realpath(dir).catch(() => null);
    out.searched.push(PLACE_LABEL[place]);
    for (const e of entries) {
      if (e.name.startsWith('.')) continue; // dot-files are never offered (and never named in a reply)
      if (!wordMatches(req.subject, e.name)) continue;
      const path = join(dir, e.name);
      if (e.isDirectory()) { out.folders.push(e.name); continue; } // a folder or a package (.app, .key bundle): files only
      const d = await describeSource(path, roots, PLACE_LABEL[place], placeReal);
      if (!d) continue;
      if ('refused' in d) { if (/key or credentials/.test(d.refused)) out.secrets.push(d.name); continue; }
      out.matches.push(d);
    }
  }
  out.matches.sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name));
  return out;
}

/** Re-check one planned file right before it leaves: same file (device + inode), same size and time, still allowed. */
export async function recheckSource(f: SourceFile, roots: CleanupRoots): Promise<string | null> {
  const d = await describeSource(f.path, roots, f.where, f.placeReal ?? null);
  if (!d) return `${f.name} is gone`;
  if ('refused' in d) return `${f.name} is ${d.refused}`;
  if (d.ino !== f.ino || d.dev !== f.dev || d.size !== f.size || Math.abs(d.mtimeMs - f.mtimeMs) > 1) return `${f.name} changed since I read it back`;
  return null;
}
