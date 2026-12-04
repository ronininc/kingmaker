import { ASK_HOME_PROMPT, isNearMeReference, resolveDeviceHomeLocationSync, type DeviceHomeLocation } from './device-location.js';

export interface LiveWeatherSource {
  title: string;
  url: string;
  domain: string;
  relevantPassage: string;
  proofId: string;
  /** Served path to a captured screenshot of the page (/evidence-screenshots/...), set when the
   *  live-source render (#21) captures the page so the evidence box shows the actual page, not text. */
  previewUrl?: string;
  /** Explicit provenance for buildAnswerEvidence: 'local' marks a source that is verified by origin
   *  (an on-disk corpus passage OR a real internal self-repair receipt) rather than a fetched URL, so it
   *  is LOCAL_PROVEN and never demoted to UNVERIFIED just because the turn reached no network. When absent
   *  the origin is inferred from the ref (corpus:/path ⇒ local). */
  origin?: 'local' | 'online';
}

export interface LiveWeatherResult {
  answer: string;
  location: string;
  source: LiveWeatherSource;
  observedAt: string;
  report: LiveWeatherReport;
}

export interface LiveWeatherReport {
  kind: 'live-weather';
  location: string;
  timezone: string;
  observedAt: string;
  condition: string;
  currentF: number;
  feelsLikeF: number;
  highF: number;
  lowF: number;
  precipitationChancePct: number;
  windMph: number;
  humidityPct: number;
  sourceTitle: string;
  sourceUrl: string;
  proofId: string;
  areas: LiveWeatherArea[];
}

export interface LiveWeatherArea {
  id: string; label: string; latitude: number; longitude: number;
  condition: string; temperatureF: number; precipitationChancePct: number;
  windMph: number; observedAt: string; sourceUrl: string; proofId: string;
}

// Typos included: the measured failure was "show me the wether in sudan" missing this gate entirely
// and falling to the world lane, which offered a 3-D construction of the weather.
const WEATHER_INTENT = /\b(?:weather|wether|wheather|weater|forecast|forcast|temperature|temp|rain|snow|wind|humidity|heat|cold|sunny|cloudy|clima|tiempo|pron[oó]stico|temperatura|lluvia|nieve|viento|humedad|calor|fr[ií]o)\b/i;

/** Robust to the measured Whisper error: "with the weather is like today". */
export function isLiveWeatherRequest(text: string): boolean {
  const value = String(text || '').trim();
  if (!WEATHER_INTENT.test(value)) return false;
  return /\b(?:what|with|how|tell|show|give|weather|forecast|temperature|today|tonight|tomorrow|outside|like|qu[eé]|c[oó]mo|dime|mu[eé]strame|clima|tiempo|pron[oó]stico|temperatura|hoy|esta\s+noche|ma[nñ]ana|afuera)\b/i.test(value);
}

function weatherLabel(code: number): string {
  if (code === 0) return 'clear';
  if (code <= 3) return 'partly cloudy';
  if (code === 45 || code === 48) return 'foggy';
  if (code <= 57) return 'drizzly';
  if (code <= 67) return 'rainy';
  if (code <= 77) return 'snowy';
  if (code <= 82) return 'showery';
  if (code <= 86) return 'snowy';
  return 'stormy';
}

/** "Weather around the world" → a WORLD SWEEP: one representative city per region, each rendered as
 *  its own area cell — the evidence boxes each carry a different part of the globe. */
const WORLD_SWEEP = /\b(?:around the world|worldwide|world ?wide|globally|global weather|across the (?:globe|world)|the world)\b/i;
export function isWorldWeatherSweep(text: string): boolean { return WORLD_SWEEP.test(String(text || '')); }

const WORLD_CITIES = [
  { id: 'new-york', label: 'New York', latitude: 40.7128, longitude: -74.006 },
  { id: 'sao-paulo', label: 'São Paulo', latitude: -23.5505, longitude: -46.6333 },
  { id: 'london', label: 'London', latitude: 51.5074, longitude: -0.1278 },
  { id: 'cairo', label: 'Cairo', latitude: 30.0444, longitude: 31.2357 },
  { id: 'moscow', label: 'Moscow', latitude: 55.7558, longitude: 37.6173 },
  { id: 'delhi', label: 'Delhi', latitude: 28.6139, longitude: 77.209 },
  { id: 'tokyo', label: 'Tokyo', latitude: 35.6762, longitude: 139.6503 },
  { id: 'sydney', label: 'Sydney', latitude: -33.8688, longitude: 151.2093 },
];

/** Parse the REQUESTED place out of the transcript ("weather in sudan today" → "sudan"). */
function requestedPlaceName(text: string): string | null {
  const lower = String(text || '').toLowerCase()
    .replace(/\b(?:today|tonight|tomorrow|now|right now|this week|please|currently)\b/g, ' ')
    .replace(/\s+/g, ' ').trim();
  const match = /(?:\bin|\bfor|\bat|\bnear|\baround)\s+(?:the\s+)?([a-z][a-z .'’-]{2,40}?)\s*$/.exec(lower);
  if (!match) return null;
  const candidate = match[1].trim();
  // Never geocode weather vocabulary itself or an empty-ish token.
  if (WEATHER_INTENT.test(candidate) || candidate.length < 3) return null;
  return candidate;
}

/** Geocode a named place via Open-Meteo's keyless geocoder (same provider family as the forecast
 *  call, same injected fetcher). null → the caller falls back honestly, never a silently wrong city. */
async function geocodePlace(name: string, fetcher: typeof fetch): Promise<{ name: string; latitude: number; longitude: number; timezone: string } | null> {
  try {
    const url = new URL('https://geocoding-api.open-meteo.com/v1/search');
    url.searchParams.set('name', name);
    url.searchParams.set('count', '1');
    const response = await fetcher(url, { signal: AbortSignal.timeout(4000), headers: { accept: 'application/json' } });
    if (!response.ok) return null;
    const data = await response.json() as { results?: Array<{ name?: string; latitude?: number; longitude?: number; timezone?: string; country?: string }> };
    const hit = data?.results?.[0];
    if (!hit || typeof hit.latitude !== 'number' || typeof hit.longitude !== 'number') return null;
    const label = [hit.name, hit.country].filter(Boolean).join(', ');
    return { name: label || name, latitude: hit.latitude, longitude: hit.longitude, timezone: hit.timezone || 'UTC' };
  } catch { return null; }
}

function inferredLocation(text: string, home: () => DeviceHomeLocation): { name: string; latitude: number; longitude: number; timezone: string } {
  const lower = text.toLowerCase();
  // Bounded local defaults avoid a slow geocoder and are explicit. More places can
  // be added without changing the acquisition contract.
  if (/\b(?:new york|nyc|manhattan)\b/.test(lower)) return { name: 'New York', latitude: 40.7128, longitude: -74.006, timezone: 'America/New_York' };
  if (/\b(?:los angeles|la|california)\b/.test(lower)) return { name: 'Los Angeles', latitude: 34.0522, longitude: -118.2437, timezone: 'America/Los_Angeles' };
  if (/\b(?:chicago)\b/.test(lower)) return { name: 'Chicago', latitude: 41.8781, longitude: -87.6298, timezone: 'America/Chicago' };
  // An unqualified "weather today" means THIS DEVICE's weather (location agnostic: the device's own
  // home — operator setting → granted OS fix → timezone → governed IP), never a hardcoded city.
  const h = home();
  if (h.lat === null || h.lng === null) throw new Error(`HOME_LOCATION_UNKNOWN: ${h.askPrompt ?? ASK_HOME_PROMPT}`);
  return { name: h.label ?? `${h.lat.toFixed(2)}, ${h.lng.toFixed(2)}`, latitude: h.lat, longitude: h.lng, timezone: h.timezone };
}

export async function fetchLiveWeather(text: string, fetcher: typeof fetch = fetch, deps: { home?: () => DeviceHomeLocation } = {}): Promise<LiveWeatherResult> {
  const home = deps.home ?? (() => resolveDeviceHomeLocationSync());
  // "Around the world" → the world sweep: each region its own area cell, no single-city pretence.
  if (isWorldWeatherSweep(text)) return fetchWorldWeatherSweep(text, fetcher);
  // THE REQUESTED PLACE WINS. The old resolver knew three US cities and silently defaulted every
  // other request — including "weather in sudan" — to Phoenix. Named place → geocoded for real;
  // geocode miss → an honest error (never a silently wrong city); no place / "near me" → the
  // DEVICE's home (device-location.ts).
  const rawNamed = requestedPlaceName(text);
  const named = rawNamed && !isNearMeReference(rawNamed) && !/^(?:me|here|us|my\s+area)$/.test(rawNamed) ? rawNamed : null;
  const preset = named && /\b(?:new york|nyc|manhattan|los angeles|chicago)\b/.test(named);
  let place: { name: string; latitude: number; longitude: number; timezone: string };
  if (named && !preset) {
    const geocoded = await geocodePlace(named, fetcher);
    if (!geocoded) throw new Error(`WEATHER_PLACE_NOT_FOUND:${named}`);
    place = geocoded;
  } else {
    place = inferredLocation(text, home);
  }
  const spanish = /[¿¡áéíóúñ]|\b(?:qu[eé]|c[oó]mo|dime|clima|tiempo|pron[oó]stico|temperatura|hoy|ma[nñ]ana)\b/i.test(text);
  const url = new URL('https://api.open-meteo.com/v1/forecast');
  url.searchParams.set('latitude', String(place.latitude));
  url.searchParams.set('longitude', String(place.longitude));
  url.searchParams.set('current', 'temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,weather_code,wind_speed_10m');
  url.searchParams.set('daily', 'temperature_2m_max,temperature_2m_min,precipitation_probability_max');
  url.searchParams.set('temperature_unit', 'fahrenheit');
  url.searchParams.set('wind_speed_unit', 'mph');
  url.searchParams.set('precipitation_unit', 'inch');
  url.searchParams.set('timezone', place.timezone);
  url.searchParams.set('forecast_days', '1');
  const response = await fetcher(url, { signal: AbortSignal.timeout(4500), headers: { accept: 'application/json' } });
  if (!response.ok) throw new Error(`WEATHER_HTTP_${response.status}`);
  const data = await response.json() as any;
  const current = data?.current;
  const daily = data?.daily;
  if (!current || !Array.isArray(daily?.temperature_2m_max)) throw new Error('WEATHER_PAYLOAD_INVALID');
  const temp = Math.round(Number(current.temperature_2m));
  const feels = Math.round(Number(current.apparent_temperature));
  const high = Math.round(Number(daily.temperature_2m_max[0]));
  const low = Math.round(Number(daily.temperature_2m_min[0]));
  const rain = Math.round(Number(daily.precipitation_probability_max?.[0] ?? 0));
  const wind = Math.round(Number(current.wind_speed_10m));
  const condition = weatherLabel(Number(current.weather_code));
  const observedAt = String(current.time || new Date().toISOString());
  const conditionEs: Record<string,string> = { clear:'despejado', 'partly cloudy':'parcialmente nublado', foggy:'con niebla', drizzly:'con llovizna', rainy:'lluvioso', snowy:'nevado', showery:'con chubascos', stormy:'con tormentas' };
  const answer = spanish
    ? `En ${place.name}, está a ${temp}°F y ${conditionEs[condition] ?? condition}; se siente como ${feels}°. La máxima de hoy es ${high}°, la mínima ${low}°, con ${rain}% de probabilidad de precipitación y vientos de unos ${wind} mph.`
    : `In ${place.name}, it's ${temp}°F and ${condition}, feeling like ${feels}°. Today's high is ${high}°, the low is ${low}°, with a ${rain}% chance of precipitation and winds around ${wind} mph.`;
  const passage = `${place.name} observation ${observedAt}: ${temp}°F; feels ${feels}°F; ${condition}; high ${high}°F; low ${low}°F; precipitation probability ${rain}%; wind ${wind} mph.`;
  const source = {
      title: `Live weather for ${place.name} — Open-Meteo`,
      url: url.toString(), domain: 'api.open-meteo.com', relevantPassage: passage,
      proofId: `weather:${place.name.toLowerCase().replace(/\s+/g, '-')}:${observedAt}`,
  };
  const areaSpecs = [
    { id: 'north', label: `North ${place.name}`, latitude: place.latitude + 0.18, longitude: place.longitude },
    { id: 'east', label: `East ${place.name}`, latitude: place.latitude, longitude: place.longitude + 0.18 },
    { id: 'south', label: `South ${place.name}`, latitude: place.latitude - 0.18, longitude: place.longitude },
    { id: 'west', label: `West ${place.name}`, latitude: place.latitude, longitude: place.longitude - 0.18 },
  ];
  const areas: LiveWeatherArea[] = [{
    id: 'central', label: `Central ${place.name}`, latitude: place.latitude, longitude: place.longitude,
    condition, temperatureF: temp, precipitationChancePct: rain, windMph: wind, observedAt,
    sourceUrl: source.url, proofId: source.proofId,
  }];
  const nearby = await Promise.allSettled(areaSpecs.map(async (area) => {
    const areaUrl = new URL(url);
    areaUrl.searchParams.set('latitude', String(area.latitude));
    areaUrl.searchParams.set('longitude', String(area.longitude));
    const areaResponse = await fetcher(areaUrl, { signal: AbortSignal.timeout(3500), headers: { accept: 'application/json' } });
    if (!areaResponse.ok) throw new Error(`WEATHER_AREA_HTTP_${areaResponse.status}`);
    const areaData = await areaResponse.json() as any;
    const areaCurrent = areaData?.current;
    const areaDaily = areaData?.daily;
    if (!areaCurrent || !Array.isArray(areaDaily?.precipitation_probability_max)) throw new Error('WEATHER_AREA_PAYLOAD_INVALID');
    const areaObservedAt = String(areaCurrent.time || observedAt);
    return {
      ...area, condition: weatherLabel(Number(areaCurrent.weather_code)),
      temperatureF: Math.round(Number(areaCurrent.temperature_2m)),
      precipitationChancePct: Math.round(Number(areaDaily.precipitation_probability_max?.[0] ?? 0)),
      windMph: Math.round(Number(areaCurrent.wind_speed_10m)), observedAt: areaObservedAt,
      sourceUrl: areaUrl.toString(), proofId: `weather:${area.id}:${areaObservedAt}`,
    } satisfies LiveWeatherArea;
  }));
  for (const result of nearby) if (result.status === 'fulfilled') areas.push(result.value);
  return {
    answer, location: place.name, observedAt, source,
    report: {
      kind: 'live-weather', location: place.name, timezone: place.timezone, observedAt,
      condition, currentF: temp, feelsLikeF: feels, highF: high, lowF: low,
      precipitationChancePct: rain, windMph: wind,
      humidityPct: Math.round(Number(current.relative_humidity_2m ?? 0)),
      sourceTitle: source.title, sourceUrl: source.url, proofId: source.proofId,
      areas,
    },
  };
}

/** WORLD SWEEP: live weather for one representative city per world region, each an area cell of the
 *  report (the evidence surface renders each cell as its own box). The headline numbers are the
 *  HOTTEST city's — labelled as such, never presented as a global average. */
async function fetchWorldWeatherSweep(text: string, fetcher: typeof fetch): Promise<LiveWeatherResult> {
  const results = await Promise.allSettled(WORLD_CITIES.map(async (city) => {
    const url = new URL('https://api.open-meteo.com/v1/forecast');
    url.searchParams.set('latitude', String(city.latitude));
    url.searchParams.set('longitude', String(city.longitude));
    url.searchParams.set('current', 'temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,weather_code,wind_speed_10m');
    url.searchParams.set('daily', 'temperature_2m_max,temperature_2m_min,precipitation_probability_max');
    url.searchParams.set('temperature_unit', 'fahrenheit');
    url.searchParams.set('wind_speed_unit', 'mph');
    url.searchParams.set('precipitation_unit', 'inch');
    url.searchParams.set('timezone', 'auto');
    url.searchParams.set('forecast_days', '1');
    const response = await fetcher(url, { signal: AbortSignal.timeout(4500), headers: { accept: 'application/json' } });
    if (!response.ok) throw new Error(`WEATHER_HTTP_${response.status}`);
    const data = await response.json() as any;
    const current = data?.current;
    if (!current) throw new Error('WEATHER_PAYLOAD_INVALID');
    const observedAt = String(current.time || new Date().toISOString());
    return {
      id: city.id, label: city.label, latitude: city.latitude, longitude: city.longitude,
      condition: weatherLabel(Number(current.weather_code)),
      temperatureF: Math.round(Number(current.temperature_2m)),
      precipitationChancePct: Math.round(Number(data?.daily?.precipitation_probability_max?.[0] ?? 0)),
      windMph: Math.round(Number(current.wind_speed_10m)),
      observedAt, sourceUrl: url.toString(), proofId: `weather:${city.id}:${observedAt}`,
    } satisfies LiveWeatherArea;
  }));
  const areas: LiveWeatherArea[] = [];
  for (const result of results) if (result.status === 'fulfilled') areas.push(result.value);
  if (areas.length === 0) throw new Error('WEATHER_WORLD_SWEEP_EMPTY');
  const hottest = areas.reduce((best, area) => (area.temperatureF > best.temperatureF ? area : best), areas[0]);
  const observedAt = hottest.observedAt;
  const spanish = /[¿¡áéíóúñ]|\b(?:qu[eé]|c[oó]mo|dime|clima|tiempo)\b/i.test(text);
  const lines = areas.map((area) => `${area.label} ${area.temperatureF}°F ${area.condition}`);
  const answer = spanish
    ? `El clima alrededor del mundo ahora: ${lines.join('; ')}.`
    : `Around the world right now: ${lines.join('; ')}.`;
  const proofId = `weather:world-sweep:${observedAt}`;
  return {
    answer, location: 'Around the World', observedAt,
    source: {
      title: `Live world weather sweep (${areas.length} regions) — Open-Meteo`,
      url: 'https://api.open-meteo.com/v1/forecast', domain: 'api.open-meteo.com',
      relevantPassage: answer, proofId,
    },
    report: {
      kind: 'live-weather', location: 'Around the World', timezone: 'UTC', observedAt,
      condition: `hottest: ${hottest.label} (${hottest.condition})`,
      currentF: hottest.temperatureF, feelsLikeF: hottest.temperatureF,
      highF: Math.max(...areas.map((area) => area.temperatureF)),
      lowF: Math.min(...areas.map((area) => area.temperatureF)),
      precipitationChancePct: hottest.precipitationChancePct, windMph: hottest.windMph, humidityPct: 0,
      sourceTitle: `World sweep · ${areas.length} regions · headline = hottest city`, sourceUrl: 'https://api.open-meteo.com/v1/forecast',
      proofId, areas,
    },
  };
}
