import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Proves the two location-agnostic data feeds behind the Solomon map, hermetically (injected
// transport, zero network): the Overpass opportunity/POI feed (MONEY vs RECHARGE, website-aware,
// de-duped, honest on failure) and the IP-geo fallback (device-local client → geolocate the
// server's public IP; public client → geolocate that IP; honest null on bad data).
async function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const feed: any = await import(join(root, 'server/src/runtime/map-opportunity-feed.ts'));
  const ipmod: any = await import(join(root, 'server/src/runtime/ip-geolocation.ts'));
  const fw: any = await import(join(root, 'server/src/runtime/egress-firewall.ts'));
  const { getMapOpportunities, nearestScout } = feed;
  const { resolveIpLocation, isPrivateOrLoopback } = ipmod;
  const { scanForCustomerData } = fw;

  // ── Overpass opportunity feed ──────────────────────────────────────────────
  const overpassElements = [
    { type: 'node', id: 1, lat: 33.4490, lon: -112.0741, tags: { name: 'Corner Diner', amenity: 'restaurant' } },              // MONEY (payments), no website → prime target
    { type: 'node', id: 2, lat: 33.4495, lon: -112.0745, tags: { name: 'Bean There', amenity: 'cafe', website: 'https://bean.example' } }, // MONEY (cafe takes payments), has website
    { type: 'way', id: 3, center: { lat: 33.4500, lon: -112.0750 }, tags: { name: 'Fit Club', leisure: 'fitness_centre' } },     // MONEY (gym is a paying business; way → center coords)
    { type: 'node', id: 5, lat: 33.4505, lon: -112.0755, tags: { name: 'Roosevelt Park', leisure: 'park' } },                   // RECHARGE (parks/rec)
    { type: 'node', id: 6, lat: 33.4488, lon: -112.0738, tags: { name: 'Sunset Apartments', building: 'apartments' } },         // EXCLUDED → dropped, never mis-pitched
    { type: 'node', id: 4, lat: 33.4492, lon: -112.0742, tags: { shop: 'hardware' } },                                          // unnamed → skipped
    { type: 'node', id: 1, lat: 33.4490, lon: -112.0741, tags: { name: 'Corner Diner', amenity: 'restaurant' } },              // duplicate id → deduped
  ];
  let seenUrl = '';
  let seenBody = '';
  const overpassFetch = async (req: any) => { seenUrl = req.url; seenBody = String(req.body ?? ''); return { ok: true, status: 200, json: { elements: overpassElements } }; };
  const { opportunities, notes } = await getMapOpportunities({ lat: 33.448377, lng: -112.074037, fetchJson: overpassFetch, overpassUrl: 'https://ov.test/api' });
  assert.equal(seenUrl, 'https://ov.test/api', 'used the injected overpass endpoint');
  // PRIVACY: the outbound query must NOT carry the operator's exact fix — only a coarsened area.
  assert.ok(!seenBody.includes('33.448377') && !seenBody.includes('-112.074037'), 'exact device coordinates never leave the machine');
  assert.ok(/33\.4[0-9]/.test(decodeURIComponent(seenBody)), 'a coarsened bbox for the general area is still queried');
  // EGRESS-FIRST: the real outbound body must pass Solomon's egress firewall. A bbox built by raw
  // float math yields 14-decimal corners whose bare digit run can be Luhn-valid → a CARD_LIKE false
  // positive fail-closes the whole feed (caught live). bboxAround rounds to 5 decimals; assert clean.
  assert.deepEqual(scanForCustomerData(seenBody), [], 'the outbound Overpass body carries no customer-data marker (no CARD_LIKE from over-precise coordinates)');
  assert.equal(opportunities.length, 4, 'named + de-duped (unnamed skipped, duplicate merged, apartment EXCLUDED)');
  assert.ok(!opportunities.some((o: any) => o.name === 'Sunset Apartments'), 'an apartment is NEVER surfaced as a target (mis-pitch fix)');
  const diner = opportunities.find((o: any) => o.name === 'Corner Diner');
  assert.equal(diner.kind, 'money'); assert.equal(diner.hasWebsite, false, 'a business with no site is a prime MONEY target');
  assert.equal(diner.vertical, 'both', 'a restaurant with NO website → both (needs a site AND payments) per ronin-sop-v1');
  assert.equal(opportunities.find((o: any) => o.name === 'Bean There').kind, 'money', 'a cafe takes payments → money, not recharge');
  assert.equal(opportunities.find((o: any) => o.name === 'Fit Club').kind, 'money', 'a gym is a paying business → money');
  assert.equal(opportunities.find((o: any) => o.name === 'Roosevelt Park').kind, 'recharge', 'a park is recharge');
  assert.equal(notes.length, 0);

  // failure → honest note, empty (never a faked POI)
  const down = await getMapOpportunities({ lat: 33.4484, lng: -112.074, fetchJson: async () => ({ ok: false, status: 503 }) });
  assert.equal(down.opportunities.length, 0);
  assert.ok(down.notes[0] && /unavailable/i.test(down.notes[0]));

  // nearest scout (beyond the ~8m floor)
  const near = nearestScout(opportunities, 33.4484, -112.074);
  assert.ok(near && typeof near.name === 'string', 'a nearby opportunity is surfaced for the side quest');

  // ── IP-geo fallback ────────────────────────────────────────────────────────
  assert.equal(isPrivateOrLoopback('127.0.0.1'), true);
  assert.equal(isPrivateOrLoopback('::1'), true);
  assert.equal(isPrivateOrLoopback('192.168.1.5'), true);
  assert.equal(isPrivateOrLoopback('172.20.0.1'), true);
  assert.equal(isPrivateOrLoopback('8.8.8.8'), false);

  // Local client → geolocate the SERVER's public IP (provider called with .../json/, no ip).
  let ipUrl = '';
  const ipFetchLocal = async (req: any) => { ipUrl = req.url; return { ok: true, status: 200, json: { latitude: 36.17, longitude: -115.14, city: 'Las Vegas' } }; };
  const local = await resolveIpLocation({ clientIp: '127.0.0.1', fetchJson: ipFetchLocal, baseUrl: 'https://ipgeo.test' });
  assert.equal(local.source, 'server-ip');
  assert.equal(ipUrl, 'https://ipgeo.test/json/', 'local client → server public-ip lookup');
  assert.equal(local.lat, 36.17); assert.equal(local.city, 'Las Vegas');

  // Public client → geolocate that IP.
  let ipUrl2 = '';
  const ipFetchPublic = async (req: any) => { ipUrl2 = req.url; return { ok: true, status: 200, json: { latitude: 33.45, longitude: -112.07 } }; };
  const pub = await resolveIpLocation({ clientIp: '8.8.8.8', fetchJson: ipFetchPublic, baseUrl: 'https://ipgeo.test' });
  assert.equal(pub.source, 'client-ip');
  assert.equal(ipUrl2, 'https://ipgeo.test/8.8.8.8/json/');

  // Reserved/invalid → honest null (never a faked fix).
  assert.equal(await resolveIpLocation({ clientIp: '8.8.8.8', fetchJson: async () => ({ ok: true, status: 200, json: { error: true, reason: 'reserved' } }), baseUrl: 'https://ipgeo.test' }), null);
  assert.equal(await resolveIpLocation({ clientIp: '8.8.8.8', fetchJson: async () => ({ ok: false, status: 500 }), baseUrl: 'https://ipgeo.test' }), null);

  console.log('PASS map location feeds — Overpass opportunities (money/recharge, website-aware, de-duped, honest failure) + IP-geo fallback (local→server-ip, public→that-ip, honest null)');
  console.log('\nALL PASS — the map’s data layer is location-agnostic, reuses governed OSM egress, and never fakes a place or a fix');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
