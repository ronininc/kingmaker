// GOD'S EYE CAMERA REGISTRY — the place view finds every camera the configured providers publish, not
// only the 800 the upstream globe list keeps around three downtowns.
//   node --experimental-sqlite server/node_modules/tsx/dist/cli.mjs tests/gods-eye-camera-registry/run.ts
//   GODS_EYE_REGISTRY_LIVE=1 [SOLOMON_GODS_EYE_PORT=4173] …   also asks a running, patched God's Eye
//
// Operator 2026-10-01: "my camera feeds still dont populate properly everywhere on earth".
// Root cause: place-intel (server/src/runtime/place-intel.ts) asks the God's Eye backend GET /api/cctv/near —
// a spatial query over every provider's FULL catalog. That registry only ever existed as hand edits inside
// the God's Eye checkout; it was never in tools/gods-eye/solomon-gods-eye.patch. "Set up God's Eye"
// (scripts/gods-eye-setup.mjs) rebuilt the checkout from the patch on 2026-09-30, /near answered 404, and
// place-intel fell back to upstream's /api/cctv/sources: 800 cameras cut to the nearest of Austin downtown
// (250), central London (250) and four California metro cores (300 from 4 of 12 districts). Measured live
// on :3001 the same morning: Seattle, New York, Phoenix, Helsinki, Hong Kong, Fresno — 0 cameras. And
// setup treated "bridge.js exists" as "patched", so an existing install could never pick a fix up.
//
// Restored providers (operator-approved 2026-10-01): the ten agencies the lost registry carried — WSDOT,
// NYC DOT, AZ511, Hong Kong TD, NZTA, Fintraffic Digitraffic, DriveBC, City of Toronto, data.gov.sg (LTA),
// Vegagerðin — are declared in the patch's cameraRegistry.js from each agency's OWN open-data catalog, with
// exact catalog/frame hosts (CCTV_EGRESS_PREFIXES, the registry's egress allowlist). AZ511's official API
// needs a developer key: without AZ511_API_KEY it reports 'needs-key', never an empty layer. Parsers run
// here against trimmed RAW responses recorded from each live catalog (fixtures/catalog-samples.json).
//
// Hermetic: the registry module is read out of the patch itself; place-intel's network edges are
// injected; the setup upgrade runs against a throwaway git repository.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const REPO = join(__dirname, '..', '..');
const PATCH = join(REPO, 'tools', 'gods-eye', 'solomon-gods-eye.patch');
let passed = 0;
let failed = 0;
async function check(id: string, name: string, fn: () => unknown | Promise<unknown>) {
  try { await fn(); passed += 1; console.log(`  ✓ ${id} ${name}`); }
  catch (error) { failed += 1; console.log(`  ✗ ${id} ${name}\n      ${error instanceof Error ? error.message.split('\n').join('\n      ') : String(error)}`); }
}

/** The body of a file the patch CREATES (its `new file mode` section), or null. */
function newFileFromPatch(patch: string, path: string): string | null {
  const start = patch.indexOf(`diff --git a/${path} b/${path}\nnew file mode`);
  if (start < 0) return null;
  const rest = patch.slice(start);
  const next = rest.indexOf('\ndiff --git ', 1);
  const section = rest.slice(rest.indexOf('\n@@ ') + 1, next < 0 ? undefined : next + 1).split('\n').slice(1);
  return `${section.filter((l) => l.startsWith('+')).map((l) => l.slice(1)).join('\n')}\n`;
}
/** The lines a patch section ADDS to an existing file. */
function addedLines(patch: string, path: string): string {
  const start = patch.indexOf(`diff --git a/${path} b/${path}\n`);
  if (start < 0) return '';
  const rest = patch.slice(start);
  const next = rest.indexOf('\ndiff --git ', 1);
  return rest.slice(0, next < 0 ? undefined : next).split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).map((l) => l.slice(1)).join('\n');
}

// A deterministic catalog shaped like the live one (2026-10-01: Austin 820, Caltrans 3392, TfL 814).
function lcg(seed: number) { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32); }
type Cam = { id: string; name: string; city: string; provider: string; providerId: string; lat: number; lon: number; feedType: string; sourceKind: string; license: string };
function cluster(providerId: string, provider: string, license: string, city: string, lat: number, lon: number, n: number, spreadDeg: number, seed: number): Cam[] {
  const rnd = lcg(seed);
  return Array.from({ length: n }, (_, i) => ({ id: `${providerId}-${city.toLowerCase().replace(/\W+/g, '')}-${i}`, name: `${city} cam ${i}`, city, provider, providerId,
    lat: lat + (rnd() - 0.5) * spreadDeg, lon: lon + (rnd() - 0.5) * spreadDeg, feedType: 'image', sourceKind: `${providerId}-open-data`, license }));
}
const CT = ['caltrans', 'Caltrans', 'Public Caltrans highway camera frame'] as const;
const CATALOG: Cam[] = [
  ...cluster('austin', 'Austin Transportation & Public Works', 'Public city traffic camera frame', 'Austin', 30.30, -97.74, 820, 0.45, 1),
  ...cluster(...CT, 'San Francisco', 37.77, -122.42, 500, 0.6, 2), ...cluster(...CT, 'Los Angeles', 34.05, -118.24, 900, 0.8, 3),
  ...cluster(...CT, 'San Diego', 32.72, -117.16, 400, 0.5, 4), ...cluster(...CT, 'Sacramento', 38.58, -121.49, 400, 0.5, 5),
  ...cluster(...CT, 'Fresno', 36.74, -119.79, 150, 0.15, 6), ...cluster(...CT, 'Redding', 40.59, -122.39, 80, 0.4, 7),
  ...cluster(...CT, 'Bakersfield', 35.37, -119.02, 120, 0.4, 8), ...cluster(...CT, 'Hornbrook', 41.90, -122.56, 40, 0.3, 9),
  ...cluster('tfl', 'Transport for London', 'Powered by TfL Open Data', 'London', 51.50, -0.12, 814, 0.5, 10),
];
const OK = (count: number) => ({ state: 'ok', count, error: '', fetchedAt: '2026-10-01T14:28:01.582Z', fetchMs: 900 });
const PLACES = {
  fresno: { label: 'Fresno, California', lat: 36.7378, lon: -119.7871 },
  redding: { label: 'Redding, California', lat: 40.5865, lon: -122.3917 },
  london: { label: 'Greater London, England', lat: 51.5074, lon: -0.1278 },
  paris: { label: 'Paris, France', lat: 48.8566, lon: 2.3522 },
  seattle: { label: 'Seattle, Washington', lat: 47.6062, lon: -122.3321 },
  nyc: { label: 'New York City', lat: 40.7128, lon: -74.006 },
  phoenix: { label: 'Phoenix, Arizona', lat: 33.4484, lon: -112.074 },
  helsinki: { label: 'Helsinki, Finland', lat: 60.1699, lon: 24.9384 },
  hongkong: { label: 'Hong Kong', lat: 22.3193, lon: 114.1694 },
};
// The ten restored providers, the exact hosts each may reach (catalog + frames), and nothing else.
const RESTORED = ['wsdot', 'nycdot', 'az511', 'hktd', 'nzta', 'digitraffic', 'drivebc', 'toronto', 'datagovsg', 'vegagerdin'];
const EGRESS_HOSTS = [
  'data.austintexas.gov', 'cctv.austinmobility.io', 'cwwp2.dot.ca.gov', 'api.tfl.gov.uk', 's3-eu-west-1.amazonaws.com',
  'www.wsdot.wa.gov', 'images.wsdot.wa.gov', 'webcams.nyctmc.org', 'az511.com', 'www.az511.com', 'static.data.gov.hk', 'tdcctv.data.one.gov.hk',
  'trafficnz.info', 'tie.digitraffic.fi', 'weathercam.digitraffic.fi', 'www.drivebc.ca', 'ckan0.cf.opendata.inter.prod-toronto.ca', 'opendata.toronto.ca',
  'api.data.gov.sg', 'images.data.gov.sg', 'gagnaveita.vegagerdin.is', 'www.vegagerdin.is',
];
// AZ511 needs a developer key, so no live sample could be recorded: this is the response shape from the
// official documentation (az511.com/help/endpoint/cameras), with one Phoenix camera in that same shape.
const AZ511_DOC_SHAPED = [
  { Id: 2056, Source: 'AZDOT', Roadway: 'SR-95', Latitude: 35.172449, Longitude: -114.566108, Location: 'SR-95 @SR68 Laughlin Rd', Views: [{ Id: 960, Url: 'https://az511.com/map/Cctv/960', Status: 'Enabled', Description: 'SR-95 NB 249.80 @SR68 Laughlin Rd' }] },
  { Id: 9001, Source: 'AZDOT', Roadway: 'I-10', Latitude: 33.4608, Longitude: -112.0648, Location: 'I-10 @7th St', Views: [{ Id: 9101, Url: 'https://az511.com/map/Cctv/9101', Status: 'Enabled', Description: 'I-10 EB @7th St' }, { Id: 9102, Url: 'https://az511.com/map/Cctv/9102', Status: 'Disabled', Description: 'I-10 WB @7th St' }] },
];

async function main() {
  const patch = readFileSync(PATCH, 'utf8');
  const server = await import('../../server/src/runtime/place-intel.ts');
  type Deps = import('../../server/src/runtime/place-intel.ts').PlaceIntelDeps;

  console.log("GOD'S EYE CAMERA REGISTRY — the patch carries it");
  const registrySource = newFileFromPatch(patch, 'src/solomon/cameraRegistry.js');
  const vite = addedLines(patch, 'vite.config.js');
  await check('RG-01', 'the Solomon patch creates src/solomon/cameraRegistry.js (the /near registry is reproducible, not a hand edit)', () => {
    assert.ok(registrySource, 'tools/gods-eye/solomon-gods-eye.patch has no src/solomon/cameraRegistry.js — a rebuilt God\'s Eye has no /api/cctv/near');
    assert.match(registrySource!, /export function camerasNear\(/);
  });
  await check('RG-02', 'vite.config.js serves GET /api/cctv/near + /providers from the registry over the FULL catalog', () => {
    assert.match(vite, /import \{[^}]*\bcamerasNear,[^}]*\bparseNearQuery,[^}]*\bproviderRows,?[^}]*\} from '\.\/src\/solomon\/cameraRegistry\.js'/);
    assert.match(vite, /url\.pathname === '\/near' \|\| url\.pathname === '\/providers'/);
    assert.match(vite, /camerasNear\(_cctvFullCatalog, _cctvProviderState, query\)/);
    for (const id of ['austin', 'caltrans', 'tfl']) assert.match(vite, new RegExp(`recordCctvProvider\\('${id}', startedAt, \\{ cameras`), `${id} pack must record its UNCUT catalog`);
  });
  await check('RG-03', 'no metro cut on the place path: all 12 Caltrans districts; frames resolve against the full catalog', () => {
    assert.match(vite, /const DEFAULT_CALTRANS_DISTRICTS = '1,2,3,4,5,6,7,8,9,10,11,12';/);
    assert.match(vite, /sourceById = \{ get: \(id\) => cappedById\.get\(id\) \?\? _cctvFullById\.get\(id\) \}/);
  });
  if (!registrySource) {
    console.log(`\n${passed} passed, ${failed} failed — the registry is not in the patch; nothing else can run.`);
    process.exit(1);
  }

  const scratch = mkdtempSync(join(tmpdir(), 'gods-eye-registry-'));
  const registryPath = join(scratch, 'cameraRegistry.mjs');
  writeFileSync(registryPath, registrySource);
  type ProviderDef = { id: string; name: string; license: string; bbox: number[]; catalogUrls: string[]; framePrefixes: string[]; catalog?: { url: string; format: string; keyEnv?: string } };
  const reg = await import(pathToFileURL(registryPath).href) as {
    camerasNear: (catalog: unknown[], states: Map<string, unknown>, q: { lat: number; lon: number; km: number; limit: number }) => Record<string, any>;
    parseNearQuery: (p: URLSearchParams) => { lat: number; lon: number; km: number; limit: number; waitMs: number } | null;
    providerRows: (states: Map<string, unknown>) => Array<Record<string, unknown>>;
    CCTV_PROVIDERS: ReadonlyArray<ProviderDef>;
    REGISTRY_LOADED_PROVIDERS: ReadonlyArray<ProviderDef>;
    CCTV_EGRESS_PREFIXES: ReadonlyArray<string>;
    CCTV_EGRESS_HOSTS: ReadonlyArray<string>;
    catalogRequest: (p: ProviderDef, env: Record<string, string | undefined>) => { url?: string; format?: string; headers?: Record<string, string>; needsKey?: string } | null;
    parseProviderCatalog: (p: ProviderDef, body: unknown) => { cameras: Array<Record<string, any>>; dropped: number };
    isAllowedCctvUrl: (url: string) => boolean;
  };
  const byId = (id: string) => reg.CCTV_PROVIDERS.find((p) => p.id === id)!;
  const countOf = (catalog: Array<{ providerId: string }>, id: string) => catalog.filter((c) => c.providerId === id).length;
  const allOk = (catalog: Array<{ providerId: string }>) => new Map<string, unknown>(reg.CCTV_PROVIDERS.map((p) => [p.id, OK(countOf(catalog, p.id))]));
  const ALL_OK = allOk(CATALOG);
  // What place-intel sees: the registry answer after an HTTP JSON round trip, through its own parser.
  const nearVia = (catalog: unknown[], states: Map<string, unknown>) => async (lat: number, lon: number, km: number) =>
    server.parseCamerasNear(JSON.parse(JSON.stringify(reg.camerasNear(catalog, states, { lat, lon, km, limit: 50 }))));
  const deps = (over: Partial<Deps> = {}): Partial<Deps> => ({
    geocode: async (place) => Object.values(PLACES).find((p) => p.label.toLowerCase().startsWith(place.toLowerCase())) ?? null,
    home: () => ({ kind: 'ask', prompt: 'Where is this Solomon installed?' }),
    camerasNear: nearVia(CATALOG, ALL_OK),
    probeFrame: async () => ({ ok: true, source: 'upstream-image', contentType: 'image/jpeg', bytes: Buffer.from([1]) }),
    renderMap: async (lat, lon) => ({ ...server.mapExtent(lat, lon), kind: 'osm-raster', imageUrl: '/api/place-intel/map/map-000000000000000000000000.png', attribution: '© OpenStreetMap contributors', cached: true }),
    readOsiris: async () => ({ raws: [], views: [], failures: [] }),
    aircraftDirect: async () => [],
    now: () => Date.parse('2026-10-01T12:00:00Z'),
    ...over,
  });

  console.log("\nGOD'S EYE CAMERA REGISTRY — spatial query (module read from the patch)");
  await check('RG-04', 'the bug, reproduced: upstream\'s downtown-cut list finds 0 cameras at Fresno/Redding; the registry finds them', () => {
    // Upstream /sources: each pack cut to the cameras nearest its fixed anchors (Austin 250, TfL 250, Caltrans 300 around SF/LA/SD/Sacramento).
    const cut = (cams: Cam[], n: number, anchors: Array<[number, number]>) => [...cams].sort((a, b) =>
      Math.min(...anchors.map(([la, lo]) => Math.hypot(a.lat - la, a.lon - lo))) - Math.min(...anchors.map(([la, lo]) => Math.hypot(b.lat - la, b.lon - lo)))).slice(0, n);
    const upstream = [
      ...cut(CATALOG.filter((c) => c.providerId === 'austin'), 250, [[30.2672, -97.7431]]),
      ...cut(CATALOG.filter((c) => c.providerId === 'caltrans'), 300, [[37.7793, -122.4193], [34.0537, -118.2428], [32.7157, -117.1611], [38.5816, -121.4944]]),
      ...cut(CATALOG.filter((c) => c.providerId === 'tfl'), 250, [[51.5074, -0.1278]]),
    ];
    assert.equal(upstream.length, 800);
    for (const p of [PLACES.fresno, PLACES.redding]) {
      const before = server.camerasNearFromSources(upstream, p.lat, p.lon, 25);
      const after = reg.camerasNear(CATALOG, ALL_OK, { lat: p.lat, lon: p.lon, km: 25, limit: 50 });
      assert.equal(before.cameras.length, 0, `${p.label}: the cut list should have nothing (that is the bug)`);
      assert.ok(after.totalWithin > 0 && after.cameras.length > 0 && after.cameras[0].distanceKm < 25, `${p.label}: registry found ${after.totalWithin}`);
    }
  });
  await check('RG-05', 'no worldwide cap: every camera of every provider is searchable; results nearest first, limited per query only', () => {
    const near = reg.camerasNear(CATALOG, ALL_OK, { lat: PLACES.london.lat, lon: PLACES.london.lon, km: 25, limit: 50 });
    assert.equal(near.totalCameras, CATALOG.length);
    assert.ok(CATALOG.length > 1200, 'catalog larger than upstream\'s hard 1200 /sources ceiling');
    assert.ok(near.totalWithin > 250, `all London cameras within 25 km are counted (${near.totalWithin}), not upstream's 250`);
    assert.equal(near.cameras.length, 50);
    assert.ok(near.cameras.every((c: { distanceKm: number }, i: number, a: Array<{ distanceKm: number }>) => i === 0 || a[i - 1].distanceKm <= c.distanceKm));
    assert.deepEqual(near.coverage.providers.map((p: { id: string }) => p.id), ['tfl']);
  });
  await check('RG-06', 'outside every provider (Paris): covered=false, the real nearest camera at any distance, all 13 providers listed', () => {
    const near = reg.camerasNear(CATALOG, ALL_OK, { lat: PLACES.paris.lat, lon: PLACES.paris.lon, km: 25, limit: 50 });
    assert.equal(near.totalWithin, 0);
    assert.equal(near.coverage.covered, false);
    assert.equal(near.nearest.city, 'London');
    assert.ok(near.nearest.distanceKm > 250);
    assert.equal(near.providers.length, 13);
    assert.ok(near.providers.every((p: { state: string }) => p.state === 'ok'));
  });
  await check('RG-07', 'a provider that failed or is still loading is NAMED where it would cover the point; disabled never covers', () => {
    const failed = new Map(ALL_OK); failed.set('caltrans', { state: 'failed', count: 0, error: 'HTTP 503', fetchedAt: null, fetchMs: 40 });
    const noCaltrans = CATALOG.filter((c) => c.providerId !== 'caltrans');
    const atFresno = reg.camerasNear(noCaltrans, failed, { lat: PLACES.fresno.lat, lon: PLACES.fresno.lon, km: 25, limit: 50 });
    assert.equal(atFresno.coverage.covered, true);
    assert.deepEqual(atFresno.coverage.providers.map((p: { id: string; state: string }) => `${p.id}:${p.state}`), ['caltrans:failed']);
    const loading = new Map(reg.CCTV_PROVIDERS.map((p) => [p.id, { state: 'loading' }] as [string, unknown]));
    loading.set('tfl', { state: 'disabled' });
    const cold = reg.camerasNear([], loading, { lat: PLACES.london.lat, lon: PLACES.london.lon, km: 25, limit: 50 });
    assert.equal(cold.coverage.covered, false, 'a disabled provider never claims a point');
    const idle = reg.providerRows(new Map());
    assert.equal(idle.length, 13);
    assert.ok(idle.every((p) => p.state === 'idle'));
  });
  await check('RG-08', '?lat&lon parsing: a blank or missing coordinate is refused, never read as 0,0; km/limit/wait bounded', () => {
    assert.equal(reg.parseNearQuery(new URLSearchParams('lat=&lon=')), null);
    assert.equal(reg.parseNearQuery(new URLSearchParams('lon=10')), null);
    assert.equal(reg.parseNearQuery(new URLSearchParams('lat=91&lon=0')), null);
    assert.deepEqual(reg.parseNearQuery(new URLSearchParams('lat=36.7&lon=-119.8&km=9999&limit=0&wait=99999')), { lat: 36.7, lon: -119.8, km: 500, limit: 1, waitMs: 15000 });
    assert.deepEqual(reg.parseNearQuery(new URLSearchParams('lat=0&lon=0')), { lat: 0, lon: 0, km: 25, limit: 50, waitMs: 0 });
  });

  console.log('\nGOD\'S EYE CAMERA REGISTRY — through place-intel (the place view the operator sees)');
  await check('RG-09', 'Fresno: the place view shows cameras with live frames (was 0: "nearest official camera is 244 km away")', async () => {
    const d = await server.buildPlaceIntel({ place: 'Fresno' }, deps());
    const cams = d.items.filter((i) => i.kind === 'camera');
    assert.equal(cams.length, server.CAMERA_CAP);
    assert.ok(cams.every((c) => c.freshness === 'live' && (c.distanceKm ?? 99) <= server.CAMERA_KM));
    assert.match(d.cameraAnswer!.statement, /^6 cameras within 5 km$/);
    assert.match(d.steps.find((s) => s.id === 'cameras')!.detail, /13\/13 official feeds \([\d,]+ cameras\)/);
  });
  await check('RG-10', 'Paris (no official feed): the honest answer names the gap ("no official public camera feed covers this region"), not a 404 fallback', async () => {
    const d = await server.buildPlaceIntel({ place: 'Paris' }, deps());
    assert.equal(d.items.filter((i) => i.kind === 'camera').length, 0);
    assert.match(d.cameraAnswer!.statement, /^no official public camera feed covers this region; nearest official camera is [\d,]+ km away \(London, Transport for London\)$/);
    assert.equal(d.cameraAnswer!.covered, false);
  });
  await check('RG-11', 'Fresno with the Caltrans feed down: "Caltrans camera feed unavailable — cameras here unknown", never "no cameras"', async () => {
    const failed = new Map(ALL_OK); failed.set('caltrans', { state: 'failed', count: 0, error: 'HTTP 503', fetchedAt: null, fetchMs: 40 });
    const d = await server.buildPlaceIntel({ place: 'Fresno' }, deps({ camerasNear: nearVia(CATALOG.filter((c) => c.providerId !== 'caltrans'), failed) }));
    assert.match(d.cameraAnswer!.statement, /^Caltrans camera feed unavailable — cameras here unknown/);
    assert.ok(d.notes.some((n) => /Camera feeds not available right now: Caltrans \(HTTP 503\)/.test(n)));
  });

  console.log('\nGOD\'S EYE CAMERA REGISTRY — the ten restored providers (official open-data catalogs only)');
  const samples = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'catalog-samples.json'), 'utf8')) as { recordedAt: string; samples: Record<string, unknown> };
  await check('RG-14', 'all ten restored, each from its agency\'s own catalog (exact https host on the egress allowlist) with its license string', () => {
    assert.deepEqual(reg.REGISTRY_LOADED_PROVIDERS.map((p) => p.id), RESTORED);
    assert.equal(reg.CCTV_PROVIDERS.length, 13);
    for (const p of reg.REGISTRY_LOADED_PROVIDERS) {
      const host = new URL(p.catalog!.url).hostname;
      assert.ok(p.catalog!.url.startsWith('https://') && reg.CCTV_EGRESS_HOSTS.includes(host), `${p.id}: catalog host ${host}`);
      assert.ok(p.license.length > 8 && p.name.length > 2, `${p.id}: license/attribution`);
      assert.ok(p.framePrefixes.length && p.framePrefixes.every((f) => /^https:\/\/[a-z0-9.-]+\/[^\s]*$/.test(f)), `${p.id}: frame prefixes are https, host-anchored`);
    }
    // The allowlist is exactly these hosts — a new one is a deliberate, reviewed change, never a side effect.
    assert.deepEqual([...reg.CCTV_EGRESS_HOSTS].sort(), [...EGRESS_HOSTS].sort());
    assert.ok(!/aggregat|scrape|wasatchroads|github\.com/i.test(JSON.stringify(reg.CCTV_EGRESS_PREFIXES)), 'no aggregator / scraped source');
  });
  await check('RG-15', 'AZ511 needs a developer key: without AZ511_API_KEY it is "needs-key"; the key only ever rides the catalog request; none is in the patch', () => {
    const az = byId('az511');
    assert.deepEqual(reg.catalogRequest(az, {}), { needsKey: 'AZ511_API_KEY', keyHelp: 'a free AZ511 developer key (az511.com/developers)' });
    const withKey = reg.catalogRequest(az, { AZ511_API_KEY: 'k-123' })!;
    assert.equal(withKey.url, 'https://az511.com/api/v2/get/cameras?format=json&key=k-123');
    assert.ok(!reg.CCTV_EGRESS_PREFIXES.some((u) => u.includes('k-123')));
    assert.doesNotMatch(registrySource!, /key=[A-Za-z0-9]{6,}/, 'no developer key is hard-coded in the registry');
    for (const p of reg.REGISTRY_LOADED_PROVIDERS.filter((x) => x.id !== 'az511')) assert.ok(!reg.catalogRequest(p, {})!.needsKey, `${p.id} is keyless`);
  });
  await check('RG-16', `every keyless parser reads its agency's RAW response (recorded ${samples.recordedAt.slice(0, 10)}); off-host frames are dropped`, () => {
    for (const id of RESTORED.filter((x) => x !== 'az511')) {
      const { cameras } = reg.parseProviderCatalog(byId(id), samples.samples[id]);
      assert.ok(cameras.length > 0, `${id}: parsed 0 cameras from its recorded sample`);
      assert.ok(cameras.every((c) => c.license === byId(id).license && reg.isAllowedCctvUrl(c.url) && Number.isFinite(c.lat) && Number.isFinite(c.lon)), `${id}: every camera licensed, pinned, located`);
    }
    // WSDOT's layer lists cooperating agencies' webcams (tripcheck.com, private sites): kept off the allowlist, dropped.
    const ws = reg.parseProviderCatalog(byId('wsdot'), samples.samples.wsdot);
    assert.ok(ws.dropped >= 1 && ws.cameras.every((c) => c.url.startsWith('https://images.wsdot.wa.gov/')));
    const az = reg.parseProviderCatalog(byId('az511'), AZ511_DOC_SHAPED);
    assert.deepEqual(az.cameras.map((c) => c.id), ['az511-960', 'az511-9101'], 'one camera per ENABLED view');
    assert.equal(reg.isAllowedCctvUrl('https://images.wsdot.wa.gov.evil.example/x.jpg'), false);
    assert.equal(reg.isAllowedCctvUrl('http://images.wsdot.wa.gov/x.jpg'), false);
  });
  // The registry as it stands once the providers load: the recorded raw samples + the synthetic US/UK catalog.
  const restoredCatalog = [
    ...CATALOG,
    ...RESTORED.flatMap((id) => reg.parseProviderCatalog(byId(id), id === 'az511' ? AZ511_DOC_SHAPED : samples.samples[id]).cameras.map((c) => ({ ...c, providerId: id }))),
  ];
  const restoredOk = allOk(restoredCatalog);
  const needsKey = new Map(restoredOk); needsKey.set('az511', { state: 'needs-key', count: 0, error: 'needs a free AZ511 developer key (az511.com/developers) in AZ511_API_KEY', fetchedAt: null, fetchMs: null });
  const withoutAz = restoredCatalog.filter((c) => c.providerId !== 'az511');
  await check('RG-17', 'once loaded: Seattle, New York, Helsinki and Hong Kong get their own agency\'s cameras with live frames (were 0)', async () => {
    const want: Array<[keyof typeof PLACES, string]> = [['seattle', 'WSDOT (Washington State DOT)'], ['nyc', 'NYC DOT'], ['helsinki', 'Fintraffic Digitraffic'], ['hongkong', 'Hong Kong Transport Department']];
    for (const [key, provider] of want) {
      const d = await server.buildPlaceIntel({ place: PLACES[key].label }, deps({ camerasNear: nearVia(withoutAz, needsKey) }));
      const cams = d.items.filter((i) => i.kind === 'camera');
      assert.ok(cams.length > 0, `${PLACES[key].label}: ${d.cameraAnswer?.statement}`);
      assert.ok(cams.every((c) => c.source.startsWith(provider) && c.freshness === 'live'), `${PLACES[key].label}: ${cams.map((c) => c.source).join(' | ')}`);
      assert.equal(d.cameraAnswer!.covered, true);
    }
  });
  await check('RG-18', 'Phoenix without AZ511_API_KEY: "AZ511 … camera feed unavailable — cameras here unknown" + the key named; with a key, Phoenix cameras', async () => {
    const d = await server.buildPlaceIntel({ place: 'Phoenix' }, deps({ camerasNear: nearVia(withoutAz, needsKey) }));
    assert.equal(d.items.filter((i) => i.kind === 'camera').length, 0);
    assert.match(d.cameraAnswer!.statement, /^AZ511 \/ Arizona DOT camera feed unavailable — cameras here unknown/);
    assert.ok(d.notes.some((n) => /AZ511 \/ Arizona DOT \(needs a free AZ511 developer key \(az511\.com\/developers\) in AZ511_API_KEY\)/.test(n)), d.notes.join(' | '));
    const keyed = await server.buildPlaceIntel({ place: 'Phoenix' }, deps({ camerasNear: nearVia(restoredCatalog, restoredOk) }));
    assert.deepEqual(keyed.items.filter((i) => i.kind === 'camera').map((c) => c.key), ['camera:az511-9101']);
  });
  await check('RG-19', 'per-provider honest failure: HK feed down / Digitraffic still loading are NAMED at their own cities; neighbours unaffected', async () => {
    const hkDown = new Map(needsKey); hkDown.set('hktd', { state: 'failed', count: 0, error: 'HTTP 503', fetchedAt: null, fetchMs: 30 });
    const fiLoading = new Map(hkDown); fiLoading.set('digitraffic', { state: 'loading', count: 0, error: '', fetchedAt: null, fetchMs: null });
    const catalog = withoutAz.filter((c) => c.providerId !== 'hktd' && c.providerId !== 'digitraffic');
    const hk = await server.buildPlaceIntel({ place: 'Hong Kong' }, deps({ camerasNear: nearVia(catalog, fiLoading) }));
    assert.match(hk.cameraAnswer!.statement, /^Hong Kong Transport Department camera feed unavailable — cameras here unknown/);
    const fi = await server.buildPlaceIntel({ place: 'Helsinki' }, deps({ camerasNear: nearVia(catalog, fiLoading) }));
    assert.match(fi.cameraAnswer!.statement, /^Fintraffic Digitraffic camera feed unavailable — cameras here unknown/);
    assert.ok(fi.notes.some((n) => /Fintraffic Digitraffic \(still loading\)/.test(n)));
    const ny = await server.buildPlaceIntel({ place: 'New York' }, deps({ camerasNear: nearVia(catalog, fiLoading) }));
    assert.ok(ny.items.some((i) => i.kind === 'camera'), 'New York still has its cameras while HK/Finland are down');
  });

  console.log('\nGOD\'S EYE CAMERA REGISTRY — "Set up God\'s Eye" brings an existing install up to the current patch');
  const setup = await import(pathToFileURL(join(REPO, 'scripts', 'gods-eye-setup.mjs')).href) as {
    syncSolomonPatch?: (o: { root: string; patch: string; pin: string; log?: (s: string) => void }) => 'current' | 'applied' | 'upgraded';
    patchPaths?: (t: string) => { touched: string[]; created: string[] };
  };
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'pipe' }).toString().trim();
  const makeUpstream = () => {
    const dir = mkdtempSync(join(scratch, 'upstream-'));
    git(dir, 'init', '--quiet');
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'src', 'main.js'), 'main\n');
    writeFileSync(join(dir, 'vite.config.js'), 'config\n');
    git(dir, 'add', '.'); git(dir, 'commit', '--quiet', '-m', 'upstream');
    return { dir, pin: git(dir, 'rev-parse', 'HEAD') };
  };
  const OLD_PATCH = [
    'diff --git a/src/main.js b/src/main.js', '--- a/src/main.js', '+++ b/src/main.js', '@@ -1 +1,2 @@', ' main', '+keyless',
    'diff --git a/src/solomon/bridge.js b/src/solomon/bridge.js', 'new file mode 100644', '--- /dev/null', '+++ b/src/solomon/bridge.js', '@@ -0,0 +1 @@', '+bridge v1', '',
  ].join('\n');
  const NEW_PATCH = [
    'diff --git a/src/main.js b/src/main.js', '--- a/src/main.js', '+++ b/src/main.js', '@@ -1 +1,2 @@', ' main', '+keyless',
    'diff --git a/src/solomon/bridge.js b/src/solomon/bridge.js', 'new file mode 100644', '--- /dev/null', '+++ b/src/solomon/bridge.js', '@@ -0,0 +1 @@', '+bridge v2',
    'diff --git a/src/solomon/cameraRegistry.js b/src/solomon/cameraRegistry.js', 'new file mode 100644', '--- /dev/null', '+++ b/src/solomon/cameraRegistry.js', '@@ -0,0 +1 @@', '+registry',
    'diff --git a/vite.config.js b/vite.config.js', '--- a/vite.config.js', '+++ b/vite.config.js', '@@ -1 +1,2 @@', ' config', '+near', '',
  ].join('\n');
  const oldPatchFile = join(scratch, 'old.patch'); writeFileSync(oldPatchFile, OLD_PATCH);
  const newPatchFile = join(scratch, 'new.patch'); writeFileSync(newPatchFile, NEW_PATCH);
  await check('RG-12', 'an install carrying the OLDER patch (bridge.js present) is upgraded — "bridge.js exists" is no longer "patched"', () => {
    assert.equal(typeof setup.syncSolomonPatch, 'function', 'scripts/gods-eye-setup.mjs exports no syncSolomonPatch: setup still skips any checkout that has bridge.js');
    const { dir, pin } = makeUpstream();
    git(dir, 'apply', oldPatchFile);
    writeFileSync(join(dir, 'src', 'solomon', 'operator-notes.js'), 'hand edit outside the patch\n');
    const logs: string[] = [];
    assert.equal(setup.syncSolomonPatch!({ root: dir, patch: newPatchFile, pin, log: (s) => logs.push(s) }), 'upgraded');
    assert.equal(readFileSync(join(dir, 'src', 'solomon', 'cameraRegistry.js'), 'utf8'), 'registry\n');
    assert.equal(readFileSync(join(dir, 'src', 'solomon', 'bridge.js'), 'utf8'), 'bridge v2\n');
    assert.equal(readFileSync(join(dir, 'vite.config.js'), 'utf8'), 'config\nnear\n');
    assert.equal(readFileSync(join(dir, 'src', 'main.js'), 'utf8'), 'main\nkeyless\n', 'the old hunk is not applied twice');
    assert.ok(existsSync(join(dir, 'src', 'solomon', 'operator-notes.js')), 'a file outside the patch is left alone');
    const backups = readdirSync(join(dir, '.solomon-backups'));
    assert.equal(backups.length, 1);
    assert.equal(readFileSync(join(dir, '.solomon-backups', backups[0], 'src', 'solomon', 'bridge.js'), 'utf8'), 'bridge v1\n', 'the replaced files are kept');
    assert.ok(logs.some((l) => /replacing an older Solomon patch/.test(l)));
    assert.equal(setup.syncSolomonPatch!({ root: dir, patch: newPatchFile, pin }), 'current', 'idempotent');
  });
  await check('RG-13', 'a pristine checkout gets the patch applied; the real patch lists the registry among the files it creates', () => {
    const { dir, pin } = makeUpstream();
    assert.equal(setup.syncSolomonPatch!({ root: dir, patch: newPatchFile, pin }), 'applied');
    assert.ok(!existsSync(join(dir, '.solomon-backups')), 'nothing to back up on a fresh install');
    const real = setup.patchPaths!(patch);
    assert.deepEqual(real.created, ['src/solomon/bridge.js', 'src/solomon/cameraRegistry.js']);
    assert.ok(real.touched.includes('vite.config.js'));
  });

  if (process.env.GODS_EYE_REGISTRY_LIVE === '1') {
    console.log('\nGOD\'S EYE CAMERA REGISTRY — LIVE (a running, patched God\'s Eye)');
    const base = `http://127.0.0.1:${Number(process.env.SOLOMON_GODS_EYE_PORT || 4173)}`;
    await check('RG-L1', `${base}/api/cctv/near answers (not 404) with every provider's full catalog`, async () => {
      const res = await fetch(`${base}/api/cctv/near?lat=${PLACES.fresno.lat}&lon=${PLACES.fresno.lon}&km=25&limit=50&wait=15000`);
      assert.equal(res.status, 200, `HTTP ${res.status} — this God's Eye was set up from a patch without the registry`);
      const body = await res.json() as Record<string, any>;
      const parsed = server.parseCamerasNear(body);
      console.log(`      Fresno: ${body.totalWithin} within 25 km · ${parsed.totalCameras} cameras · ${parsed.providers.map((p) => `${p.id} ${p.state} ${p.count}`).join(', ')}`);
      assert.ok(parsed.totalCameras > 800 && body.totalWithin > 0 && parsed.covered === true);
    });
    await check('RG-L2', 'restored providers answer live at Seattle, New York, Helsinki, Hong Kong; Phoenix is covered or honestly needs a key', async () => {
      for (const key of ['seattle', 'nyc', 'helsinki', 'hongkong', 'phoenix'] as const) {
        const body = await (await fetch(`${base}/api/cctv/near?lat=${PLACES[key].lat}&lon=${PLACES[key].lon}&km=25&limit=50&wait=15000`)).json() as Record<string, any>;
        const covering = (body.coverage?.providers ?? []).map((p: { id: string; state: string }) => `${p.id}:${p.state}`);
        console.log(`      ${PLACES[key].label}: ${body.totalWithin} within 25 km · covered by ${covering.join(', ') || 'none'}`);
        if (key === 'phoenix') assert.ok(body.totalWithin > 0 || covering.includes('az511:needs-key'), 'Phoenix: cameras, or AZ511 named as needing its key');
        else assert.ok(body.totalWithin > 0, `${PLACES[key].label}: no cameras`);
      }
    });
  }

  rmSync(scratch, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}

main().catch((error) => { console.error(error); process.exit(1); });
