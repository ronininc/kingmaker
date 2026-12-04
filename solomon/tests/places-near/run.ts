#!/usr/bin/env tsx
// Proof: "what taco shops are near downtown Mesa, Arizona?" is answered from OpenStreetMap —
// geocode the named place, query Overpass for the category, list real named places nearest first.
// Measured 2026-09-23 (sbench maps run): it fell to the generic answer lane and was answered from
// ONE tourism-blog snippet. Hermetic: canned Nominatim + Overpass responses, zero network.
import assert from 'node:assert/strict';
import { parsePlacesNearRequest, findPlacesNear, placesOverpassQuery, parseCrossStreets, streetNameRegex } from '../../server/src/runtime/places-near.js';
import { inferWorkflowRoute } from '../../server/src/runtime/governed-voice-workflow.js';
import type { JsonFetcher } from '../../server/src/apps/leadengine/discovery.js';

interface R { test: string; pass: boolean; detail: string }
const results: R[] = [];
const check = (test: string, pass: boolean, detail = '') => { results.push({ test, pass, detail }); console.log(`  ${pass ? 'PASS' : 'FAIL'} ${test}${detail ? ': ' + detail : ''}`); };

async function main() {
  // ── Recognition ──
  const p = parsePlacesNearRequest('What taco shops are near downtown Mesa, Arizona?');
  check('PN-01 category + named place extracted', p?.category === 'taco shops' && p?.place === 'downtown Mesa, Arizona', JSON.stringify(p));
  check('PN-02 taco maps to Mexican cuisine OR a taco/taqueria name', !!p && p.filters.some((f) => /cuisine.*mexican/.test(f)) && p.filters.some((f) => /name.*taco\|taquer/.test(f)), JSON.stringify(p?.filters));
  for (const [q, cat] of [['find coffee shops near Tempe', 'coffee shops'], ['any good pizza places in Gilbert AZ?', 'pizza places'], ['where are the gas stations around Flagstaff', 'gas stations'], ['best thai food near Scottsdale', 'thai food']] as const)
    check(`PN-03 "${q}" → ${cat}`, parsePlacesNearRequest(q)?.category === cat, JSON.stringify(parsePlacesNearRequest(q)));
  for (const q of ["what's the weather in Phoenix", 'what time is it in Tokyo', 'who are my most recent leads?', 'tell me about the history of Mesa', 'Should I host on Workers or Pages?'])
    check(`PN-04 "${q}" is NOT a places query`, parsePlacesNearRequest(q) === null, JSON.stringify(parsePlacesNearRequest(q)));
  // "near me" is THIS DEVICE's home (device-location.ts), so the answer depends on the machine — pin it. The
  // case used to sit in the list above and failed on any device whose timezone gives a home (measured on
  // America/Phoenix: it resolved to "Phoenix"), which is the intended behaviour, not a bug.
  const noHome = parsePlacesNearRequest('what taco shops are near me', { home: () => null });
  check('PN-04 "near me" with no known device home is NOT a places query (the turn asks where)', noHome === null, JSON.stringify(noHome));
  const atHome = parsePlacesNearRequest('what taco shops are near me', { home: () => ({ lat: 41.88, lng: -87.63, label: 'Chicago' }) as never });
  check('PN-04 "near me" with a device home is anchored there — no geocode, no hardcoded city',
    atHome?.category === 'taco shops' && atHome.place === 'Chicago' && atHome.anchor?.lat === 41.88 && atHome.anchor?.lng === -87.63, JSON.stringify(atHome));
  // The bare spoken form, no question word: the whole lead-in is the category and the place word is a proximity word.
  const phoenix = () => ({ lat: 33.45, lng: -112.07, label: 'Phoenix Metro' }) as never;
  const bareCoffee = parsePlacesNearRequest('coffee near me', { home: phoenix });
  check('PN-04b "coffee near me" (no question word) is a places query anchored at the device home',
    bareCoffee?.category === 'coffee' && bareCoffee.place === 'Phoenix Metro' && bareCoffee.anchor?.lat === 33.45, JSON.stringify(bareCoffee));
  const bareTrucks = parsePlacesNearRequest('taco trucks around here', { home: phoenix });
  check('PN-04b "taco trucks around here" keeps the mobile vendor form', bareTrucks?.mobile === true, JSON.stringify(bareTrucks));
  for (const q of ["I'm drinking coffee in the car", 'tacos by Tuesday', 'I love coffee near the window at work every morning', 'coffee in Mesa'])
    check(`PN-04b "${q}" is NOT a bare places query`, parsePlacesNearRequest(q, { home: phoenix }) === null, JSON.stringify(parsePlacesNearRequest(q, { home: phoenix })));
  check('PN-05 router sends it to the answer lane (question), not research', inferWorkflowRoute('What taco shops are near downtown Mesa, Arizona?', 'UNKNOWN') === 'question', inferWorkflowRoute('What taco shops are near downtown Mesa, Arizona?', 'UNKNOWN'));
  const ql = placesOverpassQuery(p!.filters, '33.4,-111.9,33.5,-111.8');
  check('PN-06 Overpass QL has node+way per filter and a bounded output', (ql.match(/\bnode\[/g) ?? []).length === p!.filters.length && /out center tags \d+;/.test(ql), ql.split('\n').length + ' lines');

  // ── Lookup over canned responses ──
  const calls: string[] = [];
  const fake: JsonFetcher = async (req) => {
    calls.push(req.url);
    if (req.url.includes('nominatim')) return { ok: true, status: 200, json: [{ boundingbox: ['33.4100', '33.4250', '-111.8400', '-111.8250'], display_name: 'Downtown Mesa, Mesa, Maricopa County, Arizona, United States' }] };
    return { ok: true, status: 200, json: { elements: [
      { type: 'node', id: 1, lat: 33.4152, lon: -111.8318, tags: { name: 'Tacos Chiwas', amenity: 'restaurant', cuisine: 'mexican', 'addr:housenumber': '1450', 'addr:street': 'West Main Street', 'addr:city': 'Mesa' } },
      { type: 'way', id: 2, center: { lat: 33.4300, lon: -111.8300 }, tags: { name: 'Taqueria El Farolito', amenity: 'fast_food' } },
      { type: 'node', id: 3, lat: 33.4176, lon: -111.8325, tags: { amenity: 'restaurant', cuisine: 'mexican' } },
      { type: 'node', id: 4, lat: 33.4152, lon: -111.8318, tags: { name: 'Tacos Chiwas', amenity: 'restaurant' } },
    ] } };
  };
  const r = await findPlacesNear(p!, { fetchJson: fake });
  check('PN-07 geocodes the place, then queries Overpass (2 governed calls)', calls.length === 2 && /nominatim/.test(calls[0]!) && /overpass/.test(calls[1]!), calls.join(' | '));
  check('PN-08 named places only, de-duplicated, nearest first', r.places.map((x) => x.name).join(',') === 'Tacos Chiwas,Taqueria El Farolito', r.places.map((x) => x.name).join(','));
  check('PN-09 answer lists name + address + distance and cites OSM', /Tacos Chiwas — 1450 West Main Street, Mesa/.test(r.answer) && /OpenStreetMap/.test(r.answer) && /Downtown Mesa/.test(r.answer), r.answer);
  const none = await findPlacesNear(p!, { fetchJson: async (req) => req.url.includes('nominatim') ? { ok: true, status: 200, json: [{ boundingbox: ['1', '2', '3', '4'], display_name: 'Nowhere' }] } : { ok: true, status: 200, json: { elements: [] } } });
  check('PN-10 an empty result says coverage may be thin — never invents a place', none.places.length === 0 && /no taco shops/.test(none.answer) && /coverage/.test(none.answer), none.answer);
  // A busy public Overpass (406/429/5xx) gets one spaced retry; a map that was never read is never "none mapped".
  const geocoded = { ok: true, status: 200, json: [{ boundingbox: ['33.4100', '33.4250', '-111.8400', '-111.8250'], display_name: 'Downtown Mesa' }] };
  let overpassCalls = 0; const waits: number[] = [];
  const busyThenOk = await findPlacesNear(p!, { sleep: async (ms) => { waits.push(ms); }, fetchJson: async (req) => {
    if (req.url.includes('nominatim')) return geocoded;
    overpassCalls += 1;
    return overpassCalls === 1 ? { ok: false, status: 504, json: undefined } : { ok: true, status: 200, json: { elements: [{ type: 'node', id: 9, lat: 33.4152, lon: -111.8318, tags: { name: 'Tacos Chiwas', amenity: 'restaurant', cuisine: 'mexican' } }] } };
  } });
  check('PN-12 a busy Overpass (504) is retried once after a wait, then answers', overpassCalls === 2 && waits.length === 1 && busyThenOk.places.length === 1, JSON.stringify({ overpassCalls, waits, n: busyThenOk.places.length }));
  overpassCalls = 0;
  const unreachable = await findPlacesNear(p!, { sleep: async () => {}, fetchJson: async (req) => {
    if (req.url.includes('nominatim')) return geocoded;
    overpassCalls += 1;
    return { ok: false, status: 406, json: undefined };
  } });
  check('PN-13 an unreachable index says so — never "OpenStreetMap lists no …"',
    overpassCalls === 2 && /couldn't reach OpenStreetMap/.test(unreachable.answer) && !/lists no/.test(unreachable.answer), unreachable.answer);
  let threw = '';
  try { await findPlacesNear(p!, { fetchJson: async () => ({ ok: true, status: 200, json: [] }) }); } catch (e) { threw = String(e); }
  check('PN-11 an unknown place fails loudly (PLACE_NOT_FOUND), not a guessed location', /PLACE_NOT_FOUND/.test(threw), threw);

  // ── Cross streets (sbench 2026-10-05: "taco shops near 16th street and McDowell in Phoenix" → PLACE_NOT_FOUND) ──
  const ask = parsePlacesNearRequest('what taco shops are near 16th street and McDowell in Phoenix');
  check('PN-20 the ask parses with the whole cross-street phrase as its place', ask?.place === '16th street and McDowell in Phoenix', JSON.stringify(ask));
  check('PN-21 cross streets split: "X and Y in City", "corner of X & Y, City"',
    JSON.stringify(parseCrossStreets('16th street and McDowell in Phoenix')) === '{"a":"16th street","b":"McDowell","city":"Phoenix"}'
      && JSON.stringify(parseCrossStreets('the corner of 7th Ave & Indian School, Phoenix')) === '{"a":"7th Ave","b":"Indian School","city":"Phoenix"}'
      && parseCrossStreets('downtown Mesa, Arizona') === null, JSON.stringify(parseCrossStreets('the corner of 7th Ave & Indian School, Phoenix')));
  check('PN-22 a said street type is kept in OSM forms (Phoenix has a 16th St AND a 16th Ave); a bare name is the name',
    streetNameRegex('16th street') === '(^| )16th St(reet)?( |$)' && streetNameRegex('7th Ave') === '(^| )7th Ave(nue)?( |$)'
      && streetNameRegex('McDowell') === '(^| )McDowell( |$)' && streetNameRegex('Indian School') === '(^| )Indian School( |$)',
    [streetNameRegex('16th street'), streetNameRegex('McDowell')].join(' · '));
  const crossCalls: Array<{ kind: string; detail: string }> = [];
  const phx: JsonFetcher = async (req) => {
    if (req.url.includes('nominatim')) {
      const q = new URL(req.url).searchParams.get('q') ?? '';
      crossCalls.push({ kind: 'geocode', detail: q });
      // Nominatim cannot place an intersection; it can place the city.
      return q === 'Phoenix' ? { ok: true, status: 200, json: [{ boundingbox: ['33.29026', '33.9208059', '-112.3240', '-111.9254'], display_name: 'Phoenix, Maricopa County, Arizona, United States' }] }
        : { ok: true, status: 200, json: [] };
    }
    const ql = decodeURIComponent(String(req.body ?? '').replace(/^data=/, ''));
    if (/node\.na\.nb;/.test(ql)) {
      crossCalls.push({ kind: 'corner', detail: ql });
      return { ok: true, status: 200, json: { elements: [{ type: 'node', id: 77, lat: 33.4655, lon: -112.0475 }] } };
    }
    crossCalls.push({ kind: 'places', detail: ql });
    return { ok: true, status: 200, json: { elements: [
      { type: 'node', id: 5, lat: 33.4661, lon: -112.0480, tags: { name: 'Tacos El Corner', amenity: 'fast_food', cuisine: 'mexican' } },
    ] } };
  };
  const corner = await findPlacesNear(ask!, { fetchJson: phx });
  const cornerQl = crossCalls.find((c) => c.kind === 'corner')?.detail ?? '';
  const placesQl = crossCalls.find((c) => c.kind === 'places')?.detail ?? '';
  check('PN-23 free text first, then the city, then the corner the two streets share, then the places around it',
    crossCalls.map((c) => c.kind).join(',') === 'geocode,geocode,corner,places' && crossCalls[1]?.detail === 'Phoenix', crossCalls.map((c) => `${c.kind}:${c.kind === 'geocode' ? c.detail : ''}`).join(' '));
  check('PN-24 the corner query: both street regexes inside the city box, rounded to 5 dp, shared node only',
    cornerQl.includes('["name"~"(^| )16th St(reet)?( |$)",i](33.29026,-112.324,33.92081,-111.9254)') && cornerQl.includes('["name"~"(^| )McDowell( |$)",i]')
      && /node\(w\.a\)->\.na;\nnode\(w\.b\)->\.nb;\nnode\.na\.nb;/.test(cornerQl), cornerQl);
  check('PN-25 places are searched around the corner and the answer names the corner',
    /\(33\.4\d+,-112\.0\d+,33\.4\d+,-112\.0\d+\)/.test(placesQl) && /Tacos El Corner/.test(corner.answer) && /16th street & McDowell, Phoenix/.test(corner.answer), corner.answer);
  let noCorner = '';
  try {
    await findPlacesNear(ask!, { fetchJson: async (req) => req.url.includes('nominatim')
      ? (new URL(req.url).searchParams.get('q') === 'Phoenix' ? { ok: true, status: 200, json: [{ boundingbox: ['33.29', '33.92', '-112.32', '-111.92'], display_name: 'Phoenix' }] } : { ok: true, status: 200, json: [] })
      : { ok: true, status: 200, json: { elements: [] } } });
  } catch (e) { noCorner = String(e); }
  check('PN-26 streets that never meet → PLACE_NOT_FOUND naming both streets and the city, never a guessed spot',
    /PLACE_NOT_FOUND: OpenStreetMap has no corner where "16th street" meets "McDowell" in Phoenix/.test(noCorner), noCorner);

  // The corner query gets one spaced retry (live: status 0 at the socket, then the corner on the next try).
  let cornerTries = 0; const cornerWaits: number[] = [];
  const flaky: JsonFetcher = async (req) => {
    if (req.url.includes('nominatim')) return phx(req);
    const ql = decodeURIComponent(String(req.body ?? '').replace(/^data=/, ''));
    if (/node\.na\.nb;/.test(ql)) { cornerTries += 1; if (cornerTries === 1) return { ok: false, status: 0, json: undefined }; }
    return phx(req);
  };
  const retried = await findPlacesNear(ask!, { fetchJson: flaky, sleep: async (ms) => { cornerWaits.push(ms); } });
  check('PN-27 a corner query that fails at the socket is retried once after a wait, then answers',
    cornerTries === 2 && cornerWaits.length === 1 && /Tacos El Corner/.test(retried.answer), JSON.stringify({ cornerTries, cornerWaits }));
  let down = '';
  try {
    await findPlacesNear(ask!, { sleep: async () => {}, fetchJson: async (req) => req.url.includes('nominatim') ? phx(req) : { ok: false, status: 0, json: undefined } });
  } catch (e) { down = String(e); }
  check('PN-28 twice unreachable says unreachable — never "no corner where they meet"',
    /couldn't be reached to find where "16th street" meets "McDowell" in Phoenix/.test(down) && !/no corner/.test(down), down);

  const failed = results.filter((x) => !x.pass);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
  assert.equal(failed.length, 0, `places-near checks failed: ${failed.map((x) => x.test).join('; ')}`);
  console.log('PLACES_NEAR_PASS\n');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
