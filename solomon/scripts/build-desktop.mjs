#!/usr/bin/env node
/**
 * build-desktop — run desktop/build-desktop-assets.mjs with node:sqlite's ExperimentalWarning
 * silenced (Node 22 prints it when the asset build loads the server bundle).
 *
 *   node scripts/build-desktop.mjs [--edition fabrication]
 *
 * The flag lives here rather than in the package.json script line because `npm run` echoes the
 * script line: a `node --disable-warning=ExperimentalWarning ...` script prints the very word the
 * build-noise acceptance check greps for. Only ExperimentalWarning is disabled; every other
 * warning (deprecations, real esbuild warnings) still prints.
 */
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DESKTOP_ASSETS_ENTRY = join(dirname(fileURLToPath(import.meta.url)), '..', 'desktop', 'build-desktop-assets.mjs');
const QUIET_NODE_FLAGS = ['--disable-warning=ExperimentalWarning'];

const result = spawnSync(process.execPath, [...QUIET_NODE_FLAGS, DESKTOP_ASSETS_ENTRY, ...process.argv.slice(2)], { stdio: 'inherit' });
if (result.error) {
  console.error(`build-desktop: could not start node: ${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
