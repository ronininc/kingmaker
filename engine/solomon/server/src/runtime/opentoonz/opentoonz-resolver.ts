// OpenToonz DETECTION — where the installed tcomposer and its "stuff" folder are, and whether this
// Mac can run them. Filesystem only: nothing is executed, downloaded or installed here (inventory
// contract, same as engine-installation.ts). Rendering proves the install; this report never claims a
// render works.
//
// Search order (first hit wins, every candidate is overridable):
//   app/binary: SOLOMON_OPENTOONZ_APP (an OpenToonz.app, its MacOS dir, or the tcomposer binary)
//               → ~/Library/Caches/Solomon/upstream-tools/opentoonz/OpenToonz.app (Solomon's upstream cache)
//               → /Applications/OpenToonz.app (the upstream installer's default) → `tcomposer` on PATH
//   stuff dir:  SOLOMON_OPENTOONZ_STUFF → TOONZROOT in the bundle's Resources/SystemVar.ini (what
//               OpenToonz itself reads) → OpenToonz_stuff beside the .app → /Applications/OpenToonz/OpenToonz_stuff
//
// The official macOS 1.8 build is x86_64-only. On Apple Silicon it runs under Rosetta 2, and the FIRST
// launch makes Rosetta translate every bundled library before main() runs — measured 559 s on the
// operator's 8 GB M3 with no output at all, which is what looked like a "hang". Later launches reuse
// the translation cache. This report states that cost instead of hiding it.

import { readSync, closeSync } from 'node:fs';
import { existsSync, readFileSync, statSync, openSync } from '../artifact-read-tracker.js';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';

export type OpenToonzInstallState = 'AVAILABLE' | 'NOT_INSTALLED' | 'STUFF_MISSING' | 'ROSETTA_REQUIRED';
export type BinaryArch = 'x86_64' | 'arm64' | 'universal' | 'other';

export interface OpenToonzInstall {
  state: OpenToonzInstallState;
  ok: boolean;
  appPath: string | null;
  tcomposer: string | null;
  stuffDir: string | null;
  version: string | null;
  binaryArch: BinaryArch | null;
  needsRosetta: boolean;
  rosettaInstalled: boolean | null;
  source: 'env' | 'solomon-cache' | 'applications' | 'path' | null;
  reason: string;
  remediation: string;
  /** One-time cost a fresh install pays before its first frame (honest, measured). Null when not applicable. */
  firstRunNote: string | null;
}

export interface ResolverHost {
  platform: NodeJS.Platform;
  arch: string;
  home: string;
  exists: (path: string) => boolean;
  isDir: (path: string) => boolean;
  readText: (path: string) => string | null;
  /** First bytes of a file (Mach-O header sniff) or null. */
  readHead: (path: string, bytes: number) => Buffer | null;
}

const LIVE_HOST: ResolverHost = {
  platform: process.platform,
  arch: process.arch,
  home: homedir(),
  exists: (p) => existsSync(p),
  isDir: (p) => { try { return statSync(p).isDirectory(); } catch { return false; } },
  readText: (p) => { try { return readFileSync(p, 'utf8'); } catch { return null; } },
  readHead: (p, n) => {
    let fd: number | null = null;
    try {
      fd = openSync(p, 'r');
      const buf = Buffer.alloc(n);
      const read = readSync(fd, buf, 0, n, 0);
      return buf.subarray(0, read);
    } catch { return null; } finally { if (fd !== null) try { closeSync(fd); } catch { /* ignore */ } }
  },
};

export const ROSETTA_RUNTIME_PATH = '/Library/Apple/usr/share/rosetta/rosetta';
const REMEDIATION_INSTALL = 'Install OpenToonz 1.8 (Modified BSD — github.com/opentoonz/opentoonz/releases) and set SOLOMON_OPENTOONZ_APP to its OpenToonz.app (and SOLOMON_OPENTOONZ_STUFF to its OpenToonz_stuff folder if it is not next to the app). Solomon never downloads or installs it on its own.';

/** Mach-O / fat header sniff. Anything that is not Mach-O (ELF, PE) is 'other' — native to its OS. */
export function sniffBinaryArch(head: Buffer | null): BinaryArch | null {
  if (!head || head.length < 8) return null;
  const le = head.readUInt32LE(0);
  if (le === 0xfeedfacf || le === 0xfeedface) {
    const cpu = head.readUInt32LE(4);
    if (cpu === 0x01000007 || cpu === 0x00000007) return 'x86_64';
    if (cpu === 0x0100000c || cpu === 0x0000000c) return 'arm64';
    return 'other';
  }
  const be = head.readUInt32BE(0);
  if (be === 0xcafebabe || be === 0xcafebabf) return 'universal';
  return 'other';
}

function tcomposerIn(candidate: string, host: ResolverHost): { appPath: string | null; tcomposer: string } | null {
  const c = candidate.replace(/\/+$/, '');
  if (!c) return null;
  if (c.endsWith('.app') && host.exists(join(c, 'Contents', 'MacOS', 'tcomposer'))) return { appPath: c, tcomposer: join(c, 'Contents', 'MacOS', 'tcomposer') };
  if (host.isDir(c) && host.exists(join(c, 'tcomposer'))) {
    const app = basename(dirname(c)) === 'Contents' && dirname(dirname(c)).endsWith('.app') ? dirname(dirname(c)) : null;
    return { appPath: app, tcomposer: join(c, 'tcomposer') };
  }
  if (basename(c).startsWith('tcomposer') && host.exists(c) && !host.isDir(c)) {
    const macos = dirname(c);
    const app = basename(dirname(macos)) === 'Contents' && dirname(dirname(macos)).endsWith('.app') ? dirname(dirname(macos)) : null;
    return { appPath: app, tcomposer: c };
  }
  return null;
}

function stuffIsValid(dir: string, host: ResolverHost): boolean {
  return host.isDir(dir) && host.isDir(join(dir, 'config')) && host.isDir(join(dir, 'profiles'));
}

/** TOONZROOT="…" from the bundle's SystemVar.ini (the file OpenToonz itself reads), or null. */
export function stuffFromSystemVar(text: string | null): string | null {
  if (!text) return null;
  const m = /^\s*(?:TOONZROOT|OPENTOONZROOT)\s*=\s*"?([^"\r\n]+)"?\s*$/m.exec(text);
  return m ? m[1].trim() : null;
}

function bundleVersion(appPath: string | null, host: ResolverHost): string | null {
  if (!appPath) return null;
  const plist = host.readText(join(appPath, 'Contents', 'Info.plist'));
  const m = plist && /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/.exec(plist);
  if (m) return m[1].trim();
  const source = host.readText(join(dirname(appPath), 'SOURCE.txt'));
  const v = source && /^version=(.+)$/m.exec(source);
  return v ? v[1].trim() : null;
}

/** Locate OpenToonz and decide, honestly, whether this host can render with it. Pure over `host`. */
export function resolveOpenToonz(env: NodeJS.ProcessEnv = process.env, host: ResolverHost = LIVE_HOST): OpenToonzInstall {
  const cacheApp = join(host.home, 'Library', 'Caches', 'Solomon', 'upstream-tools', 'opentoonz', 'OpenToonz.app');
  const candidates: Array<[OpenToonzInstall['source'], string]> = [];
  const override = String(env.SOLOMON_OPENTOONZ_APP ?? '').trim();
  if (override) candidates.push(['env', override]);
  if (host.platform === 'darwin') candidates.push(['solomon-cache', cacheApp], ['applications', '/Applications/OpenToonz.app']);
  for (const entry of String(env.PATH ?? '').split(delimiter).filter(Boolean)) candidates.push(['path', join(entry, host.platform === 'win32' ? 'tcomposer.exe' : 'tcomposer')]);

  let found: { appPath: string | null; tcomposer: string } | null = null;
  let source: OpenToonzInstall['source'] = null;
  for (const [src, candidate] of candidates) {
    found = tcomposerIn(candidate, host);
    if (found) { source = src; break; }
    if (src === 'env') break; // an explicit override that does not resolve is reported, never silently replaced
  }
  const base = { appPath: null, tcomposer: null, stuffDir: null, version: null, binaryArch: null, needsRosetta: false, rosettaInstalled: null, source, firstRunNote: null };
  if (!found) {
    const reason = override
      ? `SOLOMON_OPENTOONZ_APP is set to ${override}, but no tcomposer was found there.`
      : 'OpenToonz is not installed: no tcomposer in the Solomon upstream-tools cache, /Applications/OpenToonz.app or PATH.';
    return { ...base, state: 'NOT_INSTALLED', ok: false, reason, remediation: REMEDIATION_INSTALL };
  }

  const version = bundleVersion(found.appPath, host);
  const binaryArch = sniffBinaryArch(host.readHead(found.tcomposer, 8));
  const appleSilicon = host.platform === 'darwin' && host.arch === 'arm64';
  const needsRosetta = appleSilicon && binaryArch === 'x86_64';
  const rosettaInstalled = host.platform === 'darwin' ? host.exists(ROSETTA_RUNTIME_PATH) : null;
  const firstRunNote = needsRosetta
    ? 'This OpenToonz build is x86_64-only, so on Apple Silicon it runs under Rosetta 2. The first launch translates every bundled library before any output (measured 559 s on an 8 GB M3); later launches reuse the cache and start in about 15–20 s.'
    : null;

  const stuffCandidates = [
    String(env.SOLOMON_OPENTOONZ_STUFF ?? '').trim(),
    found.appPath ? stuffFromSystemVar(host.readText(join(found.appPath, 'Contents', 'Resources', 'SystemVar.ini'))) ?? '' : '',
    found.appPath ? join(dirname(found.appPath), 'OpenToonz_stuff') : '',
    host.platform === 'darwin' ? '/Applications/OpenToonz/OpenToonz_stuff' : '',
    host.platform === 'linux' ? join(host.home, '.config', 'OpenToonz', 'stuff') : '',
  ].filter(Boolean);
  const stuffDir = stuffCandidates.find((dir) => stuffIsValid(dir, host)) ?? null;
  const located = { ...base, appPath: found.appPath, tcomposer: found.tcomposer, stuffDir, version, binaryArch, needsRosetta, rosettaInstalled, firstRunNote };

  if (!stuffDir) {
    return { ...located, state: 'STUFF_MISSING', ok: false,
      reason: `Found tcomposer at ${found.tcomposer}, but not its OpenToonz_stuff folder (needs config/ and profiles/). Tried: ${stuffCandidates.join(', ') || 'nothing configured'}.`,
      remediation: 'Set SOLOMON_OPENTOONZ_STUFF to the OpenToonz_stuff folder that shipped with this OpenToonz.' };
  }
  if (needsRosetta && !rosettaInstalled) {
    return { ...located, state: 'ROSETTA_REQUIRED', ok: false,
      reason: 'This OpenToonz build is x86_64-only and Rosetta 2 is not installed, so it cannot run on this Apple Silicon Mac.',
      remediation: 'Install Rosetta 2 (softwareupdate --install-rosetta) — the operator runs this, Solomon does not change system software.' };
  }
  return { ...located, state: 'AVAILABLE', ok: true,
    reason: `OpenToonz ${version ?? '(version unknown)'} tcomposer found (${binaryArch ?? 'unknown arch'}${needsRosetta ? ' via Rosetta 2' : ''}). A render is still proven only by the frames it writes.`,
    remediation: '' };
}
