#!/usr/bin/env tsx
// OPERATIONAL — download + unpack the wired CC0 asset packs into Solomon's REAL render library.
// This one touches the network (governed, SSRF-pinned in asset-pack-download) and writes to the real
// governance DB + data/render-assets. Usage: `npm run assets:pull-cc0 [-- <sourceId> ...]`
// (default: the three wired Kenney kits). Honest per-pack pass/fail; prints the resulting library.

import { initDb } from '../server/src/storage/db.js';
import { downloadAndIngestPack } from '../server/src/runtime/asset-pack-download.js';
import { CC0_ASSET_PACK_SOURCES } from '../server/src/runtime/asset-pack-acquisition.js';
import { listAssetCategories, findAssets } from '../server/src/runtime/render-asset-store.js';

const WIRED = CC0_ASSET_PACK_SOURCES.filter((s) => s.downloadUrl).map((s) => s.id);

async function main(): Promise<void> {
  initDb();
  const requested = process.argv.slice(2).filter(Boolean);
  const sources = requested.length ? requested : WIRED;
  console.log(`Pulling ${sources.length} CC0 pack(s): ${sources.join(', ')}\n`);

  let okCount = 0;
  for (const id of sources) {
    const t0 = Date.now();
    const r = await downloadAndIngestPack(id, { keepArchive: false });
    const secs = ((Date.now() - t0) / 1000).toFixed(1);
    if (r.ok && r.ingest) {
      okCount += 1;
      console.log(`  ✓ ${id}: ${(r.bytes / 1e6).toFixed(1)}MB → ${r.ingest.ingested.length} meshes ingested (scanned ${r.ingest.scanned}) in ${secs}s`);
    } else {
      console.log(`  ✗ ${id}: ${r.reason} (${secs}s)`);
    }
  }

  console.log('\nLibrary now holds (by category):');
  for (const c of listAssetCategories()) console.log(`  ${c.category.padEnd(16)} ${c.count}`);
  const acquired = findAssets({ tag: 'cc0', limit: 500 });
  console.log(`\nacquired (CC0) meshes: ${acquired.length}`);
  for (const a of acquired.slice(0, 10)) console.log(`  - ${a.id} [${a.category}] ${a.name} (${a.format})`);

  console.log(`\n${okCount}/${sources.length} packs pulled.`);
  if (okCount === 0) process.exit(1);
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
