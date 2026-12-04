// ENV BOOTSTRAP — load every config file, and say which ones loaded.
//
// This repository has TWO .env files and they are disjoint:
//
//   /.env         SOLOMON_CONNECTORS, SOLOMON_EXECUTION_MODE, SOLOMON_PROVIDER
//   /server/.env  SOLOMON_SEARXNG_PORT, STRIPE_SECRET_KEY, CJ_ACCESS_TOKEN
//
// `import 'dotenv/config'` resolves .env against the WORKING DIRECTORY, and the
// server runs from server/. So it has been loading server/.env and never the
// root one — verified by running a process exactly as the dev script does. Half
// the configuration was silently absent.
//
// ── WHY THE SILENCE IS THE REAL BUG ──────────────────────────────────────────
//
// Today the missing values happen to be harmless: SOLOMON_PROVIDER is "local",
// which is also the default, and both provider API keys are empty. Nothing was
// broken. But nothing SAID anything either, and the next variable added to the
// root file would be just as silently ignored — discovered eventually as a
// feature that "doesn't work" with no indication why.
//
// So this loads both, and reports what it loaded from where. A configuration
// system that cannot tell you what it read is a configuration system you cannot
// trust when something is wrong.
//
// ── PRECEDENCE, AND WHY NOTHING IS OVERWRITTEN ───────────────────────────────
//
//   already in process.env  >  server/.env  >  repo-root .env
//
// The more specific file wins, and a variable exported in the shell beats both,
// so a deliberate one-off override on the command line is never quietly replaced
// by a file. dotenv's own default is the same: it never overwrites an existing
// value. Load order therefore decides precedence, and the most specific is
// loaded first.
//
// ── WHICH FILES, IN WHICH MODE (contract C8) ─────────────────────────────────
//
// DESKTOP / PACKAGED runtime — the Electron shell (desktop:run and the packaged
// app) spawns the bundled server with SOLOMON_PACKAGED_RUNTIME=1,
// SOLOMON_ENV_PATH=<userData>/runtime/.env and --env-file=<that same file>. The
// ONLY config file in that mode is SOLOMON_ENV_PATH (plus the Settings ->
// Connectors vault, which is not a .env). Nothing is found by walking up from the
// bundle: from desktop/build/runtime/server (or a desktop/dist payload inside a
// checkout) the nearest package.json is the REPO root, and the old walk then took
// the clone's PARENT directory as "repoRoot" — so a packaged proof silently merged
// the developer's repo .env, and a user who cloned into ~ had an unrelated ~/.env
// loaded into Solomon. SOLOMON_ENV_PATH set on its own (proof scripts that point
// the server at a hermetic runtime) selects the same mode.
//
// SERVER DEV / START — `npm --prefix server run dev|start` has neither variable:
// server/.env, then the repo-root .env, found by walking up from this file — but
// never above the repository: the walk stops at the directory holding .git, and a
// missing repo-level package.json means "no repo-root file", never "use the parent
// directory".

import { existsSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config as dotenvConfig } from 'dotenv';

export interface EnvFileLoad {
  path: string;
  loaded: boolean;
  /** Names only. Values are never logged — several of these are secrets. */
  keys: string[];
  reason: string;
}

export type EnvLoadMode = 'runtime-env-path' | 'server-dev';

export interface EnvBootstrapReport {
  /** Which rule chose the candidate files (see "WHICH FILES, IN WHICH MODE"). */
  mode: EnvLoadMode;
  files: EnvFileLoad[];
  /** Keys present in a lower-precedence file that a higher one already set. */
  shadowed: string[];
  summary: string;
}

/** The desktop/packaged rule applies when the shell said so, or when an explicit runtime .env is named. */
export function envLoadMode(env: NodeJS.ProcessEnv = process.env): EnvLoadMode {
  const packaged = String(env.SOLOMON_PACKAGED_RUNTIME ?? '').trim() === '1';
  const envPath = String(env.SOLOMON_ENV_PATH ?? '').trim();
  return packaged || envPath ? 'runtime-env-path' : 'server-dev';
}

/**
 * The candidate .env files, most specific first. Pure over (startDir, env) apart from
 * existsSync, so the scope rules can be proven against temp directories.
 */
export function envFileCandidates(startDir: string, env: NodeJS.ProcessEnv = process.env): { mode: EnvLoadMode; candidates: string[]; note?: string } {
  const mode = envLoadMode(env);
  if (mode === 'runtime-env-path') {
    const envPath = String(env.SOLOMON_ENV_PATH ?? '').trim();
    if (!envPath) {
      return { mode, candidates: [], note: 'SOLOMON_PACKAGED_RUNTIME=1 but SOLOMON_ENV_PATH is unset — no repository or parent-directory .env is read in the desktop/packaged runtime.' };
    }
    // A relative SOLOMON_ENV_PATH is anchored the way runtime-paths.getEnvPath() anchors it.
    const base = String(env.SOLOMON_RUNTIME_ROOT ?? '').trim() || process.cwd();
    return { mode, candidates: [isAbsolute(envPath) ? envPath : resolve(base, envPath)] };
  }
  const here = resolve(startDir);
  // The repository boundary: nothing above the directory holding .git is ever a candidate.
  const boundary = findUp(here, '.git');
  const serverRoot = findUp(here, 'package.json', boundary);
  if (!serverRoot) return { mode, candidates: [] };
  // The repo-root file is the one NEXT TO the server package — <repo>/server/package.json makes <repo>
  // the root — never "whatever package.json is further up". A bundle that finds the repository root
  // itself as its nearest package.json (desktop/build/runtime/server in a checkout, run without the
  // shell's variables) therefore reads <repo>/.env alone and never the clone's parent directory.
  const parent = dirname(serverRoot);
  const repoRoot = basename(serverRoot) === 'server'
    && parent !== serverRoot
    && serverRoot !== boundary
    && existsSync(join(parent, 'package.json'))
    ? parent
    : null;
  return { mode, candidates: repoRoot ? [join(serverRoot, '.env'), join(repoRoot, '.env')] : [join(serverRoot, '.env')] };
}

/**
 * Load every config file this server should read. Returns a report rather than
 * logging directly, so the caller decides where it goes and tests can assert on
 * it. `env` is the environment both consulted for the mode and populated
 * (process.env in production; a plain object in tests).
 */
export function loadEnvironment(startDir?: string, env: NodeJS.ProcessEnv = process.env): EnvBootstrapReport {
  // Anchored to THIS FILE, not to the working directory — that dependency on cwd
  // is the entire cause of the bug this module exists to fix.
  const here = startDir ?? dirname(fileURLToPath(import.meta.url));
  const { mode, candidates, note } = envFileCandidates(here, env);

  const files: EnvFileLoad[] = [];
  const seen = new Set<string>();
  const shadowed: string[] = [];

  for (const path of candidates) {
    if (!existsSync(path)) {
      files.push({ path, loaded: false, keys: [], reason: 'No file at this path.' });
      continue;
    }
    // Most specific FIRST: dotenv never overwrites an already-set variable, so
    // whatever loads first wins. In the desktop/packaged runtime --env-file has
    // usually applied this same file already; reading it again only reports it.
    const result = dotenvConfig({ path, override: false, processEnv: env as Record<string, string> });
    if (result.error) {
      files.push({ path, loaded: false, keys: [], reason: `Could not be read: ${result.error.message}` });
      continue;
    }
    const keys = Object.keys(result.parsed ?? {});
    for (const k of keys) {
      if (seen.has(k)) shadowed.push(k);
      seen.add(k);
    }
    files.push({
      path, loaded: true, keys,
      reason: `Loaded ${keys.length} variable(s).`,
    });
  }

  const loadedCount = files.filter((f) => f.loaded).length;
  const scope = mode === 'runtime-env-path'
    ? ' Desktop/packaged runtime: only SOLOMON_ENV_PATH is read (repository and parent-directory .env files are not).'
    : '';
  return {
    mode,
    files,
    shadowed: [...new Set(shadowed)],
    summary: (loadedCount === 0
      ? `No .env file was found. Every setting falls back to its built-in default.${note ? ` ${note}` : ''}`
      : `Loaded ${loadedCount} env file(s), ${seen.size} variable(s) total.${shadowed.length > 0 ? ` ${shadowed.length} key(s) appear in more than one file; the more specific file won.` : ''}`) + scope,
  };
}

/**
 * Walk upward for a marker file or directory. Bounded so a bad path cannot loop
 * forever, and never above `stopAt` (inclusive) when one is given — the repository
 * boundary, so nothing outside the clone is ever a candidate.
 */
function findUp(from: string, marker: string, stopAt?: string | null): string | null {
  let dir = resolve(from);
  const stop = stopAt ? resolve(stopAt) : null;
  for (let i = 0; i < 12; i += 1) {
    if (existsSync(join(dir, marker))) return dir;
    if (stop && dir === stop) break;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/** One-line-per-file report, for the boot log. Never prints a value. */
export function describeEnvLoad(report: EnvBootstrapReport): string[] {
  const lines = report.files.map((f) => `env: ${f.loaded ? 'loaded' : 'skipped'} ${f.path} — ${f.reason}`);
  if (report.mode === 'runtime-env-path') lines.push(`env: desktop/packaged runtime — only SOLOMON_ENV_PATH is read; no repository or parent-directory .env.${report.files.length === 0 ? ' (SOLOMON_ENV_PATH is unset.)' : ''}`);
  if (report.shadowed.length > 0) {
    lines.push(`env: ${report.shadowed.join(', ')} defined in more than one file; the more specific file won.`);
  }
  return lines;
}
