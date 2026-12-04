#!/usr/bin/env tsx
// SOVEREIGN SOURCE PROOF (brief Step 5, software slice). The tile source is a swappable provider:
// public Overpass by default, or an endpoint the operator OWNS via SOLOMON_GEO_SOURCE_ENDPOINT. With
// the tile cache (a local store the operator owns), a sovereign endpoint closes the last external
// dependency. Robots + RF sensing remain a separate hardware-gated horizon (out of scope here).

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveGeoSourceEndpoint, OVERPASS_ENDPOINT } from '../../server/src/runtime/gods-eye-geospatial-fetch.js';
import { acquireBuildingsEvidence } from '../../server/src/runtime/gods-eye-geospatial-evidence.js';
import { WORLD_BUILDINGS_FIXTURE } from '../../server/src/runtime/gods-eye-world-fixture.js';
import type { GeospatialJsonFetcher } from '../../server/src/runtime/gods-eye-geospatial-fetch.js';

process.env.SOLOMON_DATA_DIR = mkdtempSync(join(tmpdir(), 'sovereign-source-'));

let n = 0;
function check(id: string, cond: boolean, detail: string): void { if (!cond) throw new Error(`${id} failed: ${detail}`); n += 1; console.log(`PASS ${id} ${detail}`); }

async function main(): Promise<void> {
  // ── 1. ENDPOINT RESOLUTION ───────────────────────────────────────────────────
  const pub = resolveGeoSourceEndpoint({});
  check('SRC-01', pub.endpoint === OVERPASS_ENDPOINT && pub.sovereign === false, 'default source is the public Overpass, sovereign:false');
  const sov = resolveGeoSourceEndpoint({ SOLOMON_GEO_SOURCE_ENDPOINT: 'https://osm.myhome.example/api/interpreter/' });
  check('SRC-02', sov.endpoint === 'https://osm.myhome.example/api/interpreter' && sov.sovereign === true, 'a configured own-endpoint is used, sovereign:true, trailing slash trimmed');
  check('SRC-03', resolveGeoSourceEndpoint({ SOLOMON_GEO_SOURCE_ENDPOINT: 'not-a-url' }).sovereign === false, 'a non-URL value is ignored and falls to the public source (never a bad host)');

  // ── 2. ACQUIRE ROUTES TO THE SOVEREIGN ENDPOINT ─────────────────────────────
  const saved = { mode: process.env.SOLOMON_MODE, safe: process.env.SOLOMON_SAFE_LOCAL, off: process.env.SOLOMON_OFFLINE, ch: process.env.SOLOMON_APPROVED_OUTBOUND_CHANNELS, src: process.env.SOLOMON_GEO_SOURCE_ENDPOINT };
  process.env.SOLOMON_MODE = 'standard';
  process.env.SOLOMON_APPROVED_OUTBOUND_CHANNELS = 'rest';
  process.env.SOLOMON_GEO_SOURCE_ENDPOINT = 'https://osm.myhome.example/api/interpreter';
  delete process.env.SOLOMON_SAFE_LOCAL;
  delete process.env.SOLOMON_OFFLINE;
  try {
    let seenUrl = '';
    const spy: GeospatialJsonFetcher = async (req) => { seenUrl = req.url; return { ok: true, status: 200, json: { elements: [] } }; };
    const ev = await acquireBuildingsEvidence({ bbox: [33.44, -112.08, 33.46, -112.06], boundedFixture: WORLD_BUILDINGS_FIXTURE, fetchJson: spy });
    check('SRC-04', seenUrl === 'https://osm.myhome.example/api/interpreter', 'a live acquire routes to the operator-owned sovereign endpoint');
    check('SRC-05', ev.provenance === 'LIVE_OSM' && /sovereign source/.test(ev.reason), 'the cite-line reports the pull came from the sovereign source');
  } finally {
    process.env.SOLOMON_MODE = saved.mode ?? ''; if (!saved.mode) delete process.env.SOLOMON_MODE;
    process.env.SOLOMON_APPROVED_OUTBOUND_CHANNELS = saved.ch ?? ''; if (!saved.ch) delete process.env.SOLOMON_APPROVED_OUTBOUND_CHANNELS;
    process.env.SOLOMON_GEO_SOURCE_ENDPOINT = saved.src ?? ''; if (!saved.src) delete process.env.SOLOMON_GEO_SOURCE_ENDPOINT;
    if (saved.safe) process.env.SOLOMON_SAFE_LOCAL = saved.safe;
    if (saved.off) process.env.SOLOMON_OFFLINE = saved.off;
  }

  console.log(`\nGOD'S EYE SOVEREIGN SOURCE: ${n}/${n} passed — the tile source is swappable to an endpoint the operator owns.`);
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
