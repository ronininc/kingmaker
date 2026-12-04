import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Proves the map location orchestrator that the route hands the UI: device geolocation wins and
// populates region + nearby opportunities; with no device fix it falls back to IP; with neither
// it degrades honestly; the journey level is region-scoped. Hermetic (injected transports).
async function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const svc: any = await import(join(root, 'server/src/runtime/map-location-service.ts'));
  const { buildMapLocationContext } = svc;

  const overpassOk = (els: any[]) => async () => ({ ok: true, status: 200, json: { elements: els } });
  const phxPois = [
    { type: 'node', id: 1, lat: 33.4490, lon: -112.0741, tags: { name: 'Corner Diner', amenity: 'restaurant' } },
    { type: 'node', id: 2, lat: 33.4495, lon: -112.0745, tags: { name: 'Fit Club', leisure: 'fitness_centre' } },
  ];

  // 1) Device geolocation in PHX → phx region + opportunities; IP feed NOT consulted.
  let ipCalled = false;
  const r1 = await buildMapLocationContext({
    geolocation: { lat: 33.4484, lng: -112.074 },
    clientIp: '127.0.0.1',
    deps: { overpassFetch: overpassOk(phxPois), ipFetch: async () => { ipCalled = true; return { ok: true, status: 200, json: { latitude: 0, longitude: 0 } }; } },
  });
  assert.equal(r1.context.source, 'geolocation');
  assert.equal(r1.context.region.key, 'phx');
  assert.equal(ipCalled, false, 'device geolocation short-circuits the IP fallback');
  assert.equal(r1.opportunities.length, 2);
  assert.ok(r1.scout, 'a scout side-quest target is chosen');
  assert.equal(r1.level.level, 1);

  // 2) No device fix, local client → IP fallback resolves the server public IP (Vegas here) and
  //    opportunities are fetched at THOSE coords → Vegas region.
  const r2 = await buildMapLocationContext({
    geolocation: null,
    clientIp: '127.0.0.1',
    deps: {
      ipFetch: async (req: any) => { assert.match(req.url, /\/json\/$/); return { ok: true, status: 200, json: { latitude: 36.17, longitude: -115.14, city: 'Las Vegas' } }; },
      overpassFetch: overpassOk([{ type: 'node', id: 9, lat: 36.17, lon: -115.14, tags: { name: 'Strip Grill', amenity: 'restaurant' } }]),
    },
  });
  assert.equal(r2.context.source, 'ip');
  assert.equal(r2.context.region.key, 'lv', 'IP fix drives the region (Vegas ≠ Phoenix)');
  assert.equal(r2.opportunities.length, 1);

  // 3) Neither device nor IP fix → honest neutral, no opportunities, note present.
  const r3 = await buildMapLocationContext({ geolocation: null, clientIp: '127.0.0.1', deps: { ipFetch: async () => ({ ok: false, status: 500 }), overpassFetch: overpassOk([]) } });
  assert.equal(r3.context.source, 'none');
  assert.equal(r3.context.region, null);
  assert.equal(r3.opportunities.length, 0);
  assert.ok(r3.notes.some((n: string) => /neutral view/i.test(n)));

  // 4) Journey × reality level is region-scoped.
  const r4 = await buildMapLocationContext({
    geolocation: { lat: 33.4484, lng: -112.074 },
    journey: { connectionsByRegion: { phx: 3 }, wins: 0 },
    deps: { overpassFetch: overpassOk(phxPois) },
  });
  assert.equal(r4.level.level, 2, '3 connections in this region → level 2');

  console.log('PASS map location service — geolocation wins, IP fallback drives region, honest no-fix, region-scoped level');
  console.log('\nALL PASS — one governed call gives the map its location, region, opportunities, scout and level anywhere');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
