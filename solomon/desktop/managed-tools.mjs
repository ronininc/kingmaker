// MANAGED OPEN-SOURCE TOOLS — Ollama, Blender, Godot, OpenSCAD, FreeCAD installed by the first-run installer
// WITHOUT admin rights into ~/Library/Application Support/Solomon/tools/<name>/<version>/.
//
//   • Downloaded from the publisher's official release URL (enforced by desktop/node-installer.mjs), verified
//     against the publisher's published checksum, then unpacked here. Nothing is bundled in Solomon.
//   • A SYSTEM install always wins: managedToolEnv() only points Solomon's resolvers (the SOLOMON_<TOOL>_BIN
//     overrides the server already honours) at a managed copy when no system copy exists.
//   • The quarantine attribute is removed ONLY from a path this module installed AND verified itself
//     (registered in registry.json with verified:true, inside the tools root). Never anything else.
//   • Never deletes: a version dir that already exists is renamed aside before a reinstall.
import { spawn as nodeSpawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join, resolve, sep } from 'node:path';

export const TOOLS = Object.freeze({
  ollama: { env: 'SOLOMON_OLLAMA_BIN', names: ['ollama'], apps: ['/Applications/Ollama.app/Contents/Resources/ollama'] },
  blender: { env: 'SOLOMON_BLENDER_BIN', names: ['blender'], apps: ['/Applications/Blender.app/Contents/MacOS/Blender'] },
  godot: { env: 'SOLOMON_GODOT_BIN', names: ['godot', 'godot4'], apps: ['/Applications/Godot.app/Contents/MacOS/Godot'] },
  openscad: { env: 'SOLOMON_OPENSCAD_BIN', names: ['openscad'], apps: ['/Applications/OpenSCAD.app/Contents/MacOS/OpenSCAD'] },
  freecad: { env: 'SOLOMON_FREECAD_BIN', names: ['freecadcmd', 'FreeCADCmd'], apps: ['/Applications/FreeCAD.app/Contents/Resources/bin/freecadcmd', '/Applications/FreeCAD.app/Contents/MacOS/FreeCAD'] },
});

export function managedToolsRoot(env = process.env, home = env.HOME ?? homedir(), platform = process.platform) {
  if (env.SOLOMON_TOOLS_ROOT) return resolve(env.SOLOMON_TOOLS_ROOT);
  // Linux keeps per-user programs under the XDG data dir, not a macOS Library path.
  if (platform === 'linux') return resolve(env.XDG_DATA_HOME || join(home, '.local', 'share'), 'solomon', 'tools');
  return resolve(join(home, 'Library', 'Application Support', 'Solomon', 'tools'));
}
const registryFile = (root) => join(root, 'registry.json');
export function readRegistry(root) {
  try { const r = JSON.parse(readFileSync(registryFile(root), 'utf8')); if (r && r.tools) return r; } catch { /* none yet */ }
  return { version: 1, tools: {} };
}
export function registerTool(root, tool, entry) {
  const reg = readRegistry(root);
  reg.tools[tool] = { ...entry, installedAt: new Date().toISOString() };
  mkdirSync(root, { recursive: true });
  writeFileSync(registryFile(root), `${JSON.stringify(reg, null, 2)}\n`, 'utf8');
  return reg;
}
const inside = (root, p) => { const r = resolve(root) + sep; return resolve(p).startsWith(r); };

/** A system (non-managed) install of `tool`, or null. Brew bins, /Applications + ~/Applications, then PATH. */
export function findSystemTool(tool, { env = process.env, home = env.HOME ?? homedir(), exists = existsSync, root = managedToolsRoot(env, home) } = {}) {
  const t = TOOLS[tool];
  if (!t) return null;
  const cands = [
    ...t.apps, ...t.apps.map((a) => a.replace(/^\/Applications\//, `${home}/Applications/`)),
    ...['/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin'].flatMap((d) => t.names.map((n) => join(d, n))),
    ...String(env.PATH ?? '').split(delimiter).filter(Boolean).flatMap((d) => t.names.map((n) => join(d, n))),
  ];
  return cands.find((c) => !inside(root, c) && exists(c)) ?? null;
}

/** Where Solomon should run `tool` from: the system copy first, else a managed copy, else nothing. */
export function resolveTool(tool, opts = {}) {
  const sys = findSystemTool(tool, opts);
  if (sys) return { path: sys, source: 'system' };
  const root = opts.root ?? managedToolsRoot(opts.env, opts.home);
  const entry = readRegistry(root).tools[tool];
  const exists = opts.exists ?? existsSync;
  if (entry?.binary && inside(root, entry.binary) && exists(entry.binary)) return { path: entry.binary, source: 'managed', version: entry.version, verified: entry.verified === true };
  return { path: null, source: null };
}

/** Env overrides for the backend: ONLY for tools with no system install, no explicit override, and a managed copy. */
export function managedToolEnv({ env = process.env, ...opts } = {}) {
  const out = {};
  for (const [tool, t] of Object.entries(TOOLS)) {
    if (String(env[t.env] ?? '').trim()) continue; // the operator's explicit override wins
    const r = resolveTool(tool, { env, ...opts });
    if (r.source === 'managed') out[t.env] = r.path;
  }
  return out;
}

function defaultRun(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8' });
  return { code: r.status ?? 1, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() };
}

/**
 * Unpack a verified archive into <root>/<tool>/<version>/ with no admin rights.
 *   dmg → hdiutil attach -readonly -nobrowse, ditto the .app out, detach
 *   zip → ditto -x -k        tgz → tar xzf
 * Returns { ok, dir, binary } — `binary` is the executable resolved from `binaryRel` (or found by name).
 */
export function installArchive({ root, tool, version, archive, format, app, binaryRel, binaryName, run = defaultRun }) {
  const dir = join(root, tool, version);
  if (existsSync(dir)) renameSync(dir, `${dir}.replaced-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  if (format === 'dmg') {
    const mnt = mkdtempSync(join(root, `.mnt-${tool}-`));
    const att = run('hdiutil', ['attach', '-nobrowse', '-readonly', '-noautoopen', '-mountpoint', mnt, archive]);
    if (att.code !== 0) return { ok: false, reason: `could not mount the disk image: ${att.out.slice(0, 160)}` };
    try {
      const appName = app ?? readdirSync(mnt).find((n) => n.endsWith('.app'));
      if (!appName) return { ok: false, reason: 'no .app inside the disk image' };
      const cp = run('ditto', [join(mnt, appName), join(dir, appName)]);
      if (cp.code !== 0) return { ok: false, reason: `copy failed: ${cp.out.slice(0, 160)}` };
    } finally {
      run('hdiutil', ['detach', mnt, '-quiet']);
      try { rmdirSync(mnt); } catch { /* an empty mount point only */ }
    }
  } else if (format === 'zip') {
    const x = run('ditto', ['-x', '-k', archive, dir]);
    if (x.code !== 0) return { ok: false, reason: `unzip failed: ${x.out.slice(0, 160)}` };
  } else if (format === 'tgz') {
    const x = run('tar', ['xzf', archive, '-C', dir]);
    if (x.code !== 0) return { ok: false, reason: `untar failed: ${x.out.slice(0, 160)}` };
  } else {
    return { ok: false, reason: `unknown archive format ${format}` };
  }
  const binary = binaryRel ? join(dir, binaryRel) : findExecutable(dir, binaryName ?? tool, 4);
  if (!binary || !existsSync(binary)) return { ok: false, reason: `installed, but ${binaryRel ?? binaryName ?? tool} was not found inside it` };
  return { ok: true, dir, binary };
}

function findExecutable(dir, name, depth) {
  if (depth < 0) return null;
  let entries = [];
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return null; }
  for (const e of entries) if (e.isFile() && e.name === name) { try { if (statSync(join(dir, e.name)).mode & 0o111) return join(dir, e.name); } catch { /* skip */ } }
  for (const e of entries) if (e.isDirectory()) { const f = findExecutable(join(dir, e.name), name, depth - 1); if (f) return f; }
  return null;
}

/** Remove com.apple.quarantine ONLY from paths we installed and verified ourselves. Returns what was touched. */
export function stripQuarantineOwned({ root, paths, run = defaultRun }) {
  const reg = readRegistry(root);
  const owned = Object.values(reg.tools).filter((e) => e.verified === true && e.dir && inside(root, e.dir)).map((e) => resolve(e.dir));
  const touched = [];
  const refused = [];
  for (const p of paths) {
    const rp = resolve(p);
    const ok = inside(root, rp) && owned.some((d) => rp === d || rp.startsWith(d + sep));
    if (!ok) { refused.push(rp); continue; }
    run('xattr', ['-dr', 'com.apple.quarantine', rp]);
    touched.push(rp);
  }
  return { touched, refused };
}

/**
 * Serve a MANAGED Ollama (only when nothing answers on the endpoint). Readiness is taken from the server's
 * own "Listening on" log line — an event, not a poll. Returns { ok, source, child? }.
 */
export async function ensureOllamaServing({ binary, endpoint = 'http://127.0.0.1:11434', fetchImpl = globalThis.fetch, spawnImpl = nodeSpawn, env = process.env, readyTimeoutMs = 30_000 } = {}) {
  try { const r = await fetchImpl(`${endpoint}/api/version`, { signal: AbortSignal.timeout(2_000) }); if (r.ok) return { ok: true, source: 'already-running' }; } catch { /* not running */ }
  if (!binary || !existsSync(binary)) return { ok: false, reason: 'no Ollama binary' };
  const host = new URL(endpoint).host;
  const child = spawnImpl(binary, ['serve'], { env: { ...env, OLLAMA_HOST: host }, stdio: ['ignore', 'pipe', 'pipe'], detached: false });
  return new Promise((resolveP) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; clearTimeout(timer); resolveP(v); } };
    const timer = setTimeout(() => finish({ ok: false, reason: `ollama serve did not report listening within ${readyTimeoutMs / 1000}s`, child }), readyTimeoutMs);
    timer.unref?.();
    const onData = (d) => { if (/Listening on/i.test(String(d))) finish({ ok: true, source: 'managed', child }); };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.once('error', (e) => finish({ ok: false, reason: String(e?.message ?? e) }));
    child.once('exit', (c) => finish({ ok: false, reason: `ollama serve exited ${c}` }));
  });
}
