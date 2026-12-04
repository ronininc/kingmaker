// PURPOSE-DRIVEN, LOCATION-AGNOSTIC OPPORTUNITY / POI FEED for the Solomon map.
//
// Wherever the operator is, the map populates from REAL nearby places — pitchable local
// businesses (MONEY: a shop/restaurant/clinic without a website is a prime target for a Ronin
// site) and recharge spots (RECHARGE: gym, cafe, park). This reuses the leadengine's already-
// governed Overpass discovery (overpassQuery + governedJsonFetch) — same free OSM data, same
// egress path — so it works in Phoenix, Vegas, California or anywhere with OSM coverage, with
// zero new external dependency. The transport is injectable, so the feed is hermetically testable.

import { overpassQuery, governedJsonFetch, type JsonFetcher } from '../apps/leadengine/discovery.js';
import { haversineKm, coarsenForQuery } from './geo-location-context.js';
import { classifyMerchant, type Vertical } from './merchant-classifier.js';

const DEFAULT_OVERPASS_URL = process.env.SOLOMON_OVERPASS_URL || 'https://overpass-api.de/api/interpreter';

/** OSM selectors for pitchable businesses + recharge spots. Agnostic — no city baked in.
 *  Regex values are QUOTED (key~"a|b|c") — the convention normSelector expects (see leadengine
 *  packs.ts); an unquoted regex value emits invalid Overpass QL and the endpoint returns HTTP 400. */
export const MAP_FEED_SELECTORS: string[] = [
  'shop',
  'amenity~"restaurant|cafe|bar|pub|fast_food|bank|pharmacy|clinic|dentist|veterinary|car_repair|hairdresser"',
  'office',
  'leisure~"fitness_centre|sports_centre|park"',
  'tourism~"hotel|museum|gallery"',
];

export type OpportunityKind = 'money' | 'recharge';

export interface MapOpportunity {
  /** OSM type/id, or name+coords fallback — stable, de-dupes chain locations correctly. */
  id: string;
  name: string;
  /** OSM category (shop/amenity/leisure/…) — what the place is. */
  category: string;
  lat: number;
  lng: number;
  kind: OpportunityKind;
  /** A MONEY target WITHOUT a website is the prime pitch (they need a Ronin site). */
  hasWebsite: boolean;
  /** Which vertical this pitch belongs to — payments→orosolu · crm→ronin · both→discover. */
  vertical?: Vertical;
  website?: string;
  phone?: string;
}

/** A bounding box (south,west,north,east) `radiusM` metres around a point.
 *  Corners are rounded to 5 decimals (~1.1m — far finer than a POI scan needs). This is deliberate,
 *  not cosmetic: raw float math (radiusM/111320) yields 14-decimal tails like 33.41754222062522,
 *  whose bare digit run can be Luhn-valid and trip the egress firewall's CARD_LIKE guard, fail-
 *  closing this whole feed. A 5-decimal coordinate cannot form a 13+ digit run, so the outbound
 *  query stays clean while the firewall stays fully strict. */
export function bboxAround(lat: number, lng: number, radiusM: number): [number, number, number, number] {
  const dLat = radiusM / 111_320;
  const dLng = radiusM / ((111_320 * Math.cos((lat * Math.PI) / 180)) || 1);
  const r5 = (n: number): number => Math.round(n * 1e5) / 1e5;
  return [r5(lat - dLat), r5(lng - dLng), r5(lat + dLat), r5(lng + dLng)];
}

/** Query nearby opportunities around a point. Returns classified POIs + honest coverage notes.
 *  Pure over its injected `fetchJson`, so the whole feed is testable with a canned response. */
export async function getMapOpportunities(input: {
  lat: number; lng: number;
  radiusM?: number; limit?: number; selectors?: string[];
  fetchJson?: JsonFetcher; overpassUrl?: string;
  /** Grid (deg) to coarsen the query centre to before it leaves the machine — privacy: the
   *  external OSM query reveals only a general area, never the operator's exact fix. Pass 0 to
   *  disable (a caller that already has consent for exact-position queries). */
  coarseGridDeg?: number;
}): Promise<{ opportunities: MapOpportunity[]; notes: string[] }> {
  const fetchJson = input.fetchJson ?? governedJsonFetch;
  // Coarsen the CENTRE before building the query bbox (unless explicitly disabled). The caller
  // still centres the map on the precise fix locally; only this outbound query is coarsened.
  const q = input.coarseGridDeg === 0 ? { lat: input.lat, lng: input.lng } : coarsenForQuery(input.lat, input.lng, input.coarseGridDeg);
  const bbox = bboxAround(q.lat, q.lng, input.radiusM ?? 2500);
  const query = overpassQuery(bbox, input.selectors ?? MAP_FEED_SELECTORS, input.limit ?? 120);
  const res = await fetchJson({
    url: input.overpassUrl ?? DEFAULT_OVERPASS_URL,
    method: 'POST',
    body: 'data=' + encodeURIComponent(query),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    reason: 'map opportunity feed',
  });
  const notes: string[] = [];
  let elements: Array<Record<string, unknown>> = [];
  if (res.ok && res.json && typeof res.json === 'object' && Array.isArray((res.json as Record<string, unknown>).elements)) {
    elements = (res.json as { elements: Array<Record<string, unknown>> }).elements;
  } else {
    notes.push('Overpass API was unavailable — the nearby-opportunity feed is partial or empty this refresh.');
  }
  const opportunities: MapOpportunity[] = [];
  const seen = new Set<string>();
  for (const el of elements) {
    const tags = (el.tags as Record<string, string>) || {};
    const name = tags.name;
    if (!name) continue; // an unnamed OSM feature is not a usable opportunity
    const center = (el.center as Record<string, number>) || {};
    const lat = (el.lat as number) ?? center.lat;
    const lng = (el.lon as number) ?? center.lon;
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    const osmType = el.type as string | undefined;
    const osmId = el.id as string | number | undefined;
    const id = osmType != null && osmId != null ? `${osmType}/${osmId}` : `${String(name).trim().toLowerCase()}|${lat}|${lng}`;
    if (seen.has(id)) continue;
    seen.add(id);
    // ONE shared ruleset ([[merchant-classifier]]) decides money/recharge/excluded — so the TSS and
    // AZ maps classify a lead identically, and a non-pitchable place (apartment/office/school/
    // hospital/worship/transit) is DROPPED rather than mis-pitched as a "money" target.
    const cls = classifyMerchant({ name: String(name), tags });
    if (cls.kind === 'excluded') continue;
    const website = tags.website || tags['contact:website'] || '';
    opportunities.push({
      id, name: String(name).trim(), category: cls.category, lat, lng,
      kind: cls.kind,
      hasWebsite: Boolean(website),
      vertical: cls.vertical,
      website: website || undefined,
      phone: tags.phone || tags['contact:phone'] || tags['contact:mobile'] || undefined,
    });
  }
  return { opportunities, notes };
}

/** The nearest opportunity to a point (beyond a small floor so the operator's own spot doesn't
 *  match), for the "scout side quest." Pure. */
export function nearestScout(opportunities: MapOpportunity[], lat: number, lng: number, minMetres = 8): MapOpportunity | null {
  let best: MapOpportunity | null = null;
  let bestKm = Infinity;
  for (const o of opportunities) {
    const km = haversineKm(lat, lng, o.lat, o.lng);
    if (km * 1000 > minMetres && km < bestKm) { bestKm = km; best = o; }
  }
  return best;
}
