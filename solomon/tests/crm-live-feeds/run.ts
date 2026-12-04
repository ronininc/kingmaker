// CRM LIVE FEEDS — Solomon's map reads the operator's CRM live layers server-side (no Chrome needed),
// governed, catalog-allowlisted, sanitized, and honest when a feed is down. Hermetic: an injected
// fetcher stands in for the CRM, so no network is touched.
import assert from 'node:assert/strict';
import {
  getCrmFeedCatalog, getCrmFeed, sanitizeFeatureCollection, crmFeedsOrigin, crmFeedsEnabled,
  __resetCrmLiveFeedsForTest, DEFAULT_CRM_FEEDS_ORIGIN, type CrmFeedFetcher,
} from '../../server/src/runtime/crm-live-feeds.js';

let passed = 0;
const ok = (id: string, detail: string) => { passed += 1; console.log(`  PASS ${id} ${detail}`); };

const CATALOG = JSON.stringify({ feeds: [
  { id: 'flights', label: 'Aircraft · live ADS-B', kind: 'flight', status: 'live', refresh_ms: 12000, color: '#7fd4ff', default_on: false },
  { id: 'fires', label: 'Active fires · NASA FIRMS', kind: 'fire', status: 'needs_key', hint: 'Add the free FIRMS_MAP_KEY secret.', refresh_ms: 600000, color: '#ff6b4a' },
  { id: '../admin', label: 'traversal', status: 'live' },
  { id: 'weather', label: 'Weather', kind: 'weather', status: 'live', refresh_ms: 300000, color: 'red;background:url(x)' },
] });
const FLIGHTS = JSON.stringify({ type: 'FeatureCollection', features: [
  { type: 'Feature', geometry: { type: 'Point', coordinates: [-112.07, 33.45, 9000] }, properties: { callsign: 'SWA123', alt: 9000, nested: { a: 1 }, html: '<script>x</script>' } },
  { type: 'Feature', geometry: { type: 'Point', coordinates: [500, 33] }, properties: {} },
  { type: 'Feature', geometry: { type: 'GeometryCollection', geometries: [] }, properties: {} },
  { type: 'Feature', geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] }, properties: { event: 'Heat Advisory' } },
] });

function fakeCrm(routes: Record<string, string | 'TIMEOUT' | 'HTTP'>, seen: string[] = []): CrmFeedFetcher {
  return async (url) => {
    seen.push(url);
    const path = new URL(url).pathname;
    const body = routes[path];
    if (body === undefined || body === 'HTTP') return { ok: false, code: 'HTTP_ERROR', reason: 'HTTP 404', url, status: 404 };
    if (body === 'TIMEOUT') return { ok: false, code: 'TIMEOUT', reason: 'timed out', url };
    return { ok: true, url, requestedUrl: url, status: 200, contentType: 'application/json', body, truncated: false, redirectChain: [], resolvedIp: '203.0.113.9', byteLength: body.length };
  };
}

async function main(): Promise<void> {
  console.log('\n=== CRM LIVE FEEDS ===\n');
  const env = {} as NodeJS.ProcessEnv;

  // CLF-01 catalog: parsed, traversal id dropped, colour sanitized, refresh floored.
  __resetCrmLiveFeedsForTest();
  const catalog = await getCrmFeedCatalog({ env, fetcher: fakeCrm({ '/feeds/catalog': CATALOG }) });
  assert.equal(catalog.ok, true);
  assert.deepEqual(catalog.feeds.map((f) => f.id), ['flights', 'fires', 'weather'], 'a path-shaped id is never accepted');
  assert.equal(catalog.feeds.find((f) => f.id === 'weather')!.color, '#9fb3c8', 'a non-hex colour is replaced, never passed to the map');
  assert.equal(catalog.feeds.find((f) => f.id === 'flights')!.refreshMs, 12000);
  ok('CLF-01', 'catalog parsed; traversal id dropped; colour sanitized');

  // CLF-02 the catalog is the allowlist: an unlisted id is refused WITHOUT fetching it.
  const seen: string[] = [];
  __resetCrmLiveFeedsForTest();
  const unlisted = await getCrmFeed('admin', { env, fetcher: fakeCrm({ '/feeds/catalog': CATALOG, '/feeds/admin': '{}' }, seen) });
  assert.equal(unlisted.ok, false);
  assert.ok(!seen.some((u) => u.endsWith('/feeds/admin')), 'an unlisted feed is never requested');
  ok('CLF-02', `unlisted feed refused before any request: ${unlisted.reason}`);

  // CLF-03 a feed the CRM marks needs_key is reported with the CRM's own hint, not fetched.
  __resetCrmLiveFeedsForTest();
  const seen3: string[] = [];
  const fires = await getCrmFeed('fires', { env, fetcher: fakeCrm({ '/feeds/catalog': CATALOG }, seen3) });
  assert.equal(fires.ok, false);
  assert.match(String(fires.reason), /FIRMS_MAP_KEY/);
  assert.ok(!seen3.some((u) => u.endsWith('/feeds/fires')));
  ok('CLF-03', 'a needs_key feed says what is missing and is not fetched');

  // CLF-04 sanitizing: bad coordinates and unknown geometry dropped; nested props dropped; strings kept as data.
  const features = sanitizeFeatureCollection(FLIGHTS);
  assert.equal(features.length, 2, 'out-of-range point and GeometryCollection are dropped');
  assert.deepEqual(features[0].geometry.coordinates, [-112.07, 33.45, 9000]);
  assert.equal(features[0].properties.nested, undefined, 'nested objects never reach the map');
  assert.equal(features[0].properties.html, '<script>x</script>', 'text is carried as inert data (the map renders it as text, never markup)');
  assert.throws(() => sanitizeFeatureCollection('{"type":"Feature"}'), /FeatureCollection/);
  ok('CLF-04', 'untrusted GeoJSON is validated and rebuilt');

  // CLF-05 a live read returns the sanitized features; a second read inside refresh_ms is served from cache.
  __resetCrmLiveFeedsForTest();
  const seen5: string[] = [];
  let t = 1_000_000;
  const fetcher5 = fakeCrm({ '/feeds/catalog': CATALOG, '/feeds/flights': FLIGHTS }, seen5);
  const first = await getCrmFeed('flights', { env, fetcher: fetcher5, now: () => t });
  t += 5_000;
  const second = await getCrmFeed('flights', { env, fetcher: fetcher5, now: () => t });
  assert.equal(first.ok && second.ok, true);
  assert.equal(first.featureCount, 2);
  assert.equal(seen5.filter((u) => u.endsWith('/feeds/flights')).length, 1, 'polls inside refresh_ms reuse the copy');
  ok('CLF-05', 'live read + cache within the feed\'s own refresh interval');

  // CLF-06 the CRM goes quiet: the last good copy is served, marked stale, with the reason.
  t += 20_000;
  const stale = await getCrmFeed('flights', { env, fetcher: fakeCrm({ '/feeds/catalog': CATALOG, '/feeds/flights': 'TIMEOUT' }), now: () => t });
  assert.equal(stale.ok, true);
  assert.equal(stale.stale, true);
  assert.match(String(stale.reason), /did not answer within 8s/);
  ok('CLF-06', `a hung feed serves the last copy marked stale: ${stale.reason}`);

  // CLF-07 no prior copy + a hung feed: an explicit unavailable reason, never an empty "all quiet" layer.
  __resetCrmLiveFeedsForTest();
  const down = await getCrmFeed('flights', { env, fetcher: fakeCrm({ '/feeds/catalog': CATALOG, '/feeds/flights': 'TIMEOUT' }) });
  assert.equal(down.ok, false);
  assert.match(String(down.reason), /Aircraft · live ADS-B is unavailable right now/);
  ok('CLF-07', 'a hung feed with no copy is reported unavailable, not empty');

  // CLF-08 toggle + origin: switchable off; origin is https-only and origin-only.
  assert.equal(crmFeedsEnabled({ SOLOMON_CRM_FEEDS: 'off' } as NodeJS.ProcessEnv), false);
  const off = await getCrmFeedCatalog({ env: { SOLOMON_CRM_FEEDS: 'off' } as NodeJS.ProcessEnv, fetcher: async () => { throw new Error('must not fetch'); } });
  assert.equal(off.ok, false);
  assert.equal(crmFeedsOrigin({ SOLOMON_CRM_FEEDS_ORIGIN: 'http://127.0.0.1:8787' } as NodeJS.ProcessEnv), DEFAULT_CRM_FEEDS_ORIGIN, 'plain http is refused');
  assert.equal(crmFeedsOrigin({ SOLOMON_CRM_FEEDS_ORIGIN: 'https://crm.example.com/admin?x=1' } as NodeJS.ProcessEnv), 'https://crm.example.com');
  ok('CLF-08', 'switchable off without fetching; origin is https and origin-only');

  console.log(`\nCRM LIVE FEEDS: ${passed}/8 passed`);
}

main().catch((error) => { console.error(error); process.exit(1); });
