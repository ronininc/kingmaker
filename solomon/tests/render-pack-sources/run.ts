// RENDER PACK SOURCES — every source in the operator's AAA render pack reaches Solomon.
//
// The pack lives in the aaa-render-sources skill (~/.claude/skills/aaa-render-sources/SKILL.md)
// and keeps growing. Solomon acquires assets only through media-asset-lane's licence gate
// (acquireAsset refuses any URL whose source is not registered), so a pack source that is not
// registered there is invisible to every engine. This suite pins:
//   RPS-01  every pack source is registered (acquirable) or deliberately listed as unacquirable
//   RPS-02  shared-host sources match on their path only, by whole segment
//   RPS-03  Poly Haven's real file host (dl.polyhaven.org) passes the gate
//   RPS-04  US public domain never lands in the sell-anywhere lane; credit-bearing sources are restricted
//   RPS-05  a pack acquisition records the terms on the asset (provenance); resale refused before fetch
//
// RPS-01 reads the skill from the operator's home. Without it (a fresh clone, CI) that check
// is reported as SKIPPED — never as passed — and the rest still run.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  ASSET_SOURCES, acquireAsset, knownUnacquirableFor, sourceFor, sourcesFor,
} from '../../server/src/runtime/media-asset-lane.js';

const SKILL = join(process.env.SOLOMON_RENDER_PACK_SKILL_DIR ?? join(homedir(), '.claude', 'skills', 'aaa-render-sources'), 'SKILL.md');

let passed = 0;
let skipped = 0;
const ok = (id: string, detail: string) => { passed += 1; console.log(`  PASS ${id} ${detail}`); };

async function main(): Promise<void> {
  // RPS-01 — the pack table's first-column link is the source; each must be accounted for.
  if (existsSync(SKILL)) {
    const text = readFileSync(SKILL, 'utf8');
    // Table rows whose first cell is a link, plus the first link opening each "## …" section (e.g. OpenMontage).
    const rows = text.split('\n').filter((l) => /^\|\s*\[[^\]]+\]\(https?:\/\//.test(l));
    for (const section of text.split(/\n(?=## )/).slice(1)) {
      const link = /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/.exec(section);
      if (link) rows.push(`| [${link[1]}](${link[2]}) |`);
    }
    assert.ok(rows.length >= 10, `expected the pack table in ${SKILL}, found ${rows.length} source rows`);
    const missing: string[] = [];
    for (const row of rows) {
      const [, name, url] = /^\|\s*\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/.exec(row)!;
      const known = sourceFor(url) ?? knownUnacquirableFor(url);
      if (!known) missing.push(`${name} (${url})`);
    }
    assert.deepEqual(missing, [], `render-pack sources Solomon does not know — register in ASSET_SOURCES (licence read) or KNOWN_UNACQUIRABLE_SOURCES (with reason): ${missing.join('; ')}`);
    ok('RPS-01', `all ${rows.length} pack sources are registered or deliberately unacquirable`);
  } else {
    skipped += 1;
    console.log(`  SKIP RPS-01 render pack skill not present at ${SKILL} (unverified, not counted as passed)`);
  }

  // RPS-01b — the video section's footage providers are known, each with its real terms.
  for (const id of ['pexels', 'pixabay', 'unsplash']) assert.ok(ASSET_SOURCES.some((x) => x.id === id && x.tier === 'RESTRICTED'), `${id} is registered in the restricted lane`);
  for (const url of ['https://archive.org/details/x', 'https://upload.wikimedia.org/x.jpg', 'https://github.com/calesthio/OpenMontage']) assert.ok(knownUnacquirableFor(url), `${url} is a known, deliberately unacquirable pack entry`);
  assert.equal(knownUnacquirableFor('https://github.com/someone/else'), null, 'the rest of GitHub is not OpenMontage');
  ok('RPS-01b', 'footage providers registered with their terms; OpenMontage, Archive.org and Commons are known with reasons');

  // RPS-02 — NASA shares raw.githubusercontent.com with the whole of GitHub.
  assert.equal(sourceFor('https://raw.githubusercontent.com/nasa/NASA-3D-Resources/master/3D%20Models/x.glb')?.id, 'nasa-3d-resources');
  assert.equal(sourceFor('https://raw.githubusercontent.com/someone/else/main/x.glb'), null, 'another repo on the shared host is not NASA');
  assert.equal(sourceFor('https://raw.githubusercontent.com/nasa/NASA-3D-Resources-evil/x.glb'), null, 'a look-alike path segment is not NASA');
  ok('RPS-02', 'a shared host matches only under the source path, by whole segment');

  // RPS-03 — the gate used to refuse every real Poly Haven file (served from polyhaven.org).
  assert.equal(sourceFor('https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/2k/brown_photostudio_01_2k.hdr')?.id, 'polyhaven');
  ok('RPS-03', 'dl.polyhaven.org files pass the licence gate');

  // RPS-04 — the unrestricted lane stays CC0-only; US-PD and attribution sources are restricted.
  for (const id of ['usgs-3dep', 'noaa-ncei-dem', 'nasa-3d-resources']) {
    const s = ASSET_SOURCES.find((x) => x.id === id)!;
    assert.equal(s.tier, 'RESTRICTED', `${id} must not be sellable-anywhere`);
    assert.ok(s.terms.restrictions.some((r) => r.code === 'US_PUBLIC_DOMAIN_ONLY'), `${id} records the US-only public-domain limit`);
  }
  for (const id of ['blender-studio', 'poly-pizza', 'sketchfab-cc0']) {
    assert.equal(ASSET_SOURCES.find((x) => x.id === id)!.terms.attributionRequired, true, `${id} requires credit`);
  }
  assert.equal(sourcesFor('RESALE_PHYSICAL', 'TERRAIN').length, 0, 'no terrain source is in the resale lane');
  assert.ok(sourcesFor('MARKETING', 'TERRAIN').length >= 2, 'terrain is available for renders and ads');
  ok('RPS-04', 'US public domain and credit-bearing sources sit in the restricted lane with their terms');

  // RPS-05 — a pack acquisition carries its terms onto the asset (fetcher stubbed: no network).
  const got = await acquireAsset({
    url: 'https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage?bbox=1,2,3,4',
    kind: 'TERRAIN', assetId: 'phx-dem', intendedUse: 'MARKETING',
    fetcher: async () => ({ ok: true, body: 'tif', byteLength: 3 }),
  });
  assert.ok(got.acquired, 'a registered pack source is acquirable for marketing');
  assert.equal(got.acquired && got.provenance.licence, 'US-PD');
  assert.ok(got.acquired && got.provenance.restrictions.some((r) => r.code === 'US_PUBLIC_DOMAIN_ONLY'), 'the restriction travels onto the asset');
  const resale = await acquireAsset({
    url: 'https://elevation.nationalmap.gov/x', kind: 'TERRAIN', assetId: 'x', intendedUse: 'RESALE_PHYSICAL',
    fetcher: async () => { throw new Error('must not fetch'); },
  });
  assert.ok(!resale.acquired && resale.code === 'WRONG_LANE', 'resale is refused before any fetch');
  ok('RPS-05', 'terms travel onto the acquired asset; resale is refused before fetching');

  console.log(`\nRENDER PACK SOURCES: ${passed} passed${skipped ? `, ${skipped} skipped (unverified)` : ''}`);
}

main().catch((error) => { console.error(error); process.exit(1); });
