// AGNOSTIC DEVICE-LOCATION → REGION → OPPORTUNITY CONTEXT.
//
// The Solomon map populates itself around wherever the operator ACTUALLY is — device
// geolocation first, IP fallback — and the opportunity mix differs by place: Phoenix is not
// Las Vegas is not Southern California. This module is the deterministic brain behind that.
// It maps a coordinate (however obtained) to a metro region and the opportunity profile that
// region carries, and turns journey progress + local connections into a level. Region-agnostic
// BY CONSTRUCTION: the metros are a data table — add a row and a new place lights up; nothing
// is hardcoded to one city. The impure edges (reading the browser's geolocation, resolving an
// IP to coordinates) live at the callers; everything here is pure and testable.

export interface MetroRegion {
  /** Stable id, e.g. 'phx'. */
  key: string;
  /** Human label, e.g. 'Phoenix Metro'. */
  label: string;
  /** Centroid. */
  lat: number;
  lng: number;
  /** How far out (km) still counts as this metro. */
  radiusKm: number;
  /** Purpose-driven opportunity emphasis for THIS place — what is worth pursuing here.
   *  Data, not code: extend the list (or the table) and the map's feeds follow. */
  opportunities: string[];
}

// A small, EXTENSIBLE seed table. This is the ONLY place a metro is defined; the map, feeds
// and leveling all read region behaviour from here, so adding a metro is a one-row change.
export const KNOWN_METROS: MetroRegion[] = [
  { key: 'phx', label: 'Phoenix Metro', lat: 33.4484, lng: -112.0740, radiusKm: 90, opportunities: ['restaurants', 'home-services', 'local-retail', 'real-estate-wholesale'] },
  { key: 'lv', label: 'Las Vegas', lat: 36.1699, lng: -115.1398, radiusKm: 70, opportunities: ['hospitality', 'nightlife', 'events', 'tourism-retail'] },
  { key: 'socal', label: 'Southern California', lat: 34.0522, lng: -118.2437, radiusKm: 130, opportunities: ['entertainment', 'wellness', 'ecommerce-brands', 'creator-economy'] },
  { key: 'norcal', label: 'Bay Area', lat: 37.7749, lng: -122.4194, radiusKm: 90, opportunities: ['tech-startups', 'b2b-saas', 'professional-services'] },
];

/** Generic opportunities for a coordinate that matches no known metro — honest, never faked
 *  into a specific city. The map still works anywhere; it just says the region is unmapped. */
export const GENERIC_OPPORTUNITIES: string[] = ['restaurants', 'home-services', 'local-retail'];

export function haversineKm(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(bLat - aLat);
  const dLng = toRad(bLng - aLng);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** Nearest metro whose radius contains the point, or null when the point is outside every
 *  metro's radius (a genuinely unmapped region — never snapped to a far-away city). */
export function nearestMetro(lat: number, lng: number, metros: MetroRegion[] = KNOWN_METROS): { metro: MetroRegion; distanceKm: number } | null {
  let best: { metro: MetroRegion; distanceKm: number } | null = null;
  for (const metro of metros) {
    const distanceKm = haversineKm(lat, lng, metro.lat, metro.lng);
    if (distanceKm <= metro.radiusKm && (!best || distanceKm < best.distanceKm)) best = { metro, distanceKm };
  }
  return best;
}

export type LocationSource = 'geolocation' | 'ip' | 'none';

export interface LocationContext {
  source: LocationSource;
  lat: number | null;
  lng: number | null;
  /** The resolved metro (with distance), or null when unmapped. */
  region: (MetroRegion & { distanceKm: number }) | null;
  /** Opportunity mix to populate the map with — region-specific, or generic when unmapped. */
  opportunities: string[];
  /** Honest note when there is no fix or no mapped metro. */
  note?: string;
}

/** Resolve a device location to a region context. Prefers real device geolocation; falls back
 *  to IP-derived coordinates; degrades honestly to "no fix" when neither is available. Pure —
 *  the caller performs the geolocation/IP lookup and passes the coordinates in. */
export function resolveLocationContext(input: {
  geolocation?: { lat: number; lng: number } | null;
  ip?: { lat: number; lng: number } | null;
  metros?: MetroRegion[];
}): LocationContext {
  const coords = input.geolocation ?? input.ip ?? null;
  const source: LocationSource = input.geolocation ? 'geolocation' : input.ip ? 'ip' : 'none';
  if (!coords || !Number.isFinite(coords.lat) || !Number.isFinite(coords.lng)) {
    return { source: 'none', lat: null, lng: null, region: null, opportunities: GENERIC_OPPORTUNITIES, note: 'No device location or IP fix — the map opens on the last-known or a neutral view.' };
  }
  const near = nearestMetro(coords.lat, coords.lng, input.metros);
  if (!near) {
    return { source, lat: coords.lat, lng: coords.lng, region: null, opportunities: GENERIC_OPPORTUNITIES, note: 'Outside the mapped metros — showing generic local opportunities. Add this metro to KNOWN_METROS to specialize it.' };
  }
  return { source, lat: coords.lat, lng: coords.lng, region: { ...near.metro, distanceKm: near.distanceKm }, opportunities: near.metro.opportunities };
}

// ── Privacy: coarsen before any external query ───────────────────────────────
// Geolocation/IP is a backup to give the operator RELEVANT data WITHOUT EXPOSING them.
// The map centres on the precise fix ON-DEVICE, but anything that leaves the machine (the OSM
// opportunity query) must never carry the exact position. coarsenForQuery snaps a coordinate to
// a grid (~2 km by default), so an external query reveals only a general area, never the operator's
// doorstep — and it is deterministic, so repeated queries from the same block hit the same cached
// tile rather than drawing a precise trail.
export const DEFAULT_QUERY_GRID_DEG = 0.02; // ≈ 2.2 km at the equator

export function coarsenForQuery(lat: number, lng: number, gridDeg: number = DEFAULT_QUERY_GRID_DEG): { lat: number; lng: number } {
  const g = gridDeg > 0 ? gridDeg : DEFAULT_QUERY_GRID_DEG;
  const snap = (v: number) => Math.round(v / g) * g;
  // Round to the grid's own precision so we don't reintroduce exact digits via float error.
  const decimals = Math.max(0, Math.ceil(-Math.log10(g)) + 1);
  return { lat: Number(snap(lat).toFixed(decimals)), lng: Number(snap(lng).toFixed(decimals)) };
}

// ── Journey × reality leveling ───────────────────────────────────────────────
// "Pair connections to level up based on where I am — in my journey AND in reality." Level is
// driven by total wins (the journey) plus the connections made IN THE CURRENT REGION (reality),
// so showing up somewhere and building local connections is what advances you there. First-pass,
// deliberately simple and pure so the exact curve is easy to retune once it's felt in use.

export interface JourneyState {
  /** Connections (prospects turned into relationships) made per region key. */
  connectionsByRegion: Record<string, number>;
  /** Total wins across the journey (closed deals / completed missions). */
  wins: number;
}

export interface RegionLevel {
  level: number;
  regionConnections: number;
  /** How many more connections here to reach the next region level. */
  toNextLevel: number;
  nextUnlock: string;
}

const CONNECTIONS_PER_LEVEL = 3;

export function levelForRegion(journey: JourneyState, regionKey: string | null): RegionLevel {
  const regionConnections = regionKey ? (journey.connectionsByRegion[regionKey] ?? 0) : 0;
  const wins = Math.max(0, Math.trunc(journey.wins || 0));
  const progress = wins + regionConnections;
  const level = 1 + Math.floor(progress / CONNECTIONS_PER_LEVEL);
  const toNextLevel = CONNECTIONS_PER_LEVEL - (progress % CONNECTIONS_PER_LEVEL);
  const nextUnlock = regionConnections < CONNECTIONS_PER_LEVEL
    ? `Make ${CONNECTIONS_PER_LEVEL - regionConnections} connection(s) here to unlock this region's missions`
    : 'Region missions unlocked — new targets surface nearby';
  return { level, regionConnections, toNextLevel, nextUnlock };
}
