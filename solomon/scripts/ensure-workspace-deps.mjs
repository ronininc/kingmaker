#!/usr/bin/env node
/**
 * ensure-workspace-deps — install a workspace's dependencies from its lockfile only when needed.
 *
 *   node scripts/ensure-workspace-deps.mjs <server|app|path>
 *
 * Used by build:server / build:app instead of a bare `npm --prefix <ws> ci`, because `npm ci`:
 *   - deletes the CONTENTS of node_modules before installing. When node_modules is a symlink (the
 *     multi-worktree workflow links every worktree's server/app node_modules to the main checkout),
 *     that empties the shared target under every other checkout and running test suite;
 *   - re-downloads the whole workspace tree (~1.6 GB for server+app) on every build:all.
 *
 * Decision (see inspectWorkspaceDeps):
 *   - node_modules is a symlink to an existing dir -> never install (report whether the shared tree
 *     matches this checkout's lockfile; install in the checkout that owns it);
 *   - node_modules is a dangling symlink          -> refuse (exit 1);
 *   - node_modules missing / no hidden lockfile /
 *     installed tree differs from package-lock.json -> `npm ci --no-audit --no-fund`;
 *   - otherwise                                     -> already installed from this lockfile, skip.
 * SOLOMON_DEPS_FORCE_CI=1 forces `npm ci` for a real (non-symlinked) node_modules.
 * `npm ci` never rewrites package-lock.json, so neither path dirties the tree.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

/** Differences between the lockfile and the hidden lockfile npm wrote at install time. */
export function diffInstalledTree(lock, hidden, nodeModulesParent) {
  const want = lock?.packages ?? {};
  const have = hidden?.packages ?? {};
  const problems = [];
  for (const [key, meta] of Object.entries(want)) {
    if (!key || !key.startsWith('node_modules/')) continue; // root entry / workspace links
    const got = have[key];
    if (!got) {
      // Platform-mismatched optional packages are legitimately absent.
      if (meta.optional || meta.devOptional) continue;
      problems.push(`${key} missing`);
    } else if ((meta.version ?? null) !== (got.version ?? null)) {
      problems.push(`${key} ${got.version} installed, lock says ${meta.version}`);
    } else if (!existsSync(join(nodeModulesParent, key))) {
      problems.push(`${key} recorded but not on disk`);
    }
  }
  for (const key of Object.keys(have)) {
    if (key && !(key in want)) problems.push(`${key} extraneous`);
  }
  return problems;
}

/** Decide what to do for one workspace directory. Pure apart from reading the filesystem. */
export function inspectWorkspaceDeps(wsDir, env = process.env) {
  const lockPath = join(wsDir, 'package-lock.json');
  if (!existsSync(lockPath)) return { action: 'refuse', reason: `no package-lock.json in ${wsDir}` };
  const nm = join(wsDir, 'node_modules');
  let st = null;
  try { st = lstatSync(nm); } catch { st = null; }
  if (st?.isSymbolicLink()) {
    let target;
    try { target = realpathSync(nm); } catch {
      return { action: 'refuse', reason: `${nm} is a dangling symlink; fix or remove it (npm ci would replace it)` };
    }
    const hiddenPath = join(target, '.package-lock.json');
    const problems = existsSync(hiddenPath)
      ? diffInstalledTree(readJson(lockPath), readJson(hiddenPath), wsDir)
      : ['shared tree has no node_modules/.package-lock.json'];
    return { action: 'skip-symlink', target, problems, reason: `${nm} is a symlink to ${target}; npm ci would empty that shared tree` };
  }
  if (!st) return { action: 'ci', reason: 'node_modules missing' };
  if (!st.isDirectory()) return { action: 'refuse', reason: `${nm} exists but is not a directory` };
  if (env.SOLOMON_DEPS_FORCE_CI === '1') return { action: 'ci', reason: 'SOLOMON_DEPS_FORCE_CI=1' };
  const hiddenPath = join(nm, '.package-lock.json');
  if (!existsSync(hiddenPath)) return { action: 'ci', reason: 'node_modules has no hidden lockfile (not installed by npm from this lock)' };
  let problems;
  try {
    problems = diffInstalledTree(readJson(lockPath), readJson(hiddenPath), wsDir);
  } catch (error) {
    return { action: 'ci', reason: `unreadable lockfile state: ${error.message}` };
  }
  if (problems.length) return { action: 'ci', problems, reason: `installed tree differs from package-lock.json (${problems.length} difference(s))` };
  return { action: 'fresh', reason: 'node_modules already matches package-lock.json' };
}

function runNpmCi(wsDir) {
  const args = ['ci', '--no-audit', '--no-fund'];
  const execPath = process.env.npm_execpath;
  const r = execPath && /\.(c|m)?js$/.test(execPath)
    ? spawnSync(process.execPath, [execPath, ...args], { cwd: wsDir, stdio: 'inherit' })
    : spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, { cwd: wsDir, stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.error) throw r.error;
  return r.status ?? 1;
}

export function main(argv = process.argv.slice(2)) {
  const arg = argv[0];
  if (!arg) {
    console.error('usage: node scripts/ensure-workspace-deps.mjs <server|app|path>');
    return 2;
  }
  const wsDir = isAbsolute(arg) ? arg : resolve(REPO_ROOT, arg);
  const label = arg;
  const decision = inspectWorkspaceDeps(wsDir);
  const list = (problems) => problems.slice(0, 5).join('; ') + (problems.length > 5 ? `; +${problems.length - 5} more` : '');
  switch (decision.action) {
    case 'fresh':
      console.log(`[deps:${label}] ${decision.reason}; skipping npm ci`);
      return 0;
    case 'skip-symlink':
      console.log(`[deps:${label}] ${decision.reason}; not installing here`);
      if (decision.problems.length) {
        console.warn(`[deps:${label}] WARNING: the shared tree does not match this checkout's package-lock.json (${list(decision.problems)}). Run \`npm ci\` in the checkout that owns ${decision.target}, or replace the symlink with a real install.`);
      }
      return 0;
    case 'ci':
      console.log(`[deps:${label}] ${decision.reason}${decision.problems ? ` (${list(decision.problems)})` : ''}; running npm ci`);
      return runNpmCi(wsDir);
    default:
      console.error(`[deps:${label}] refusing: ${decision.reason}`);
      return 1;
  }
}

const invokedDirectly = (() => {
  try { return process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url; } catch { return false; }
})();
if (invokedDirectly) process.exit(main());
