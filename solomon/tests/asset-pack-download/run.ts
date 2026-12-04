#!/usr/bin/env tsx
// ASSET PACK DOWNLOAD PROOF — the governed download+unpack step, proven WITHOUT network. The SSRF pin
// (isAllowedArchiveHost) is a pure function; the unpack→ingest wiring is proven against a zip we build
// locally with the system `zip`; and downloadAndIngestPack's fail-closed guards are checked offline
// (unknown source, a source with no wired downloadUrl). The live pull is a separate operational script.

import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.SOLOMON_DATA_DIR = mkdtempSync(join(tmpdir(), 'asset-dl-'));

let n = 0;
function check(id: string, cond: boolean, detail: string): void { if (!cond) throw new Error(`${id} failed: ${detail}`); n += 1; console.log(`PASS ${id} ${detail}`); }

async function main(): Promise<void> {
  const { initDb } = await import('../../server/src/storage/db.js');
  initDb();
  const store = await import('../../server/src/runtime/render-asset-store.js');
  const dl = await import('../../server/src/runtime/asset-pack-download.js');

  // ── 1. SSRF PIN (pure) ───────────────────────────────────────────────────────
  check('HOST-01', dl.isAllowedArchiveHost('https://kenney.nl/media/x/kit.zip') === true, 'an https kenney.nl archive is allowed');
  check('HOST-02', dl.isAllowedArchiveHost('https://raw.githubusercontent.com/o/r/main/p.zip') === true, 'an https githubusercontent archive is allowed');
  check('HOST-03', dl.isAllowedArchiveHost('http://kenney.nl/x.zip') === false, 'plain http is refused (https required)');
  check('HOST-04', dl.isAllowedArchiveHost('https://evil.example.com/x.zip') === false, 'a non-publisher host is refused');
  check('HOST-05', dl.isAllowedArchiveHost('https://kenney.nl.evil.com/x.zip') === false, 'a look-alike suffix host is refused (endsWith .kenney.nl only)');
  check('HOST-06', dl.isAllowedArchiveHost('not a url') === false, 'a malformed url is refused');

  // ── 2. UNPACK → INGEST against a locally-built zip ───────────────────────────
  const content = mkdtempSync(join(tmpdir(), 'pack-content-'));
  writeFileSync(join(content, 'building-a.glb'), Buffer.from('glTF-fake-a'));
  writeFileSync(join(content, 'building-b.glb'), Buffer.from('glTF-fake-b'));
  mkdirSync(join(content, 'Models', 'GLB'), { recursive: true });
  writeFileSync(join(content, 'Models', 'GLB', 'tower-c.gltf'), Buffer.from('gltf-fake-c'));
  const zipPath = join(mkdtempSync(join(tmpdir(), 'pack-zip-')), 'kit.zip');
  const zipRun = spawnSync('zip', ['-r', '-q', zipPath, '.'], { cwd: content, encoding: 'utf8' });
  check('ZIP-00', zipRun.status === 0 && existsSync(zipPath), 'built a local zip fixture with the system zip');

  const extractDir = mkdtempSync(join(tmpdir(), 'pack-extract-'));
  const un = dl.unpackZip(zipPath, extractDir);
  check('UNPACK-01', un.ok === true, 'unpackZip extracts the archive');

  const acq = await import('../../server/src/runtime/asset-pack-acquisition.js');
  const ing = acq.ingestAssetPackDir(extractDir, { source: 'kenney-city-kit', category: 'building', tagPrefix: 'kenney-city' });
  check('INGEST-01', ing.ok === true && ing.ingested.length === 3, `all 3 unpacked meshes (incl. nested Models/GLB) ingest, got ${ing.ingested.length}`);
  const first = store.getAsset(ing.ingested[0].id);
  check('INGEST-02', first?.provenance === 'acquired' && first?.license === 'CC0-1.0' && first?.category === 'building', 'an unpacked mesh registers acquired + CC0 + in category');

  // ── 3. downloadAndIngestPack fail-closed guards (offline) ────────────────────
  const g1 = await dl.downloadAndIngestPack('no-such-source');
  check('GUARD-01', g1.ok === false && /unknown source/.test(g1.reason ?? ''), 'an unknown source is refused, nothing registered');
  const g2 = await dl.downloadAndIngestPack('quaternius-cars');
  check('GUARD-02', g2.ok === false && /no direct downloadUrl/.test(g2.reason ?? ''), 'a source with no wired downloadUrl is refused honestly (declared, not yet wired)');

  // ── 4. the wired Kenney sources carry a verified downloadUrl on an allowed host ─
  const wired = ['kenney-city-kit', 'kenney-car-kit', 'kenney-nature-kit'].map((id) => acq.resolveAssetPackSource(id));
  check('WIRED-01', wired.every((s) => s != null && typeof s.downloadUrl === 'string' && dl.isAllowedArchiveHost(s!.downloadUrl!) && /CC0/i.test(s!.license)), 'all 3 Kenney kits carry a CC0 downloadUrl on an allow-listed host');

  console.log(`\nASSET PACK DOWNLOAD: ${n}/${n} passed — governed download+unpack (SSRF-pinned, zip-verified) wires into licence-gated ingest.`);
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
