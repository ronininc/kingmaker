// LOCATION AGNOSTIC — operator rule 2026-09-27 (HARD): defaults come from the DEVICE's own location,
// a place the operator NAMES always wins (anywhere on Earth), and no city/state/region/bbox is ever a
// hardcoded default. Hermetic: temp cache files, injected fetchers, fixture zone table + cameras.
//
//   LA-01..08  the ONE resolver's order (operator → OS fix → remembered map → timezone → governed IP → ask once)
//   LA-10..19  a named place overrides home (weather, map, places, God's Eye voice, the shared rule)
//   LA-20..23  God's Eye camera selection: London picks London cameras (the London→Phoenix bug)
//   LA-30..32  grep guard: no Phoenix/Arizona DEFAULTS remain in the code paths this change touched
//
// Run: node --experimental-sqlite server/node_modules/tsx/dist/cli.mjs tests/location-agnostic/run.ts
import { mkdtempSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
let pass = 0; let fail = 0; let skippedGodsEye = '';
function check(id: string, ok: boolean, detail = ''): void {
  if (ok) { pass += 1; console.log(`  PASS ${id}`); } else { fail += 1; console.log(`  FAIL ${id}${detail ? ` — ${detail}` : ''}`); }
}

// Fixture tz database rows (ISO 6709), the same format as /usr/share/zoneinfo/zone.tab.
const ZONE_TAB = [
  '#code\tcoordinates\tTZ',
  'GB\t+513030-0000731\tEurope/London',
  'US\t+332654-1120424\tAmerica/Phoenix',
  'GH\t+0533-00013\tAfrica/Accra',
  'JP\t+353916+1394441\tAsia/Tokyo',
].join('\n');

async function main(): Promise<void> {
  const dl = await import('../../server/src/runtime/device-location.js');
  const zones = dl.parseZoneTab(ZONE_TAB);
  const tmp = mkdtempSync(join(tmpdir(), 'location-agnostic-'));
  let n = 0;
  const fresh = () => join(tmp, `home-${(n += 1)}.json`);
  const noNet = () => false;
  const noRegion = () => null;
  const baseDeps = (over: Record<string, unknown> = {}) => ({
    env: {} as NodeJS.ProcessEnv, cachePath: fresh(), systemTimezone: () => 'Africa/Accra', systemLocale: () => 'en-GH',
    zoneTable: () => zones, readRememberedRegion: noRegion, networkAllowed: noNet, ...over,
  });

  console.log('\nLOCATION AGNOSTIC — resolver order');
  // LA-01 timezone tier: the zone's own city + coordinates from the tz database, no baked-in city.
  const tz = dl.resolveDeviceHomeLocationSync(baseDeps());
  check('LA-01 timezone tier → Accra from Africa/Accra', tz.source === 'timezone' && tz.label === 'Accra' && Math.abs((tz.lat ?? 0) - 5.55) < 0.01 && Math.abs((tz.lng ?? 0) + 0.2167) < 0.01, JSON.stringify(tz));
  // LA-02 remembered map region beats timezone.
  const rm = dl.resolveDeviceHomeLocationSync(baseDeps({ readRememberedRegion: () => ({ label: 'Lisbon', lat: 38.72, lng: -9.14, source: 'map-resolved' }) }));
  check('LA-02 remembered map region beats timezone', rm.source === 'remembered-map' && rm.label === 'Lisbon');
  // LA-03 a granted OS fix beats the remembered region.
  const osDeps = baseDeps({ readRememberedRegion: () => ({ label: 'Lisbon', lat: 38.72, lng: -9.14, source: 'map-resolved' }) });
  dl.rememberOsLocation({ label: 'Nairobi', lat: -1.2921, lng: 36.8219 }, osDeps);
  const os = dl.resolveDeviceHomeLocationSync(osDeps);
  check('LA-03 granted OS fix beats remembered map + timezone (coarsened ~1 km)', os.source === 'os-location' && os.label === 'Nairobi' && os.lat === -1.29, JSON.stringify(os));
  // LA-04 the operator's explicit setting beats everything below it.
  const set = dl.setOperatorHomeLocation({ label: 'Reykjavik', lat: 64.1466, lng: -21.9426 }, osDeps);
  check('LA-04 operator setting beats OS fix', set.source === 'operator-setting' && set.label === 'Reykjavik');
  // LA-05 SOLOMON_HOME_REGION env is the operator setting on a headless box — top tier.
  const envHome = dl.resolveDeviceHomeLocationSync({ ...osDeps, env: { SOLOMON_HOME_REGION: 'Santiago@-33.45,-70.66' } as NodeJS.ProcessEnv });
  check('LA-05 SOLOMON_HOME_REGION env is top tier', envHome.source === 'operator-setting' && envHome.label === 'Santiago' && envHome.lat === -33.45);
  // LA-06 no zone city (UTC) + network allowed → governed coarse IP fix, cached per install.
  let ipCalls = 0;
  const ipDeps = baseDeps({ systemTimezone: () => 'UTC', networkAllowed: () => true, ipLookup: async () => { ipCalls += 1; return { lat: 52.52, lng: 13.405, city: 'Berlin' }; } });
  const ip = await dl.resolveDeviceHomeLocation(ipDeps);
  const ipCached = dl.resolveDeviceHomeLocationSync(ipDeps);
  check('LA-06 UTC zone → governed IP tier, then cached (no second lookup)', ip.source === 'ip' && ip.label === 'Berlin' && ipCached.source === 'ip' && ipCalls === 1, JSON.stringify({ ip, ipCached, ipCalls }));
  // LA-07 network posture closed → no IP call; unknown → ask ONCE.
  let blockedCalls = 0;
  const askDeps = baseDeps({ systemTimezone: () => 'UTC', networkAllowed: () => false, ipLookup: async () => { blockedCalls += 1; return null; } });
  const unknown = await dl.resolveDeviceHomeLocation(askDeps);
  dl.markHomeLocationAsked(askDeps);
  const afterAsk = await dl.resolveDeviceHomeLocation(askDeps);
  check('LA-07 posture closed → no IP egress; unknown asks once', blockedCalls === 0 && unknown.source === 'unknown' && unknown.needsAsk === true && Boolean(unknown.askPrompt) && afterAsk.needsAsk === false, JSON.stringify({ unknown, afterAsk }));
  // LA-08 the OS tz database parser (ISO 6709) — real coordinates for the zone, e.g. Europe/London.
  const ldn = zones.get('Europe/London');
  check('LA-08 ISO 6709 parse: Europe/London ≈ 51.508,-0.125', Boolean(ldn) && Math.abs(ldn!.lat - 51.5083) < 0.01 && Math.abs(ldn!.lng + 0.1253) < 0.01);

  console.log('\nLOCATION AGNOSTIC — a named place overrides home');
  const phoenixHome = () => ({ ...dl.resolveDeviceHomeLocationSync(baseDeps({ systemTimezone: () => 'America/Phoenix' })) });
  const accraHome = () => dl.resolveDeviceHomeLocationSync(baseDeps());
  const unknownHome = () => dl.resolveDeviceHomeLocationSync(askDeps);
  const r1 = dl.resolvePlaceOrHome('London', baseDeps({ systemTimezone: () => 'America/Phoenix' }));
  const r2 = dl.resolvePlaceOrHome('near me', baseDeps());
  const r3 = dl.resolvePlaceOrHome(null, baseDeps({ systemTimezone: () => 'UTC' }));
  check('LA-10 shared rule: named wins; "near me" → device home; unknown → ask', r1.kind === 'named' && r1.place === 'London' && r2.kind === 'home' && r2.home.label === 'Accra' && r3.kind === 'ask');

  // Weather: a fake Open-Meteo that records every URL it is asked for.
  const weatherCalls: string[] = [];
  const weatherFetch = (async (input: URL | string) => {
    const url = new URL(String(input)); weatherCalls.push(url.toString());
    if (url.hostname.startsWith('geocoding-api')) return new Response(JSON.stringify({ results: [{ name: 'London', country: 'United Kingdom', latitude: 51.5085, longitude: -0.1257, timezone: 'Europe/London' }] }), { status: 200 });
    return new Response(JSON.stringify({ current: { temperature_2m: 60, apparent_temperature: 58, relative_humidity_2m: 70, weather_code: 3, wind_speed_10m: 9, time: '2026-09-27T10:00' }, daily: { temperature_2m_max: [64], temperature_2m_min: [50], precipitation_probability_max: [20] } }), { status: 200 });
  }) as typeof fetch;
  const { fetchLiveWeather } = await import('../../server/src/runtime/live-weather-engine.js');
  const named = await fetchLiveWeather('what is the weather in London today', weatherFetch, { home: phoenixHome });
  check('LA-11 weather: named London wins over a Phoenix-zone device', named.location.startsWith('London') && weatherCalls.some((u) => u.includes('latitude=51.5085')) && !weatherCalls.some((u) => u.includes('latitude=33.4')), named.location);
  weatherCalls.length = 0;
  const local = await fetchLiveWeather("what's the weather like today", weatherFetch, { home: accraHome });
  check('LA-12 weather: no place → THIS device (Accra), never a hardcoded city', local.location === 'Accra' && weatherCalls[0]?.includes('latitude=5.55') && weatherCalls[0]?.includes('timezone=Africa%2FAccra'), `${local.location} ${weatherCalls[0]}`);
  let weatherUnknown = '';
  try { await fetchLiveWeather('weather today', weatherFetch, { home: unknownHome }); } catch (e) { weatherUnknown = String((e as Error).message); }
  check('LA-13 weather: unknown home → honest ask, not a default city', weatherUnknown.startsWith('HOME_LOCATION_UNKNOWN'), weatherUnknown);

  // Map: a fake Nominatim.
  const mapCalls: string[] = [];
  const mapFetch = (async (input: URL | string) => {
    mapCalls.push(String(input));
    return new Response(JSON.stringify([{ lat: '51.5074', lon: '-0.1278', display_name: 'London, Greater London, England, United Kingdom' }]), { status: 200 });
  }) as typeof fetch;
  const { fetchLiveMap } = await import('../../server/src/runtime/live-map-engine.js');
  const bare = await fetchLiveMap('open the map', mapFetch, { home: accraHome });
  const nearMe = await fetchLiveMap('show me a map near me', mapFetch, { home: accraHome });
  const namedMap = await fetchLiveMap('show me a map of London', mapFetch, { home: phoenixHome });
  check('LA-14 map: bare / "near me" → device home (Accra)', bare.report.location === 'Accra' && nearMe.report.location === 'Accra' && Math.abs(bare.report.latitude - 5.55) < 0.01, `${bare.report.location} / ${nearMe.report.location}`);
  check('LA-15 map: named London wins on a Phoenix-zone device', namedMap.report.location.startsWith('London') && Math.abs(namedMap.report.latitude - 51.5074) < 0.001);

  // Places: "coffee near me" → the device home as the anchor; a named place is left to the geocoder.
  const { parsePlacesNearRequest } = await import('../../server/src/runtime/places-near.js');
  const near = parsePlacesNearRequest('find coffee shops near me', { home: accraHome });
  const namedPlaces = parsePlacesNearRequest('find coffee shops near Shibuya, Tokyo', { home: phoenixHome });
  check('LA-16 places: "near me" → device home anchor', near?.place === 'Accra' && Math.abs((near?.anchor?.lat ?? 0) - 5.55) < 0.01, JSON.stringify(near));
  check('LA-17 places: named place overrides home (no anchor, geocoded)', namedPlaces?.place === 'Shibuya, Tokyo' && !namedPlaces?.anchor, JSON.stringify(namedPlaces));

  // God's Eye voice: "near me" flies to the device home by coordinates (never geocodes "me" → Maine);
  // a named place is untouched; unknown home → ask.
  const { parseGodsEyeIntent } = await import('../../server/src/runtime/gods-eye-voice.js');
  const geNear = parseGodsEyeIntent('show me cameras near me', null, { home: accraHome });
  const geNamed = parseGodsEyeIntent('show me cameras in London', null, { home: phoenixHome });
  const geAsk = parseGodsEyeIntent('street view near me', null, { home: unknownHome });
  const flyNear = geNear?.commands.find((c) => c.tool === 'fly_to_location');
  const flyNamed = geNamed?.commands.find((c) => c.tool === 'fly_to_location');
  check('LA-18 God\'s Eye "cameras near me" → device home by coordinates', geNear?.place === 'Accra' && Math.abs(Number(flyNear?.args.latitude) - 5.55) < 0.01 && !('query' in (flyNear?.args ?? {})), JSON.stringify(geNear));
  check('LA-19 God\'s Eye named London overrides a Phoenix-zone home; unknown home → ask', flyNamed?.args.query === 'London' && geAsk?.needsPlace === true && geAsk.commands.length === 0, JSON.stringify({ geNamed, geAsk }));

  console.log("\nLOCATION AGNOSTIC — God's Eye camera selection");
  const consoleRoot = process.env.SOLOMON_GODS_EYE_APP_ROOT || join(homedir(), 'Library', 'Caches', 'Solomon', 'upstream-tools', 'gods-eye-full');
  const selPath = join(consoleRoot, 'src', 'solomon', 'cameraSelection.js');
  const homePath = join(consoleRoot, 'src', 'solomon', 'deviceHome.js');
  if (!existsSync(selPath)) {
    // cameraSelection.js / deviceHome.js ship in the operator's God's Eye checkout (installed by "Set up God's Eye"),
    // not in this repo, so a host without it cannot run LA-20..23. That is a SKIP ("prereqs absent — did NOT run",
    // exit 2 below), never a pass and never a silent drop: the other checks still run and still fail the suite.
    skippedGodsEye = `LA-20..23 SKIPPED: God's Eye console not installed (missing ${selPath}; set SOLOMON_GODS_EYE_APP_ROOT to an installed checkout)`;
    console.log(`  SKIP ${skippedGodsEye}`);
  } else {
    const sel = await import(pathToFileURL(selPath).href);
    // Fixture catalog mirroring the live one: TfL JamCams, an AZ511 camera, Austin + Caltrans.
    const cameras = [
      { id: 'az511-918', name: 'I-17 NB @ Bell Rd', lat: 33.6405, lon: -112.1164 },
      { id: 'austin-101', name: 'Congress & 6th', lat: 30.2672, lon: -97.7431 },
      { id: 'caltrans-d7-1', name: 'I-405 @ Wilshire', lat: 34.0584, lon: -118.4472 },
      { id: 'tfl-jamcam-00001.06514', name: 'Trafalgar Sq', lat: 51.5080, lon: -0.1281 },
      { id: 'tfl-jamcam-00001.04336', name: 'Tower Bridge Rd', lat: 51.5010, lon: -0.0760 },
    ];
    const london = { lat: 51.5074, lon: -0.1278 };
    const preFlightPhoenix = { lat: 33.45, lon: -112.07 };
    const pick = sel.selectNearestCamera(cameras, london, { maxKm: sel.NEAR_PLACE_MAX_KM });
    check('LA-20 London anchor → a London (TfL) camera', pick?.id === 'tfl-jamcam-00001.06514' && pick.distKm < 1, JSON.stringify(pick));
    // The bug: measuring from the PRE-flight camera (over Arizona) picks the AZ511 camera.
    const bug = sel.selectNearestCamera(cameras, preFlightPhoenix);
    check('LA-21 (regression shape) pre-flight Phoenix position would pick az511-918 — selection must use the named place', bug?.id === 'az511-918');
    const atlantic = sel.selectNearestCamera(cameras, { lat: 40, lon: -40 }, { maxKm: sel.NEAR_PLACE_MAX_KM });
    const near2 = sel.camerasNear(cameras, london, 50).map((r: { camera: { id: string } }) => r.camera.id);
    check('LA-22 no camera within reach → null (view stays on the named place, never flies away)', atlantic === null && near2.length === 2 && near2.every((id: string) => id.startsWith('tfl-')), JSON.stringify({ atlantic, near2 }));
    const gh = await import(pathToFileURL(homePath).href);
    const ghHome = gh.resolveDeviceHome({ env: {}, timezone: 'Europe/London', zoneTabText: ZONE_TAB });
    const ghUnknown = gh.resolveDeviceHome({ env: {}, timezone: 'UTC', zoneTabText: ZONE_TAB });
    const ghOperator = gh.resolveDeviceHome({ env: { SOLOMON_HOME_REGION: 'Accra@5.6,-0.19' }, timezone: 'Europe/London', zoneTabText: ZONE_TAB });
    check("LA-23 God's Eye default view = device home (tz → London; operator wins; unknown → globe)", ghHome?.label === 'London' && ghUnknown === null && ghOperator?.label === 'Accra', JSON.stringify({ ghHome, ghUnknown, ghOperator }));
    const vite = readFileSync(join(consoleRoot, 'vite.config.js'), 'utf8');
    // Operator 2026-09-27: AZ511 is ON by default (opt-out CCTV_AZ511_ENABLED=0). Safe because selection is
    // anchored to the named place (LA-25) with a 150 km cap (LA-22); still no hard-coded Phoenix anchor.
    // Global registry (2026-09-27): every provider — AZ511 included — is default-on with a per-provider
    // opt-out (CCTV_<ID>_ENABLED=0), loaded through the registry; no Phoenix anchor anywhere.
    check('LA-24 AZ511 default-on with opt-out; loaded via the toggle; no PHOENIX_CENTER anchor',
      /process\.env\[`CCTV_\$\{id\.toUpperCase\(\)\}_ENABLED`\] \?\? dflt\)\.trim\(\) !== '0'/.test(vite)
      && /filter\(\(p\) => enabled\(p\.id\)\)/.test(vite)
      && /id: 'az511'[\s\S]{0,400}load: \(\) => loadAz511SourcesFromOpenData\(\)/.test(vite)
      && !/PHOENIX_CENTER/.test(vite));
    const bridge = readFileSync(join(consoleRoot, 'src', 'solomon', 'bridge.js'), 'utf8');
    check('LA-25 bridge: fly_to_location waits for arrival; nearest camera anchored to the named place', /waitForArrival: args\.waitForArrival !== false/.test(bridge) && /focusNearestTo\(namedPlace\.anchor/.test(bridge));
    const main = readFileSync(join(consoleRoot, 'src', 'main.js'), 'utf8');
    check('LA-26 console no longer flies every install to Austin on load', !/flyToAustin\(viewer\)/.test(main) && /\/api\/solomon\/device-home/.test(main));
  }

  console.log('\nLOCATION AGNOSTIC — grep guard (no hardcoded location DEFAULTS in changed paths)');
  const changed = [
    'server/src/runtime/device-location.ts', 'server/src/routes/device-location.ts', 'server/src/runtime/live-weather-engine.ts',
    'server/src/runtime/live-map-engine.ts', 'server/src/runtime/merchant-portfolio.ts', 'server/src/runtime/crm-core.ts',
    'server/src/runtime/crm-wall-basemap.ts', 'server/src/runtime/places-near.ts', 'server/src/runtime/gods-eye-host.ts',
    'app/src/dashboard/sourceGeo.ts', 'app/src/dashboard/useDeviceHomeLocation.ts', 'app/src/dashboard/evidence-renderers/GeospatialEvidenceRenderer.tsx',
    'app/src/dashboard/components/EngineCockpitBoard.tsx', 'app/src/dashboard/components/CrmCommandWall.tsx',
  ];
  // A DEFAULT is code, not prose: strip comments, then look for the names/coordinates/zones.
  const DEFAULT_RE = /\b(?:phoenix|arizona|scottsdale|tempe|maricopa)\b|America\/Phoenix|\b33\.4[0-9]*\s*,\s*-?112\.|-112\.0[0-9]|\bPHOENIX_CENTER\b|lat:\s*33\.4/i;
  // Named data tables that legitimately list places (business records / curated clusters) are not defaults.
  const ALLOW = [/BUILDING_CLUSTERS/, /name: '(?:downtown|tempe|old town|westgate)/i];
  const offenders: string[] = [];
  for (const rel of changed) {
    const path = join(ROOT, rel);
    if (!existsSync(path)) { offenders.push(`${rel}: missing`); continue; }
    const code = readFileSync(path, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split('\n').map((line) => line.replace(/(^|[^:'"`])\/\/.*$/, '$1'));
    code.forEach((line, i) => { if (DEFAULT_RE.test(line) && !ALLOW.some((a) => a.test(line))) offenders.push(`${rel}:${i + 1}: ${line.trim().slice(0, 120)}`); });
  }
  check('LA-30 no Phoenix/Arizona default in the changed server/app paths', offenders.length === 0, offenders.join('\n    '));
  const tzOffenders = ['server/src', 'app/src'].flatMap((dir) => {
    const out: string[] = [];
    const walk = (d: string) => {
      for (const entry of readdirSync(join(ROOT, d), { withFileTypes: true })) {
        const rel = join(d, entry.name);
        if (entry.isDirectory()) { if (!/node_modules|dist/.test(entry.name)) walk(rel); continue; }
        if (!/\.(ts|tsx)$/.test(entry.name) || /\.test\./.test(entry.name)) continue;
        const text = readFileSync(join(ROOT, rel), 'utf8');
        if (/['"`]America\/Phoenix['"`]/.test(text)) out.push(rel);
      }
    };
    walk(dir);
    return out;
  });
  check('LA-31 no hardcoded America/Phoenix zone anywhere in server/src or app/src', tzOffenders.length === 0, tzOffenders.join(', '));
  const sourceGeo = readFileSync(join(ROOT, 'app/src/dashboard/sourceGeo.ts'), 'utf8');
  check('LA-32 the app has no baked HOME_ANCHOR (home comes from the device resolver)', !/export const HOME_ANCHOR/.test(sourceGeo));

  console.log(`\nLOCATION AGNOSTIC: ${pass} passed, ${fail} failed${skippedGodsEye ? ' — ' + skippedGodsEye : ''}`);
  if (fail) process.exitCode = 1;
  else if (skippedGodsEye) process.exitCode = 2;
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
