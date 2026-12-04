// PLACES NEAR A NAMED PLACE — "what taco shops are near downtown Mesa, Arizona?" answered from
// OpenStreetMap, not from whichever blog post a web search surfaces first.
//
// Measured 2026-09-23 (sbench maps run): that question fell through every map classifier (they
// need the word "map", or "near ME", or an opportunity/lead noun) to the generic answer lane, which
// answered from ONE tourism-blog snippet. The pieces to answer it properly already existed but were
// never chained: the governed Nominatim geocoder (discovery.geocodeArea) and the Overpass POI query
// (discovery.overpassQuery). The opportunity-map lane that does use Overpass only fires after the CRM
// map UI has been opened (activeLocation.render), so a voice or CLI turn could never reach it.
//
// Recognition is VOCABULARY-BOUND: the category must map to real OSM tags, so "what's the weather in
// Phoenix" or "the best time in Tokyo" are never read as a places query. The fetcher is injected
// (defaults to the governed, SSRF-safe egress lane), so the whole lane is hermetically testable.

import { geocodeArea, governedJsonFetch, type JsonFetcher } from '../apps/leadengine/discovery.js';
import { resolveDeviceHomeLocationSync, type DeviceHomeLocation } from './device-location.js';

export interface PlacesNearRequest {
  /** What the operator called it — "taco shops". */
  category: string;
  /** The named place — "downtown Mesa, Arizona". */
  place: string;
  /** Overpass filter clauses for the category, each e.g. ["amenity"~"restaurant|fast_food"]["cuisine"~"mexican"]. */
  filters: string[];
  /** Set when the operator said "near me": THIS DEVICE's home (device-location.ts) — no geocode needed. */
  anchor?: { lat: number; lng: number };
  /** The operator asked for a MOBILE vendor (truck / cart / trailer), not a fixed venue of that cuisine. */
  mobile?: boolean;
}

interface CategoryRule { match: RegExp; filters: string[] }

const FOOD = '["amenity"~"^(restaurant|fast_food|food_court|cafe)$"]';
const cuisine = (re: string) => `${FOOD}["cuisine"~"${re}",i]`;
const named = (re: string) => `${FOOD}["name"~"${re}",i]`;

/** Category words → OSM tag filters. Order matters: specific cuisines before the generic "restaurants". */
const CATEGORIES: CategoryRule[] = [
  { match: /\bfood\s+(?:trucks?|carts?|trailers?)\b/i, filters: [FOOD] },
  { match: /\b(?:taco\s+(?:shops?|stands?|trucks?|spots?|places?|joints?)|tacos?|taquer[ií]as?|mexican(?:\s+food|\s+restaurants?)?)\b/i, filters: [cuisine('mexican|tex-mex|taco'), named('taco|taquer')] },
  { match: /\b(?:pizza(?:s|\s+(?:places?|shops?|spots?|joints?))?|pizzerias?)\b/i, filters: [cuisine('pizza'), named('pizz')] },
  { match: /\b(?:sushi|japanese(?:\s+food|\s+restaurants?)?|ramen)\b/i, filters: [cuisine('sushi|japanese|ramen')] },
  { match: /\b(?:burgers?|burger\s+(?:joints?|places?|spots?))\b/i, filters: [cuisine('burger')] },
  { match: /\b(?:bbq|barbecue|barbeque)\b/i, filters: [cuisine('bbq|barbecue')] },
  { match: /\b(?:chinese|thai|indian|italian|vietnamese|korean|greek|mediterranean|ethiopian|colombian|cuban|salvadoran)(?:\s+(?:food|restaurants?|places?|spots?))?\b/i, filters: [] /* filled from the word itself below */ },
  { match: /\b(?:ice\s+cream|gelato|paletas?|neverias?|dessert\s+(?:shops?|places?))\b/i, filters: ['["amenity"="ice_cream"]', cuisine('ice_cream|dessert|gelato')] },
  { match: /\b(?:coffee(?:\s+(?:shops?|places?|spots?))?|caf[eé]s?)\b/i, filters: ['["amenity"="cafe"]'] },
  { match: /\b(?:bars?|pubs?|breweries|brewery|taprooms?)\b/i, filters: ['["amenity"~"^(bar|pub|biergarten)$"]', '["craft"="brewery"]'] },
  { match: /\b(?:restaurants?|places?\s+to\s+eat|food|eateries|diners?)\b/i, filters: [FOOD] },
  { match: /\b(?:gas\s+stations?|fuel)\b/i, filters: ['["amenity"="fuel"]'] },
  { match: /\b(?:pharmac(?:y|ies)|drug\s*stores?)\b/i, filters: ['["amenity"="pharmacy"]', '["shop"="chemist"]'] },
  { match: /\b(?:grocery\s+stores?|groceries|supermarkets?|markets?)\b/i, filters: ['["shop"~"^(supermarket|grocery|convenience)$"]'] },
  { match: /\b(?:gyms?|fitness\s+(?:centers?|centres?))\b/i, filters: ['["leisure"="fitness_centre"]'] },
  { match: /\b(?:parks?)\b/i, filters: ['["leisure"="park"]'] },
  { match: /\b(?:hotels?|motels?)\b/i, filters: ['["tourism"~"^(hotel|motel)$"]'] },
  { match: /\b(?:banks?|atms?)\b/i, filters: ['["amenity"~"^(bank|atm)$"]'] },
  { match: /\b(?:barbers?|barber\s*shops?|hair\s+salons?|salons?|nail\s+salons?)\b/i, filters: ['["shop"~"^(hairdresser|beauty)$"]'] },
  { match: /\b(?:auto\s+repair|mechanics?|car\s+repair|tire\s+shops?)\b/i, filters: ['["shop"~"^(car_repair|tyres)$"]', '["amenity"="car_repair"]'] },
  { match: /\b(?:dentists?|dental\s+offices?)\b/i, filters: ['["amenity"="dentist"]', '["healthcare"="dentist"]'] },
  { match: /\b(?:vets?|veterinarians?|animal\s+hospitals?)\b/i, filters: ['["amenity"="veterinary"]'] },
];

const REPUTATION_ASK = /\b(?:best|top|highest|most)[-\s]+(?:reviewed|rated)\b|\breviews?\b|\bratings?\b|\b(?:with|cite|citing|include)\s+(?:the\s+)?sources?\b/i;
const NEAR = /\s+(?:near|around|close\s+to|nearby|by|in)\s+/i;
const BARE_NEAR = /^\s+(?:near|around|close\s+to|nearby)\s+$/i;
const QUESTION_LEAD = /^\s*(?:what|which|where|find|show|list|any|are\s+there|is\s+there|give\s+me|tell\s+me|recommend|good|best|top)\b/i;
/** "near me" / "around here": the location-aware opportunity map owns it when the map is live (the router
 *  checks that first); otherwise it resolves to THIS DEVICE's home location — never a hardcoded city. */
const SELF_PLACE = /^(?:me|here|my\s+(?:area|location|place|house|home|office)|us)$/i;

// A vendor FORM, independent of cuisine: "taco trucks", "hot dog carts", "food trailers". OSM marks mobile
// vendors with street_vendor/mobile tags or a truck-ish name; the cuisine filter alone returns restaurants.
const MOBILE_FORM = /\b(?:trucks?|carts?|trailers?|loncheras?)\b/i;
const MOBILE_NAME = 'truck|trailer|cart|lonchera|food wagon';
function mobileFilters(filters: string[]): string[] {
  const vendor = filters.map((f) => f.replace(FOOD, '')).filter(Boolean);
  const byTag = (vendor.length ? vendor : ['']).flatMap((v) => [`["street_vendor"="yes"]${v}`, `["mobile"="yes"]${v}`]);
  const byName = filters.map((f) => `${f}["name"~"${MOBILE_NAME}",i]`);
  return [...new Set([...filters, ...byTag, ...byName])];
}
function isMobileVendor(tags: Record<string, string>): boolean {
  return tags.street_vendor === 'yes' || tags.mobile === 'yes' || new RegExp(MOBILE_NAME, 'i').test(tags.name ?? '');
}
/** What the answer may call a fixed-venue result when the operator asked for a mobile one. */
function fixedVenueLabel(category: string): string {
  return category.replace(/\s*\b(?:food\s+)?(?:trucks?|carts?|trailers?|loncheras?)\b/i, '').trim().concat(' restaurants').replace(/^\s*restaurants$/, 'restaurants').trim();
}

function filtersFor(rule: CategoryRule, category: string): string[] {
  if (rule.filters.length) return rule.filters;
  const word = /(chinese|thai|indian|italian|vietnamese|korean|greek|mediterranean|ethiopian|colombian|cuban|salvadoran)/i.exec(category)?.[1]?.toLowerCase();
  return word ? [cuisine(word)] : [];
}

/** "<category> near <named place>", or null. The category must be one OSM can actually answer. */
export function parsePlacesNearRequest(text: string, opts: { home?: () => DeviceHomeLocation | null } = {}): PlacesNearRequest | null {
  const t = String(text || '').trim().replace(/[?.!]+$/, '');
  const questionLed = QUESTION_LEAD.test(t);
  // OSM knows WHERE places are, not how they are reviewed. A reputation ranking or a cite-your-sources ask
  // ("best-reviewed taco shops in Mesa, with sources") belongs to grounded research, not a map pin list.
  if (REPUTATION_ASK.test(t)) return null;
  const split = NEAR.exec(t);
  if (!split) return null;
  const before = t.slice(0, split.index);
  // The bare spoken form ("coffee near me", "taco trucks around here") is the same ask without the question
  // word. It counts only when everything before the place word IS the category and the place word is a
  // proximity word — so "I'm drinking coffee in the car" or "tacos by Tuesday" never become a map query.
  if (!questionLed && !(BARE_NEAR.test(split[0]) && CATEGORIES.some((rule) => {
    const m = rule.match.exec(before);
    return m !== null && m[0].trim().toLowerCase() === before.trim().toLowerCase();
  }))) return null;
  const place = t.slice(split.index + split[0].length).replace(/^(?:the\s+)?/i, '')
    // A trailing instruction clause ("…in Mesa Arizona right now, with sources") is not part of the place —
    // but a "City, State" comma is ("downtown Mesa, Arizona"), so only an instruction-led clause is cut.
    .replace(/,\s*(?:with|and|please|including|plus|also|that|which|sorted|ranked)\b.*$/i, '')
    .replace(/\s+(?:right\s+now|today|tonight|open\s+now)\b.*$/i, '').trim();
  if (!place || place.split(/\s+/).length > (questionLed ? 8 : 4)) return null;
  let anchor: { lat: number; lng: number } | undefined;
  let resolvedPlace = place;
  if (SELF_PLACE.test(place)) {
    // "near me" → the device home; unknown home → not a places query (the turn asks instead).
    const home = (opts.home ?? (() => resolveDeviceHomeLocationSync()))();
    if (!home || home.lat === null || home.lng === null) return null;
    anchor = { lat: home.lat, lng: home.lng };
    resolvedPlace = home.label ?? `${home.lat.toFixed(3)}, ${home.lng.toFixed(3)}`;
  }
  for (const rule of CATEGORIES) {
    const m = rule.match.exec(before);
    if (!m) continue;
    const base = filtersFor(rule, m[0]);
    if (!base.length) return null;
    const mobile = MOBILE_FORM.test(m[0]);
    const filters = mobile ? mobileFilters(base) : base;
    return { category: m[0].trim().toLowerCase(), place: resolvedPlace, filters, ...(anchor ? { anchor } : {}), ...(mobile ? { mobile: true } : {}) };
  }
  return null;
}

export function isPlacesNearRequest(text: string): boolean { return parsePlacesNearRequest(text) !== null; }

export interface NearbyPlace { name: string; address: string | null; distanceKm: number; website?: string; phone?: string; osmUrl: string; mobile?: boolean }
export interface PlacesNearResult { request: PlacesNearRequest; placeLabel: string; places: NearbyPlace[]; answer: string; sourceUrl: string; notes: string[] }

const R_KM = 6371;
function distKm(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(bLat - aLat); const dLng = toRad(bLng - aLng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R_KM * Math.asin(Math.sqrt(h));
}

function addressOf(tags: Record<string, string>): string | null {
  const street = [tags['addr:housenumber'], tags['addr:street']].filter(Boolean).join(' ');
  const city = tags['addr:city'] || '';
  const joined = [street, city].filter(Boolean).join(', ');
  return joined || null;
}

/** Overpass statuses that mean "busy right now", worth one spaced retry. 0 is no answer at the socket — measured
 *  2026-10-05 on the public instance, and answered on the next try. */
const OVERPASS_BUSY = new Set([0, 406, 429, 502, 503, 504]);

/** A small box around the place's centre: a city's bounding box would scan the whole metro. */
function boxAround(lat: number, lng: number, radiusKm: number): string {
  const dLat = radiusKm / 111.32;
  const dLng = radiusKm / (111.32 * Math.cos((lat * Math.PI) / 180) || 1);
  const r5 = (n: number) => Math.round(n * 1e5) / 1e5; // 5 dp — never a long digit run (egress CARD_LIKE guard)
  return `${r5(lat - dLat)},${r5(lng - dLng)},${r5(lat + dLat)},${r5(lng + dLng)}`;
}

export function placesOverpassQuery(filters: string[], box: string, limit = 60): string {
  const lines = filters.flatMap((f) => [`  node${f}(${box});`, `  way${f}(${box});`]);
  return `[out:json][timeout:25];\n(\n${lines.join('\n')}\n);\nout center tags ${limit};`;
}

// ── Cross streets ("16th street and McDowell in Phoenix") ────────────────────────────────────────────
// Nominatim's free-text search finds addresses and named places, not where two streets meet, so a cross-street
// ask came back PLACE_NOT_FOUND (sbench 2026-10-05, "taco shops near 16th street and McDowell in Phoenix"). When the
// whole phrase does not geocode, the city is geocoded, Overpass returns the node the two named streets share inside
// it, and the search runs around that corner. Free text stays first, so "Barnes and Noble in Scottsdale" is a place.
export interface CrossStreets { a: string; b: string; city: string }
const CROSS_STREETS = /^(?:the\s+)?(?:(?:corner|intersection)\s+of\s+)?(.+?)\s+(?:and|&|\/|at)\s+(.+?)(?:\s*,\s*|\s+in\s+)(.+)$/i;
/** Spoken street types → the forms OSM names carry. Kept when said: Phoenix has a 16th St AND a 16th Ave. */
const STREET_TYPES: Record<string, string> = {
  street: 'St(reet)?', st: 'St(reet)?', avenue: 'Ave(nue)?', ave: 'Ave(nue)?', road: 'R(oa)?d', rd: 'R(oa)?d',
  boulevard: '(Blvd|Boulevard)', blvd: '(Blvd|Boulevard)', drive: 'Dr(ive)?', dr: 'Dr(ive)?', lane: '(Ln|Lane)', ln: '(Ln|Lane)',
  parkway: '(Pkwy|Parkway)', pkwy: '(Pkwy|Parkway)', highway: '(Hwy|Highway)', hwy: '(Hwy|Highway)', way: 'Way',
  place: 'Pl(ace)?', pl: 'Pl(ace)?', court: '(Ct|Court)', ct: '(Ct|Court)', circle: '(Cir|Circle)', trail: '(Trl|Trail)',
};

export function parseCrossStreets(place: string): CrossStreets | null {
  const m = CROSS_STREETS.exec(String(place || '').trim());
  if (!m) return null;
  const [a, b, city] = [m[1], m[2], m[3]].map((part) => part.trim().replace(/[.,]+$/, ''));
  return a && b && city ? { a, b, city } : null;
}

/** An Overpass name regex for one street as spoken: its words, plus its type in OSM's forms when one was said. */
export function streetNameRegex(street: string): string {
  const words = street.replace(/[^A-Za-z0-9' -]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  const last = words.at(-1)?.toLowerCase() ?? '';
  const type = words.length > 1 ? STREET_TYPES[last] : undefined;
  const core = (type ? words.slice(0, -1) : words).join(' ');
  return `(^| )${core}${type ? ` ${type}` : ''}( |$)`;
}

export function crossStreetsOverpassQuery(cross: CrossStreets, box: string): string {
  return [
    '[out:json][timeout:25];',
    `way["highway"]["name"~"${streetNameRegex(cross.a)}",i](${box})->.a;`,
    `way["highway"]["name"~"${streetNameRegex(cross.b)}",i](${box})->.b;`,
    'node(w.a)->.na;',
    'node(w.b)->.nb;',
    'node.na.nb;',
    'out 1;',
  ].join('\n');
}

async function locateCrossStreets(cross: CrossStreets, opts: {
  nominatimUrl: string; overpassUrl: string; contact: string; fetchJson: JsonFetcher; sleep: (ms: number) => Promise<void>; retryDelayMs: number;
}): Promise<{ bbox: [number, number, number, number]; displayName: string } | null> {
  const city = await geocodeArea(cross.city, { nominatimUrl: opts.nominatimUrl, contact: opts.contact, fetchJson: opts.fetchJson });
  if (!city) return null;
  const r5 = (n: number) => Math.round(n * 1e5) / 1e5; // 5 dp — never a long digit run (egress CARD_LIKE guard)
  const box = city.bbox.map(r5).join(',');
  const corner = () => opts.fetchJson({
    url: opts.overpassUrl, method: 'POST',
    body: 'data=' + encodeURIComponent(crossStreetsOverpassQuery(cross, box)),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    reason: 'where two named streets meet',
  });
  // Any failure gets one spaced retry: live, the 16th St & McDowell query failed at the socket (status 0) and
  // answered the corner on the next try. Twice unreachable is said as unreachable, never as "they don't meet".
  let res = await corner();
  if (!res.ok) { await opts.sleep(opts.retryDelayMs); res = await corner(); }
  if (!res.ok) throw new Error(`OpenStreetMap couldn't be reached to find where "${cross.a}" meets "${cross.b}" in ${cross.city}. Ask again in a minute.`);
  const node = (res.json as { elements?: Array<{ lat?: number; lon?: number }> } | undefined)?.elements?.[0];
  const lat = Number(node?.lat); const lng = Number(node?.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const cityName = city.displayName.split(',')[0]?.trim() || cross.city;
  return { bbox: [lat, lng, lat, lng], displayName: `${cross.a} & ${cross.b}, ${cityName}` };
}

export async function findPlacesNear(req: PlacesNearRequest, opts: {
  fetchJson?: JsonFetcher; nominatimUrl?: string; overpassUrl?: string; contact?: string; radiusKm?: number; maxResults?: number;
  /** Injectable for tests: the wait before the one retry of a busy Overpass. */
  sleep?: (ms: number) => Promise<void>; retryDelayMs?: number;
} = {}): Promise<PlacesNearResult> {
  const fetchJson = opts.fetchJson ?? governedJsonFetch;
  const notes: string[] = [];
  // "near me" carries the device home's coordinates — no geocode round-trip for the operator's own spot.
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const nominatimUrl = opts.nominatimUrl ?? 'https://nominatim.openstreetmap.org';
  const contact = opts.contact ?? 'leads@ronininc.org';
  const overpassUrl = opts.overpassUrl ?? (process.env.SOLOMON_OVERPASS_URL || 'https://overpass-api.de/api/interpreter');
  const cross = req.anchor ? null : parseCrossStreets(req.place);
  const geo = req.anchor
    ? { bbox: [req.anchor.lat, req.anchor.lng, req.anchor.lat, req.anchor.lng] as [number, number, number, number], displayName: req.place }
    : (await geocodeArea(req.place, { nominatimUrl, contact, fetchJson }))
      ?? (cross ? await locateCrossStreets(cross, { nominatimUrl, overpassUrl, contact, fetchJson, sleep, retryDelayMs: opts.retryDelayMs ?? 2500 }) : null);
  if (!geo) {
    throw new Error(cross
      ? `PLACE_NOT_FOUND: OpenStreetMap has no corner where "${cross.a}" meets "${cross.b}" in ${cross.city}.`
      : `PLACE_NOT_FOUND: OpenStreetMap could not locate "${req.place}".`);
  }
  const [south, west, north, east] = geo.bbox;
  const lat = (south + north) / 2; const lng = (west + east) / 2;
  const radiusKm = opts.radiusKm ?? 3;
  const overpass = () => fetchJson({
    url: overpassUrl,
    method: 'POST',
    body: 'data=' + encodeURIComponent(placesOverpassQuery(req.filters, boxAround(lat, lng, radiusKm))),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    reason: 'places near a named place',
  });
  // The public Overpass instance sheds load with 406/429/5xx (measured 2026-10-03: 406, 200 and 504 within a
  // minute for the same query). One spaced retry to the same host, then an honest "unreachable".
  let res = await overpass();
  if (!res.ok && OVERPASS_BUSY.has(Number(res.status))) {
    await sleep(opts.retryDelayMs ?? 2500);
    res = await overpass();
  }
  const elements = res.ok && Array.isArray((res.json as { elements?: unknown[] } | undefined)?.elements)
    ? (res.json as { elements: Array<Record<string, unknown>> }).elements : [];
  if (!res.ok) notes.push('Overpass was unavailable, so this list may be empty or partial.');

  const seen = new Set<string>();
  const places: NearbyPlace[] = [];
  for (const el of elements) {
    const tags = (el.tags as Record<string, string>) || {};
    if (!tags.name) continue; // an unnamed feature is not a place anyone can go to
    const c = (el.center as { lat?: number; lon?: number }) || {};
    const pLat = Number(el.lat ?? c.lat); const pLng = Number(el.lon ?? c.lon);
    if (!Number.isFinite(pLat) || !Number.isFinite(pLng)) continue;
    const key = `${tags.name.toLowerCase()}|${pLat.toFixed(3)}|${pLng.toFixed(3)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    places.push({
      name: tags.name, address: addressOf(tags), distanceKm: distKm(lat, lng, pLat, pLng),
      website: tags.website || tags['contact:website'] || undefined,
      phone: tags.phone || tags['contact:phone'] || undefined,
      osmUrl: `https://www.openstreetmap.org/${String(el.type)}/${String(el.id)}`,
      ...(isMobileVendor(tags) ? { mobile: true } : {}),
    });
  }
  places.sort((a, b) => a.distanceKm - b.distanceKm);
  const placeLabel = geo.displayName.split(',').slice(0, 3).join(',').trim();
  const sourceUrl = `https://www.openstreetmap.org/#map=15/${lat.toFixed(5)}/${lng.toFixed(5)}`;
  // The label names what the DATA is, never just what was asked: a restaurant is not a "taco truck".
  const vendors = req.mobile ? places.filter((p) => p.mobile) : places;
  const pool = vendors.length ? vendors : places;
  const label = req.mobile && !vendors.length ? fixedVenueLabel(req.category) : req.category;
  const shown = pool.slice(0, opts.maxResults ?? 8);
  const list = (ps: NearbyPlace[]) => ps.map((p, i) => `${i + 1}. ${p.name}${p.address ? ` — ${p.address}` : ''} (${p.distanceKm < 1 ? `${Math.round(p.distanceKm * 1000)} m` : `${p.distanceKm.toFixed(1)} km`})`).join('; ') + '.';
  const counted = `${shown.length === pool.length ? shown.length : `${shown.length} of ${pool.length}`} ${label} within ${radiusKm} km of ${placeLabel}, nearest first (OpenStreetMap): `;
  const answer = !shown.length && !res.ok
    // An unreachable index is not an empty one: never say "none mapped" when the map was never read.
    ? `I couldn't reach OpenStreetMap's place index just now, so I can't list ${req.category} near ${placeLabel} yet. Ask again in a minute.`
    : !shown.length
    ? `OpenStreetMap lists no ${req.category} within ${radiusKm} km of ${placeLabel}. That can mean OSM coverage is thin there, not that none exist.`
    : req.mobile && !vendors.length
      ? `OpenStreetMap has no ${req.category} mapped within ${radiusKm} km of ${placeLabel} — mobile vendors move and are rarely mapped. The nearest fixed ${label} instead: ${list(shown)}`
      : counted + list(shown);
  if (req.mobile && !vendors.length && shown.length) notes.push(`No mobile vendors are tagged here; these are fixed ${label}, not ${req.category}.`);
  return { request: req, placeLabel, places: shown, answer, sourceUrl, notes };
}
