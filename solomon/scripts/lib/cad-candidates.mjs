// Build/bootstrap-time mirror of the ordered CAD binary candidate paths defined in
// server/src/runtime/cad-binary-resolver.ts (the canonical RUNTIME resolver). These plain
// .mjs build/manifest scripts cannot import the compiled TS resolver, so this file duplicates
// ONLY the ordered candidate PATHS in presence-only mode (no runnable probe, no Gatekeeper
// diagnosis — build scripts just record what is installed). KEEP IN SYNC with the CONFIG and
// candidate ordering in cad-binary-resolver.ts. Fixes the previous stale, divergent per-script
// lists that missed the notarized snapshot, versioned/renamed .app bundles, ~/Applications,
// the Homebrew Caskroom, and brew --prefix. (At RUNTIME the Blender order is
// server/src/runtime/blender-resolver.ts, which cad-binary-resolver.ts delegates to; this
// build-time mirror only records presence and was not changed with it.)

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

function brewPrefix() {
  try {
    const prefix = execFileSync('brew', ['--prefix'], { encoding: 'utf8', timeout: 4000 }).trim();
    if (prefix && existsSync(prefix)) return prefix;
  } catch { /* brew absent */ }
  const env = String(process.env.HOMEBREW_PREFIX ?? '').trim();
  if (env && existsSync(env)) return env;
  return ['/opt/homebrew', '/usr/local'].find((p) => existsSync(p)) ?? null;
}

const CONFIG = {
  openscad: {
    names: ['openscad'], appPrefixes: ['OpenSCAD'], casks: ['openscad@snapshot', 'openscad'],
    fixedApps: ['/Applications/OpenSCAD.app'],
    inner: (app) => [path.join(app, 'Contents/MacOS/OpenSCAD')],
  },
  freecad: {
    names: ['freecadcmd', 'FreeCADCmd', 'freecad'], appPrefixes: ['FreeCAD'], casks: ['freecad'],
    fixedApps: ['/Applications/FreeCAD.app'],
    inner: (app) => [
      path.join(app, 'Contents/Resources/bin/freecadcmd'), path.join(app, 'Contents/Resources/bin/FreeCADCmd'),
      path.join(app, 'Contents/MacOS/FreeCADCmd'), path.join(app, 'Contents/MacOS/FreeCAD'),
    ],
  },
  blender: {
    names: ['blender'], appPrefixes: ['Blender'], casks: ['blender'],
    fixedApps: ['/Applications/Blender.app'],
    inner: (app) => [path.join(app, 'Contents/MacOS/Blender'), path.join(app, 'Contents/MacOS/blender')],
  },
};

function appsIn(dir, prefixes) {
  try {
    return readdirSync(dir)
      .filter((name) => name.endsWith('.app') && prefixes.some((p) => name.startsWith(p)))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
      .map((name) => path.join(dir, name));
  } catch { return []; }
}

/** Ordered candidate binary paths for a CAD tool, highest-confidence first. */
export function cadCandidates(tool) {
  const cfg = CONFIG[tool];
  if (!cfg) throw new Error(`Unknown CAD tool: ${tool}`);
  const prefix = brewPrefix();
  const out = [];
  const override = String(process.env[`SOLOMON_${tool.toUpperCase()}_BIN`] ?? '').trim();
  if (override) out.push(override);
  if (prefix) for (const name of cfg.names) out.push(path.join(prefix, 'bin', name));
  for (const app of cfg.fixedApps) out.push(...cfg.inner(app));
  for (const dir of ['/Applications', path.join(homedir(), 'Applications')]) {
    for (const app of appsIn(dir, cfg.appPrefixes)) out.push(...cfg.inner(app));
  }
  if (prefix) {
    for (const cask of cfg.casks) {
      const caskRoot = path.join(prefix, 'Caskroom', cask);
      let versions = [];
      try { versions = readdirSync(caskRoot).filter((v) => !v.startsWith('.')).sort((a, b) => b.localeCompare(a, undefined, { numeric: true })); } catch { continue; }
      for (const version of versions) {
        let bundles = [];
        try { bundles = readdirSync(path.join(caskRoot, version)).filter((n) => n.endsWith('.app')).map((n) => path.join(caskRoot, version, n)); } catch { continue; }
        for (const app of bundles) out.push(...cfg.inner(app));
      }
    }
  }
  for (const name of cfg.names) out.push(path.join('/opt/local/bin', name));
  for (const entry of String(process.env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
    for (const name of cfg.names) out.push(path.join(entry, name));
  }
  return out;
}

/** First candidate whose inner binary exists (rejects empty bundles / dangling symlinks). */
export function resolveCad(tool) {
  return cadCandidates(tool).find((candidate) => candidate && existsSync(candidate)) ?? null;
}
