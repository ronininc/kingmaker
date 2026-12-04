import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DATA = join(mkdtempSync(join(tmpdir(), 'solomon-home-region-')), 'data');
process.env.NODE_ENV = 'test';
process.env.SOLOMON_DATA_DIR = DATA;

// A TURN MUST KNOW WHERE THE OPERATOR IS WITHOUT THEM OPENING A MAP.
//
// The active location context had exactly ONE writer: the CRM map route, when the operator opens
// the map in the UI. So a voice turn, a headless run, or the first turn after a restart had no
// location at all — measured 2026-09-23, getActiveLocationContext returned null and the region
// enrichment built for entity search had never once fired. Searching "Valley Titans" with no
// region found namesakes in Kansas and Iowa; adding "Mesa Arizona" by hand reached the operator's
// own neighbourhood immediately. The mechanism was right and had nothing to read.
//
// The remembered region is LOCAL by design: a file and an env var, never an IP lookup. Where
// someone lives is not a thing to source over the network as a side effect of a search.

import {
  parseHomeRegionEnv, readHomeRegion, rememberHomeRegion, getGroundingLocationContext,
  setActiveLocationContext, __resetHomeRegionCache,
} from '../../server/src/runtime/active-location-context.js';

let pass = 0;
let planned = 0;
function check(id: string, ok: boolean, detail: string): void {
  planned++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${id} ${detail}`);
  if (ok) pass++;
}

function main(): void {
  console.log('\n=== HOME REGION ===\n');

  // ── The env override, for a fresh box or a headless host ────────────────────
  const plain = parseHomeRegionEnv('Phoenix, Arizona');
  check('HR-01', plain?.label === 'Phoenix, Arizona' && plain?.key === 'phoenix-arizona',
    `a label alone is enough (${plain?.key})`);
  const withCoords = parseHomeRegionEnv('Phoenix, Arizona@33.4484,-112.0740');
  check('HR-02', withCoords?.lat === 33.4484 && withCoords?.lng === -112.074,
    'coordinates are optional and parsed when given');
  check('HR-03', parseHomeRegionEnv('') === null && parseHomeRegionEnv(undefined) === null,
    'an empty setting is no region, never a guess');
  check('HR-04', parseHomeRegionEnv('Phoenix, Arizona@not,coords')?.lat === null,
    'malformed coordinates are dropped rather than coerced to a wrong place');

  // ── No region anywhere: the turn grounds on nothing, and says nothing ───────
  __resetHomeRegionCache();
  check('HR-05', getGroundingLocationContext('primary', {}) === null,
    'with nothing remembered there is no location — not a default, not a guess');

  // ── The env override grounds a turn ────────────────────────────────────────
  const fromEnv = getGroundingLocationContext('primary', { SOLOMON_HOME_REGION: 'Phoenix, Arizona@33.4484,-112.0740' } as any);
  check('HR-06', fromEnv?.region?.label === 'Phoenix, Arizona' && fromEnv.lat === 33.4484,
    `a headless host can be told where it is (${fromEnv?.region?.label})`);
  check('HR-07', fromEnv?.opportunitySummary.total === 0 && fromEnv?.topTargets.length === 0,
    'the fallback carries a REGION, not a survey — it must not read as a live map result');

  // ── The map's live snapshot always wins over the remembered region ──────────
  setActiveLocationContext({
    tenantId: 'primary', source: 'geolocation', lat: 33.4152, lng: -111.8315,
    region: { key: 'mesa-az', label: 'Mesa, Arizona' },
    opportunitySummary: { total: 9, money: 4, recharge: 5, primeNoSite: 2 },
    topTargets: [], world: { osiris: true, godsEye: true },
  });
  const live = getGroundingLocationContext('primary', { SOLOMON_HOME_REGION: 'Phoenix, Arizona' } as any);
  check('HR-08', live?.region?.label === 'Mesa, Arizona' && live.opportunitySummary.total === 9,
    `a live map snapshot outranks the remembered region (${live?.region?.label})`);

  // ── It survives a restart, which the 6h in-memory TTL deliberately does not ──
  rememberHomeRegion({ key: 'mesa-az', label: 'Mesa, Arizona', lat: 33.4152, lng: -111.8315 });
  __resetHomeRegionCache();
  const persisted = readHomeRegion({});
  check('HR-09', persisted?.label === 'Mesa, Arizona' && persisted.source === 'map-resolved',
    `the map's resolved region is remembered across a restart (${persisted?.label})`);
  check('HR-10', getGroundingLocationContext('other-tenant', {})?.region?.label === 'Mesa, Arizona',
    'and grounds a turn that never opened the map');

  // ── A blank label is never remembered ──────────────────────────────────────
  check('HR-11', rememberHomeRegion({ key: 'x', label: '   ' }) === null,
    'an empty region is not persisted over a good one');
  __resetHomeRegionCache();
  check('HR-12', readHomeRegion({})?.label === 'Mesa, Arizona',
    'and the previously remembered region survives that attempt');

  // ── The env override beats the file, so an operator can correct it ──────────
  __resetHomeRegionCache();
  check('HR-13', readHomeRegion({ SOLOMON_HOME_REGION: 'Tucson, Arizona' } as any)?.label === 'Tucson, Arizona',
    'the operator\'s explicit setting wins over whatever the map last resolved');

  console.log(`\n=== HOME REGION: ${pass}/${planned} passed ===\n`);
  if (pass !== planned) { console.error(`INCOMPLETE: ${pass}/${planned}`); process.exit(1); }
}

main();
