// ── DEVICE HOME LOCATION — the ONE resolver for "where is this install?" ────────────────────────
//
// Operator rule (2026-09-27, HARD): everything is location agnostic. Defaults come from the DEVICE
// Solomon is installed on; a place the operator NAMES always wins and works anywhere on Earth; no
// city / state / region / bbox is ever hardcoded as a default.
//
// Resolution order (first hit wins; every tier is honest about what it is):
//   1. operator-setting — SOLOMON_HOME_REGION env, or a location the operator set explicitly.
//   2. os-location      — a device geolocation fix the operator ALREADY granted (the map writes it
//                          when the browser/OS gave one). Never triggers a new permission prompt.
//      remembered-map   — the map's last resolved region (may be IP-derived), kept durably.
//   3. timezone         — the system IANA zone (+ locale). The zone's own principal city and its
//                          coordinates come from the OS tz database (zone.tab) — nothing baked in.
//   4. ip               — a coarse IP fix via the governed egress helper (resolveIpLocation →
//                          governedJsonFetch), only when the network posture allows it.
//   5. unknown          — ask ONCE ("Where is this Solomon? Say a city."), then stop asking.
//
// Cached per install under the data root (runtime/device-home-location.json), next to the
// existing home-region.json. The sync accessor never touches the network.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { getDataRoot } from '../utils/runtime-paths.js';
import { parseHomeRegionEnv, readHomeRegion } from './active-location-context.js';
import { deviceTimezone } from './device-timezone.js';

export type HomeLocationSource = 'operator-setting' | 'os-location' | 'remembered-map' | 'timezone' | 'ip' | 'unknown';

export interface DeviceHomeLocation {
  /** Human label ("Phoenix", "London", "Accra") — null only when nothing is known. */
  label: string | null;
  lat: number | null;
  lng: number | null;
  /** The device's IANA timezone (always known — falls back to UTC). */
  timezone: string;
  /** The device locale (e.g. en-GB). */
  locale: string;
  /** ISO-3166 alpha-2 when a tier knows it. */
  countryCode: string | null;
  source: HomeLocationSource;
  /** True when no tier produced coordinates and the operator has not been asked yet. */
  needsAsk: boolean;
  /** The one question to ask when needsAsk. */
  askPrompt?: string;
  resolvedAt: string;
}

interface PersistedPoint { label: string | null; lat: number; lng: number; countryCode?: string | null; at: string }
interface PersistedDeviceLocation {
  operator?: PersistedPoint;
  os?: PersistedPoint;
  ip?: PersistedPoint & { timezone?: string };
  asked?: string;
}

export interface ZoneRow { countryCode: string; lat: number; lng: number }

export interface DeviceLocationDeps {
  env?: NodeJS.ProcessEnv;
  cachePath?: string;
  systemTimezone?: () => string;
  systemLocale?: () => string;
  /** IANA zone → {countryCode, lat, lng}; default parses the OS tz database. */
  zoneTable?: () => Map<string, ZoneRow>;
  /** Remembered map region (home-region.json); default readHomeRegion. */
  readRememberedRegion?: () => { label: string; lat: number | null; lng: number | null; source: string } | null;
  /** Coarse IP lookup; default the governed resolveIpLocation. */
  ipLookup?: () => Promise<{ lat: number; lng: number; city?: string; region?: string; countryCode?: string } | null>;
  /** Network posture gate; default isInternetAccessEnabled(). */
  networkAllowed?: () => boolean;
  now?: () => Date;
}

export const ASK_HOME_PROMPT = 'Where is this Solomon installed? Say a city (for example "set my location to Lisbon") and I will use it for weather, maps and "near me".';
const IP_CACHE_MS = 24 * 60 * 60 * 1000;

function defaultCachePath(): string { return join(getDataRoot(), 'runtime', 'device-home-location.json'); }
/** Where the per-install cache lives (shared with the God's Eye console's default view). */
export function deviceHomeLocationCachePath(): string { return defaultCachePath(); }
/** The map's remembered region file (active-location-context.ts writes it). */
export function homeRegionFilePath(): string { return join(getDataRoot(), 'runtime', 'home-region.json'); }

function readPersisted(path: string): PersistedDeviceLocation {
  try { return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as PersistedDeviceLocation : {}; } catch { return {}; }
}
function writePersisted(path: string, data: PersistedDeviceLocation): void {
  try { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, JSON.stringify(data, null, 2)); } catch { /* never fail a turn on a cache write */ }
}

// The zone helpers live in device-timezone.ts (no network imports) and are re-exported here unchanged.
export { deviceTimezone, isValidTimezone, systemTimezone } from './device-timezone.js';
export function systemLocale(): string {
  try { return Intl.DateTimeFormat().resolvedOptions().locale || 'en'; } catch { return 'en'; }
}

/** ISO 6709 "+332654-1120424" / "+5130-00007" → decimal degrees. */
export function parseIso6709(value: string): { lat: number; lng: number } | null {
  const m = /^([+-])(\d{2})(\d{2})(\d{2})?([+-])(\d{3})(\d{2})(\d{2})?$/.exec(String(value).trim());
  if (!m) return null;
  const dms = (sign: string, d: string, mi: string, s?: string) => (sign === '-' ? -1 : 1) * (Number(d) + Number(mi) / 60 + Number(s ?? 0) / 3600);
  return { lat: dms(m[1], m[2], m[3], m[4]), lng: dms(m[5], m[6], m[7], m[8]) };
}

/** Parse zone.tab / zone1970.tab text into zone → {countryCode, lat, lng}. */
export function parseZoneTab(text: string): Map<string, ZoneRow> {
  const out = new Map<string, ZoneRow>();
  for (const line of String(text).split('\n')) {
    if (!line || line.startsWith('#')) continue;
    const [codes, coords, zone] = line.split('\t');
    const point = coords ? parseIso6709(coords) : null;
    if (!zone || !point) continue;
    out.set(zone.trim(), { countryCode: String(codes).split(',')[0].trim(), ...point });
  }
  return out;
}

let zoneCache: Map<string, ZoneRow> | null = null;
export function osZoneTable(): Map<string, ZoneRow> {
  if (zoneCache) return zoneCache;
  const candidates = ['/usr/share/zoneinfo/zone1970.tab', '/usr/share/zoneinfo/zone.tab', '/usr/share/lib/zoneinfo/tab/zone_sun.tab'];
  for (const path of candidates) {
    try { if (existsSync(path)) { zoneCache = parseZoneTab(readFileSync(path, 'utf8')); if (zoneCache.size) return zoneCache; } } catch { /* next */ }
  }
  zoneCache = new Map();
  return zoneCache;
}

/** "America/Argentina/Buenos_Aires" → "Buenos Aires"; UTC/Etc zones carry no place. */
export function labelForTimezone(tz: string): string | null {
  if (!tz || /^(?:UTC|GMT|Etc\/|Factory)/i.test(tz)) return null;
  const last = tz.split('/').pop() ?? '';
  return last.replace(/_/g, ' ').trim() || null;
}

function countryFromLocale(locale: string): string | null {
  const m = /[-_]([A-Z]{2})\b/.exec(locale);
  return m ? m[1] : null;
}

function finite(n: unknown): number | null { const v = Number(n); return n !== null && n !== undefined && n !== '' && Number.isFinite(v) ? v : null; }

function base(deps: DeviceLocationDeps): Pick<DeviceHomeLocation, 'timezone' | 'locale' | 'resolvedAt'> {
  const env = deps.env ?? process.env;
  const tz = deps.systemTimezone ? deps.systemTimezone() : deviceTimezone(env);
  return { timezone: tz || 'UTC', locale: (deps.systemLocale ?? systemLocale)(), resolvedAt: (deps.now?.() ?? new Date()).toISOString() };
}

/**
 * Tiers 1–3 (+ a cached IP fix). NEVER touches the network — safe for any hot path (weather/map
 * defaults, CRM record defaults). Returns source 'unknown' with needsAsk when nothing is known.
 */
export function resolveDeviceHomeLocationSync(deps: DeviceLocationDeps = {}): DeviceHomeLocation {
  const env = deps.env ?? process.env;
  const b = base(deps);
  const persisted = readPersisted(deps.cachePath ?? defaultCachePath());

  // 1. operator setting — env first (a headless box), then the persisted explicit setting.
  const fromEnv = parseHomeRegionEnv(env.SOLOMON_HOME_REGION);
  if (fromEnv) return { ...b, label: fromEnv.label, lat: fromEnv.lat, lng: fromEnv.lng, countryCode: null, source: 'operator-setting', needsAsk: false };
  if (persisted.operator && finite(persisted.operator.lat) !== null) {
    const o = persisted.operator;
    return { ...b, label: o.label, lat: o.lat, lng: o.lng, countryCode: o.countryCode ?? null, source: 'operator-setting', needsAsk: false };
  }
  // 2. an OS/browser geolocation fix the operator already granted.
  if (persisted.os && finite(persisted.os.lat) !== null) {
    const o = persisted.os;
    return { ...b, label: o.label, lat: o.lat, lng: o.lng, countryCode: o.countryCode ?? null, source: 'os-location', needsAsk: false };
  }
  const remembered = (deps.readRememberedRegion ?? (() => readHomeRegion({ ...env, SOLOMON_HOME_REGION: '' })))();
  if (remembered && remembered.lat !== null && remembered.lng !== null) {
    return { ...b, label: remembered.label, lat: remembered.lat, lng: remembered.lng, countryCode: null, source: 'remembered-map', needsAsk: false };
  }
  // 3. system timezone (+ locale) → the zone's principal city from the OS tz database.
  const zone = (deps.zoneTable ?? osZoneTable)().get(b.timezone);
  const tzLabel = labelForTimezone(b.timezone);
  if (zone && tzLabel) {
    return { ...b, label: tzLabel, lat: zone.lat, lng: zone.lng, countryCode: zone.countryCode || countryFromLocale(b.locale), source: 'timezone', needsAsk: false };
  }
  // 4 (cached only here). A previous governed IP fix, if fresh.
  if (persisted.ip && finite(persisted.ip.lat) !== null) {
    const age = Date.now() - Date.parse(persisted.ip.at);
    if (Number.isFinite(age) && age < IP_CACHE_MS) {
      return { ...b, label: persisted.ip.label, lat: persisted.ip.lat, lng: persisted.ip.lng, countryCode: persisted.ip.countryCode ?? null, source: 'ip', needsAsk: false };
    }
  }
  // 5. unknown → ask once.
  return { ...b, label: tzLabel, lat: null, lng: null, countryCode: countryFromLocale(b.locale), source: 'unknown', needsAsk: !persisted.asked, ...(persisted.asked ? {} : { askPrompt: ASK_HOME_PROMPT }) };
}

/** Full resolution: tiers 1–3, then a governed coarse IP fix (network posture permitting), then ask once. */
export async function resolveDeviceHomeLocation(deps: DeviceLocationDeps = {}): Promise<DeviceHomeLocation> {
  const sync = resolveDeviceHomeLocationSync(deps);
  if (sync.source !== 'unknown') return sync;
  const allowed = deps.networkAllowed ? deps.networkAllowed() : await defaultNetworkAllowed();
  if (allowed) {
    const lookup = deps.ipLookup ?? defaultIpLookup;
    let fix: Awaited<ReturnType<NonNullable<DeviceLocationDeps['ipLookup']>>> = null;
    try { fix = await lookup(); } catch { fix = null; }
    if (fix && Number.isFinite(fix.lat) && Number.isFinite(fix.lng)) {
      const path = deps.cachePath ?? defaultCachePath();
      const persisted = readPersisted(path);
      const label = fix.city ?? fix.region ?? null;
      persisted.ip = { label, lat: fix.lat, lng: fix.lng, countryCode: fix.countryCode ?? null, at: new Date().toISOString() };
      writePersisted(path, persisted);
      return { ...sync, label, lat: fix.lat, lng: fix.lng, countryCode: fix.countryCode ?? sync.countryCode, source: 'ip', needsAsk: false, askPrompt: undefined };
    }
  }
  return sync;
}

/** Record that the operator was asked, so Solomon asks once — not every turn. */
export function markHomeLocationAsked(deps: DeviceLocationDeps = {}): void {
  const path = deps.cachePath ?? defaultCachePath();
  const persisted = readPersisted(path);
  if (!persisted.asked) { persisted.asked = new Date().toISOString(); writePersisted(path, persisted); }
}

/** The operator named where this install is — the top tier from now on. */
export function setOperatorHomeLocation(point: { label: string | null; lat: number; lng: number; countryCode?: string | null }, deps: DeviceLocationDeps = {}): DeviceHomeLocation {
  if (!Number.isFinite(point.lat) || !Number.isFinite(point.lng) || Math.abs(point.lat) > 90 || Math.abs(point.lng) > 180) throw new Error('HOME_LOCATION_INVALID_COORDINATES');
  const path = deps.cachePath ?? defaultCachePath();
  const persisted = readPersisted(path);
  persisted.operator = { label: point.label ? String(point.label).slice(0, 120) : null, lat: point.lat, lng: point.lng, countryCode: point.countryCode ?? null, at: new Date().toISOString() };
  writePersisted(path, persisted);
  return resolveDeviceHomeLocationSync({ ...deps, cachePath: path });
}

/** Clear the explicit operator setting (falls back down the tiers). */
export function clearOperatorHomeLocation(deps: DeviceLocationDeps = {}): void {
  const path = deps.cachePath ?? defaultCachePath();
  const persisted = readPersisted(path);
  delete persisted.operator;
  writePersisted(path, persisted);
}

/** A geolocation fix the OS/browser ALREADY granted (the map passes it through) — tier 2. */
export function rememberOsLocation(point: { label?: string | null; lat: number; lng: number }, deps: DeviceLocationDeps = {}): void {
  if (!Number.isFinite(point.lat) || !Number.isFinite(point.lng)) return;
  const path = deps.cachePath ?? defaultCachePath();
  const persisted = readPersisted(path);
  // Coarsen to ~1 km: a home default never needs a street address.
  persisted.os = { label: point.label ?? persisted.os?.label ?? null, lat: Math.round(point.lat * 100) / 100, lng: Math.round(point.lng * 100) / 100, at: new Date().toISOString() };
  writePersisted(path, persisted);
}

// ── "near me" / unspecified place ───────────────────────────────────────────────────────────────
const NEAR_ME = /\b(?:near\s+(?:me|here|us)|around\s+(?:me|here|us)|close\s+(?:to\s+)?(?:me|here|by)|nearby|my\s+(?:area|city|town|location|neighbou?rhood|place)|where\s+i\s+am|right\s+here|over\s+here)\b/i;
/** True when the text refers to the operator's own location rather than a named place. */
export function isNearMeReference(text: string | null | undefined): boolean { return NEAR_ME.test(String(text ?? '')); }

export type PlaceResolution =
  | { kind: 'named'; place: string }
  | { kind: 'home'; home: DeviceHomeLocation }
  | { kind: 'ask'; home: DeviceHomeLocation; prompt: string };

/**
 * THE PLACE RULE, in one function: a named place ALWAYS wins (anywhere on Earth); no place / "near me"
 * → the device home; home unknown → ask (once).
 */
export function resolvePlaceOrHome(named: string | null | undefined, deps: DeviceLocationDeps = {}): PlaceResolution {
  const place = String(named ?? '').trim();
  if (place && !isNearMeReference(place)) return { kind: 'named', place };
  const home = resolveDeviceHomeLocationSync(deps);
  if (home.lat === null || home.lng === null) return { kind: 'ask', home, prompt: home.askPrompt ?? ASK_HOME_PROMPT };
  return { kind: 'home', home };
}

/** A bounding box of ±halfLatDeg around the home location — for bbox-shaped defaults. */
export function homeBoundingBox(home: Pick<DeviceHomeLocation, 'lat' | 'lng'>, halfLatDeg = 0.26, halfLngDeg = 0.45): { south: number; west: number; north: number; east: number } | null {
  if (home.lat === null || home.lng === null) return null;
  return { south: home.lat - halfLatDeg, west: home.lng - halfLngDeg, north: home.lat + halfLatDeg, east: home.lng + halfLngDeg };
}

// ── Default impure edges (lazy so tests never load the egress stack) ───────────────────────────
async function defaultNetworkAllowed(): Promise<boolean> {
  // The network posture (internet-governance) is loaded lazily: it pulls a large module graph.
  try { const m = await import('./internet-governance.js'); return m.isInternetAccessEnabled(); } catch { return false; }
}
let ipLookupImpl: DeviceLocationDeps['ipLookup'] | null = null;
async function defaultIpLookup() {
  if (!ipLookupImpl) {
    const { resolveIpLocation } = await import('./ip-geolocation.js');
    ipLookupImpl = async () => {
      const fix = await resolveIpLocation({ clientIp: null });
      return fix ? { lat: fix.lat, lng: fix.lng, city: fix.city, region: fix.region } : null;
    };
  }
  return ipLookupImpl();
}

/** Test seam. */
export function __resetDeviceLocationCaches(): void { zoneCache = null; ipLookupImpl = null; }
