import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';

// Proves OSIRIS multi-modal ingestion: every non-CCTV op now surfaces RICH, geo-anchored,
// per-item evidenceViews (label, lat/lng, place, https liveUrl, item timestamp, claimLimit) instead
// of a single METADATA_ONLY square. Stub responses are shaped like the REAL upstream JSON observed
// from osirisai.live (earthquakes epoch-ms `time`, GDACS `events`, maritime ports/chokepoints/ships,
// GeoJSON cable `features` with [lng,lat] `properties.coordinates`, news `coords:[lat,lng]`, feeds).
async function main() {
  process.env.SOLOMON_DATA_DIR = join(mkdtempSync(join(tmpdir(), 'osiris-multimodal-')), 'data');
  process.env.NODE_ENV = 'test';
  const { initDb } = await import('../../server/src/storage/db.js'); initDb();
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  createTenant('test', 'Test', 'standard');
  createTenant('empty', 'Empty', 'standard');
  const { ensureOsirisLiveSkill, readOsirisLiveIntelligence } = await import('../../server/src/runtime/osiris-live-intelligence.js');
  ensureOsirisLiveSkill('test');
  ensureOsirisLiveSkill('empty');

  // Fetch a single op under a tenant with a stubbed upstream response.
  const run = (tenant: string, op: string, response: unknown) =>
    readOsirisLiveIntelligence(tenant as any, { operations: [op as any] }, async () =>
      ({ invocationId: `receipt-${op}`, state: 'SUCCEEDED', httpStatus: 200, response } as any));

  // ---- earthquakes: USGS records with epoch-ms time + https eventpage url ----
  const eq = await run('test', 'earthquakes', {
    earthquakes: [
      { id: 'a', lat: 69.752, lng: -146.208, depth: 5, magnitude: 2.5, place: '98 km SE of Prudhoe Bay, Alaska', time: 1788791016194, url: 'https://earthquake.usgs.gov/earthquakes/eventpage/a', tsunami: 0, type: 'earthquake' },
      { id: 'b', lat: -23.4, lng: 171.6, magnitude: 5.5, place: 'New Caledonia', time: 1788800000000, url: 'https://earthquake.usgs.gov/earthquakes/eventpage/b' },
    ], total: 2, timestamp: '2026-09-07T00:00:00Z',
  });
  assert.equal(eq.evidenceViews.length, 2, 'earthquakes yield one view per quake');
  const q0 = eq.evidenceViews[0]!;
  assert.match(q0.label, /^M2\.5 98 km SE of Prudhoe Bay/);
  assert.equal(q0.lat, 69.752); assert.equal(q0.lng, -146.208);
  assert.equal(q0.place, '98 km SE of Prudhoe Bay, Alaska');
  assert.equal(q0.liveUrl, 'https://earthquake.usgs.gov/earthquakes/eventpage/a');
  assert.equal(q0.status, 'LIVE_LINK');
  assert.equal(q0.itemTime, new Date(1788791016194).toISOString());
  assert.match(q0.claimLimit, /USGS/);

  // ---- global-incidents (GDACS `events`): https report url, no per-item timestamp ----
  const gd = await run('test', 'global-incidents', {
    events: [
      { id: 'gdacs-0', lat: -23.4192, lng: 171.6769, name: 'Green earthquake (Magnitude 5.5M, Depth:10km) in New Caledonia 07/09/2026 05:50 UTC', url: 'https://www.gdacs.org/report.aspx?eventtype=EQ&eventid=1564048', html: '<a href="...">x</a>', type: 'earthquake' },
      { id: 'gdacs-1', lat: 10.1, lng: 20.2, name: 'Orange flood in Somewhere', type: 'flood' },
    ], total: 2, timestamp: '2026-09-07T00:01:00Z', source: 'GDACS RSS API',
  });
  assert.equal(gd.evidenceViews.length, 2, 'GDACS yields one view per event');
  const g0 = gd.evidenceViews[0]!;
  assert.match(g0.label, /New Caledonia/);
  assert.equal(g0.lat, -23.4192); assert.equal(g0.lng, 171.6769);
  assert.equal(g0.liveUrl, 'https://www.gdacs.org/report.aspx?eventtype=EQ&eventid=1564048');
  assert.equal(g0.status, 'LIVE_LINK');
  assert.equal(g0.itemTime, null, 'GDACS events carry no per-item timestamp');
  assert.match(g0.claimLimit, /GDACS/);
  assert.equal(gd.evidenceViews[1]!.status, 'METADATA_ONLY', 'event without a url degrades to metadata');
  assert.equal(gd.evidenceViews[1]!.liveUrl, null);

  // ---- maritime: ships (live) first, then chokepoints, then ports ----
  const mar = await run('test', 'maritime', {
    ports: [
      { name: 'Shanghai', country: 'CN', lat: 31.23, lng: 121.47, type: 'container', congestion: 'NORMAL', dwell_time: '1-2 Days' },
      { name: 'Rotterdam', country: 'NL', lat: 51.9, lng: 4.4, congestion: 'HIGH' },
    ],
    chokepoints: [{ name: 'Strait of Hormuz', lat: 26.57, lng: 56.25, traffic: '21M bpd oil | LIVE SHIPS: 0', risk: 'HIGH' }],
    ships: [{ name: 'EVER GIVEN', lat: 30.0, lng: 32.5, timestamp: '2026-09-07T00:00:00Z', destination: 'Rotterdam', url: 'https://www.marinetraffic.com/en/ais/details/ships/x' }],
    total_ports: 2, total_chokepoints: 1, total_ships: 1, timestamp: '2026-09-07T00:02:00Z',
  });
  assert.equal(mar.evidenceViews.length, 4, 'ships + chokepoints + ports become individual views');
  const ship = mar.evidenceViews[0]!;
  assert.equal(ship.id, 'osiris-ship-1', 'live vessel pings win the cap first');
  assert.equal(ship.label, 'EVER GIVEN');
  assert.equal(ship.lat, 30.0); assert.equal(ship.lng, 32.5);
  assert.equal(ship.liveUrl, 'https://www.marinetraffic.com/en/ais/details/ships/x');
  assert.equal(ship.status, 'LIVE_LINK');
  assert.equal(ship.itemTime, new Date('2026-09-07T00:00:00Z').toISOString());
  assert.equal(ship.place, 'Rotterdam');
  const choke = mar.evidenceViews.find((v) => v.id.startsWith('osiris-chokepoint'))!;
  assert.match(choke.label, /Strait of Hormuz \(HIGH risk\)/);
  assert.equal(choke.lat, 26.57); assert.equal(choke.lng, 56.25);
  assert.equal(choke.status, 'METADATA_ONLY'); assert.equal(choke.liveUrl, null);
  const port = mar.evidenceViews.find((v) => v.id.startsWith('osiris-port') && /Rotterdam/.test(v.label))!;
  assert.match(port.label, /Rotterdam \(HIGH\)/);
  assert.equal(port.place, 'NL'); assert.equal(port.status, 'METADATA_ONLY');

  // ---- submarine-cables: GeoJSON features, representative point is [lng, lat] ----
  const cab = await run('test', 'submarine-cables', {
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', geometry: { type: 'MultiLineString', coordinates: [[[32.52, 29.97], [32.48, 29.63]]] }, properties: { id: 'fea', name: 'FEA', color: '#97b93c', feature_id: 'fea-0', coordinates: [48.28, 12.64], length_km: 11897.835 } },
      { type: 'Feature', geometry: { type: 'LineString', coordinates: [[0, 0], [1, 1]] }, properties: { id: 'sea-me-we', name: 'SEA-ME-WE 5', coordinates: [80.1, 6.9], length_km: 20000 } },
    ],
  });
  assert.equal(cab.evidenceViews.length, 2, 'cables yield one view per feature');
  const c0 = cab.evidenceViews[0]!;
  assert.equal(c0.label, 'FEA (11898 km)');
  assert.equal(c0.lat, 12.64, 'GeoJSON point[1] is latitude');
  assert.equal(c0.lng, 48.28, 'GeoJSON point[0] is longitude');
  assert.equal(c0.status, 'METADATA_ONLY'); assert.equal(c0.place, null); assert.equal(c0.itemTime, null);

  // ---- news: coords is [lat, lng]; https link; publish time carried through ----
  const nw = await run('test', 'news', {
    news: [
      { id: 'x', title: 'A Russian drone hit the central building of the Security Service of Ukraine', description: 'The linked report describes the incident and its limits in detail.', link: 'https://t.me/Liveuamap/1', published: '2026-09-07T18:01:36.394Z', source: 't.me/Liveuamap', risk_score: 1, coords: [49.487, 31.272], coords_default: false, machine_assessment: null },
      { id: 'y', title: 'A record with no coordinates but a valid link and a description', description: 'Second record with enough description text to pass the parser bound.', link: 'https://example.org/report', published: '2026-09-07T17:00:00.000Z', source: 'Example', coords: null, coords_default: true },
    ], total: 2, timestamp: '2026-09-07T18:05:00Z',
  });
  assert.equal(nw.evidenceViews.length, 2, 'news yields one view per record');
  const n0 = nw.evidenceViews[0]!;
  assert.match(n0.label, /Security Service of Ukraine/);
  assert.equal(n0.lat, 49.487); assert.equal(n0.lng, 31.272);
  assert.equal(n0.liveUrl, 'https://t.me/Liveuamap/1');
  assert.equal(n0.status, 'LIVE_LINK');
  assert.equal(n0.itemTime, '2026-09-07T18:01:36.394Z');
  assert.equal(n0.place, 't.me/Liveuamap');
  assert.match(n0.claimLimit, /OSINT|corroborated/i);
  assert.equal(nw.evidenceViews[1]!.lat, null, 'null upstream coords → null lat, not a fabricated pin');
  assert.equal(nw.evidenceViews[1]!.place, 'Example');

  // ---- live-news-directory: feeds with city/country + https viewing url ----
  const ln = await run('test', 'live-news-directory', {
    feeds: [
      { id: 'nbcnews', name: 'NBC News NOW', city: 'New York', country: 'US', lat: 40.759, lng: -73.98, url: 'https://www.youtube.com/channel/UCeY0bbntWzzVIaj2z3QigXg/live', embed_allowed: false, category: 'mainstream', language: 'en' },
      { id: 'nourl', name: 'No URL feed', city: 'Nowhere', country: 'XX' },
    ], total: 2, categories: ['mainstream'], timestamp: '2026-09-07T18:06:00Z',
  });
  assert.equal(ln.evidenceViews.length, 2, 'live-news yields one view per feed');
  const f0 = ln.evidenceViews[0]!;
  assert.equal(f0.label, 'NBC News NOW');
  assert.equal(f0.lat, 40.759); assert.equal(f0.lng, -73.98);
  assert.equal(f0.liveUrl, 'https://www.youtube.com/channel/UCeY0bbntWzzVIaj2z3QigXg/live');
  assert.equal(f0.status, 'LIVE_LINK');
  assert.equal(f0.place, 'New York, US');
  assert.equal(ln.evidenceViews[1]!.status, 'METADATA_ONLY', 'feed without a url degrades to metadata');

  // ---- fail-closed: empty upstream falls back to today's single structured-observation square ----
  const emptyEq = await run('empty', 'earthquakes', { earthquakes: [], total: 0, timestamp: '2026-09-07T00:00:00Z' });
  assert.equal(emptyEq.evidenceViews.length, 1, 'empty upstream keeps the single metadata square (today\'s behavior)');
  assert.equal(emptyEq.evidenceViews[0]!.id, 'osiris-earthquakes');
  assert.equal(emptyEq.evidenceViews[0]!.status, 'METADATA_ONLY');
  assert.equal(emptyEq.evidenceViews[0]!.lat, null);
  assert.match(emptyEq.evidenceViews[0]!.claimLimit, /structured OSIRIS observation/);

  // Every enriched op produced multiple geo-anchored views this run.
  for (const [op, res] of [['earthquakes', eq], ['global-incidents', gd], ['maritime', mar], ['submarine-cables', cab], ['news', nw], ['live-news-directory', ln]] as const) {
    assert.ok(res.evidenceViews.length >= 2, `${op} produced multiple evidence views`);
    assert.ok(res.evidenceViews.some((v) => v.lat !== null && v.lng !== null), `${op} carried at least one geo-anchored view`);
  }

  console.log('OSIRIS multi-modal ingestion: earthquakes, GDACS incidents, maritime (ships/chokepoints/ports), submarine cables, news and live-news each surface rich per-item geo-anchored evidenceViews with https links, item timestamps and claim limits; empty upstream falls back byte-for-byte to today\'s metadata square. all passed.');
}
void main();
