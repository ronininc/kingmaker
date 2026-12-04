// File cleanup by voice — which paths may ever be found, staged, restored or trashed (pure; no I/O).
//
// Allowed: things inside the owner's home folder, and app bundles in /Applications (or ~/Applications), one
// folder deep at most. Never: system paths, ~/Library, any dot-file or dot-folder (that covers ~/.Trash, ~/.ssh,
// .git), anything inside a git working tree (checked by the search, which can see the tree), node_modules, the
// home folder or an allowed root itself, the To Delete folder itself, Apple's own apps, or anything inside an app
// bundle or other package (a package moves as one unit or not at all).
import { basename, dirname, isAbsolute, join, normalize, relative, sep } from 'node:path';

export const STAGING_FOLDER_NAME = 'Sol Ghost — To Delete';
export const MANIFEST_NAME = '.sol-ghost-manifest.json';

export interface CleanupRoots {
  /** The owner's home folder (realpath). */
  home: string;
  /** App folders: /Applications and ~/Applications by default (realpaths). */
  applications: string[];
}

export function stagingFolder(roots: Pick<CleanupRoots, 'home'>): string {
  return join(roots.home, 'Desktop', STAGING_FOLDER_NAME);
}

/** Never touched, wherever the home folder is. */
const SYSTEM_PREFIXES = ['/System', '/Library', '/usr', '/bin', '/sbin', '/etc', '/private/etc', '/opt', '/cores', '/dev',
  '/var/root', '/private/var/root', '/var/db', '/private/var/db', '/Network', '/Volumes/Recovery'];

/** Package extensions: a directory with one of these is a single unit (never searched inside, never split). */
export const PACKAGE_EXTS = new Set(['.app', '.bundle', '.framework', '.plugin', '.kext', '.appex', '.photoslibrary', '.musiclibrary',
  '.tvlibrary', '.imovielibrary', '.fcpbundle', '.logicx', '.band', '.rtfd', '.pages', '.numbers', '.key', '.xcodeproj',
  '.xcworkspace', '.playground', '.lrlibrary', '.lrdata', '.prefpane', '.qlgenerator', '.mdimporter', '.saver', '.wdgt',
  '.sparsebundle', '.pkg', '.mpkg', '.xcarchive', '.scptd', '.workflow', '.docset']);

export function isPackageName(name: string): boolean {
  const m = /(\.[A-Za-z][A-Za-z0-9]{0,15})$/.exec(name);
  return !!m && PACKAGE_EXTS.has(m[1]!.toLowerCase());
}

function inside(child: string, parent: string): boolean {
  const rel = relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

/** Why this path may never be cleaned up, or null when it may. Pure: works on the path text alone. */
export function protectedReason(path: string, roots: CleanupRoots): string | null {
  const p = String(path ?? '');
  if (!p || !isAbsolute(p)) return 'not an absolute path';
  if (/[\0\r\n]/.test(p)) return 'a control character in the path';
  const norm = normalize(p).replace(/\/+$/, '');
  if (norm !== p.replace(/\/+$/, '')) return 'a path with . or .. segments';
  for (const s of SYSTEM_PREFIXES) if (norm === s || norm.startsWith(`${s}/`)) return 'a system folder';
  const home = normalize(roots.home).replace(/\/+$/, '');
  const apps = roots.applications.map((a) => normalize(a).replace(/\/+$/, ''));
  if (norm === home || apps.includes(norm)) return 'a top-level folder';
  const staging = stagingFolder({ home });
  if (norm === staging || inside(norm, staging)) return 'the To Delete folder';
  const appRoot = apps.find((a) => inside(norm, a));
  // An app root nested inside the home (~/Applications) is judged as an app root.
  if (appRoot) {
    const parts = relative(appRoot, norm).split(sep);
    if (parts.some((x) => x.startsWith('.'))) return 'a hidden file';
    if (parts.length > 2) return 'inside an app folder';
    if (parts.slice(0, -1).some((x) => isPackageName(x))) return 'inside an app bundle';
    if (!/\.app$/i.test(parts[parts.length - 1]!)) return 'not an app';
    return null;
  }
  if (!inside(norm, home)) return 'outside your home folder';
  const parts = relative(home, norm).split(sep);
  if (parts[0] === 'Library') return 'your Library folder';
  if (parts.some((x) => x.startsWith('.'))) return 'a hidden file';
  if (parts.some((x) => x === 'node_modules')) return 'a code dependency folder';
  if (parts.length === 1 && ['Desktop', 'Downloads', 'Documents', 'Applications', 'Movies', 'Music', 'Pictures', 'Public', 'Sites'].includes(parts[0]!)) return 'a top-level folder';
  if (parts.slice(0, -1).some((x) => isPackageName(x))) return 'inside a package';
  return null;
}

/** Apple's own apps (com.apple.*) are part of macOS, wherever they sit. */
export function isAppleBundleId(bundleId: string | null | undefined): boolean {
  return /^com\.apple\./i.test(String(bundleId ?? ''));
}

/** The folder a candidate lives in, for speech: "Applications", "Downloads", … */
export function locationLabel(path: string, roots: CleanupRoots): string {
  for (const a of roots.applications) if (inside(path, a)) return 'Applications';
  const rel = relative(roots.home, path).split(sep);
  if (rel.length > 1 && ['Desktop', 'Downloads', 'Documents', 'Movies', 'Music', 'Pictures'].includes(rel[0]!)) return rel[0]!;
  return rel.length > 1 ? basename(dirname(path)) : 'your home folder';
}
