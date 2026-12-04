// PLACE INTEL — GLOBAL proof matrix. "Make sure it's correct for the entire globe" (operator, 2026-09-27).
//
//   node --experimental-sqlite server/node_modules/tsx/dist/cli.mjs tests/place-intel-global/run.ts            # recorded fixtures (deterministic)
//   … run.ts --record   # re-record fixtures: Nominatim (1 req/s), the local God's Eye registry /api/cctv/near, ipapi.co, DNS
//   … run.ts --live     # the REAL pipeline (readPlaceIntel, default deps) for every place; prints the result table
//
// For every place on every continent (plus the ocean and Antarctica) and every input kind (place, lat/lon,
// public/private IPv4/IPv6, webmail/business email, garbage) it asserts: the input resolves honestly (or
// is refused honestly — never swapped for the device home); the map is drawn or its failure stated; the
// camera answer is TRUE (every camera within the stated radius of THIS place — never another city's —
// or "none within X km; nearest official camera is Y km away (city)", or "no official public camera feed
// covers this region"); the global feeds (flights, news, incidents, quakes, fires) were attempted; no crash;
// every step inside its deadline.

import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const here = __dirname;
const FIXTURE = join(here, 'fixtures', 'recorded.json');
const MODE = process.argv.includes('--live') ? 'live' : process.argv.includes('--record') ? 'record' : 'fixture';

interface Case { input: string; expect: { lat: number; lon: number } | null; cams: 'yes' | 'no' | 'any'; covered?: boolean; refuse?: string; kind?: string; continent: string }
// expect = independent truth (hand-entered city centre); cams = what official keyless feeds should give.
const PLACES: Case[] = [
  { input: 'London', expect: { lat: 51.507, lon: -0.128 }, cams: 'yes', covered: true, continent: 'Europe' },
  { input: 'San Diego', expect: { lat: 32.716, lon: -117.161 }, cams: 'yes', covered: true, continent: 'North America' },
  { input: 'Phoenix, Arizona', expect: { lat: 33.448, lon: -112.074 }, cams: 'yes', covered: true, continent: 'North America' },
  { input: 'Tempe, Arizona', expect: { lat: 33.425, lon: -111.94 }, cams: 'yes', covered: true, continent: 'North America' },
  { input: 'Seattle', expect: { lat: 47.606, lon: -122.332 }, cams: 'yes', covered: true, continent: 'North America' },
  { input: 'New York City', expect: { lat: 40.713, lon: -74.006 }, cams: 'yes', covered: true, continent: 'North America' },
  { input: 'Toronto', expect: { lat: 43.653, lon: -79.383 }, cams: 'yes', covered: true, continent: 'North America' },
  { input: 'Mexico City', expect: { lat: 19.433, lon: -99.133 }, cams: 'no', covered: false, continent: 'North America' },
  { input: 'São Paulo', expect: { lat: -23.55, lon: -46.633 }, cams: 'no', covered: false, continent: 'South America' },
  { input: 'Buenos Aires', expect: { lat: -34.604, lon: -58.382 }, cams: 'no', covered: false, continent: 'South America' },
  { input: 'Lagos, Nigeria', expect: { lat: 6.524, lon: 3.379 }, cams: 'no', covered: false, continent: 'Africa' },
  { input: 'Nairobi', expect: { lat: -1.286, lon: 36.817 }, cams: 'no', covered: false, continent: 'Africa' },
  { input: 'Cairo', expect: { lat: 30.044, lon: 31.236 }, cams: 'no', covered: false, continent: 'Africa' },
  { input: 'Johannesburg', expect: { lat: -26.204, lon: 28.047 }, cams: 'no', covered: false, continent: 'Africa' },
  { input: 'Paris', expect: { lat: 48.857, lon: 2.352 }, cams: 'no', covered: false, continent: 'Europe' },
  { input: 'Berlin', expect: { lat: 52.52, lon: 13.405 }, cams: 'no', covered: false, continent: 'Europe' },
  { input: 'Helsinki', expect: { lat: 60.17, lon: 24.938 }, cams: 'yes', covered: true, continent: 'Europe' },
  { input: 'Oslo', expect: { lat: 59.914, lon: 10.752 }, cams: 'no', covered: false, continent: 'Europe' },
  { input: 'Moscow', expect: { lat: 55.756, lon: 37.617 }, cams: 'no', covered: false, continent: 'Europe' },
  { input: 'Dubai', expect: { lat: 25.205, lon: 55.271 }, cams: 'no', covered: false, continent: 'Asia' },
  { input: 'Mumbai', expect: { lat: 19.076, lon: 72.878 }, cams: 'no', covered: false, continent: 'Asia' },
  { input: 'Singapore', expect: { lat: 1.29, lon: 103.852 }, cams: 'any', covered: true, continent: 'Asia' },
  { input: 'Hong Kong', expect: { lat: 22.319, lon: 114.169 }, cams: 'yes', covered: true, continent: 'Asia' },
  { input: 'Tokyo', expect: { lat: 35.676, lon: 139.65 }, cams: 'no', covered: false, continent: 'Asia' },
  { input: 'Sydney', expect: { lat: -33.869, lon: 151.209 }, cams: 'no', covered: false, continent: 'Oceania' },
  { input: 'Auckland', expect: { lat: -36.848, lon: 174.763 }, cams: 'yes', covered: true, continent: 'Oceania' },
  { input: 'Reykjavik', expect: { lat: 64.147, lon: -21.943 }, cams: 'yes', covered: true, continent: 'Europe' },
  { input: 'McMurdo Station, Antarctica', expect: { lat: -77.846, lon: 166.676 }, cams: 'no', covered: false, continent: 'Antarctica' },
  { input: '0, -160', expect: { lat: 0, lon: -160 }, cams: 'no', covered: false, kind: 'coordinates', continent: 'Pacific Ocean' },
];
const INPUTS: Case[] = [
  { input: '8.8.8.8', expect: null, cams: 'any', kind: 'ip', continent: '(public IPv4)' },
  { input: '2001:4860:4860::8888', expect: null, cams: 'any', kind: 'ip', continent: '(public IPv6)' },
  { input: '192.168.1.20', expect: null, cams: 'any', refuse: 'NO_PUBLIC_LOCATION', kind: 'ip', continent: '(private IPv4)' },
  { input: 'fd12:3456::1', expect: null, cams: 'any', refuse: 'NO_PUBLIC_LOCATION', kind: 'ip', continent: '(private IPv6)' },
  { input: 'jane.doe@gmail.com', expect: null, cams: 'any', refuse: 'PERSONAL_EMAIL', kind: 'email', continent: '(webmail)' },
  { input: 'press@tfl.gov.uk', expect: null, cams: 'any', kind: 'email', continent: '(business email, CDN-hosted)', refuse: 'HOSTED_ON_CDN' },
  { input: 'qwzx plorbnik vvkk', expect: null, cams: 'any', refuse: 'PLACE_NOT_FOUND', kind: 'place', continent: '(garbage)' },
];
const ALL = [...PLACES, ...INPUTS];

const km = (aLat: number, aLon: number, bLat: number, bLon: number) => {
  const r = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(r(bLat - aLat) / 2) ** 2 + Math.cos(r(aLat)) * Math.cos(r(bLat)) * Math.sin(r(bLon - aLon) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
};
const pad = (v: unknown, n: number) => String(v ?? '').slice(0, n).padEnd(n);

interface Recorded { recordedAt: string; geocode: Record<string, { label: string; lat: number; lon: number } | null>; near: Record<string, unknown>; ipGeo: Record<string, unknown>; dns: Record<string, string[]> }

async function record(): Promise<void> {
  const si = await import('../../server/src/runtime/search-location.ts');
  const out: Recorded = { recordedAt: new Date().toISOString(), geocode: {}, near: {}, ipGeo: {}, dns: {} };
  const backend = `http://127.0.0.1:${Number(process.env.SOLOMON_GODS_EYE_PORT || 4173)}`;
  const ipapi = async (ip: string, attempt = 0): Promise<Record<string, unknown> | null> => {
    await new Promise((r) => setTimeout(r, 1500 + attempt * 3000)); // ipapi.co rate-limits bursts
    const r = await fetch(`https://ipapi.co/${encodeURIComponent(ip)}/json/`, { headers: { 'user-agent': 'Solomon place-intel fixture recorder' }, signal: AbortSignal.timeout(10_000) });
    const j = await r.json() as Record<string, unknown>;
    if ((j?.error || !Number.isFinite(Number(j?.latitude))) && attempt < 2 && !j?.reserved) return ipapi(ip, attempt + 1);
    return j && !j.error && Number.isFinite(Number(j.latitude)) ? { lat: Number(j.latitude), lng: Number(j.longitude), city: j.city, region: j.region, country: j.country_name, org: j.org } : null;
  };
  const points: Array<{ key: string; lat: number; lon: number }> = [];
  for (const c of ALL) {
    const cls = si.classifySearchInput(c.input);
    if (cls.kind === 'place') {
      // The SAME geocode logic as production (one qualifier retry), over plain Nominatim at ≤ 1 req/s.
      const search = async (q: string) => {
        await new Promise((r) => setTimeout(r, 1100)); // Nominatim usage policy: ≤ 1 req/s
        const r = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=${encodeURIComponent(q)}`, { headers: { 'user-agent': 'Solomon place-intel fixture recorder (operator audit)', accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
        const row = ((await r.json()) as Array<Record<string, unknown>>)[0];
        return row ? { display_name: String(row.display_name ?? ''), lat: Number(row.lat), lon: Number(row.lon) } : null;
      };
      const pi = await import('../../server/src/runtime/place-intel.ts');
      const hit = await pi.geocodeWithQualifierRetry(c.input, search);
      out.geocode[c.input] = hit;
      if (hit) points.push({ key: c.input, lat: Number(hit.lat), lon: Number(hit.lon) });
    } else if (cls.kind === 'coordinates') {
      const p = si.parseLatLon(c.input)!; points.push({ key: c.input, lat: p.lat, lon: p.lon });
    } else if (cls.kind === 'ip' && !si.isNonPublicIp(cls.value)) {
      const fix = await ipapi(cls.value) as { lat: number; lng: number } | null; out.ipGeo[cls.value] = fix; if (fix) points.push({ key: c.input, lat: fix.lat, lon: fix.lng });
    } else if ((cls.kind === 'email' || cls.kind === 'domain') && !si.isPersonalEmailDomain(cls.value)) {
      const ips = await si.defaultResolveHost(cls.value); out.dns[cls.value] = ips;
      const pub = ips.find((a) => !si.isNonPublicIp(a));
      if (pub) { const fix = await ipapi(pub) as { lat: number; lng: number } | null; out.ipGeo[pub] = fix; if (fix) points.push({ key: c.input, lat: fix.lat, lon: fix.lng }); }
    }
  }
  for (const p of points) {
    const r = await fetch(`${backend}/api/cctv/near?lat=${p.lat}&lon=${p.lon}&km=25&limit=50&wait=15000`, { signal: AbortSignal.timeout(30_000) });
    const body = await r.json() as Record<string, unknown>;
    out.near[`${p.lat.toFixed(5)},${p.lon.toFixed(5)}`] = body;
  }
  writeFileSync(FIXTURE, `${JSON.stringify(out, null, 1)}\n`);
  console.log(`recorded ${Object.keys(out.geocode).length} geocodes, ${Object.keys(out.near).length} camera queries, ${Object.keys(out.ipGeo).length} ip fixes → ${FIXTURE}`);
}

async function main() {
  if (MODE === 'record') { await record(); return; }
  const server = await import('../../server/src/runtime/place-intel.ts');
  const si = await import('../../server/src/runtime/search-location.ts');
  type Deps = import('../../server/src/runtime/place-intel.ts').PlaceIntelDeps;
  type Dossier = import('../../server/src/runtime/place-intel.ts').PlaceIntelDossier;
  let passed = 0; let failed = 0;
  const check = (name: string, fn: () => void) => { try { fn(); passed += 1; console.log(`  ✓ ${name}`); } catch (error) { failed += 1; console.log(`  ✗ ${name}\n      ${(error as Error).message.split('\n')[0]}`); } };

  console.log('SEARCH LOCATION — pure classification');
  check('IPs: private/reserved never geolocated; public ones are', () => {
    for (const ip of ['10.0.0.1', '192.168.1.20', '127.0.0.1', '172.16.5.4', '169.254.1.1', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '192.0.2.1', '198.51.100.7', '203.0.113.9', '::1', '::', 'fd12:3456::1', 'fc00::1', 'fe80::1', 'ff02::1', '2001:db8::1', '::ffff:192.168.0.1']) assert.equal(si.isNonPublicIp(ip), true, ip);
    for (const ip of ['8.8.8.8', '1.1.1.1', '81.2.69.142', '2001:4860:4860::8888', '2a00:1450:4009:81f::200e', '::ffff:8.8.8.8']) assert.equal(si.isNonPublicIp(ip), false, ip);
    assert.equal(si.ipVersion('256.1.1.1'), null); assert.equal(si.ipVersion('1.2.3'), null); assert.equal(si.ipVersion('01.2.3.4'), null);
  });
  check('email: only the domain is used; webmail carries no location; business domains resolve to the organisation', () => {
    assert.deepEqual(si.classifySearchInput('jane.doe@gmail.com'), { kind: 'email', value: 'gmail.com' });
    for (const d of ['gmail.com', 'outlook.com', 'hotmail.co.uk', 'live.com', 'yahoo.co.in', 'icloud.com', 'me.com', 'proton.me', 'aol.com', 'gmx.de', 'yandex.ru', 'mail.ru', 'qq.com', '163.com', 'comcast.net']) assert.equal(si.isPersonalEmailDomain(d), true, d);
    for (const d of ['tfl.gov.uk', 'anthropic.com', 'ronininc.org', 'dot.ca.gov', 'mail.acme-industries.com']) assert.equal(si.isPersonalEmailDomain(d), false, d);
    assert.equal(si.classifySearchInput('0, -160').kind, 'coordinates');
    assert.equal(si.classifySearchInput('51.5074,-0.1278').kind, 'coordinates');
    assert.equal(si.classifySearchInput('St. Louis').kind, 'place');
    assert.equal(si.classifySearchInput('https://www.tfl.gov.uk/traffic').kind, 'domain');
    assert.equal(si.classifySearchInput('[2001:db8::1]').kind, 'ip');
  });

  {
    const server0 = await import('../../server/src/runtime/place-intel.ts');
    const table: Record<string, { display_name: string; lat: number; lon: number } | null> = {
      'McMurdo Station, Antarctica': null, 'McMurdo Station': { display_name: 'McMurdo Station, Ross Island', lat: -77.848, lon: 166.668 },
      'Springfield, Narnia': null, Springfield: { display_name: 'Springfield, Sangamon County, Illinois, United States', lat: 39.8, lon: -89.65 },
      'Springfield, Illinois': { display_name: 'Springfield, Sangamon County, Illinois, United States', lat: 39.8, lon: -89.65 },
      'Point Nemo, Antarctica': null, 'Point Nemo': { display_name: 'Point Nemo', lat: -48.88, lon: -123.39 },
    };
    const search = async (q: string) => table[q] ?? null;
    const mc = await server0.geocodeWithQualifierRetry('McMurdo Station, Antarctica', search);
    const narnia = await server0.geocodeWithQualifierRetry('Springfield, Narnia', search);
    const nemo = await server0.geocodeWithQualifierRetry('Point Nemo, Antarctica', search);
    check('geocoder retry: McMurdo found via retry (inside Antarctica); "Springfield, Narnia" refused; a retry outside the qualifier refused', () => {
      assert.ok(mc && mc.lat < -60 && /Antarctica/.test(mc.label));
      assert.equal(narnia, null);
      assert.equal(nemo, null);
    });
  }

  // ── the matrix ─────────────────────────────────────────────────────────────────────────────────
  const rec: Recorded | null = existsSync(FIXTURE) ? JSON.parse(readFileSync(FIXTURE, 'utf8')) : null;
  if (MODE === 'fixture' && !rec) throw new Error(`no recorded fixtures at ${FIXTURE} — run with --record first`);
  const T0 = rec ? Date.parse(rec.recordedAt) : Date.now();

  const calls: Record<string, string[]> = {};
  const log = (input: string, what: string) => { (calls[input] ??= []).push(what); };
  const fixtureDeps = (input: string): Partial<Deps> => ({
    geocode: async (q) => { log(input, `geocode:${q}`); const hit = rec!.geocode[q]; if (hit === undefined) throw new Error(`no fixture geocode for "${q}"`); return hit; },
    ipGeo: async (ip) => { log(input, `ipGeo:${ip}`); return (rec!.ipGeo[ip] as never) ?? null; },
    resolveHost: async (domain) => { log(input, `dns:${domain}`); return rec!.dns[domain] ?? []; },
    home: () => { log(input, 'HOME'); return { kind: 'home', label: 'DEVICE HOME (must never be used for an explicit input)', lat: 33.4484, lon: -112.074 }; },
    camerasNear: async (lat, lon) => { log(input, 'cameras'); const body = rec!.near[`${lat.toFixed(5)},${lon.toFixed(5)}`]; if (!body) throw new Error('no fixture registry answer'); return server.parseCamerasNear(body); },
    probeFrame: async () => ({ ok: true, source: 'upstream-image', contentType: 'image/jpeg', bytes: Buffer.from([0xff, 0xd8, 0xff]) }),
    renderMap: async (lat, lon) => ({ ...server.mapExtent(lat, lon), kind: 'osm-raster', imageUrl: '/api/place-intel/map/map-000000000000000000000000.png', attribution: '© OpenStreetMap contributors', cached: true }),
    readOsiris: async (_t, ops) => { log(input, `osiris:${ops.join('+')}`); if (ops.includes('flights')) return { raws: [], views: [], failures: ['flights: PROVIDER_RESPONSE_TOO_LARGE'] };
      return { raws: ops.map((op) => ({ operation: op, response: op === 'fires' ? { fires: [] } : op === 'earthquakes' ? { earthquakes: [] } : op === 'global-incidents' ? { events: [] } : { news: [] }, fetchedAt: new Date(T0).toISOString(), asOf: null })), views: [], failures: [] }; },
    aircraftDirect: async () => { log(input, 'adsb'); return []; },
    now: () => T0,
  });

  console.log(`\nPLACE INTEL — global matrix (${MODE === 'live' ? 'LIVE: real geocoder, registry, frames, OSIRIS' : `recorded fixtures of ${rec!.recordedAt}`})`);
  const rows: Array<Record<string, string>> = [];
  if (MODE === 'live') await server.preparePlaceIntelDefaults();
  for (const c of ALL) {
    const started = Date.now();
    let d: Dossier;
    try {
      d = MODE === 'live' ? await server.buildPlaceIntel({ place: c.input }, { home: () => { log(c.input, 'HOME'); return { kind: 'ask', prompt: 'name a place' }; } }) : await server.buildPlaceIntel({ place: c.input }, fixtureDeps(c.input));
    } catch (error) {
      failed += 1; console.log(`  ✗ ${c.input}: CRASH ${(error as Error).message}`); rows.push({ place: c.input, result: 'CRASH' }); continue;
    }
    const wall = Date.now() - started;
    const cams = d.items.filter((i) => i.kind === 'camera');
    const step = (id: string) => d.steps.find((s) => s.id === id);
    check(`${c.input} [${c.continent}]`, () => {
      assert.ok(!(calls[c.input] ?? []).includes('HOME'), 'an explicit input never falls back to the device home');
      assert.equal(d.steps.length, 5, 'every step reported');
      for (const s of d.steps) assert.ok(s.ms <= server.PLACE_INTEL_STEP_MS + 400, `${s.id} took ${s.ms} ms (> its ${server.PLACE_INTEL_STEP_MS} ms deadline)`);
      assert.ok(wall <= server.PLACE_INTEL_STEP_MS * 2 + 3000, `whole dossier ${wall} ms`);
      if (c.refuse) {
        assert.equal(d.ok, false); assert.equal(d.error, c.refuse); assert.equal(d.place, null);
        assert.ok(d.steps.slice(1).every((s) => s.state === 'skipped'), 'nothing is looked up for a refused input');
        if (c.refuse === 'NO_PUBLIC_LOCATION') assert.ok(!(calls[c.input] ?? []).some((x) => x.startsWith('ipGeo')) || MODE === 'live', 'a private IP is never sent to a geolocator');
        if (c.refuse === 'PERSONAL_EMAIL') { assert.ok(!/jane|doe/i.test(d.caption), 'the person is never echoed'); assert.match(d.caption, /carries no location/); }
        if (c.refuse === 'PLACE_NOT_FOUND') assert.match(d.caption, /couldn't place/);
        if (c.refuse === 'HOSTED_ON_CDN') { assert.match(d.caption, /says nothing about where the organisation is/); assert.ok(!/press/i.test(d.caption), 'the person part is never echoed'); }
        return;
      }
      assert.equal(d.ok, true, `resolved (${d.caption})`);
      const p = d.place!;
      if (c.expect) assert.ok(km(p.lat, p.lon, c.expect.lat, c.expect.lon) <= 60, `geocoded ${p.label} ${p.lat},${p.lon} is ${Math.round(km(p.lat, p.lon, c.expect.lat, c.expect.lon))} km from the real ${c.input}`);
      if (c.kind === 'ip') { assert.equal(p.resolvedBy, 'ip'); assert.equal(p.precision, 'coarse-ip'); assert.ok(d.notes.some((n) => /NOT a street address/.test(n))); }
      if (c.kind === 'email') { assert.equal(p.resolvedBy, 'email-domain'); assert.equal(p.precision, 'organisation-hosting'); assert.ok(!/press/i.test(p.label)); assert.ok(d.notes.some((n) => /never a person/.test(n))); }
      if (c.kind === 'coordinates') assert.equal(p.resolvedBy, 'coordinates');
      const map = step('map')!;
      assert.ok(map.state === 'ok' ? !!d.map : d.map === null && /no map image/.test(map.detail), 'map drawn or its failure stated');
      // cameras: honest — never another city's; the statement matches what was found
      const cam = step('cameras')!;
      assert.ok(cam.state !== 'skipped');
      const a = d.cameraAnswer;
      if (cam.state === 'failed') assert.match(d.caption, /cameras unavailable/);
      else {
        assert.ok(a, 'a camera answer is always given');
        for (const i of cams) {
          const dist = km(p.lat, p.lon, i.lat!, i.lon!);
          assert.ok(dist <= a!.radiusKm + 0.01 && Math.abs(dist - i.distanceKm!) < 0.05, `${i.label} is ${dist.toFixed(1)} km away (radius ${a!.radiusKm})`);
        }
        assert.equal(a!.found, cams.length);
        if (cams.length) assert.match(a!.statement, a!.widened ? /no public cameras within 5 km; \d+ cameras? within 25 km \(nearest/ : /^\d+ cameras? within 5 km$/);
        else if (a!.failedCovering.length) assert.match(a!.statement, /camera feed unavailable/);
        else if (a!.covered === false) assert.match(a!.statement, /^no official public camera feed covers this region/);
        else assert.match(a!.statement, /^no public cameras within 25 km/);
        if (!cams.length && a!.nearest) { assert.match(a!.statement, /nearest official camera is [\d,.]+ km away \(/); assert.ok(a!.nearest.distanceKm > 25 - 0.1, 'the nearest camera really is beyond the radius'); }
        assert.ok(d.caption.includes(a!.statement), 'the caption says it');
        if (c.cams === 'yes') assert.ok(cams.length > 0, 'official public cameras exist here');
        if (c.cams === 'no') assert.equal(cams.length, 0, 'no official keyless camera feed exists here');
        if (c.covered !== undefined && a!.covered !== null) assert.equal(a!.covered, c.covered, 'coverage');
      }
      // global feeds always attempted
      for (const id of ['flights', 'news']) assert.ok(step(id)!.state !== 'skipped', `${id} attempted`);
      if (MODE === 'fixture') {
        const log = calls[c.input] ?? [];
        assert.ok(log.includes('osiris:news+global-incidents+earthquakes') && log.includes('osiris:fires'), 'news, incidents, quakes and fires attempted');
        assert.ok(log.includes('osiris:flights') && log.includes('adsb'), 'flights attempted (OSIRIS, then adsb.lol)');
      }
    });
    const a = d.cameraAnswer;
    rows.push({
      place: c.input, continent: c.continent, resolved: d.ok ? `${d.place!.resolvedBy}${d.place!.precision && d.place!.precision !== 'place' ? `/${d.place!.precision}` : ''}` : `REFUSED ${d.error}`,
      cams: d.ok ? (step('cameras')!.state === 'failed' ? 'FAILED' : `${cams.length}${a?.widened ? ' (25 km)' : cams.length ? ' (5 km)' : ''}`) : '—',
      live: d.ok ? String(cams.filter((i) => i.freshness === 'live').length) : '—',
      nearest: a?.nearest ? `${a.nearest.distanceKm} km (${a.nearest.city || a.nearest.provider})` : d.ok ? 'none' : '—',
      covered: a ? String(a.covered) : '—', map: d.ok ? step('map')!.state : '—', flights: d.ok ? step('flights')!.state : '—', news: d.ok ? step('news')!.state : '—', ms: String(wall),
      say: d.ok ? (a?.statement ?? d.caption) : d.caption,
    });
  }
  console.log('\nRESULT TABLE');
  console.log(`${pad('input', 28)} ${pad('where', 16)} ${pad('resolved', 26)} ${pad('cams', 10)} ${pad('live', 4)} ${pad('nearest official camera', 34)} ${pad('covered', 7)} ${pad('map', 6)} ${pad('flights', 7)} ${pad('news', 6)} ms`);
  for (const r of rows) console.log(`${pad(r.place, 28)} ${pad(r.continent, 16)} ${pad(r.resolved, 26)} ${pad(r.cams, 10)} ${pad(r.live, 4)} ${pad(r.nearest, 34)} ${pad(r.covered, 7)} ${pad(r.map, 6)} ${pad(r.flights, 7)} ${pad(r.news, 6)} ${r.ms}`);
  if (process.argv.includes('--json')) writeFileSync(join(here, 'fixtures', `last-${MODE}-table.json`), `${JSON.stringify(rows, null, 1)}\n`);
  console.log(`\nPLACE INTEL GLOBAL (${MODE}): ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
}

main().then(() => process.exit(process.exitCode ?? 0)).catch((error) => { console.error(error); process.exit(1); });
