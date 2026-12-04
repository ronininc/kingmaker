import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Proves the agnostic device-location → region → opportunity brain behind the Solomon map:
// it centres on wherever the operator is (geolocation first, IP fallback), resolves the metro
// region and its region-specific opportunity mix (PHX ≠ Vegas ≠ SoCal), degrades honestly when
// unmapped or with no fix, and levels the journey by wins + local connections. Fully data-driven
// (add a metro row → a new place lights up); nothing hardcoded to one city.
async function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const m: any = await import(join(root, 'server/src/runtime/geo-location-context.ts'));
  const { resolveLocationContext, nearestMetro, levelForRegion, KNOWN_METROS, coarsenForQuery } = m;

  // 1) Device geolocation in Phoenix → phx region + phx opportunities.
  const phx = resolveLocationContext({ geolocation: { lat: 33.45, lng: -112.07 } });
  assert.equal(phx.source, 'geolocation');
  assert.equal(phx.region.key, 'phx');
  assert.ok(phx.opportunities.includes('real-estate-wholesale'), 'phx-specific opportunity present');

  // 2) Different places → different opportunities (the whole point).
  const lv = resolveLocationContext({ geolocation: { lat: 36.17, lng: -115.14 } });
  const socal = resolveLocationContext({ geolocation: { lat: 34.05, lng: -118.24 } });
  assert.equal(lv.region.key, 'lv');
  assert.equal(socal.region.key, 'socal');
  assert.notDeepEqual(lv.opportunities, phx.opportunities, 'Vegas opportunity mix differs from Phoenix');
  assert.ok(lv.opportunities.includes('hospitality') && socal.opportunities.includes('creator-economy'));

  // 3) IP fallback when device geolocation is unavailable.
  const viaIp = resolveLocationContext({ geolocation: null, ip: { lat: 36.17, lng: -115.14 } });
  assert.equal(viaIp.source, 'ip');
  assert.equal(viaIp.region.key, 'lv');

  // 4) Geolocation wins over IP when both are present.
  const both = resolveLocationContext({ geolocation: { lat: 33.45, lng: -112.07 }, ip: { lat: 36.17, lng: -115.14 } });
  assert.equal(both.source, 'geolocation');
  assert.equal(both.region.key, 'phx');

  // 5) No fix → honest generic, never a faked city.
  const none = resolveLocationContext({});
  assert.equal(none.source, 'none');
  assert.equal(none.region, null);
  assert.ok(none.opportunities.length > 0 && none.note, 'generic opportunities + honest note');

  // 6) Outside every mapped metro → unmapped (not snapped to a far-away city).
  const ocean = resolveLocationContext({ geolocation: { lat: 0, lng: -30 } });
  assert.equal(ocean.region, null);
  assert.equal(nearestMetro(0, -30), null, 'mid-Atlantic matches no metro');
  assert.ok(ocean.note && /unmapped|generic/i.test(ocean.note));

  // 7) Journey × reality leveling: wins + local connections raise the region level.
  const l0 = levelForRegion({ connectionsByRegion: {}, wins: 0 }, 'phx');
  assert.equal(l0.level, 1);
  assert.match(l0.nextUnlock, /connection/i);
  const l1 = levelForRegion({ connectionsByRegion: { phx: 3 }, wins: 0 }, 'phx');
  assert.equal(l1.level, 2, '3 local connections → level 2');
  assert.match(l1.nextUnlock, /unlocked/i);
  const l2 = levelForRegion({ connectionsByRegion: { phx: 3 }, wins: 3 }, 'phx');
  assert.equal(l2.level, 3, 'wins (journey) also advance the level');
  // connections are per-region: Vegas connections don't level Phoenix.
  assert.equal(levelForRegion({ connectionsByRegion: { lv: 9 }, wins: 0 }, 'phx').regionConnections, 0);

  // 8) Privacy: coarsenForQuery snaps to a grid so an external query never carries the exact fix.
  const exact = { lat: 33.448377, lng: -112.074037 };
  const coarse = coarsenForQuery(exact.lat, exact.lng, 0.02);
  assert.notEqual(coarse.lat, exact.lat, 'exact latitude is not what leaves the device');
  assert.notEqual(coarse.lng, exact.lng, 'exact longitude is not what leaves the device');
  assert.ok(Math.abs(coarse.lat - exact.lat) < 0.02 && Math.abs(coarse.lng - exact.lng) < 0.02, 'coarsened point is still in the same ~2km area');
  // Deterministic: two fixes on the same block snap to the same grid point (no precise trail).
  assert.deepEqual(coarsenForQuery(33.4490, -112.0741, 0.02), coarsenForQuery(33.4492, -112.0742, 0.02));

  assert.ok(Array.isArray(KNOWN_METROS) && KNOWN_METROS.length >= 3, 'extensible metro table');
  console.log('PASS geo-location-context — geolocation/IP → region, region-specific opportunities, honest unmapped, journey×reality leveling');
  console.log('\nALL PASS — the map populates around where you are, region-agnostic, with per-place opportunity + leveling');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
