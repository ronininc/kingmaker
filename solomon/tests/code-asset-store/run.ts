#!/usr/bin/env tsx
// CODE ASSET STORE PROOF — the construction-first spine for CodeGen. Proves the vetted-parts library is
// housed in the local DB, seeded, queryable BY CAPABILITY (the seam the build lane pulls from), licence-
// and shape-gated on write, idempotent to re-seed, and upgrade-safe — the code twin of render-asset-store.

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.SOLOMON_DATA_DIR = mkdtempSync(join(tmpdir(), 'code-asset-'));

let n = 0;
function check(id: string, cond: boolean, detail: string): void { if (!cond) throw new Error(`${id} failed: ${detail}`); n += 1; console.log(`PASS ${id} ${detail}`); }

async function main(): Promise<void> {
  const { initDb } = await import('../../server/src/storage/db.js');
  initDb();
  const store = await import('../../server/src/runtime/code-asset-store.js');
  const seed = await import('../../server/src/runtime/code-asset-seed.js');

  // ── 1. SEED ──────────────────────────────────────────────────────────────────
  const first = seed.seedBaseCodeAssets();
  check('SEED-01', first.registered === seed.BASE_CODE_ASSET_COUNT && first.refused === 0 && seed.BASE_CODE_ASSET_COUNT >= 6, `seeds the whole base library (${seed.BASE_CODE_ASSET_COUNT}), got ${first.registered}`);
  seed.seedBaseCodeAssets();
  check('SEED-02', store.findCodeAssets({ category: 'util' }).length === 5, 're-seed is idempotent — util count stays 5 (INSERT OR REPLACE, no duplicates)');

  // ── 2. QUERY BY CAPABILITY (the compose seam) ────────────────────────────────
  const wc = store.findCodeAssets({ capability: 'count-word-frequency' });
  check('QUERY-01', wc.length === 1 && /countWordFrequency/.test(wc[0].provides) && !!wc[0].body && store.PERMISSIVE_LICENSE.test(wc[0].license), 'a build can pull "count-word-frequency" → one vetted, permissively-licensed part with real body + signature');
  check('QUERY-02', store.findCodeAssets({ category: 'scaffold' }).length === 1 && store.findCodeAssets({ category: 'util', runtime: 'node' }).length === 5, 'category + runtime narrow the pool (1 scaffold, 5 node utils)');
  // The exact parts that compose the two features the floor test could not author:
  const wordFreqParts = ['parse-cli-args', 'read-text-file', 'count-word-frequency', 'top-n-entries'];
  check('QUERY-03', wordFreqParts.every((cap) => store.findCodeAssets({ capability: cap }).length === 1), 'the word-frequency CLI decomposes entirely into vetted library parts (the model writes only the glue)');
  const shaderAdapter = store.findCodeAssets({ capability: 'image-shader-post' });
  check('QUERY-04', shaderAdapter.length === 1 && shaderAdapter[0].category === 'adapter' && !!shaderAdapter[0].sourcePath, 'the vgpu shader lane is a first-class code-asset (adapter → real source) — the cross-store bridge to the shader library');

  // ── 3. LICENCE + SHAPE GATES ─────────────────────────────────────────────────
  check('GATE-01', store.registerCodeAsset({ id: 'x-gpl', category: 'util', name: 'x', runtime: 'node', capability: 'x', provides: 'x()', provenance: 'acquired', license: 'GPL-3.0', body: 'export function x(){}' }).stored === false, 'a non-permissive licence is REFUSED — nothing that could lock the output enters');
  check('GATE-02', store.registerCodeAsset({ id: 'x-empty', category: 'util', name: 'x', runtime: 'node', capability: 'x', provides: 'x()', provenance: 'authored', license: 'MIT' }).stored === false, 'a part with neither sourcePath nor body is refused (no phantom parts)');
  check('GATE-03', store.registerCodeAsset({ id: 'x-cat', category: 'bogus' as never, name: 'x', runtime: 'node', capability: 'x', provides: 'x()', provenance: 'authored', license: 'MIT', body: 'x' }).stored === false, 'an unknown category is refused');

  // ── 4. CAPABILITIES INDEX + UPGRADE-SAFE ─────────────────────────────────────
  const caps = store.listCodeCapabilities().map((c) => c.capability);
  check('CAPS-01', ['parse-cli-args', 'fibonacci-sequence', 'node-cli-skeleton'].every((c) => caps.includes(c)), 'listCodeCapabilities enumerates what the library can supply');
  store.registerCodeAsset({ id: 'util-fibonacci-sequence', category: 'util', name: 'Fibonacci sequence', runtime: 'node', capability: 'fibonacci-sequence', provides: 'fibonacciSequence(n: number): bigint[]', provenance: 'authored', license: 'MIT', body: '// upgraded impl' });
  check('UPGRADE-01', store.getCodeAsset('util-fibonacci-sequence')?.body === '// upgraded impl' && store.findCodeAssets({ capability: 'fibonacci-sequence' }).length === 1, 'a same-id re-register UPGRADES the part in place (no duplicate)');

  console.log(`\nCODE ASSET STORE: ${n}/${n} passed — vetted parts library housed, capability-queryable, licence/shape-gated, upgrade-safe.`);
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
