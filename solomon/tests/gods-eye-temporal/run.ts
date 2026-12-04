#!/usr/bin/env tsx
// TIME LAYER (4-D) PROOF — OSM attic data via Overpass [date:"…"] (brief Step 3). Pure + deterministic:
// the date-normalisation INJECTION GATE, the transcript time parser, the date threaded into the query,
// and (through an injected fetcher) the date reaching the governed fetch. Honestly bounded to OSM's
// own history (~2007+): the parser flags a pre-2007 year.

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  normalizeOverpassDate, overpassDateSetting, parseWorldDate, OSM_HISTORY_START_YEAR,
} from '../../server/src/runtime/gods-eye-temporal.js';
import { buildingsOverpassQuery } from '../../server/src/runtime/gods-eye-osm-buildings.js';
import { roadsOverpassQuery } from '../../server/src/runtime/gods-eye-osm-roads.js';
import { acquireBuildingsEvidence } from '../../server/src/runtime/gods-eye-geospatial-evidence.js';
import { WORLD_BUILDINGS_FIXTURE } from '../../server/src/runtime/gods-eye-world-fixture.js';
import type { GeospatialJsonFetcher } from '../../server/src/runtime/gods-eye-geospatial-fetch.js';

process.env.SOLOMON_DATA_DIR = mkdtempSync(join(tmpdir(), 'gods-eye-temporal-'));

let n = 0;
function check(id: string, cond: boolean, detail: string): void { if (!cond) throw new Error(`${id} failed: ${detail}`); n += 1; console.log(`PASS ${id} ${detail}`); }

async function main(): Promise<void> {
  // ── 1. NORMALISE / INJECTION GATE ────────────────────────────────────────────
  check('NORM-01', normalizeOverpassDate('2015') === '2015-01-01T00:00:00Z', 'a bare year → Jan 1 UTC instant');
  check('NORM-02', normalizeOverpassDate('2015-06-01') === '2015-06-01T00:00:00Z', 'a date → midnight UTC');
  check('NORM-03', normalizeOverpassDate('2015-06-01T12:30:00Z') === '2015-06-01T12:30:00Z', 'a full ISO-UTC instant passes through');
  check('NORM-04', normalizeOverpassDate('2015-13-40') === null && normalizeOverpassDate('') === null, 'an out-of-range date and empty are rejected');
  check('NORM-05', normalizeOverpassDate('2015"];out count;//') === null && normalizeOverpassDate('2015 or 1=1') === null, 'INJECTION is rejected — only strict validated digits ever reach the query');
  check('NORM-06', overpassDateSetting('2012') === '[date:"2012-01-01T00:00:00Z"]' && overpassDateSetting('bad') === '', 'the [date:] setting is emitted only for a valid date');

  // ── 2. TRANSCRIPT TIME PARSER ────────────────────────────────────────────────
  check('PARSE-01', parseWorldDate('show me downtown Phoenix in 2012').year === 2012 && parseWorldDate('show me downtown Phoenix in 2012').date === '2012-01-01T00:00:00Z', '"in 2012" is parsed to a date');
  check('PARSE-02', parseWorldDate('downtown Phoenix as it was in 2010').year === 2010, '"as it was in 2010" is parsed');
  check('PARSE-03', parseWorldDate('render London back in 1998').beforeOsmHistory === true, `a pre-${OSM_HISTORY_START_YEAR} year is flagged as before OSM's history`);
  check('PARSE-04', parseWorldDate('render downtown Phoenix 2015').year === 2015, 'a bare trailing year (in the place-gated world lane) is read as a time');
  check('PARSE-05', parseWorldDate('show me downtown Phoenix').date === null, 'no year → no date (present-day)');

  // ── 3. DATE THREADED INTO THE QUERY ──────────────────────────────────────────
  const bbox: [number, number, number, number] = [33.44, -112.08, 33.46, -112.06];
  check('QUERY-01', /\[date:"2012-01-01T00:00:00Z"\]/.test(buildingsOverpassQuery(bbox, 400, '2012')), 'the buildings query carries the [date:] attic-data setting');
  check('QUERY-02', /\[date:"2012-01-01T00:00:00Z"\]/.test(roadsOverpassQuery(bbox, 400, '2012')), 'the roads query carries the [date:] setting');
  check('QUERY-03', !/\[date:/.test(buildingsOverpassQuery(bbox, 400)) && !/\[date:/.test(buildingsOverpassQuery(bbox, 400, "'];out;")), 'no date (or an injection attempt) → NO [date:] in the query');

  // ── 4. END-TO-END: the date reaches the governed fetch ──────────────────────
  const saved = { mode: process.env.SOLOMON_MODE, safe: process.env.SOLOMON_SAFE_LOCAL, off: process.env.SOLOMON_OFFLINE, ch: process.env.SOLOMON_APPROVED_OUTBOUND_CHANNELS };
  process.env.SOLOMON_MODE = 'standard'; process.env.SOLOMON_APPROVED_OUTBOUND_CHANNELS = 'rest';
  delete process.env.SOLOMON_SAFE_LOCAL; delete process.env.SOLOMON_OFFLINE;
  try {
    let seenBody = '';
    const spy: GeospatialJsonFetcher = async (req) => { seenBody = decodeURIComponent(req.body ?? ''); return { ok: true, status: 200, json: { elements: [] } }; };
    await acquireBuildingsEvidence({ bbox, boundedFixture: WORLD_BUILDINGS_FIXTURE, fetchJson: spy, date: '2012' });
    check('E2E-01', /\[date:"2012-01-01T00:00:00Z"\]/.test(seenBody), 'acquireBuildingsEvidence threads the as-of date all the way to the governed Overpass request');
  } finally {
    process.env.SOLOMON_MODE = saved.mode ?? ''; if (!saved.mode) delete process.env.SOLOMON_MODE;
    process.env.SOLOMON_APPROVED_OUTBOUND_CHANNELS = saved.ch ?? ''; if (!saved.ch) delete process.env.SOLOMON_APPROVED_OUTBOUND_CHANNELS;
    if (saved.safe) process.env.SOLOMON_SAFE_LOCAL = saved.safe;
    if (saved.off) process.env.SOLOMON_OFFLINE = saved.off;
  }

  console.log(`\nGOD'S EYE TEMPORAL (4-D): ${n}/${n} passed — OSM attic-data time layer, injection-safe and honestly bounded to OSM history.`);
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
