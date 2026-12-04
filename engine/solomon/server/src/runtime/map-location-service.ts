// THE MAP'S LOCATION ORCHESTRATOR — one call that gives the Solomon map everything it needs to
// open around wherever the operator is: a location fix (device geolocation first, IP fallback),
// the region + its opportunity emphasis, the real nearby opportunities/POIs to drop as markers,
// the nearest one as a scout side quest, and the journey×reality level. Region-agnostic and
// governed (reuses the OSM/IP feeds). Pure over its injected transports, so it is fully testable
// without touching the network; the route is a thin wrapper over this.

import { resolveLocationContext, levelForRegion, type LocationContext, type JourneyState, type RegionLevel } from './geo-location-context.js';
import { getMapOpportunities, nearestScout, type MapOpportunity } from './map-opportunity-feed.js';
import { resolveIpLocation } from './ip-geolocation.js';
import type { JsonFetcher } from '../apps/leadengine/discovery.js';

export interface MapLocationResult {
  context: LocationContext;
  opportunities: MapOpportunity[];
  scout: MapOpportunity | null;
  level: RegionLevel;
  notes: string[];
}

export async function buildMapLocationContext(input: {
  geolocation?: { lat: number; lng: number } | null;
  clientIp?: string | null;
  journey?: JourneyState;
  radiusM?: number;
  /** Injected transports so the whole orchestrator is hermetically testable. */
  deps?: { ipFetch?: JsonFetcher; overpassFetch?: JsonFetcher; ipBaseUrl?: string; overpassUrl?: string };
}): Promise<MapLocationResult> {
  const notes: string[] = [];
  const geo = input.geolocation && Number.isFinite(input.geolocation.lat) && Number.isFinite(input.geolocation.lng)
    ? { lat: Number(input.geolocation.lat), lng: Number(input.geolocation.lng) }
    : null;

  // Device geolocation wins; otherwise fall back to a coarse IP fix.
  let ip: { lat: number; lng: number } | null = null;
  if (!geo) {
    const fix = await resolveIpLocation({ clientIp: input.clientIp, fetchJson: input.deps?.ipFetch, baseUrl: input.deps?.ipBaseUrl });
    if (fix) ip = { lat: fix.lat, lng: fix.lng };
    else notes.push('No device geolocation and no IP fix — the map opens on a neutral view until a location is available.');
  }

  const context = resolveLocationContext({ geolocation: geo, ip });
  const coords = geo ?? ip;

  let opportunities: MapOpportunity[] = [];
  let scout: MapOpportunity | null = null;
  if (coords) {
    const feed = await getMapOpportunities({ lat: coords.lat, lng: coords.lng, radiusM: input.radiusM, fetchJson: input.deps?.overpassFetch, overpassUrl: input.deps?.overpassUrl });
    opportunities = feed.opportunities;
    scout = nearestScout(opportunities, coords.lat, coords.lng);
    notes.push(...feed.notes);
  }

  const level = levelForRegion(input.journey ?? { connectionsByRegion: {}, wins: 0 }, context.region?.key ?? null);
  return { context, opportunities, scout, level, notes };
}
