import type { LiveWeatherSource } from './live-weather-engine.js';
import { ASK_HOME_PROMPT, isNearMeReference, resolveDeviceHomeLocationSync, type DeviceHomeLocation } from './device-location.js';

export interface LiveMapReport {
  kind: 'live-map';
  location: string;
  latitude: number;
  longitude: number;
  zoom: number;
  maxZoom: number;
  provider: 'OpenStreetMap' | 'NASA GIBS';
  satelliteImage?: import('./nasa-satellite-imagery.js').SatelliteImage;
  sourceUrl: string;
  embedUrl: string;
  proofId: string;
  observedAt: string;
  layers: Array<{ id: string; label: string; visible: boolean }>;
}

export interface LiveMapResult {
  answer: string;
  report: LiveMapReport;
  source: LiveWeatherSource;
}

export function isLiveMapRequest(text: string): boolean {
  const value = String(text || '').trim();
  return /\bmap\b/i.test(value) && /\b(?:open|show|display|render|view|pull up|bring up|give|map|navigate|zoom)\b/i.test(value);
}

/** THE DEVICE's home — the default for "near me" / a bare "open the map". Never a hardcoded city. */
function homePlace(home: () => DeviceHomeLocation): { name: string; latitude: number; longitude: number } {
  const h = home();
  if (h.lat === null || h.lng === null) throw new Error(`HOME_LOCATION_UNKNOWN: ${h.askPrompt ?? ASK_HOME_PROMPT}`);
  return { name: h.label ?? `${h.lat.toFixed(3)}, ${h.lng.toFixed(3)}`, latitude: h.lat, longitude: h.lng };
}

function localPlace(text: string, home: () => DeviceHomeLocation): { name: string; latitude: number; longitude: number } | null {
  const q = text.toLowerCase();
  if (isNearMeReference(q) || /\b(?:local|here)\b/.test(q) || /^\s*(?:open|show|display|view|render|give me)\s+(?:me\s+)?(?:a|the)?\s*map[.!]?\s*$/i.test(text)) return homePlace(home);
  return presetPlace(q);
}

/** Named cities answered without a geocoder round-trip (explicit names only — never a default). */
function presetPlace(text: string): { name: string; latitude: number; longitude: number } | null {
  const q = text.toLowerCase();
  if (/\b(?:new york|nyc|manhattan)\b/.test(q)) return { name: 'New York', latitude: 40.7128, longitude: -74.0060 };
  if (/\b(?:los angeles|la california)\b/.test(q)) return { name: 'Los Angeles', latitude: 34.0522, longitude: -118.2437 };
  if (/\bchicago\b/.test(q)) return { name: 'Chicago', latitude: 41.8781, longitude: -87.6298 };
  return null;
}

function requestedPlace(text: string): string {
  const match = text.match(/\b(?:map|location|streets?)\s+(?:of|for|in|around|near)\s+(.+?)[?.!]*$/i)
    ?? text.match(/\b(?:open|show|display|view|render)\s+(.+?)\s+(?:on\s+)?(?:a|the)?\s*map[?.!]*$/i);
  return String(match?.[1] || '').trim().slice(0, 160);
}

async function resolvePlace(text: string, fetcher: typeof fetch, home: () => DeviceHomeLocation): Promise<{ name: string; latitude: number; longitude: number; sourceUrl: string }> {
  const osm = (p: { latitude: number; longitude: number }) => `https://www.openstreetmap.org/?mlat=${p.latitude}&mlon=${p.longitude}#map=18/${p.latitude}/${p.longitude}`;
  // A NAMED place always wins (anywhere on Earth) — checked before the "near me" default.
  const raw = requestedPlace(text);
  // Filler the pattern can capture ("open THE map", "show ME A map near me") is not a place.
  const place = raw && !/^(?:me\s*)?(?:a|an|the|my)?$/i.test(raw) && !isNearMeReference(raw) && !/^(?:me\s+)?(?:a|an|the)\s*$/i.test(raw) ? raw : '';
  const local = place ? presetPlace(place) : localPlace(text, home);
  if (local) return { ...local, sourceUrl: osm(local) };
  if (!place) { const h = homePlace(home); return { ...h, sourceUrl: osm(h) }; }
  const url = new URL('https://nominatim.openstreetmap.org/search');
  url.searchParams.set('q', place); url.searchParams.set('format', 'jsonv2'); url.searchParams.set('limit', '1');
  const response = await fetcher(url, { signal: AbortSignal.timeout(4000), headers: { accept: 'application/json', 'user-agent': 'Solomon/1.0 local operator map' } });
  if (!response.ok) throw new Error(`MAP_GEOCODER_HTTP_${response.status}`);
  const rows = await response.json() as Array<{ lat?: string; lon?: string; display_name?: string }>;
  const row = rows[0];
  const latitude = Number(row?.lat); const longitude = Number(row?.lon);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) throw new Error('MAP_LOCATION_NOT_FOUND');
  const name = String(row?.display_name || place).split(',').slice(0, 3).join(',');
  return { name, latitude, longitude, sourceUrl: `https://www.openstreetmap.org/?mlat=${latitude}&mlon=${longitude}#map=18/${latitude}/${longitude}` };
}

function embedUrl(latitude: number, longitude: number, zoom: number): string {
  const span = 360 / 2 ** zoom;
  const x = span * 1.45; const y = span * .72;
  const url = new URL('https://www.openstreetmap.org/export/embed.html');
  url.searchParams.set('bbox', `${longitude - x},${latitude - y},${longitude + x},${latitude + y}`);
  url.searchParams.set('layer', 'mapnik');
  url.searchParams.set('marker', `${latitude},${longitude}`);
  return url.toString();
}

export async function fetchLiveMap(text: string, fetcher: typeof fetch = fetch, deps: { home?: () => DeviceHomeLocation } = {}): Promise<LiveMapResult> {
  const place = await resolvePlace(text, fetcher, deps.home ?? (() => resolveDeviceHomeLocationSync()));
  const observedAt = new Date().toISOString();
  const zoom = 18;
  const proofId = `map:openstreetmap:${place.latitude.toFixed(5)}:${place.longitude.toFixed(5)}:${observedAt}`;
  const report: LiveMapReport = {
    kind: 'live-map', location: place.name, latitude: place.latitude, longitude: place.longitude,
    zoom, maxZoom: 19, provider: 'OpenStreetMap', sourceUrl: place.sourceUrl,
    embedUrl: embedUrl(place.latitude, place.longitude, zoom), proofId, observedAt,
    layers: [
      { id: 'streets', label: 'Streets and paths', visible: true },
      { id: 'buildings', label: 'Buildings and places', visible: true },
      { id: 'transit', label: 'Transit and access', visible: true },
    ],
  };
  return {
    answer: `Opening the most detailed interactive street map available for ${place.name}. You can pan, zoom, and select map details by voice.`,
    report,
    source: {
      title: `Interactive map of ${place.name} — OpenStreetMap`, url: place.sourceUrl,
      domain: 'openstreetmap.org', relevantPassage: `${place.name} centered at ${place.latitude.toFixed(5)}, ${place.longitude.toFixed(5)} with street-level map detail.`, proofId,
    },
  };
}
