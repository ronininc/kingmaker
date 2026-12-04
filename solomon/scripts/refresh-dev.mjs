/**
 * refresh-dev.mjs
 *
 * Hot-sync the desktop/build/runtime/ bundle into the win-unpacked directory
 * WITHOUT running electron-builder. Use this after `npm run build:all` to
 * update the installed Electron app without a full package + reinstall.
 *
 * Usage:  npm run refresh:dev
 *
 * What it does:
 *   1. Verifies desktop/build/runtime/server/index.mjs exists
 *   2. Finds the win-unpacked directory (desktop/dist/win-unpacked)
 *   3. Copies server/index.mjs → resources/solomon-runtime/server/
 *   4. Syncs app/dist        → resources/solomon-runtime/app/dist/
 *   5. Syncs solomon-build.json → resources/solomon-runtime/
 *   6. Reports drift: what changed vs what was there before
 */

import { cpSync, existsSync, statSync, writeFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir   = join(__dirname, '..');
const buildRuntime = join(rootDir, 'desktop', 'build', 'runtime');
const winUnpacked  = join(rootDir, 'desktop', 'dist', 'win-unpacked');
const runtimeDest  = join(winUnpacked, 'resources', 'solomon-runtime');

function fail(msg) {
  console.error(`[refresh-dev] FAIL: ${msg}`);
  process.exit(1);
}

function hashFile(path) {
  try {
    return createHash('sha256').update(readFileSync(path)).digest('hex').slice(0, 12);
  } catch {
    return 'missing';
  }
}

// ── Verify prerequisites ──────────────────────────────────────────────────────
const serverBundle = join(buildRuntime, 'server', 'index.mjs');
const appDist      = join(buildRuntime, 'app', 'dist');
const stampFile    = join(buildRuntime, 'solomon-build.json');

if (!existsSync(serverBundle))  fail(`Server bundle not found: ${serverBundle}\nRun: npm run build:all`);
if (!existsSync(appDist))       fail(`App dist not found: ${appDist}\nRun: npm run build:all`);
if (!existsSync(winUnpacked))   fail(`win-unpacked not found: ${winUnpacked}\nRun: npm run package:win first`);

// ── Drift report (before) ─────────────────────────────────────────────────────
const destServer = join(runtimeDest, 'server', 'index.mjs');
const beforeHash = hashFile(destServer);
const afterHash  = hashFile(serverBundle);
const buildAt    = existsSync(stampFile)
  ? JSON.parse(readFileSync(stampFile, 'utf8')).builtAt ?? 'unknown'
  : 'no stamp';

console.log(`[refresh-dev] Syncing build/runtime → win-unpacked/resources/solomon-runtime/`);
console.log(`[refresh-dev] Server bundle: ${beforeHash} → ${afterHash} (${beforeHash === afterHash ? 'NO CHANGE' : 'CHANGED'})`);
console.log(`[refresh-dev] Build stamp:   ${buildAt}`);

// ── Copy ──────────────────────────────────────────────────────────────────────
cpSync(join(buildRuntime, 'server'), join(runtimeDest, 'server'), { recursive: true });
cpSync(appDist,                      join(runtimeDest, 'app', 'dist'), { recursive: true });

if (existsSync(stampFile)) {
  cpSync(stampFile, join(runtimeDest, 'solomon-build.json'));
}

if (existsSync(join(buildRuntime, 'authority-bootstrap.json'))) {
  cpSync(join(buildRuntime, 'authority-bootstrap.json'), join(runtimeDest, 'authority-bootstrap.json'));
}

console.log(`[refresh-dev] Done. Restart the Electron app to load the new runtime.`);
