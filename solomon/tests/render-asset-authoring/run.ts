#!/usr/bin/env tsx
// RENDER ASSET AUTHORING PROOF — the first supply path for the library's real payload: Blender authors
// a real .glb base mesh, which UPGRADES the seed placeholder in place (procedural -> authored). Runs
// the real Blender when installed (honest SKIP otherwise); never registers a mesh that wasn't produced.

import { mkdtempSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.SOLOMON_DATA_DIR = mkdtempSync(join(tmpdir(), 'asset-authoring-'));

let n = 0;
function check(id: string, cond: boolean, detail: string): void { if (!cond) throw new Error(`${id} failed: ${detail}`); n += 1; console.log(`PASS ${id} ${detail}`); }

async function main(): Promise<void> {
  const { initDb } = await import('../../server/src/storage/db.js');
  initDb();
  const store = await import('../../server/src/runtime/render-asset-store.js');
  const { authorBaseAssets, resolveBlenderBin, AUTHORED_SPECS } = await import('../../server/src/runtime/render-asset-authoring.js');

  store.seedBaseAssets();
  const before = store.getAsset('veg-tree-broadleaf');
  check('SEED-01', before?.format === 'procedural' && before?.provenance === 'procedural-seed', 'the base tree starts as a procedural-seed placeholder');

  if (!resolveBlenderBin()) {
    const res = await authorBaseAssets();
    check('SKIP-01', res.blenderAvailable === false && res.authored.length === 0, 'no Blender → nothing authored, seeds stay procedural (never a faked mesh)');
    console.log(`\nRENDER ASSET AUTHORING: ${n}/${n} passed (Blender not installed — authoring skipped, honest)`);
    process.exit(2);
  }

  // Author just the tree for speed; the pipeline is identical for the rest of AUTHORED_SPECS.
  const treeSpec = AUTHORED_SPECS.filter((s) => s.id === 'veg-tree-broadleaf');
  const result = await authorBaseAssets(treeSpec);
  check('AUTHOR-01', result.blenderAvailable === true && result.authored.includes('veg-tree-broadleaf'), `Blender authored the tree (failed: ${JSON.stringify(result.failed)})`);

  const after = store.getAsset('veg-tree-broadleaf');
  check('AUTHOR-02', after?.format === 'glb' && after?.provenance === 'authored', 'the base tree is UPGRADED in place: procedural-seed -> authored .glb');
  check('AUTHOR-03', !!after?.sourcePath && existsSync(after.sourcePath) && statSync(after.sourcePath).size > 0, 'the authored .glb is a real non-empty mesh on disk');

  // A re-seed must NOT clobber the authored mesh.
  store.seedBaseAssets();
  const afterReseed = store.getAsset('veg-tree-broadleaf');
  check('AUTHOR-04', afterReseed?.provenance === 'authored' && afterReseed?.format === 'glb', 'a re-seed does not revert the authored mesh to a placeholder');

  console.log(`\nRENDER ASSET AUTHORING: ${n}/${n} passed — Blender-authored .glb upgrades the seed placeholder, upgrade-safe.`);
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
