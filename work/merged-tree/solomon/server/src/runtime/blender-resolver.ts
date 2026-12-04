// THE Blender resolver. Every lane that asks "is Blender here?" — asset authoring, the Titan media lanes, the
// sovereign worker, the media engine catalog, the engine inventory (engine-installation.ts titan.blender) and the
// fabrication lane (fabrication-toolchain.ts, through cad-binary-resolver.ts's Blender branch) — calls this one
// function, so they can never disagree (the Godot equivalent is godot-resolver.ts resolveGodot, re-exported by
// godot-render-lane.ts). A leaf module on purpose: it imports nothing from the runtime, so the worker process and
// the Titan lanes can use it without pulling in the asset store.
//
// Order (first hit wins):
//   1. the SOLOMON_BLENDER_BIN override (when it exists);
//   2. the fixed macOS and common Linux install locations (BLENDER_INSTALL_LOCATIONS, in that order), then MacPorts;
//   3. versioned / renamed `.app` bundles (`Blender 4.2.app`, `Blender-4.1.app`, ...) in /Applications and
//      ~/Applications, then the Homebrew Caskroom (`<prefix>/Caskroom/blender/<version>/*.app`, prefixes
//      $HOMEBREW_PREFIX, /opt/homebrew, /usr/local). Each bundle is resolved to its INNER binary
//      (Contents/MacOS/Blender or .../blender) and that file must exist, so an empty bundle or a dangling link is
//      not an answer;
//   4. `blender` on the PATH of `env` (distro, Flatpak export and snap installs).
//
// Deterministic choice among several versioned bundles: the HIGHEST version wins. The version is the list of
// integers in the bundle name after the `Blender` prefix (Caskroom: in the version directory name), compared
// number by number (4.10 > 4.9 > 4.2.3 > 4.2; a name with no number sorts last). Across /Applications and
// ~/Applications the bundles are pooled and ordered by version, so `~/Applications/Blender 4.3.app` beats
// `/Applications/Blender 4.2.app`; on an equal version /Applications comes first, then plain string order. Caskroom
// copies come after every app-directory bundle, highest cask version first. Pure filesystem lookup: nothing is
// spawned to answer (no `brew --prefix`).

import { existsSync, readdirSync, statSync } from './artifact-read-tracker.js';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';

const BLENDER_INSTALL_LOCATIONS: readonly string[] = [
  '/opt/homebrew/bin/blender',
  '/Applications/Blender.app/Contents/MacOS/Blender',
  '/Applications/Blender.app/Contents/MacOS/blender',
  '/usr/bin/blender',
  '/usr/local/bin/blender',
  '/snap/bin/blender',
  // MacPorts (was known only to cad-binary-resolver); appended so every earlier location keeps its priority.
  '/opt/local/bin/blender',
];

/** Where versioned `.app` bundles and Homebrew Caskroom copies are searched. */
export interface BlenderBundleSearchRoots {
  /** Directories holding `Blender*.app` bundles, e.g. /Applications and ~/Applications. */
  applicationDirs: readonly string[];
  /** Homebrew Caskroom directories, e.g. /opt/homebrew/Caskroom (the `blender` cask lives under each). */
  caskroomDirs: readonly string[];
}

let installLocations: readonly string[] = BLENDER_INSTALL_LOCATIONS;
let bundleRootsOverride: BlenderBundleSearchRoots | null = null;

/**
 * Test seam: replace the fixed install locations (e.g. with [] or a temp fake) so the override → install
 * locations → PATH order can be proven hermetically on a host that has Blender installed. Setting it also empties
 * the versioned-bundle / Caskroom search (a host's real `/Applications/Blender 4.2.app` must not leak into a
 * hermetic scenario); call setBlenderBundleSearchRootsForTest AFTER this to point that search at fake dirs.
 * `null` restores the real install locations and the real bundle search.
 */
export function setBlenderInstallLocationsForTest(paths: readonly string[] | null): void {
  installLocations = paths ?? BLENDER_INSTALL_LOCATIONS;
  bundleRootsOverride = paths === null ? null : { applicationDirs: [], caskroomDirs: [] };
}

/** Test seam: point the versioned-bundle and Caskroom search at the given dirs. `null` restores the real ones. */
export function setBlenderBundleSearchRootsForTest(roots: BlenderBundleSearchRoots | null): void {
  bundleRootsOverride = roots;
}

/** The fixed install locations currently consulted (after the override, before the bundle search and PATH). */
export function blenderInstallLocations(): readonly string[] {
  return installLocations;
}

/** The versioned-bundle and Caskroom search roots currently consulted. */
export function blenderBundleSearchRoots(env: NodeJS.ProcessEnv = process.env): BlenderBundleSearchRoots {
  if (bundleRootsOverride) return bundleRootsOverride;
  const home = String(env.HOME ?? '').trim() || homedir();
  const prefixes = [String(env.HOMEBREW_PREFIX ?? '').trim(), '/opt/homebrew', '/usr/local'].filter(Boolean);
  return {
    applicationDirs: ['/Applications', join(home, 'Applications')],
    caskroomDirs: [...new Set(prefixes.map((p) => join(p, 'Caskroom')))],
  };
}

function isFile(p: string): boolean {
  try { return statSync(p).isFile(); } catch { return false; }
}

function listDir(dir: string): string[] {
  try { return readdirSync(dir); } catch { return []; }
}

function versionParts(label: string): number[] {
  return (label.match(/\d+/g) ?? []).map((n) => Number.parseInt(n, 10));
}

/** Descending by version (highest first); ties keep `rank` order, then plain string order. Deterministic. */
function compareVersionDesc(a: { version: number[]; rank: number; name: string }, b: { version: number[]; rank: number; name: string }): number {
  const len = Math.max(a.version.length, b.version.length);
  for (let i = 0; i < len; i += 1) {
    const x = a.version[i];
    const y = b.version[i];
    if (x === y) continue;
    if (x === undefined) return 1;
    if (y === undefined) return -1;
    return y - x;
  }
  if (a.rank !== b.rank) return a.rank - b.rank;
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

function innerBinaries(app: string): string[] {
  return [join(app, 'Contents/MacOS/Blender'), join(app, 'Contents/MacOS/blender')];
}

/** Versioned `.app` bundles (app dirs pooled, highest version first), then Caskroom copies — inner binaries. */
function bundleCandidates(env: NodeJS.ProcessEnv): string[] {
  const roots = blenderBundleSearchRoots(env);
  const apps: Array<{ version: number[]; rank: number; name: string; path: string }> = [];
  roots.applicationDirs.forEach((dir, rank) => {
    for (const name of listDir(dir)) {
      if (!name.endsWith('.app') || !name.startsWith('Blender')) continue;
      apps.push({ version: versionParts(name.slice('Blender'.length, -'.app'.length)), rank, name, path: join(dir, name) });
    }
  });
  apps.sort(compareVersionDesc);
  const out: string[] = apps.flatMap((a) => innerBinaries(a.path));
  const casks: Array<{ version: number[]; rank: number; name: string; dir: string }> = [];
  roots.caskroomDirs.forEach((root, rank) => {
    const caskRoot = join(root, 'blender');
    for (const version of listDir(caskRoot)) {
      if (version.startsWith('.')) continue;
      casks.push({ version: versionParts(version), rank, name: version, dir: join(caskRoot, version) });
    }
  });
  casks.sort(compareVersionDesc);
  for (const cask of casks) {
    for (const name of listDir(cask.dir).filter((n) => n.endsWith('.app')).sort()) out.push(...innerBinaries(join(cask.dir, name)));
  }
  return out;
}

function* orderedCandidates(env: NodeJS.ProcessEnv): Generator<string> {
  const override = String(env.SOLOMON_BLENDER_BIN ?? '').trim();
  if (override && existsSync(override)) yield override;
  for (const p of installLocations) if (isFile(p)) yield p;
  for (const p of bundleCandidates(env)) if (isFile(p)) yield p;
  const suffixes = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const dir of String(env.PATH ?? '').split(delimiter).filter(Boolean)) {
    for (const suffix of suffixes) {
      const candidate = join(dir, `blender${suffix}`);
      if (isFile(candidate)) yield candidate;
    }
  }
}

/**
 * Every Blender binary present, in resolution order (duplicates not removed). The first entry IS
 * resolveBlenderBin(env). cad-binary-resolver uses the whole list so the fabrication lane's runnability probe can
 * step past a present-but-dead binary to the next one in THIS order.
 */
export function blenderCandidates(env: NodeJS.ProcessEnv = process.env): string[] {
  return [...orderedCandidates(env)];
}

/** Override, then the fixed install locations, then versioned `.app` bundles / Caskroom, then `blender` on PATH. */
export function resolveBlenderBin(env: NodeJS.ProcessEnv = process.env): string | null {
  const first = orderedCandidates(env).next();
  return first.done ? null : first.value;
}
