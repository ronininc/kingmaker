// Unified CAD/render binary resolver for OpenSCAD / FreeCAD / Blender.
//
// WHY THIS EXISTS. Detection used to live in two divergent, hardcoded path lists
// (engine-installation.ts inventory + fabrication-toolchain.ts render lane) plus
// several bootstrap scripts. They disagreed, hardcoded stale bundle names like
// `OpenSCAD-2021.01.app`, and — fatally — used `existsSync` on the `.app` directory,
// which returns true for an EMPTY bundle whose real binary was never materialized
// (exactly the broken Homebrew `openscad 2021.01` cask on this host) and follows a
// dangling Caskroom symlink. This module is the single source of truth: it generates
// an ordered candidate list, resolves each `.app` to its INNER Mach-O binary and
// tests THAT file (so an empty bundle / dangling link is correctly NOT_FOUND), and —
// only when asked — probes a candidate for actual runnability, skipping present-but-
// dead binaries so a broken `/Applications` app can never shadow a working brew build.
//
// BLENDER is the exception: its candidate list comes from THE shared Blender resolver,
// blender-resolver.ts (blenderCandidates / resolveBlenderBin: override, fixed install locations,
// versioned `.app` bundles + Homebrew Caskroom with the highest version first, then PATH), so the
// fabrication lane, the Titan lanes, the worker, the media catalog and the engine inventory all
// look Blender up the same way. This module only adds, for Blender as for the other tools, the
// realpath de-dupe, the presence/probe states and the optional runnability probe: in presence
// mode the answer is exactly resolveBlenderBin(); in probe mode a present-but-dead binary is
// skipped for the NEXT one in the shared order.
//
// It intentionally imports nothing from fabrication-toolchain.ts (that module imports
// THIS one; the reverse would cycle). The toolchain injects its own runnable definition
// via `runner`; engine-installation.ts uses presence-only mode (no execution), honoring
// its "inventory never executes a dependency" contract.

import { spawnSync } from 'node:child_process';
import { closeSync, mkdirSync, unlinkSync } from 'node:fs';
import { existsSync, openSync, readdirSync, readFileSync, realpathSync } from './artifact-read-tracker.js';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { blenderCandidates } from './blender-resolver.js';

export type CadTool = 'openscad' | 'freecad' | 'blender';
export type CadBinaryState = 'AVAILABLE' | 'PRESENT_NOT_RUNNABLE' | 'PRESENT_UNPROBED' | 'NOT_FOUND';

// Structurally identical to fabrication-toolchain.ts's FabricationProbeRunner so the
// toolchain's injectable, test-seamable runner can drive this resolver unchanged.
export interface CadProbeInvocation {
  id: CadTool;
  executable: string;
  args: string[];
  timeoutMs: number;
  env: NodeJS.ProcessEnv;
}
export interface CadProbeOutcome {
  status: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  output: string;
  errorMessage?: string;
}
export type CadProbeRunner = (invocation: CadProbeInvocation) => CadProbeOutcome;

export interface CadBinaryResolution {
  tool: CadTool;
  /** The resolved inner Mach-O binary / wrapper that was (or would be) run. */
  path: string | null;
  state: CadBinaryState;
  /** Ordered, de-duped candidate binaries considered — evidence for the operator. */
  candidatesTried: string[];
  probe?: { ran: boolean; exit: number | null; timedOut: boolean; detail?: string };
  /** Diagnosis only — NEVER a gate. A quarantined/rejected present binary stays PRESENT_NOT_RUNNABLE. */
  gatekeeper?: { quarantined: boolean; spctlRejected: boolean };
  reason?: string;
}

interface CadToolConfig {
  /** Bare executable names on PATH / in brew bin, most-specific first. */
  names: string[];
  /** `.app` bundle name prefixes to glob in /Applications and ~/Applications. */
  appPrefixes: string[];
  /** Homebrew cask directory names under Caskroom. */
  caskNames: string[];
  /** Given an `.app` bundle path, the inner binary candidates (ordered) it may contain. */
  innerFromApp: (app: string) => string[];
  /** Fixed, unversioned `.app` bundles to try before globbing. */
  fixedApps: string[];
}

// NOTE: the build/bootstrap-time mirror of this CONFIG + candidate ordering lives in
// scripts/lib/cad-candidates.mjs (plain .mjs, presence-only) because those manifest scripts
// cannot import this compiled TS module. Keep the two in sync when adding paths/tools.
// Blender is not listed: its lookup is blender-resolver.ts (see the header).
const CONFIG: Record<Exclude<CadTool, 'blender'>, CadToolConfig> = {
  openscad: {
    names: ['openscad'],
    appPrefixes: ['OpenSCAD'],
    caskNames: ['openscad@snapshot', 'openscad'],
    innerFromApp: (app) => [path.join(app, 'Contents/MacOS/OpenSCAD')],
    fixedApps: ['/Applications/OpenSCAD.app'],
  },
  freecad: {
    names: ['freecadcmd', 'FreeCADCmd', 'freecad'],
    appPrefixes: ['FreeCAD'],
    caskNames: ['freecad'],
    innerFromApp: (app) => [
      path.join(app, 'Contents/Resources/bin/freecadcmd'),
      path.join(app, 'Contents/Resources/bin/FreeCADCmd'),
      path.join(app, 'Contents/MacOS/FreeCADCmd'),
      path.join(app, 'Contents/MacOS/FreeCAD'),
    ],
    fixedApps: ['/Applications/FreeCAD.app'],
  },
};

// Inventory is filesystem-only. An explicit prefix or PATH supports custom installs without running brew.
function resolveBrewPrefix(): string | null {
  const envPrefix = String(process.env.HOMEBREW_PREFIX ?? '').trim();
  if (envPrefix && existsSync(envPrefix)) return envPrefix;
  return ['/opt/homebrew', '/usr/local'].find((p) => existsSync(p)) ?? null;
}

function appsInDir(dir: string, prefixes: string[]): string[] {
  try {
    return readdirSync(dir)
      .filter((name) => name.endsWith('.app') && prefixes.some((p) => name.startsWith(p)))
      // Newest/highest-versioned bundle first (OpenSCAD-2026.06.12.app > OpenSCAD-2021.01.app).
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
      .map((name) => path.join(dir, name));
  } catch {
    return [];
  }
}

function caskApps(caskNames: string[], innerFromApp: CadToolConfig['innerFromApp']): string[] {
  const brewPrefix = resolveBrewPrefix();
  if (!brewPrefix) return [];
  const inner: string[] = [];
  for (const cask of caskNames) {
    const caskRoot = path.join(brewPrefix, 'Caskroom', cask);
    let versions: string[] = [];
    try {
      versions = readdirSync(caskRoot).filter((v) => !v.startsWith('.')).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    } catch { continue; }
    for (const version of versions) {
      const vdir = path.join(caskRoot, version);
      let bundles: string[] = [];
      try { bundles = readdirSync(vdir).filter((n) => n.endsWith('.app')).map((n) => path.join(vdir, n)); } catch { continue; }
      for (const app of bundles) inner.push(...innerFromApp(app));
    }
  }
  return inner;
}

// Build the ordered, concrete candidate BINARY paths (already resolved past .app bundles),
// highest-confidence first. Nothing here touches the filesystem for existence yet.
function orderedCandidates(tool: CadTool): string[] {
  // Blender: THE shared resolver's order (already existing files only; the first IS resolveBlenderBin()).
  if (tool === 'blender') return blenderCandidates(process.env);
  const cfg = CONFIG[tool];
  const out: string[] = [];

  // 1. Explicit operator override — first, but still probed when probing.
  const override = String(process.env[`SOLOMON_${tool.toUpperCase()}_BIN`] ?? '').trim();
  if (override) out.push(override);

  // 2. Brew bin symlinks (what `openscad@snapshot` etc. create).
  const brewPrefix = resolveBrewPrefix();
  if (brewPrefix) for (const name of cfg.names) out.push(path.join(brewPrefix, 'bin', name));

  // 3. Fixed unversioned app bundles → inner binary.
  for (const app of cfg.fixedApps) out.push(...cfg.innerFromApp(app));

  // 4. Versioned/renamed bundles in /Applications and ~/Applications (newest first).
  const appDirs = ['/Applications', path.join(homedir(), 'Applications')];
  for (const dir of appDirs) for (const app of appsInDir(dir, cfg.appPrefixes)) out.push(...cfg.innerFromApp(app));

  // 5. Homebrew Caskroom staged app bundles.
  out.push(...caskApps(cfg.caskNames, cfg.innerFromApp));

  // 6. MacPorts.
  for (const name of cfg.names) out.push(path.join('/opt/local/bin', name));

  // 7. PATH scan.
  const suffixes = process.platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : [''];
  for (const entry of String(process.env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
    for (const name of cfg.names) for (const s of suffixes) out.push(path.join(entry, `${name}${s}`));
  }
  return out;
}

// Keep only candidates whose INNER file actually exists (rejects empty .app bundles and
// dangling symlinks — existsSync returns false for a dangling link), de-duped by realpath
// so a bin symlink and its target collapse to one.
function existingUnique(candidates: string[]): string[] {
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const candidate of candidates) {
    if (!candidate || !existsSync(candidate)) continue;
    let real = candidate;
    try { real = realpathSync(candidate); } catch { /* keep literal on realpath failure */ }
    if (seen.has(real)) continue;
    seen.add(real);
    kept.push(candidate);
  }
  return kept;
}

function invocationEnv(tool: CadTool): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin',
    HOME: process.env.HOME || homedir(),
    TMPDIR: process.env.TMPDIR ?? '/tmp',
  };
  if (tool === 'openscad') { env.QT_QPA_PLATFORM = 'offscreen'; env.QT_OPENGL = 'software'; }
  return env;
}

const VERSION_MATCH: Record<CadTool, RegExp> = { openscad: /openscad/i, freecad: /freecad/i, blender: /blender/i };

// Self-contained anti-hang runner (FD-stdio to temp files + SIGKILL), so this module needs
// no import from fabrication-toolchain.ts. Mirrors that module's boundedSubprocess recipe:
// a grandchild holding an inherited PIPE can keep spawnSync blocked past its timeout, so we
// redirect to files (no pipe) and kill with SIGKILL, which a stuck process cannot ignore.
const defaultRunner: CadProbeRunner = ({ executable, args, timeoutMs, env }) => {
  const dir = tmpdir();
  const stamp = `${process.pid}-${realpathSafe(executable)}`.replace(/[^a-z0-9]+/gi, '-').slice(-80);
  const outPath = path.join(dir, `cad-probe-${stamp}.out`);
  const errPath = path.join(dir, `cad-probe-${stamp}.err`);
  let outFd: number | null = null;
  let errFd: number | null = null;
  try {
    mkdirSync(dir, { recursive: true });
    outFd = openSync(outPath, 'w');
    errFd = openSync(errPath, 'w');
    const run = spawnSync(executable, args, {
      timeout: timeoutMs,
      killSignal: 'SIGKILL',
      stdio: ['ignore', outFd, errFd],
      env,
    });
    const timedOut = run.error ? (run.error as NodeJS.ErrnoException).code === 'ETIMEDOUT' || run.signal === 'SIGKILL' : run.signal === 'SIGKILL';
    let output = '';
    try { output = `${readFileSync(outPath, 'utf8')}\n${readFileSync(errPath, 'utf8')}`.trim(); } catch { /* best effort */ }
    return {
      status: run.status ?? null,
      signal: (run.signal as NodeJS.Signals | null) ?? null,
      timedOut,
      output,
      ...(run.error ? { errorMessage: run.error.message } : {}),
    };
  } catch (error) {
    return { status: null, signal: null, timedOut: false, output: '', errorMessage: (error as Error)?.message };
  } finally {
    if (outFd !== null) try { closeSync(outFd); } catch { /* ignore */ }
    if (errFd !== null) try { closeSync(errFd); } catch { /* ignore */ }
    try { unlinkSync(outPath); } catch { /* ignore */ }
    try { unlinkSync(errPath); } catch { /* ignore */ }
  }
};

function realpathSafe(p: string): string {
  try { return realpathSync(p); } catch { return p; }
}

// Non-fatal Gatekeeper/quarantine diagnosis for a PRESENT-but-unrunnable binary. Read-only:
// never de-quarantines or re-signs (those are privileged operator actions).
function gatekeeperDiagnosis(binaryPath: string): { quarantined: boolean; spctlRejected: boolean } {
  let quarantined = false;
  let spctlRejected = false;
  try {
    const q = spawnSync('xattr', ['-p', 'com.apple.quarantine', binaryPath], { encoding: 'utf8', timeout: 3000 });
    quarantined = q.status === 0 && String(q.stdout ?? '').trim().length > 0;
  } catch { /* xattr absent */ }
  // spctl assesses the enclosing .app bundle, not the inner Mach-O.
  const appMatch = binaryPath.match(/^(.*\.app)\//);
  const assessTarget = appMatch ? appMatch[1] : binaryPath;
  try {
    const s = spawnSync('spctl', ['-a', '-t', 'exec', '-vvv', assessTarget], { encoding: 'utf8', timeout: 4000 });
    spctlRejected = s.status !== 0;
  } catch { /* spctl absent */ }
  return { quarantined, spctlRejected };
}

/**
 * Resolve a CAD tool's binary.
 *
 * `probe` defaults to FALSE (presence-only) so the engine inventory keeps its
 * "never executes a dependency" contract. The render lane passes `probe: true`
 * (and its own `runner`) so a present-but-dead binary is skipped in favor of a
 * runnable one, and so the executability test seam still drives every probe.
 */
export function resolveCadBinary(
  tool: CadTool,
  opts: { probe?: boolean; runner?: CadProbeRunner; diagnoseGatekeeper?: boolean } = {},
): CadBinaryResolution {
  const candidatesTried = existingUnique(orderedCandidates(tool));

  if (candidatesTried.length === 0) {
    return { tool, path: null, state: 'NOT_FOUND', candidatesTried, reason: `${tool.toUpperCase()}_NOT_FOUND` };
  }

  if (!opts.probe) {
    return { tool, path: candidatesTried[0], state: 'PRESENT_UNPROBED', candidatesTried };
  }

  const runner = opts.runner ?? defaultRunner;
  let lastNotRunnable: CadBinaryResolution | null = null;
  for (const candidate of candidatesTried) {
    const outcome = runner({ id: tool, executable: candidate, args: ['--version'], timeoutMs: tool === 'freecad' ? 8000 : 5000, env: invocationEnv(tool) });
    const runnable = outcome.status === 0 && VERSION_MATCH[tool].test(outcome.output);
    if (runnable) {
      return {
        tool, path: candidate, state: 'AVAILABLE', candidatesTried,
        probe: { ran: true, exit: outcome.status, timedOut: outcome.timedOut },
      };
    }
    const detail = outcome.timedOut
      ? `${tool.toUpperCase()}_PROBE_TIMED_OUT (present but did not return headlessly; host likely lacks a GL/display context)`
      : `${tool.toUpperCase()}_PROBE_FAILED: ${(outcome.output || outcome.errorMessage || `EXIT_${outcome.status}`).slice(0, 300)}`;
    lastNotRunnable = {
      tool, path: candidate, state: 'PRESENT_NOT_RUNNABLE', candidatesTried,
      probe: { ran: true, exit: outcome.status, timedOut: outcome.timedOut, detail },
      // Gatekeeper diagnosis runs real xattr/spctl subprocesses — opt-in only, for a
      // diagnostic surface that wants to explain WHY a present binary won't run. The
      // render/probe hot path (and the injectable test seam) never pays for it.
      ...(opts.diagnoseGatekeeper ? { gatekeeper: gatekeeperDiagnosis(candidate) } : {}),
      reason: detail,
    };
    // Keep going — a broken /Applications app must not shadow a working brew bin.
  }
  return lastNotRunnable ?? { tool, path: candidatesTried[0], state: 'PRESENT_NOT_RUNNABLE', candidatesTried };
}
