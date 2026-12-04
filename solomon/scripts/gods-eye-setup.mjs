#!/usr/bin/env node
// Build the God's Eye console Solomon drives: clone the pinned MIT upstream, apply Solomon's patch
// (keyless mode + the Solomon bridge + the spatial camera registry), install. Idempotent; an install
// carrying an older Solomon patch is brought up to the current one (see syncSolomonPatch).
// Target: SOLOMON_GODS_EYE_APP_ROOT, else the older SOLOMON_GODS_EYE_ROOT, else
// ~/Library/Caches/Solomon/upstream-tools/gods-eye-full — the same root the backend checks (server/src/runtime/gods-eye-install.ts). Code is MIT; bundled/fetched DATA
// keeps its own terms (see the upstream LICENSE note — TeleGeography cables are CC BY-NC-SA).
//   npm run solomon:gods-eye-setup
// The app runs this same script from the God's Eye pane ("Set up God's Eye") and reads the
// `[gods-eye-setup] <phase>: …` lines as progress.
//
// The upstream devDependencies include puppeteer, whose postinstall downloads Chrome (~150 MB+).
// God's Eye never needs it to run, so the install skips it (PUPPETEER_SKIP_DOWNLOAD=1).
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnNpmSync, describeSpawnFailure } from './lib/npm-command.mjs';

const REPO = 'https://github.com/bilawalsidhu/gods-eye-view.git';
const PIN = '880a672b5e16ad3e41d318801d3a5203f9201923';
// The upstream package.json "engines" at PIN.
const ENGINES = '>=24.14.0 <25 || >=26 <27';
const root = (process.env.SOLOMON_GODS_EYE_APP_ROOT || '').trim()
  || (process.env.SOLOMON_GODS_EYE_ROOT || '').trim()
  || join(homedir(), 'Library', 'Caches', 'Solomon', 'upstream-tools', 'gods-eye-full');
const patch = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'gods-eye', 'solomon-gods-eye.patch');
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: 'inherit' });
const step = (phase, text) => console.log(`[gods-eye-setup] ${phase}: ${text}`);

/** True when `version` satisfies ENGINES. Exported shape kept tiny so the proof can read it. */
export function nodeSatisfiesEngines(version = process.versions.node) {
  const [major, minor] = String(version).replace(/^v/, '').split('.').map(Number);
  if (major === 24) return (minor ?? 0) >= 14;
  return major === 26;
}

/** The env the npm install runs with: never download puppeteer's Chrome. */
export function installEnv(base = process.env) {
  return { ...base, PUPPETEER_SKIP_DOWNLOAD: '1', PUPPETEER_SKIP_CHROMIUM_DOWNLOAD: '1' };
}

/** The files a patch touches, and which of them it creates (its `diff --git` / `new file mode` lines). */
export function patchPaths(patchText) {
  const touched = [];
  const created = [];
  const lines = String(patchText).split('\n');
  lines.forEach((line, index) => {
    const m = /^diff --git a\/(\S+) b\/(\S+)$/.exec(line);
    if (!m) return;
    touched.push(m[2]);
    if (/^new file mode /.test(lines[index + 1] || '')) created.push(m[2]);
  });
  return { touched, created };
}

const gitSucceeds = (args, cwd) => {
  try { execFileSync('git', args, { cwd, stdio: 'ignore' }); return true; } catch { return false; }
};

/**
 * Bring the checkout to EXACTLY the current Solomon patch: 'current' when it already is, 'applied' on a
 * pristine checkout, 'upgraded' when an older Solomon patch (or hand edits to the same files) is on it.
 * "bridge.js exists" is not "patched": an install made before the camera registry joined the patch kept
 * the old one forever, so /api/cctv/near never existed and the place view saw 800 downtown cameras.
 * Before an upgrade every file the patch touches is copied to <root>/.solomon-backups/<stamp>/ — the
 * camera registry was lost once by a rebuild that kept nothing; nothing on the checkout is dropped silently.
 */
export function syncSolomonPatch({ root: checkout, patch: patchFile, pin, log = console.log }) {
  if (gitSucceeds(['apply', '--reverse', '--check', patchFile], checkout)) return 'current';
  let outcome = 'applied';
  if (!gitSucceeds(['apply', '--check', patchFile], checkout)) {
    const { touched, created } = patchPaths(readFileSync(patchFile, 'utf8'));
    const backupDir = join(checkout, '.solomon-backups', new Date().toISOString().replace(/[:.]/g, '-'));
    for (const rel of touched) {
      if (!existsSync(join(checkout, rel))) continue;
      mkdirSync(dirname(join(backupDir, rel)), { recursive: true });
      copyFileSync(join(checkout, rel), join(backupDir, rel));
    }
    log(`[gods-eye-setup] patch: replacing an older Solomon patch (previous files kept in ${backupDir})`);
    const tracked = touched.filter((rel) => !created.includes(rel));
    if (tracked.length) execFileSync('git', ['checkout', '--quiet', pin, '--', ...tracked], { cwd: checkout, stdio: 'inherit' });
    for (const rel of created) rmSync(join(checkout, rel), { force: true });
    outcome = 'upgraded';
  }
  execFileSync('git', ['apply', '--whitespace=nowarn', patchFile], { cwd: checkout, stdio: 'inherit' });
  return outcome;
}

function main() {
  if (!nodeSatisfiesEngines()) {
    console.warn(`[gods-eye-setup] warn: Node ${process.versions.node} does not meet God's Eye's engines (${ENGINES}). `
      + 'Setup continues, but the globe may fail to start until Node 24.14+ (or 26) is installed.');
  }
  if (!existsSync(join(root, '.git'))) {
    step('clone', `cloning ${REPO} into ${root}`);
    run('git', ['clone', '--quiet', REPO, root]);
  }
  run('git', ['-c', 'advice.detachedHead=false', 'checkout', '--quiet', PIN], root);
  step('patch', 'checking the Solomon patch');
  const patched = syncSolomonPatch({ root, patch, pin: PIN });
  console.log(patched === 'current'
    ? 'Solomon patch already applied.'
    : `${patched === 'upgraded' ? 'Updated' : 'Applied'} Solomon patch (keyless mode + Solomon bridge + camera registry).`);
  // An EMPTY or half-installed node_modules folder is not an install: check the dev server itself, or
  // `npm run dev` fails with "vite: command not found" while setup says ready.
  if (!existsSync(join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'vite.cmd' : 'vite'))) {
    step('install', 'npm install (PUPPETEER_SKIP_DOWNLOAD=1 — no Chrome download)');
    // npm is npm.cmd on Windows: a bare npm spawn without a shell fails there (ENOENT/EINVAL).
    const installed = spawnNpmSync(['install', '--no-audit', '--no-fund'], { cwd: root, stdio: 'inherit', env: installEnv() });
    const failure = describeSpawnFailure(installed, 'npm install');
    if (failure) {
      console.error(`God's Eye setup failed: ${failure}`);
      process.exit(1);
    }
  }
  step('done', `ready at ${root}`);
  console.log(`God's Eye ready at ${root}. Solomon starts it on demand (http://127.0.0.1:4173).`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    // git missing / clone refused / patch rejected: one honest line, not a stack trace.
    const message = error && typeof error === 'object' && 'message' in error ? String(error.message).split('\n')[0] : String(error);
    console.error(`God's Eye setup failed: ${message}`);
    process.exit(1);
  }
}
