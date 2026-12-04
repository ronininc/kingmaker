// File cleanup by voice — finding the candidates (read-only I/O).
//
// A bounded breadth-first walk over the folders the request names (or Downloads, Desktop, Documents and the app
// folders when it names none), optionally topped up by Spotlight (mdfind -onlyin) for deep Documents trees. The walk
// never follows a symlink, never enters a dot-folder, node_modules, ~/Library, the To Delete folder, a package (an app
// bundle moves as one unit) or a git working tree, and stops at a fixed entry budget. Every hit then passes
// protectedReason() before it can become a candidate; Apple's own apps (com.apple.*) never do.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { basename, dirname, join, relative, sep } from 'node:path';
import { isAppleBundleId, isPackageName, locationLabel, protectedReason, stagingFolder, type CleanupRoots } from './safety.js';
import { parseName, splitExtension, type ParsedName } from './versions.js';
import type { CleanupRequest } from './request.js';
import { getDefaultMacExec, type MacExec } from '../mac/exec.js';

export const INSTALLER_EXTS = new Set(['.dmg', '.pkg', '.mpkg', '.zip', '.xip', '.iso', '.tar.gz', '.tgz', '.exe', '.msi', '.appimage', '.deb', '.rpm']);

export interface Candidate {
  path: string;
  name: string;
  isDir: boolean;
  isApp: boolean;
  size: number;
  /** A folder too large to count fully: size is a lower bound. */
  sizeApprox: boolean;
  ino: number;
  dev: number;
  mtimeMs: number;
  location: string;
  bundleId: string | null;
  parsed: ParsedName;
}

export interface BundleInfo { version: string | null; bundleId: string | null }
export interface SearchDeps {
  /** Spotlight: paths whose names match `query`, only under `onlyIn`. null = no Spotlight (the walk alone). */
  mdfind?: ((query: string, onlyIn: string) => Promise<string[]>) | null;
  readBundleInfo?: (appPath: string) => Promise<BundleInfo>;
  maxEntries?: number;
  maxCandidates?: number;
}

export interface SearchResult { candidates: Candidate[]; searched: string[]; truncated: boolean }

// ── defaults (macOS; every process goes through the control surface's one exec seam, MacExec: argv, no shell) ──
export async function spotlightFind(query: string, onlyIn: string, exec: MacExec = getDefaultMacExec()): Promise<string[]> {
  if (process.platform !== 'darwin') return [];
  const r = await exec.run('/usr/bin/mdfind', ['-onlyin', onlyIn, query], { timeoutMs: 4_000 });
  if (r.code !== 0) return [];
  return r.stdout.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 500);
}

export async function readBundleInfoFromPlist(appPath: string, exec: MacExec = getDefaultMacExec()): Promise<BundleInfo> {
  const plist = join(appPath, 'Contents', 'Info.plist');
  let buf: Buffer;
  try { buf = await readFile(plist); } catch { return { version: null, bundleId: null }; }
  let text = '';
  if (buf.subarray(0, 6).toString('latin1') === 'bplist') {
    if (process.platform !== 'darwin') return { version: null, bundleId: null };
    try {
      const r = await exec.run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plist], { timeoutMs: 3_000 });
      if (r.code !== 0) return { version: null, bundleId: null };
      const json = JSON.parse(r.stdout) as Record<string, unknown>;
      return { version: typeof json.CFBundleShortVersionString === 'string' ? json.CFBundleShortVersionString : null, bundleId: typeof json.CFBundleIdentifier === 'string' ? json.CFBundleIdentifier : null };
    } catch { return { version: null, bundleId: null }; }
  }
  text = buf.toString('utf8');
  const get = (key: string) => new RegExp(`<key>${key}</key>\\s*<string>([^<]{0,200})</string>`).exec(text)?.[1]?.trim() ?? null;
  return { version: get('CFBundleShortVersionString'), bundleId: get('CFBundleIdentifier') };
}

// ── matching ───────────────────────────────────────────────────────────────────────────────────────────
export function nameTokens(name: string): string[] {
  return String(name ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

function isInstallerName(name: string): boolean {
  const { ext } = splitExtension(name);
  return INSTALLER_EXTS.has(ext) || /\b(?:installer|setup)\b/i.test(name.replace(/[_-]+/g, ' '));
}

function matches(req: CleanupRequest, name: string, isDir: boolean, isPackage: boolean): boolean {
  const isApp = isDir && /\.app$/i.test(name);
  if (req.kind === 'app' && !isApp) return false;
  if (req.kind === 'installer' && (isDir && !/\.(?:m?pkg)$/i.test(name) || !isInstallerName(name))) return false;
  if (isDir && !isPackage && !req.subject.length) return false;
  if (req.subject.length) {
    const toks = nameTokens(name);
    return req.subject.every((s) => toks.some((t) => t.startsWith(s) || (s.length >= 4 && t.includes(s))));
  }
  // No subject: a kind filter ("the installers in Downloads"), or duplicates (any regular file).
  if (req.kind) return true;
  return req.selection?.kind === 'duplicates' && !isDir;
}

// ── roots ──────────────────────────────────────────────────────────────────────────────────────────────
export function searchRoots(req: CleanupRequest, roots: CleanupRoots): Array<{ dir: string; depth: number }> {
  const H = roots.home;
  const dl = { dir: join(H, 'Downloads'), depth: 4 };
  const dt = { dir: join(H, 'Desktop'), depth: 4 };
  const dc = { dir: join(H, 'Documents'), depth: 5 };
  const apps = roots.applications.map((dir) => ({ dir, depth: 2 }));
  switch (req.location) {
    case 'downloads': return [dl];
    case 'desktop': return [dt];
    case 'documents': return [dc];
    case 'applications': return apps;
    case 'home': return [{ dir: H, depth: 3 }];
    default: break;
  }
  if (req.kind === 'app') return apps;
  if (req.kind === 'installer') return [dl, dt];
  return [dl, dt, dc, ...apps];
}

async function exists(p: string): Promise<boolean> { try { await lstat(p); return true; } catch { return false; } }

/** Total size of a folder, bounded (never follows symlinks). */
export async function folderSize(dir: string, budget = 20_000): Promise<{ size: number; approx: boolean }> {
  let size = 0;
  let seen = 0;
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop()!;
    let entries;
    try { entries = await readdir(d, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (++seen > budget) return { size, approx: true };
      const p = join(d, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) { stack.push(p); continue; }
      try { size += (await lstat(p)).size; } catch { /* vanished */ }
    }
  }
  return { size, approx: false };
}

/** Streaming sha256 of a regular file (null on error). */
export function hashFile(path: string): Promise<string | null> {
  return new Promise((resolve) => {
    const h = createHash('sha256');
    const s = createReadStream(path);
    s.on('data', (c) => h.update(c));
    s.on('error', () => resolve(null));
    s.on('end', () => resolve(h.digest('hex')));
  });
}

/** Is this path a git working tree, or inside one (up to the home folder)? Code is never clutter. */
export async function inOrIsGitTree(path: string, roots: CleanupRoots): Promise<boolean> {
  const stop = new Set([roots.home, ...roots.applications, dirname(roots.home)]);
  let d = path;
  for (let guard = 0; guard < 64 && d && !stop.has(d) && d !== dirname(d); guard += 1) {
    if (await exists(join(d, '.git'))) return true;
    d = dirname(d);
  }
  return false;
}

export async function describeCandidate(path: string, roots: CleanupRoots, deps: SearchDeps = {}): Promise<Candidate | null> {
  if (protectedReason(path, roots)) return null;
  if (await inOrIsGitTree(path, roots)) return null;
  let st;
  try { st = await lstat(path); } catch { return null; }
  if (st.isSymbolicLink() || (!st.isFile() && !st.isDirectory())) return null;
  const name = basename(path);
  const isDir = st.isDirectory();
  const isApp = isDir && /\.app$/i.test(name);
  let bundle: BundleInfo = { version: null, bundleId: null };
  if (isApp) {
    bundle = await (deps.readBundleInfo ?? readBundleInfoFromPlist)(path).catch(() => ({ version: null, bundleId: null }));
    if (isAppleBundleId(bundle.bundleId)) return null;
  }
  let size = st.size;
  let approx = false;
  if (isDir) { const f = await folderSize(path); size = f.size; approx = f.approx; }
  return {
    path, name, isDir, isApp, size, sizeApprox: approx, ino: Number(st.ino), dev: Number(st.dev), mtimeMs: st.mtimeMs,
    location: locationLabel(path, roots), bundleId: bundle.bundleId, parsed: parseName(name, { bundleVersion: bundle.version }),
  };
}

/** Is any folder between root (exclusive) and the path (exclusive) a git working tree? Cached per folder. */
async function inGitTree(path: string, root: string, cache: Map<string, boolean>): Promise<boolean> {
  let d = dirname(path);
  while (d.length > root.length && (d === root || d.startsWith(`${root}${sep}`))) {
    let hit = cache.get(d);
    if (hit === undefined) { hit = await exists(join(d, '.git')); cache.set(d, hit); }
    if (hit) return true;
    d = dirname(d);
  }
  return false;
}

export async function findCandidates(req: CleanupRequest, roots: CleanupRoots, deps: SearchDeps = {}): Promise<SearchResult> {
  const maxEntries = deps.maxEntries ?? 25_000;
  const maxCandidates = deps.maxCandidates ?? 400;
  const staging = stagingFolder(roots);
  const hits = new Set<string>();
  const searched: string[] = [];
  let visited = 0;
  let truncated = false;
  const gitCache = new Map<string, boolean>();
  for (const root of searchRoots(req, roots)) {
    if (!(await exists(root.dir))) continue;
    searched.push(root.dir);
    const queue: Array<{ dir: string; depth: number }> = [{ dir: root.dir, depth: 0 }];
    while (queue.length && !truncated) {
      const { dir, depth } = queue.shift()!;
      let entries;
      try { entries = await readdir(dir, { withFileTypes: true }); } catch { continue; }
      // A git working tree is code, not clutter: nothing in it is ever a candidate.
      if (entries.some((e) => e.name === '.git')) continue;
      for (const e of entries) {
        if (++visited > maxEntries) { truncated = true; break; }
        const name = e.name;
        if (name.startsWith('.') || name === 'node_modules' || e.isSymbolicLink()) continue;
        const full = join(dir, name);
        if (full === staging || (dir === roots.home && name === 'Library')) continue;
        const isDir = e.isDirectory();
        const pkg = isDir && isPackageName(name);
        if ((e.isFile() || isDir) && matches(req, name, isDir, pkg)) hits.add(full);
        if (isDir && !pkg && depth + 1 < root.depth) queue.push({ dir: full, depth: depth + 1 });
      }
    }
    // Spotlight tops up a deep folder (Documents, home) by name; every hit is re-checked like a walked one.
    const appRoot = roots.applications.includes(root.dir);
    if (deps.mdfind && req.subject.length && !appRoot) {
      const toks = req.subject.map((s) => s.replace(/[^\p{L}\p{N}]/gu, '')).filter(Boolean);
      if (toks.length) {
        const query = toks.map((t) => `kMDItemFSName == "*${t}*"cd`).join(' && ');
        let paths: string[] = [];
        try { paths = await deps.mdfind(query, root.dir); } catch { paths = []; }
        for (const p of paths) {
          if (!p.startsWith(`${root.dir}${sep}`) || hits.has(p)) continue;
          const rel = relative(root.dir, p).split(sep);
          if (rel.length > root.depth + 2) continue;
          if (rel.some((x) => x.startsWith('.') || x === 'node_modules') || rel.slice(0, -1).some((x) => isPackageName(x))) continue;
          if (p === staging || p.startsWith(`${staging}${sep}`)) continue;
          if (await inGitTree(p, root.dir, gitCache)) continue;
          let st;
          try { st = await lstat(p); } catch { continue; }
          if (st.isSymbolicLink()) continue;
          if (matches(req, basename(p), st.isDirectory(), st.isDirectory() && isPackageName(basename(p)))) hits.add(p);
        }
      }
    }
    if (truncated) break;
  }
  const candidates: Candidate[] = [];
  for (const p of [...hits].sort()) {
    if (candidates.length >= maxCandidates) { truncated = true; break; }
    const c = await describeCandidate(p, roots, deps);
    if (c) candidates.push(c);
  }
  return { candidates, searched, truncated };
}
