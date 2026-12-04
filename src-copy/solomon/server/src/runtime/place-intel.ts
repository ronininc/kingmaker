// PLACE INTEL — the lean, read-only "what is at this place right now" dossier behind the God's Eye
// Ronin Atlas is this program's name on screen and in speech (operator, 2026-10-07); the code keeps the God's Eye identifiers.
// presentation. Replaces the embedded Cesium console as the DEFAULT answer to "show me London":
// that console (an iframe of the upstream God's Eye app) burned GPU on the 8 GB M3 and sat on a
// black screen / blank circle for minutes when its tiles never loaded (observed 2026-09-27).
//
// One call, five independent, bounded steps (each ≤ PLACE_INTEL_STEP_MS, each allowed to fail alone):
//   1. geocode   — ANY input through the search-location resolver (search-location.ts): a place/address
//                  via the SAME governed Nominatim lane God's Eye / device-location use; "lat,lon" directly;
//                  a public IP → coarse IP geolocation (never an address); a private IP → "no public
//                  location"; an email → ONLY its domain (webmail → "carries no location"; a business
//                  domain → the organisation's hosting location, never the person). An explicit input
//                  that cannot be placed is refused honestly — never swapped for the device home.
//                  No input at all → the device home (resolvePlaceOrHome); home unknown → "name a place".
//   2. map       — ONE static PNG of the place: keyless OSM raster tiles (the same tile.openstreetmap.org
//                  path LiveMapReport / OpportunityMapView already draw) fetched through the governed
//                  binary egress lane (fetchPublicBytes), stitched with sharp, cached on disk by extent.
//                  Tiles unavailable → a vector outline of the major roads from Overpass (the God's Eye
//                  roads parser) rendered to PNG. Neither → no map; the dossier still renders.
//   3. cameras   — the God's Eye backend's GLOBAL camera registry, selected spatially per request
//                  (GET :4173/api/cctv/near — every official provider's FULL catalog, no worldwide cap):
//                  nearest first within CAMERA_KM, widened to CAMERA_WIDE_KM (distance shown) when none,
//                  cap 6. Nothing within reach → the honest answer: "no public cameras within X km;
//                  nearest official camera is Y km away (city)" or "no official public camera feed covers
//                  this region"; a provider that failed is NAMED. Each frame is probed once through
//                  /api/cctv/frame so its freshness is KNOWN (upstream snapshot = live — or recent/stale
//                  when the agency's Last-Modified says so —, Street View = reference, synthetic
//                  placeholder = no frame). The app never talks to :4173 — frames are proxied here.
//   4. flights   — OSIRIS live read (readOsirisLiveIntelligence), aircraft within AIR_KM. When OSIRIS
//                  cannot answer (measured 2026-09-27: its global flights payload trips the capability
//                  skill's PROVIDER_RESPONSE_TOO_LARGE cap), the God's Eye ledger's keyless adsb.lol
//                  point query (ODbL) answers through the same provenance-checked seam.
//   5. news      — OSIRIS news + incidents + earthquakes, plus NASA FIRMS fire hotspots (a second OSIRIS
//                  read — one read takes ≤ 3 operations), filtered to distance bands around the place.
//
// Honesty: every item carries `freshness`; nothing simulated is ever marked live (a feed that declares
// itself simulated/synthetic/mock is labelled 'simulated'); the upstream God's Eye traffic layer is
// SIMULATED without a TomTom key, so traffic is omitted and the omission is stated in `notes`.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { platform as osPlatform } from 'node:os';
import { defaultIpGeo, defaultResolveHost, resolveSearchLocation, type IpGeoFix, type SearchInputKind, type SearchPrecision } from './search-location.js';
import { ensureGodsEyeRunning, godsEyeInstalled } from './gods-eye-host.js';
import { isEightGbClass } from './disk-floor-guard.js';
import { getNetworkPolicyMode, outboundChannelApproved } from './network-policy.js';

// ── Contract ─────────────────────────────────────────────────────────────────────────────────────

export const PLACE_INTEL_STEP_MS = 6_000;
export const CAMERA_KM = 5;
/** Widened camera reach when nothing is within CAMERA_KM (the distance is always shown). */
export const CAMERA_WIDE_KM = 25;
export const CAMERA_CAP = 6;
/** Satellite fire hotspots (NASA FIRMS via OSIRIS) are listed within this reach, at most FIRE_CAP. */
export const FIRE_KM = 50;
export const FIRE_CAP = 3;
export const AIR_KM = 30;
export const NEWS_KM = 75;
export const INCIDENT_KM = 150;
export const QUAKE_KM = 300;
export const MAP_SIZE = 768;
export const MAP_RADIUS_KM = 3;

export type PlaceIntelKind = 'camera' | 'aircraft' | 'incident' | 'earthquake' | 'news';
/** live = observed within minutes · recent = hours · stale = older · reference = not a live view
 *  (e.g. Street View) · unverified = time unknown / not confirmed · unavailable = no usable data ·
 *  simulated = the feed says it is simulated (never shown as live). */
export type PlaceIntelFreshness = 'live' | 'recent' | 'stale' | 'reference' | 'unverified' | 'unavailable' | 'simulated';

export interface PlaceIntelItem {
  key: string;
  kind: PlaceIntelKind;
  label: string;
  /** Short colloquial name the operator can say ("northumberland ave", "the aircraft"). */
  spokenHandle: string;
  aliases: string[];
  lat: number | null;
  lon: number | null;
  distanceKm: number | null;
  observedAt: string | null;
  source: string;
  sourceUrl?: string | null;
  /** Same-origin Solomon URL (camera frames are proxied; never the :4173 origin). */
  thumbnailUrl?: string | null;
  freshness: PlaceIntelFreshness;
  detail?: string;
}

export type PlaceIntelStepId = 'geocode' | 'map' | 'cameras' | 'flights' | 'news';
export interface PlaceIntelStep { id: PlaceIntelStepId; label: string; state: 'ok' | 'empty' | 'failed' | 'skipped'; detail: string; ms: number }

export interface PlaceIntelMap {
  imageUrl: string;
  kind: 'osm-raster' | 'osm-vector';
  width: number;
  height: number;
  /** Web-Mercator zoom and the global pixel of the image's top-left corner: project any lat/lon with
   *  worldPixel(lat, lon, zoom) − origin. */
  zoom: number;
  originX: number;
  originY: number;
  bbox: { south: number; west: number; north: number; east: number };
  attribution: string;
  cached: boolean;
}

export interface PlaceIntelPlace {
  query: string;
  label: string;
  lat: number;
  lon: number;
  resolvedBy: 'named' | 'coordinates' | 'home' | 'ip' | 'email-domain' | 'domain';
  /** What kind of input it was and how precise the point is (a coarse IP fix is never an address). */
  inputKind?: SearchInputKind;
  precision?: SearchPrecision | 'home';
  precisionNote?: string;
}

export interface PlaceIntelDossier {
  ok: boolean;
  place: PlaceIntelPlace | null;
  map: PlaceIntelMap | null;
  items: PlaceIntelItem[];
  counts: Record<PlaceIntelKind, number>;
  radii: { cameraKm: number; airKm: number; newsKm: number; incidentKm: number; quakeKm: number };
  caption: string;
  steps: PlaceIntelStep[];
  notes: string[];
  /** The truthful camera answer for this place (radius used, nearest official camera, coverage, failed providers). */
  cameraAnswer?: CameraAnswer;
  generatedAt: string;
  /** Set when ok=false: why (e.g. no place named and the home location is unknown). */
  error?: string;
  prompt?: string;
}

export interface PlaceIntelInput { place?: string | null; lat?: number | null; lon?: number | null; label?: string | null; tenantId?: string }

// ── Pure helpers (tested) ────────────────────────────────────────────────────────────────────────

export function haversineKm(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(bLat - aLat); const dLon = toRad(bLon - aLon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

const round = (n: number, dp: number) => Math.round(n * 10 ** dp) / 10 ** dp;
const finite = (v: unknown): number | null => { const n = typeof v === 'string' && v.trim() === '' ? NaN : Number(v); return Number.isFinite(n) ? n : null; };
const text = (v: unknown, max = 140): string => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

export interface CameraSource { id: string; name: string; city?: string; provider?: string; lat: number; lon: number; feedType?: string; sourceKind?: string; license?: string }

/** What the camera registry knows around a point (GET /api/cctv/near, or computed from a flat list). */
export interface CameraProviderState { id: string; name: string; state: string; count: number; error?: string; coversPoint?: boolean }
export interface CamerasNearResult {
  cameras: unknown[];
  nearest: { id?: string; name: string; city?: string; provider?: string; lat: number; lon: number; distanceKm: number } | null;
  /** null = the registry cannot say (legacy flat list with no coverage metadata). */
  covered: boolean | null;
  providers: CameraProviderState[];
  totalCameras: number;
}
export interface CameraAnswer {
  radiusKm: number;
  widened: boolean;
  found: number;
  nearest: CamerasNearResult['nearest'];
  covered: boolean | null;
  coveringProviders: string[];
  /** Providers whose catalog is not available right now (failed or still loading) — always named. */
  failedProviders: string[];
  /** …of which cover this place (cameras here may be missing). */
  failedCovering: string[];
  statement: string;
}

const NOT_OFFICIAL = /\b(?:demo|sample|pilot|simulat\w*|synthetic|mock|placeholder|fixture|fake)\b/i;
/** A camera the registry itself marks as demo/sample/pilot/synthetic is never presented as a public camera. */
export function isOfficialCamera(raw: unknown): boolean {
  const s = raw as Record<string, unknown> | null;
  if (!s || typeof s !== 'object') return false;
  if (s.official === false) return false;
  return !['sourceKind', 'license', 'provider'].some((k) => typeof s[k] === 'string' && NOT_OFFICIAL.test(s[k] as string));
}

/** The same answer /api/cctv/near gives, computed from a flat camera list (older backend, tests). */
export function camerasNearFromSources(sources: unknown[], lat: number, lon: number, maxKm = CAMERA_WIDE_KM): CamerasNearResult {
  let nearest: CamerasNearResult['nearest'] = null;
  let total = 0;
  for (const raw of sources) {
    const s = raw as Record<string, unknown>;
    const cLat = finite(s?.lat ?? s?.latitude); const cLon = finite(s?.lon ?? s?.lng ?? s?.longitude);
    if (cLat === null || cLon === null || !isOfficialCamera(s)) continue;
    total += 1;
    const d = haversineKm(lat, lon, cLat, cLon);
    if (!nearest || d < nearest.distanceKm) nearest = { id: text(s.id, 120), name: text(s.name, 120) || text(s.id, 120), city: text(s.city, 60) || undefined, provider: text(s.provider, 80) || undefined, lat: cLat, lon: cLon, distanceKm: round(d, 1) };
  }
  return { cameras: nearestCameras(sources.filter(isOfficialCamera), lat, lon, { maxKm, cap: 50 }), nearest, covered: null, providers: [], totalCameras: total };
}

const kmText = (km: number) => (km < 10 ? `${round(km, 1)}` : Math.round(km).toLocaleString('en-US'));
/** The one-line truthful camera statement (also the caption's camera clause). */
export function cameraStatement(a: Omit<CameraAnswer, 'statement'>, nearKm = CAMERA_KM, wideKm = CAMERA_WIDE_KM): string {
  const where = (n: NonNullable<CameraAnswer['nearest']>) => [n.city, n.provider].filter(Boolean).join(', ') || n.name;
  const nearestClause = a.nearest ? `nearest official camera is ${kmText(a.nearest.distanceKm)} km away (${where(a.nearest)})` : '';
  if (a.found && !a.widened) return `${plural(a.found, 'camera')} within ${nearKm} km`;
  if (a.found) return `no public cameras within ${nearKm} km; ${plural(a.found, 'camera')} within ${wideKm} km (nearest ${kmText(a.nearest?.distanceKm ?? 0)} km)`;
  if (a.failedCovering.length) return `${a.failedCovering.join(' and ')} camera feed unavailable — cameras here unknown${nearestClause ? `; ${nearestClause}` : ''}`;
  if (a.covered === false || (a.covered === null && !a.nearest)) return `no official public camera feed covers this region${nearestClause ? `; ${nearestClause}` : ''}`;
  return `no public cameras within ${wideKm} km${nearestClause ? `; ${nearestClause}` : ''}`;
}

/** Cameras within maxKm of the place, nearest first, capped. A camera with no coordinates is never
 *  "near" anything — it is dropped, not guessed. */
export function nearestCameras(sources: unknown[], lat: number, lon: number, opts: { maxKm?: number; cap?: number } = {}): Array<CameraSource & { distanceKm: number }> {
  const maxKm = opts.maxKm ?? CAMERA_KM; const cap = opts.cap ?? CAMERA_CAP;
  const out: Array<CameraSource & { distanceKm: number }> = [];
  for (const raw of sources) {
    const s = raw as Record<string, unknown>;
    const cLat = finite(s?.lat ?? s?.latitude); const cLon = finite(s?.lon ?? s?.lng ?? s?.longitude);
    const id = text(s?.id, 120);
    if (cLat === null || cLon === null || !id) continue;
    const distanceKm = haversineKm(lat, lon, cLat, cLon);
    if (distanceKm > maxKm) continue;
    out.push({ id, name: text(s.name, 120) || id, city: text(s.city, 60) || undefined, provider: text(s.provider, 80) || undefined, lat: cLat, lon: cLon,
      feedType: text(s.feedType, 20) || undefined, sourceKind: text(s.sourceKind, 40) || undefined, license: text(s.license, 80) || undefined, distanceKm });
  }
  return out.sort((a, b) => a.distanceKm - b.distanceKm).slice(0, cap);
}

const STREET_ABBR: Record<string, string> = { st: 'street', rd: 'road', ave: 'avenue', av: 'avenue', blvd: 'boulevard', emb: 'embankment', ln: 'lane', hwy: 'highway', pl: 'place', sq: 'square', br: 'bridge', dr: 'drive' };
const HANDLE_STOP = new Set('the a an and of at on in to by jct junction nb sb eb wb northbound southbound eastbound westbound'.split(' '));

/** The colloquial spoken name of a camera: its first named street ("Northumberland Ave/Victoria Emb"
 *  → "northumberland avenue"), with the cross street and "<street> camera" as aliases. */
export function cameraHandles(name: string, index: number): { handle: string; aliases: string[] } {
  const parts = String(name || '').split(/\s*(?:\/|&|\bat\b|@|\s-\s|,)\s*/i).map((p) => p.trim()).filter(Boolean);
  const say = (p: string) => p.toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').split(/\s+/).filter(Boolean)
    .map((w) => STREET_ABBR[w] ?? w).filter((w) => !HANDLE_STOP.has(w)).join(' ').trim();
  const spoken = parts.map(say).filter(Boolean);
  const handle = spoken[0] || `camera ${index + 1}`;
  const aliases = new Set<string>([`camera ${index + 1}`, ...spoken.slice(1)]);
  const firstWord = handle.split(' ')[0];
  if (firstWord && !/^camera$/.test(firstWord)) aliases.add(`${firstWord} camera`);
  if (spoken.length > 1) aliases.add(spoken.join(' and '));
  aliases.delete(handle);
  return { handle, aliases: [...aliases] };
}

/** Freshness of a moment-in-time observation by its age. */
export function freshnessByAge(observedAt: string | null, now: number, bands: { liveMs: number; recentMs: number } = { liveMs: 5 * 60_000, recentMs: 60 * 60_000 }): PlaceIntelFreshness {
  const t = observedAt ? Date.parse(observedAt) : NaN;
  if (!Number.isFinite(t)) return 'unverified';
  const age = now - t;
  if (age <= bands.liveMs) return 'live';
  if (age <= bands.recentMs) return 'recent';
  return 'stale';
}

const SIMULATED = /\b(?:simulat\w*|synthetic|mock|demo|fixture|fake|placeholder)\b/i;
/** A feed that DECLARES itself simulated (a flag, or a mode/source/provider string saying so). */
export function declaresSimulated(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  if (v.simulated === true || v.synthetic === true || v.isSimulated === true || v.mock === true) return true;
  return ['mode', 'source', 'provider', 'dataSource', 'data_source', 'status'].some((k) => typeof v[k] === 'string' && SIMULATED.test(v[k] as string));
}

// Web Mercator (the OSM tile grid).
export function worldPixel(lat: number, lon: number, zoom: number): { x: number; y: number } {
  const scale = 256 * 2 ** zoom;
  const clamped = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const s = Math.sin((clamped * Math.PI) / 180);
  return { x: ((lon + 180) / 360) * scale, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * scale };
}
export function pixelToLatLon(x: number, y: number, zoom: number): { lat: number; lon: number } {
  const scale = 256 * 2 ** zoom;
  const lon = (x / scale) * 360 - 180;
  const n = Math.PI - (2 * Math.PI * y) / scale;
  return { lat: (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n))), lon };
}
/** The zoom whose MAP_SIZE-px image spans ~2×radiusKm across at this latitude. */
export function chooseZoom(lat: number, radiusKm = MAP_RADIUS_KM, size = MAP_SIZE): number {
  const metresPerPx = (radiusKm * 2000) / size;
  const z = Math.floor(Math.log2((156543.03392 * Math.cos((lat * Math.PI) / 180)) / metresPerPx));
  return Math.max(3, Math.min(17, z));
}
export function mapExtent(lat: number, lon: number, radiusKm = MAP_RADIUS_KM, size = MAP_SIZE) {
  const zoom = chooseZoom(lat, radiusKm, size);
  const c = worldPixel(lat, lon, zoom);
  const originX = Math.round(c.x - size / 2); const originY = Math.round(c.y - size / 2);
  const nw = pixelToLatLon(originX, originY, zoom); const se = pixelToLatLon(originX + size, originY + size, zoom);
  return { zoom, originX, originY, width: size, height: size, bbox: { south: se.lat, west: nw.lon, north: nw.lat, east: se.lon } };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** "4 cameras within 5 km, 12 aircraft within 30 km, no incidents" — failed sources are named. */
export function composeCaption(input: { place: string; counts: Record<PlaceIntelKind, number>; steps: PlaceIntelStep[]; radii: PlaceIntelDossier['radii']; cameraAnswer?: CameraAnswer }): string {
  const failed = new Set(input.steps.filter((s) => s.state === 'failed' || s.state === 'skipped').map((s) => s.id));
  const { counts: c, radii: r } = input;
  const parts: string[] = [];
  parts.push(failed.has('cameras') ? 'cameras unavailable' : input.cameraAnswer ? input.cameraAnswer.statement : c.camera ? `${plural(c.camera, 'camera')} within ${r.cameraKm} km` : `no public cameras within ${r.cameraKm} km`);
  parts.push(failed.has('flights') ? 'aircraft feed unavailable' : c.aircraft ? `${c.aircraft} aircraft within ${r.airKm} km` : `no aircraft reported within ${r.airKm} km`);
  if (failed.has('news')) parts.push('news and incidents unavailable');
  else {
    parts.push(c.incident ? plural(c.incident, 'incident') : 'no incidents');
    if (c.earthquake) parts.push(plural(c.earthquake, 'earthquake'));
    if (c.news) parts.push(`${plural(c.news, 'news item')} nearby`);
  }
  return `${input.place}: ${parts.join(', ')}.`;
}

// ── Bounded step runner ──────────────────────────────────────────────────────────────────────────

export async function bounded<T>(work: () => Promise<T>, ms = PLACE_INTEL_STEP_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`TIMEOUT_${Math.round(ms / 1000)}S`)), ms); });
  try { return await Promise.race([work(), deadline]); } finally { clearTimeout(timer); }
}

// ── Dependencies (injectable; defaults are the governed/real edges) ──────────────────────────────

export interface GeocodeHit { label: string; lat: number; lon: number }
export interface FrameProbe { ok: boolean; source: 'upstream-image' | 'streetview' | 'synthetic' | 'unknown'; contentType?: string; bytes?: Buffer; error?: string; /** when the agency says the frame was taken (Last-Modified) */ observedAt?: string | null }
export interface OsirisRaw { operation: string; response: unknown; fetchedAt: string; asOf: string | null }
export interface OsirisReadOutcome { raws: OsirisRaw[]; views: Array<{ operation: string; label: string; lat: number | null; lng: number | null; observedAt: string; itemTime?: string | null; sourceUrl: string; liveUrl: string | null }>; failures: string[] }

export interface PlaceIntelDeps {
  geocode: (place: string) => Promise<GeocodeHit | null>;
  /** Coarse geolocation of a PUBLIC ip (search-location never passes a private one). */
  ipGeo: (ip: string) => Promise<IpGeoFix | null>;
  /** DNS A/AAAA records of a domain (email/business-domain inputs). */
  resolveHost: (domain: string) => Promise<string[]>;
  home: () => { kind: 'home'; label: string | null; lat: number; lon: number } | { kind: 'ask'; prompt: string };
  cameraSources: () => Promise<unknown[]>;
  /** Spatial registry query (GET :4173/api/cctv/near). When only `cameraSources` is injected, the same
   *  answer is computed locally from that flat list. */
  camerasNear: (lat: number, lon: number, km: number) => Promise<CamerasNearResult>;
  probeFrame: (id: string) => Promise<FrameProbe>;
  renderMap: (lat: number, lon: number) => Promise<PlaceIntelMap>;
  readOsiris: (tenantId: string, operations: string[]) => Promise<OsirisReadOutcome>;
  /** Aircraft near a point from a keyless point feed (adsb.lol) — the fallback when OSIRIS has none. */
  aircraftDirect: (lat: number, lon: number, now: number) => Promise<PlaceIntelItem[]>;
  /** OSIRIS news parser (osiris-news-parser.parseOsirisNewsItems); absent → news rows are skipped. */
  parseNews?: NewsParser;
  now: () => number;
}
export type NewsParser = (value: unknown) => Array<{ title: string; url?: string | null; lat?: number; lng?: number; source?: string | null; publishedAt?: string | null; time?: string | null }>;

// ── Orchestrator ─────────────────────────────────────────────────────────────────────────────────

function emptyCounts(): Record<PlaceIntelKind, number> { return { camera: 0, aircraft: 0, incident: 0, earthquake: 0, news: 0 }; }
const RADII = { cameraKm: CAMERA_KM, airKm: AIR_KM, newsKm: NEWS_KM, incidentKm: INCIDENT_KM, quakeKm: QUAKE_KM };

async function timed<T>(fn: () => Promise<T>): Promise<{ value?: T; error?: string; ms: number }> {
  const started = Date.now();
  try { return { value: await bounded(fn), ms: Date.now() - started }; }
  catch (error) { return { error: error instanceof Error ? error.message : String(error), ms: Date.now() - started }; }
}

export async function buildPlaceIntel(input: PlaceIntelInput, deps: Partial<PlaceIntelDeps> = {}): Promise<PlaceIntelDossier> {
  const d: PlaceIntelDeps = { ...defaultDeps(), ...deps };
  // A caller that injects only a flat camera list gets the same spatial answer computed locally.
  if (deps.cameraSources && !deps.camerasNear) { const list = deps.cameraSources; d.camerasNear = async (la, lo, km) => camerasNearFromSources(await list(), la, lo, km); }
  const tenantId = input.tenantId || 'primary';
  const steps: PlaceIntelStep[] = [];
  const notes: string[] = [];
  const generatedAt = new Date(d.now()).toISOString();

  // 1. geocode — a named place ALWAYS wins; coordinates next; else the device home; else ask.
  let place: PlaceIntelPlace | null = null;
  const named = text(input.place, 160);
  const lat0 = finite(input.lat); const lon0 = finite(input.lon);
  let refusal: { error: string; caption: string } | null = null;
  if (named && !/^(?:here|near me|around me|my (?:area|location|city))$/i.test(named)) {
    const g = await timed(() => resolveSearchLocation(named, { geocode: d.geocode, ipGeo: d.ipGeo, resolveHost: d.resolveHost }));
    const hit = g.value?.ok ? g.value : null;
    if (hit) {
      place = { query: named, label: hit.label, lat: hit.lat, lon: hit.lon, resolvedBy: hit.resolvedBy, inputKind: hit.kind, precision: hit.precision, precisionNote: hit.precisionNote };
      if (hit.precision !== 'place' && hit.precision !== 'exact-point') notes.push(hit.precisionNote);
    } else if (g.value && !g.value.ok) {
      refusal = { error: g.value.error, caption: g.value.message };
    }
    steps.push({ id: 'geocode', label: 'Geocoded', state: hit ? 'ok' : 'failed', ms: g.ms,
      detail: hit ? `${hit.label} · ${round(hit.lat, 4)}, ${round(hit.lon, 4)} (${hit.source}${hit.precision === 'place' ? '' : ` · ${hit.precision}`})` : g.error ? `geocoder: ${g.error}` : refusal ? refusal.caption : `OpenStreetMap could not locate "${named}"` });
  } else if (lat0 !== null && lon0 !== null && Math.abs(lat0) <= 90 && Math.abs(lon0) <= 180) {
    place = { query: `${lat0},${lon0}`, label: text(input.label, 80) || `${round(lat0, 4)}, ${round(lon0, 4)}`, lat: lat0, lon: lon0, resolvedBy: 'coordinates' };
    steps.push({ id: 'geocode', label: 'Geocoded', state: 'ok', detail: 'coordinates given', ms: 0 });
  } else {
    const home = d.home();
    if (home.kind === 'home') {
      place = { query: 'home', label: home.label || `${round(home.lat, 4)}, ${round(home.lon, 4)}`, lat: home.lat, lon: home.lon, resolvedBy: 'home' };
      steps.push({ id: 'geocode', label: 'Geocoded', state: 'ok', detail: `no place named — using this device's home location (${place.label})`, ms: 0 });
    } else {
      steps.push({ id: 'geocode', label: 'Geocoded', state: 'failed', detail: 'no place named and this device has no home location yet', ms: 0 });
      for (const id of ['map', 'cameras', 'flights', 'news'] as const) steps.push({ id, label: STEP_LABEL[id], state: 'skipped', detail: 'needs a place', ms: 0 });
      return { ok: false, place: null, map: null, items: [], counts: emptyCounts(), radii: RADII, steps, notes, generatedAt,
        caption: 'Name a place and I will show what is there right now.', error: 'PLACE_REQUIRED', prompt: home.prompt };
    }
  }
  if (!place) {
    for (const id of ['map', 'cameras', 'flights', 'news'] as const) steps.push({ id, label: STEP_LABEL[id], state: 'skipped', detail: 'the place could not be located', ms: 0 });
    return { ok: false, place: null, map: null, items: [], counts: emptyCounts(), radii: RADII, steps, notes, generatedAt,
      caption: refusal?.caption ?? `I couldn't place "${named}". Try a fuller name (city, country), coordinates, or an address.`, error: refusal?.error ?? 'PLACE_NOT_FOUND' };
  }
  const { lat, lon } = place;

  // 2–5 in parallel, each bounded and independent.
  const [mapR, camR, airR, newsR] = await Promise.all([
    timed(() => d.renderMap(lat, lon)),
    timed(async () => {
      const stepStarted = Date.now();
      const reg = await d.camerasNear(lat, lon, CAMERA_WIDE_KM);
      const official = reg.cameras.filter(isOfficialCamera);
      let radiusKm = CAMERA_KM;
      let near = nearestCameras(official, lat, lon, { maxKm: CAMERA_KM });
      if (!near.length) { near = nearestCameras(official, lat, lon, { maxKm: CAMERA_WIDE_KM }); if (near.length) radiusKm = CAMERA_WIDE_KM; }
      // Frame probes share what is left of the step's bound, so the step always answers in time.
      const budget = Math.max(500, PLACE_INTEL_STEP_MS - (Date.now() - stepStarted) - 400);
      const probes = await Promise.all(near.map((cam) => bounded(() => d.probeFrame(cam.id), budget).catch((error): FrameProbe => ({ ok: false, source: 'unknown', error: String(error?.message ?? error) }))));
      return { rows: near.map((cam, index) => ({ cam, probe: probes[index] })), reg, radiusKm };
    }),
    timed(async () => {
      let osiris: OsirisReadOutcome | null = null; let osirisError = '';
      try { osiris = await bounded(() => d.readOsiris(tenantId, ['flights']), 3_500); } catch (error) { osirisError = error instanceof Error ? error.message : String(error); }
      if (osiris && (osiris.raws.some((r) => r.operation === 'flights') || osiris.views.some((v) => v.operation === 'flights'))) {
        return { via: 'OSIRIS ADS-B', items: aircraftNear(osiris, lat, lon, d.now()), capped: !osiris.raws.length, osirisError: '' };
      }
      const why = osirisError || osiris?.failures.join('; ') || 'no flights returned';
      try { return { via: 'adsb.lol', items: await d.aircraftDirect(lat, lon, d.now()), capped: false, osirisError: why }; }
      catch (error) { throw new Error(`OSIRIS: ${why}; adsb.lol: ${error instanceof Error ? error.message : String(error)}`); }
    }),
    timed(async (): Promise<OsirisReadOutcome> => {
      // Global feeds are ALWAYS attempted for any place on Earth: news/incidents/quakes and fire hotspots.
      const [main, fires] = await Promise.allSettled([d.readOsiris(tenantId, ['news', 'global-incidents', 'earthquakes']), d.readOsiris(tenantId, ['fires'])]);
      if (main.status === 'rejected' && fires.status === 'rejected') throw main.reason;
      const ok = [main, fires].filter((r): r is PromiseFulfilledResult<OsirisReadOutcome> => r.status === 'fulfilled').map((r) => r.value);
      const failures = ok.flatMap((o) => o.failures);
      if (main.status === 'rejected') failures.push(`news: ${main.reason instanceof Error ? main.reason.message : String(main.reason)}`);
      if (fires.status === 'rejected') failures.push(`fires: ${fires.reason instanceof Error ? fires.reason.message : String(fires.reason)}`);
      return { raws: ok.flatMap((o) => o.raws), views: ok.flatMap((o) => o.views), failures };
    }),
  ]);

  const items: PlaceIntelItem[] = [];
  const now = d.now();
  const nowIso = new Date(now).toISOString();

  // map
  const map = mapR.value ?? null;
  steps.push({ id: 'map', label: STEP_LABEL.map, state: map ? 'ok' : 'failed', ms: mapR.ms,
    detail: map ? `${map.kind === 'osm-raster' ? 'OpenStreetMap tiles' : 'OpenStreetMap road outline'} · zoom ${map.zoom}${map.cached ? ' · cached' : ''}` : `no map image (${mapR.error ?? 'unavailable'}) — findings still listed`, });

  // cameras
  let cameraAnswer: CameraAnswer | undefined;
  if (camR.value) {
    const { rows, reg, radiusKm } = camR.value;
    rows.forEach(({ cam, probe }, index) => {
      const { handle, aliases } = cameraHandles(cam.name, index);
      const frameOk = probe.ok && (probe.source === 'upstream-image' || probe.source === 'streetview');
      // An upstream snapshot is live unless the agency's own timestamp says the frame is older.
      const snapshotFreshness: PlaceIntelFreshness = probe.observedAt ? freshnessByAge(probe.observedAt, now, { liveMs: 15 * 60_000, recentMs: 2 * 60 * 60_000 }) : 'live';
      const freshness: PlaceIntelFreshness = !probe.ok
        ? (probe.source === 'synthetic' ? 'unavailable' : 'unverified')
        : probe.source === 'upstream-image' ? snapshotFreshness : probe.source === 'streetview' ? 'reference' : probe.source === 'synthetic' ? 'unavailable' : 'unverified';
      items.push({
        key: `camera:${cam.id}`, kind: 'camera', label: cam.name, spokenHandle: handle, aliases,
        lat: cam.lat, lon: cam.lon, distanceKm: round(cam.distanceKm, 2),
        observedAt: probe.ok ? (probe.source === 'upstream-image' && probe.observedAt ? probe.observedAt : nowIso) : null,
        source: [cam.provider, cam.license].filter(Boolean).join(' · ') || 'Ronin Atlas camera registry',
        thumbnailUrl: frameOk || freshness === 'unverified' ? `/api/place-intel/camera-frame/${encodeURIComponent(cam.id)}` : null,
        freshness,
        detail: freshness === 'live' ? 'latest upstream snapshot' : freshness === 'recent' || freshness === 'stale' ? `agency frame last updated ${probe.observedAt} — not current` : freshness === 'reference' ? 'Street View still — NOT a live view' : freshness === 'unavailable' ? 'camera offline — no real frame (placeholder refused)' : `frame not confirmed${probe.error ? ` (${probe.error})` : ''}`,
      });
    });
    const n = rows.length;
    const live = items.filter((i) => i.kind === 'camera' && i.freshness === 'live').length;
    // A feed whose official API needs a developer key that is not set is as missing as a failed one.
    const down = reg.providers.filter((p) => p.state === 'failed' || p.state === 'loading' || p.state === 'idle' || p.state === 'needs-key');
    const nearestOk = reg.nearest && !NOT_OFFICIAL.test(`${reg.nearest.provider ?? ''}`) ? reg.nearest : null;
    const base: Omit<CameraAnswer, 'statement'> = {
      radiusKm, widened: radiusKm !== CAMERA_KM, found: n, nearest: nearestOk, covered: reg.covered,
      coveringProviders: reg.providers.filter((p) => p.coversPoint).map((p) => p.name),
      failedProviders: down.map((p) => `${p.name}${p.state === 'loading' || p.state === 'idle' ? ' (still loading)' : p.error ? ` (${p.error})` : p.state === 'needs-key' ? ' (needs an API key)' : ''}`),
      failedCovering: down.filter((p) => p.coversPoint).map((p) => p.name),
    };
    cameraAnswer = { ...base, statement: cameraStatement(base) };
    const coverageNote = reg.providers.length ? ` · ${reg.providers.length - down.length}/${reg.providers.length} official feeds (${reg.totalCameras.toLocaleString('en-US')} cameras)` : '';
    steps.push({ id: 'cameras', label: STEP_LABEL.cameras, state: n ? 'ok' : 'empty', ms: camR.ms,
      detail: `${n ? `${n} within ${radiusKm} km · ${live} with a live frame` : cameraAnswer.statement}${coverageNote}${down.length ? ` · unavailable: ${down.map((p) => p.name).join(', ')}` : ''}` });
    if (down.length) notes.push(`Camera feeds not available right now: ${cameraAnswer.failedProviders.join('; ')}.${cameraAnswer.failedCovering.length ? ' Cameras at this place may be missing because of it.' : ''}`);
    if (n && cameraAnswer.widened) notes.push(`No public camera within ${CAMERA_KM} km — the nearest ones within ${CAMERA_WIDE_KM} km are shown with their distance.`);
  } else {
    steps.push({ id: 'cameras', label: STEP_LABEL.cameras, state: 'failed', ms: camR.ms, detail: `Ronin Atlas camera registry unavailable (${camR.error})` });
  }

  // flights
  if (airR.value) {
    const aircraft = airR.value.items;
    items.push(...aircraft);
    steps.push({ id: 'flights', label: STEP_LABEL.flights, state: aircraft.length ? 'ok' : 'empty', ms: airR.ms,
      detail: `${aircraft.length ? `${aircraft.length} airborne` : 'none airborne'} within ${AIR_KM} km (${airR.value.via})${airR.value.osirisError ? ` · OSIRIS: ${airR.value.osirisError}` : ''}` });
    if (airR.value.capped) notes.push('Aircraft come from a cached OSIRIS read of at most 12 positions — the count may be low.');
  } else {
    steps.push({ id: 'flights', label: STEP_LABEL.flights, state: 'failed', ms: airR.ms, detail: `aircraft unavailable (${airR.error ?? 'no data'})` });
  }

  // news / incidents / quakes
  if (newsR.value && (newsR.value.raws.length || newsR.value.views.length)) {
    const found = eventsNear(newsR.value, place, now, d.parseNews);
    items.push(...found);
    const failures = newsR.value.failures;
    steps.push({ id: 'news', label: STEP_LABEL.news, state: found.length ? 'ok' : 'empty', ms: newsR.ms,
      detail: `${found.filter((i) => i.kind === 'news').length} news · ${found.filter((i) => i.kind === 'incident' && !i.key.startsWith('incident:fire')).length} incidents · ${found.filter((i) => i.key.startsWith('incident:fire')).length} fire hotspots · ${found.filter((i) => i.kind === 'earthquake').length} quakes${failures.length ? ` · partial: ${failures.join('; ')}` : ''}` });
  } else {
    steps.push({ id: 'news', label: STEP_LABEL.news, state: 'failed', ms: newsR.ms, detail: `OSIRIS news/incidents unavailable (${newsR.error ?? newsR.value?.failures.join('; ') ?? 'no data'})` });
  }

  notes.push('Traffic omitted (the Ronin Atlas traffic layer is SIMULATED without a TomTom key).');
  if (items.some((i) => i.freshness === 'simulated')) notes.push('Some items come from a feed that declares itself simulated — they are labelled SIMULATED, not live.');

  const counts = emptyCounts();
  for (const item of items) counts[item.kind] += 1;
  const radii = { ...RADII, cameraKm: cameraAnswer?.radiusKm ?? CAMERA_KM };
  const caption = composeCaption({ place: place.label, counts, steps, radii, cameraAnswer });
  return { ok: true, place, map, items, counts, radii, caption, steps, notes, ...(cameraAnswer ? { cameraAnswer } : {}), generatedAt };
}

const STEP_LABEL: Record<PlaceIntelStepId, string> = { geocode: 'Geocoded', map: 'Map', cameras: 'Cameras', flights: 'Flights', news: 'News' };

function isoFromAny(v: unknown): string | null {
  if (typeof v === 'number' && Number.isFinite(v)) return new Date(v > 1e12 ? v : v * 1000).toISOString();
  if (typeof v === 'string' && v.trim()) { const t = Date.parse(v); return Number.isFinite(t) ? new Date(t).toISOString() : null; }
  return null;
}
function rowsOf(value: unknown, key: string): Record<string, unknown>[] {
  const c = (value as Record<string, unknown> | null)?.[key];
  return Array.isArray(c) ? (c as Record<string, unknown>[]) : [];
}

export function aircraftNear(outcome: OsirisReadOutcome, lat: number, lon: number, now: number): PlaceIntelItem[] {
  const out: PlaceIntelItem[] = [];
  const raw = outcome.raws.find((r) => r.operation === 'flights');
  if (raw) {
    const feedSimulated = declaresSimulated(raw.response);
    const asOf = raw.asOf ?? raw.fetchedAt;
    for (const f of rowsOf(raw.response, 'commercial_flights')) {
      const fLat = finite(f.lat ?? f.latitude); const fLon = finite(f.lng ?? f.lon ?? f.longitude);
      if (fLat === null || fLon === null) continue;
      const distanceKm = haversineKm(lat, lon, fLat, fLon);
      if (distanceKm > AIR_KM) continue;
      const id = text(f.callsign || f.registration || f.icao24, 20) || `aircraft ${out.length + 1}`;
      const alt = finite(f.altitude ?? f.alt ?? f.baro_altitude ?? f.alt_baro);
      const seen = isoFromAny(f.timestamp ?? f.last_seen ?? f.seen) ?? asOf;
      out.push({
        key: `aircraft:${id.toLowerCase()}:${out.length}`, kind: 'aircraft', label: `${id} · ${text(f.model || f.category, 30) || 'aircraft'}`,
        spokenHandle: id.toLowerCase(), aliases: [], lat: fLat, lon: fLon, distanceKm: round(distanceKm, 1), observedAt: seen,
        source: 'OSIRIS flight tracking (ADS-B)', sourceUrl: null,
        freshness: feedSimulated || declaresSimulated(f) ? 'simulated' : freshnessByAge(seen, now),
        detail: alt !== null ? `altitude ${Math.round(alt).toLocaleString('en-US')}` : undefined,
      });
    }
  } else {
    for (const v of outcome.views.filter((x) => x.operation === 'flights')) {
      if (v.lat === null || v.lng === null) continue;
      const distanceKm = haversineKm(lat, lon, v.lat, v.lng);
      if (distanceKm > AIR_KM) continue;
      out.push({ key: `aircraft:${out.length}`, kind: 'aircraft', label: v.label, spokenHandle: v.label.split(' · ')[0].toLowerCase(), aliases: [],
        lat: v.lat, lon: v.lng, distanceKm: round(distanceKm, 1), observedAt: v.observedAt, source: 'OSIRIS flight tracking (ADS-B, cached)', freshness: freshnessByAge(v.observedAt, now) });
    }
  }
  return out.sort((a, b) => (a.distanceKm ?? 0) - (b.distanceKm ?? 0));
}

/** adsb.lol /v2/point response → airborne aircraft items (ground traffic is not "overhead"). */
export function aircraftFromAdsbPoint(json: unknown, lat: number, lon: number, now: number): PlaceIntelItem[] {
  const body = (json ?? {}) as Record<string, unknown>;
  const feedNow = finite(body.now) ?? now;
  const simulated = declaresSimulated(body);
  const out: PlaceIntelItem[] = [];
  for (const a of rowsOf(body, 'ac')) {
    const aLat = finite(a.lat); const aLon = finite(a.lon);
    if (aLat === null || aLon === null || a.alt_baro === 'ground') continue;
    const distanceKm = haversineKm(lat, lon, aLat, aLon);
    if (distanceKm > AIR_KM) continue;
    const call = text(a.flight, 12) || text(a.r, 12) || text(a.hex, 8) || 'aircraft';
    const seen = finite(a.seen_pos ?? a.seen);
    const observedAt = seen === null ? null : new Date(feedNow - seen * 1000).toISOString();
    const alt = finite(a.alt_baro ?? a.alt_geom);
    out.push({ key: `aircraft:${text(a.hex, 8) || call.toLowerCase()}`, kind: 'aircraft', label: `${call} · ${text(a.t, 12) || 'aircraft'}`,
      spokenHandle: call.toLowerCase(), aliases: text(a.r, 12) ? [text(a.r, 12).toLowerCase()] : [], lat: aLat, lon: aLon, distanceKm: round(distanceKm, 1), observedAt,
      source: 'adsb.lol contributors (ODbL) — ADS-B', sourceUrl: text(a.hex, 8) ? `https://globe.adsb.lol/?icao=${text(a.hex, 8)}` : null,
      freshness: simulated || declaresSimulated(a) ? 'simulated' : freshnessByAge(observedAt, now), detail: alt !== null ? `${Math.round(alt).toLocaleString('en-US')} ft` : undefined });
  }
  return out.sort((a, b) => (a.distanceKm ?? 0) - (b.distanceKm ?? 0)).slice(0, 40);
}

async function defaultAircraftDirect(lat: number, lon: number, now: number): Promise<PlaceIntelItem[]> {
  const { fetchGovernedGeospatial } = await import('./gods-eye-geospatial-fetch.js');
  const nm = Math.ceil(AIR_KM / 1.852);
  const out = await fetchGovernedGeospatial({ sourceId: 'adsb-lol', url: `https://api.adsb.lol/v2/point/${round(lat, 4)}/${round(lon, 4)}/${nm}`, reason: 'place intel aircraft overhead' });
  if (!out.ok) throw new Error(`${out.code}: ${out.reason}`.slice(0, 160));
  return aircraftFromAdsbPoint(out.json, lat, lon, now);
}

export function eventsNear(outcome: OsirisReadOutcome, place: Pick<PlaceIntelPlace, 'lat' | 'lon' | 'label'>, now: number, parseNews?: NewsParser): PlaceIntelItem[] {
  const out: PlaceIntelItem[] = [];
  const eventFreshness = (t: string | null, simulated: boolean): PlaceIntelFreshness => simulated ? 'simulated' : freshnessByAge(t, now, { liveMs: 60 * 60_000, recentMs: 48 * 60 * 60_000 });
  const placeWord = place.label.split(',')[0].trim().toLowerCase();
  const push = (kind: PlaceIntelKind, label: string, eLat: number | null, eLon: number | null, maxKm: number, time: string | null, source: string, url: string | null, simulated: boolean, mention = false) => {
    let distanceKm: number | null = null;
    if (eLat !== null && eLon !== null) { distanceKm = haversineKm(place.lat, place.lon, eLat, eLon); if (distanceKm > maxKm) return; }
    else if (!mention) return;
    const n = out.filter((i) => i.kind === kind).length;
    out.push({ key: `${kind}:${n}:${label.slice(0, 24).toLowerCase()}`, kind, label, spokenHandle: `${kind === 'news' ? 'news' : kind} ${n + 1}`, aliases: [],
      lat: eLat, lon: eLon, distanceKm: distanceKm === null ? null : round(distanceKm, 1), observedAt: time, source, sourceUrl: url,
      freshness: eventFreshness(time, simulated), detail: mention && distanceKm === null ? `mentions ${place.label.split(',')[0]} (not geotagged)` : undefined });
  };
  for (const raw of outcome.raws) {
    const sim = declaresSimulated(raw.response);
    if (raw.operation === 'earthquakes') for (const q of rowsOf(raw.response, 'earthquakes')) {
      const m = finite(q.magnitude);
      push('earthquake', `${m !== null ? `M${m.toFixed(1)} ` : ''}${text(q.place, 90) || 'earthquake'}`, finite(q.lat ?? q.latitude), finite(q.lng ?? q.lon ?? q.longitude), QUAKE_KM, isoFromAny(q.time), 'USGS via OSIRIS', typeof q.url === 'string' ? q.url : null, sim || declaresSimulated(q));
    }
    if (raw.operation === 'fires') {
      let fires = 0;
      const rowsNear = rowsOf(raw.response, 'fires')
        .map((f) => ({ f, fLat: finite(f.lat ?? f.latitude), fLon: finite(f.lng ?? f.lon ?? f.longitude) }))
        .filter((r) => r.fLat !== null && r.fLon !== null && haversineKm(place.lat, place.lon, r.fLat!, r.fLon!) <= FIRE_KM)
        .sort((a, b) => haversineKm(place.lat, place.lon, a.fLat!, a.fLon!) - haversineKm(place.lat, place.lon, b.fLat!, b.fLon!));
      for (const { f, fLat, fLon } of rowsNear) {
        if (fires >= FIRE_CAP) break;
        fires += 1;
        const frp = finite(f.frp);
        const hhmm = text(f.time, 8).replace(/\D/g, '').padStart(4, '0');
        const when = isoFromAny(text(f.date, 12) && /^\d{4}$/.test(hhmm) ? `${text(f.date, 12)}T${hhmm.slice(0, 2)}:${hhmm.slice(2)}:00Z` : f.date);
        const before = out.length;
        push('incident', `Active fire hotspot (satellite, unverified)${frp !== null ? ` · FRP ${frp}` : ''}`, fLat, fLon, FIRE_KM, when, 'NASA FIRMS via OSIRIS', null, sim || declaresSimulated(f));
        if (out.length > before) out[out.length - 1].key = `incident:fire:${fires}:${round(fLat!, 3)},${round(fLon!, 3)}`;
      }
    }
    if (raw.operation === 'global-incidents') for (const e of rowsOf(raw.response, 'events')) {
      push('incident', text(e.name ?? e.title, 130) || 'incident', finite(e.lat ?? e.latitude), finite(e.lng ?? e.lon ?? e.longitude), INCIDENT_KM, isoFromAny(e.date ?? e.time ?? e.published), text(e.source, 60) || 'GDACS via OSIRIS', typeof (e.url ?? e.link) === 'string' ? String(e.url ?? e.link) : null, sim || declaresSimulated(e));
    }
    if (raw.operation === 'news' && parseNews) {
      let mentions = 0;
      for (const item of parseNews(raw.response)) {
        const geo = typeof item.lat === 'number' && typeof item.lng === 'number';
        const mention = !geo && placeWord.length > 2 && item.title.toLowerCase().includes(placeWord) && mentions < 3;
        if (mention) mentions += 1;
        push('news', text(item.title, 140), geo ? item.lat! : null, geo ? item.lng! : null, NEWS_KM, isoFromAny(item.publishedAt ?? item.time), text(item.source, 60) || 'OSIRIS news', item.url ?? null, sim, mention);
      }
    }
  }
  if (!outcome.raws.length) for (const v of outcome.views) {
    const kind: PlaceIntelKind | null = v.operation === 'earthquakes' ? 'earthquake' : v.operation === 'global-incidents' ? 'incident' : v.operation === 'news' ? 'news' : null;
    if (!kind) continue;
    push(kind, v.label, v.lat, v.lng, kind === 'earthquake' ? QUAKE_KM : kind === 'incident' ? INCIDENT_KM : NEWS_KM, v.itemTime ?? null, 'OSIRIS (cached)', v.liveUrl, false);
  }
  const cap: Record<string, number> = { news: 6, incident: 6, earthquake: 4 };
  const kept: Record<string, number> = {};
  return out.sort((a, b) => (a.distanceKm ?? 1e9) - (b.distanceKm ?? 1e9)).filter((i) => { kept[i.kind] = (kept[i.kind] ?? 0) + 1; return kept[i.kind] <= (cap[i.kind] ?? 6); });
}

// ── Default (real) edges ─────────────────────────────────────────────────────────────────────────

export function godsEyeBackendUrl(): string {
  return `http://127.0.0.1:${Number(process.env.SOLOMON_GODS_EYE_PORT || 4173)}`;
}

// The registry is assembled by the God's Eye backend from several agencies (Caltrans, Austin, TfL). Its
// FIRST build after launch took longer than the 6 s step, so the first "show me London" said "cameras
// unavailable" and the retry found 6 live cameras (2026-09-27 17:13). So: the first (cold) fetch gets
// 20 s, the registry is pre-warmed in the background after the server starts, and a failed refresh keeps
// serving the last good registry (up to 24 h) instead of reporting the cameras unavailable.
const CAMERA_REGISTRY_COLD_MS = 20_000;
const CAMERA_REGISTRY_FRESH_MS = 5 * 60_000;
const CAMERA_REGISTRY_STALE_OK_MS = 24 * 60 * 60_000;
let sourcesCache: { at: number; sources: unknown[] } | null = null;
let sourcesInFlight: Promise<unknown[]> | null = null;
async function fetchCameraRegistry(timeoutMs: number): Promise<unknown[]> {
  const res = await fetch(`${godsEyeBackendUrl()}/api/cctv/sources`, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`GODS_EYE_SOURCES_HTTP_${res.status}`);
  const body = await res.json() as { sources?: unknown[] };
  const sources = Array.isArray(body?.sources) ? body.sources : [];
  sourcesCache = { at: Date.now(), sources };
  return sources;
}
async function defaultCameraSources(): Promise<unknown[]> {
  if (sourcesCache && Date.now() - sourcesCache.at < CAMERA_REGISTRY_FRESH_MS) return sourcesCache.sources;
  const timeoutMs = sourcesCache ? PLACE_INTEL_STEP_MS : CAMERA_REGISTRY_COLD_MS;
  sourcesInFlight ??= fetchCameraRegistry(timeoutMs).finally(() => { sourcesInFlight = null; });
  try { return await sourcesInFlight; } catch (error) {
    if (sourcesCache && Date.now() - sourcesCache.at < CAMERA_REGISTRY_STALE_OK_MS) return sourcesCache.sources;
    throw error;
  }
}
/**
 * Whether boot warms God's Eye's camera registry. The warm-up starts the God's Eye Vite (~670 MB with npm and
 * esbuild), and its idle stop holds it ~20 min, right while voice cold-loads. On an 8 GB-class Mac that RAM is worth
 * more than a warm first "show me <place>", so the warm-up is off there by default; God's Eye still starts on first
 * use. Other platforms keep the warm-up (the gate is for Macs). SOLOMON_GODS_EYE_PREWARM=1 turns it on anywhere,
 * =0 turns it off anywhere.
 */
export function godsEyePrewarmDecision(env: NodeJS.ProcessEnv = process.env, totalMemBytes?: number, hostPlatform: string = osPlatform()): { prewarm: boolean; why: string } {
  const flag = String(env.SOLOMON_GODS_EYE_PREWARM ?? '').trim();
  if (flag === '1') return { prewarm: true, why: 'SOLOMON_GODS_EYE_PREWARM=1' };
  if (flag === '0') return { prewarm: false, why: 'SOLOMON_GODS_EYE_PREWARM=0' };
  if (hostPlatform !== 'darwin') return { prewarm: true, why: 'not a Mac (the 8 GB gate is for Macs)' };
  if (isEightGbClass(totalMemBytes)) return { prewarm: false, why: 'an 8 GB-class Mac keeps the ~670 MB for voice and the engines; Ronin Atlas starts on first use (SOLOMON_GODS_EYE_PREWARM=1 turns the warm-up on)' };
  return { prewarm: true, why: 'a Mac with more than 8 GB of RAM' };
}

/** Warm the camera registry off the request path (called once after the server starts). Never throws. */
export function prewarmPlaceIntelCameras(): void {
  // Start the installed God's Eye first — the warm-up below only helps when something answers on its port.
  void (async () => {
    if (godsEyeInstalled()) await ensureGodsEyeRunning().catch(() => null);
    await fetch(`${godsEyeBackendUrl()}/api/cctv/providers`, { signal: AbortSignal.timeout(CAMERA_REGISTRY_COLD_MS) }).catch(() => undefined);
  })();
}

/** Spatial query against the GLOBAL registry: every official provider's full catalog, nearest camera at
 *  any distance, coverage and per-provider state. An older backend without /near → the flat list. */
export function parseCamerasNear(body: unknown): CamerasNearResult {
  const b = (body ?? {}) as Record<string, unknown>;
  const n = b.nearest as Record<string, unknown> | null | undefined;
  const nLat = finite(n?.lat); const nLon = finite(n?.lon); const nKm = finite(n?.distanceKm);
  const coverage = (b.coverage ?? {}) as Record<string, unknown>;
  const providers = (Array.isArray(b.providers) ? b.providers : []).map((p) => {
    const r = p as Record<string, unknown>;
    return { id: text(r.id, 40), name: text(r.name, 80) || text(r.id, 40), state: text(r.state, 12) || 'unknown', count: finite(r.count) ?? 0, error: text(r.error, 160) || undefined, coversPoint: r.coversPoint === true };
  });
  return {
    cameras: Array.isArray(b.cameras) ? b.cameras : [],
    nearest: n && nLat !== null && nLon !== null && nKm !== null ? { id: text(n.id, 120), name: text(n.name, 120), city: text(n.city, 60) || undefined, provider: text(n.provider, 80) || undefined, lat: nLat, lon: nLon, distanceKm: nKm } : null,
    covered: typeof coverage.covered === 'boolean' ? coverage.covered : null,
    providers,
    totalCameras: finite(b.totalCameras) ?? 0,
  };
}
async function defaultCamerasNear(lat: number, lon: number, km: number): Promise<CamerasNearResult> {
  const url = `${godsEyeBackendUrl()}/api/cctv/near?lat=${round(lat, 5)}&lon=${round(lon, 5)}&km=${km}&limit=50&wait=2500`;
  let res: Response;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(PLACE_INTEL_STEP_MS - 1500) });
  } catch (error) {
    // Nothing answers on the registry port: God's Eye (which hosts the camera registry) is installed but
    // was never started — nothing else starts it for a place view. Start it now (shared with every
    // caller), give it what is left of this step, and retry once; otherwise say it is starting.
    if (!godsEyeInstalled()) throw error;
    const host = await Promise.race([
      ensureGodsEyeRunning().catch(() => null),
      new Promise<null>((resolve) => { setTimeout(() => resolve(null), PLACE_INTEL_STEP_MS - 2000).unref?.(); }),
    ]);
    if (!host?.ready) throw new Error('Ronin Atlas is starting its camera registry — ask again in a few seconds');
    res = await fetch(url, { signal: AbortSignal.timeout(1500) });
  }
  if (res.status === 404) return camerasNearFromSources(await defaultCameraSources(), lat, lon, km);
  if (!res.ok) throw new Error(`GODS_EYE_NEAR_HTTP_${res.status}`);
  return parseCamerasNear(await res.json());
}

// A probed frame is kept for 15 s so the app's first <img> request is served without a second upstream hit.
const FRAME_TTL_MS = 15_000;
const frameCache = new Map<string, { at: number; probe: FrameProbe }>();
const FRAME_TYPES = /^image\/(?:jpeg|png|gif|webp)$/i;
export const CAMERA_ID = /^[A-Za-z0-9._:-]{1,120}$/;

export async function fetchCameraFrame(id: string, opts: { fresh?: boolean; signal?: AbortSignal; cache?: boolean } = {}): Promise<FrameProbe> {
  if (!CAMERA_ID.test(id)) return { ok: false, source: 'unknown', error: 'BAD_CAMERA_ID' };
  // The loopback camera proxy acquires external media; loopback alone cannot bypass online approval.
  if (getNetworkPolicyMode() !== 'STANDARD' || !outboundChannelApproved('rest')) return { ok: false, source: 'unknown', error: 'NETWORK_POLICY' };
  const hit = frameCache.get(id);
  if (!opts.fresh && hit && Date.now() - hit.at < FRAME_TTL_MS) return hit.probe;
  let probe: FrameProbe;
  try {
    const timeout = AbortSignal.timeout(PLACE_INTEL_STEP_MS);
    const res = await fetch(`${godsEyeBackendUrl()}/api/cctv/frame/${encodeURIComponent(id)}`, {
      signal: opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout, redirect: 'error' });
    const header = String(res.headers.get('x-cctv-source') ?? '').toLowerCase();
    const source: FrameProbe['source'] = header === 'upstream-image' || header === 'streetview' || header === 'synthetic' ? header : 'unknown';
    const contentType = String(res.headers.get('content-type') ?? '').split(';')[0].trim();
    if (!res.ok) probe = { ok: false, source, error: `HTTP_${res.status}` };
    else if (source === 'synthetic') probe = { ok: false, source, error: 'NO_REAL_FRAME' };
    else if (!FRAME_TYPES.test(contentType)) probe = { ok: false, source, error: `UNSUPPORTED_${contentType || 'TYPE'}` };
    else {
      if (Number(res.headers.get('content-length')) > 4_000_000 || !res.body) {
        await res.body?.cancel(); throw new Error('FRAME_SIZE');
      }
      const reader = res.body.getReader(), chunks: Uint8Array[] = [];
      let length = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          length += value.length;
          if (length > 4_000_000 || opts.signal?.aborted) {
            await reader.cancel(); throw new Error(opts.signal?.aborted ? 'CAPTURE_CANCELLED' : 'FRAME_SIZE');
          }
          chunks.push(value);
        }
      } finally { reader.releaseLock(); }
      const bytes = Buffer.concat(chunks, length);
      const stamp = Date.parse(String(res.headers.get('x-cctv-observed-at') ?? ''));
      const observedAt = Number.isFinite(stamp) ? new Date(stamp).toISOString() : null;
      probe = bytes.length > 0 && bytes.length <= 4_000_000 ? { ok: true, source, contentType, bytes, observedAt } : { ok: false, source, error: 'FRAME_SIZE' };
    }
    if (!probe.ok) await res.body?.cancel().catch(() => undefined);
  } catch (error) {
    probe = { ok: false, source: 'unknown', error: error instanceof Error ? error.message : String(error) };
  }
  if (opts.signal?.aborted) return { ok: false, source: 'unknown', error: 'CAPTURE_CANCELLED' };
  if (opts.cache !== false) frameCache.set(id, { at: Date.now(), probe });
  while (frameCache.size > 24) frameCache.delete(frameCache.keys().next().value as string);
  return probe;
}

export interface GeocoderRow { display_name?: string; lat: number; lon: number }
/** Region qualifiers OpenStreetMap's free-form search does not treat as an address part (no country
 *  owns Antarctica; oceans have no addresses) → checked by coordinates instead of by name. */
const QUALIFIER_BOXES: Record<string, [number, number, number, number]> = {
  antarctica: [-90, -180, -60, 180], 'antarctic': [-90, -180, -60, 180], arctic: [66, -180, 90, 180],
  'pacific ocean': [-60, 120, 60, 180], 'atlantic ocean': [-60, -80, 70, 20], 'indian ocean': [-60, 20, 30, 120],
};
/** Geocode with ONE honest retry: "McMurdo Station, Antarctica" finds nothing (Antarctica is no country in
 *  OSM addresses) while "McMurdo Station" does. Drop the trailing qualifier, then ACCEPT the retry only
 *  when the hit really lies in that qualifier (by name in its address, or by coordinates for a continent/
 *  ocean) — "Springfield, Narnia" never becomes some other Springfield. */
export async function geocodeWithQualifierRetry(place: string, search: (q: string) => Promise<GeocoderRow | null>): Promise<GeocodeHit | null> {
  const labelOf = (row: GeocoderRow, q: string) => String(row.display_name || q).split(',').slice(0, 2).map((s) => s.trim()).join(', ');
  const first = await search(place);
  if (first) return { label: labelOf(first, place), lat: first.lat, lon: first.lon };
  const parts = place.split(',').map((x) => x.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  const qualifier = parts[parts.length - 1].toLowerCase();
  const retry = await search(parts.slice(0, -1).join(', '));
  if (!retry) return null;
  const box = QUALIFIER_BOXES[qualifier];
  const inBox = box ? retry.lat >= box[0] && retry.lat <= box[2] && retry.lon >= box[1] && retry.lon <= box[3] : false;
  const named = String(retry.display_name ?? '').toLowerCase().split(',').some((part) => part.trim() === qualifier);
  if (!inBox && !named) return null;
  const label = labelOf(retry, place);
  return { label: box && !label.toLowerCase().includes(qualifier) ? `${label}, ${parts[parts.length - 1]}` : label, lat: retry.lat, lon: retry.lon };
}

async function defaultGeocode(place: string): Promise<GeocodeHit | null> {
  const { governedGeospatialJsonFetch } = await import('./gods-eye-geospatial-fetch.js');
  const search = async (q: string): Promise<GeocoderRow | null> => {
    const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=${encodeURIComponent(q)}`;
    const out = await governedGeospatialJsonFetch({ url, headers: { accept: 'application/json' }, reason: 'place intel (geocode)' });
    if (!out.ok) throw new Error(String(out.error ?? `HTTP_${out.status}`).slice(0, 160));
    const hit = Array.isArray(out.json) ? (out.json as Array<Record<string, unknown>>)[0] : null;
    const lat = finite(hit?.lat); const lon = finite(hit?.lon);
    return hit && lat !== null && lon !== null ? { display_name: String(hit.display_name ?? ''), lat, lon } : null;
  };
  return geocodeWithQualifierRetry(place, search);
}

// The device-home resolver is loaded lazily (keeps tests hermetic); it is local-only here (sync tiers).
let homeImpl: () => ReturnType<PlaceIntelDeps['home']> = () => ({ kind: 'ask', prompt: 'Name a place.' });
async function loadHome(): Promise<void> {
  try {
    const m = await import('./device-location.js');
    homeImpl = () => {
      const r = m.resolvePlaceOrHome(null);
      if (r.kind === 'home' && r.home.lat !== null && r.home.lng !== null) return { kind: 'home', label: r.home.label, lat: r.home.lat, lon: r.home.lng };
      return { kind: 'ask', prompt: r.kind === 'ask' ? r.prompt : m.ASK_HOME_PROMPT };
    };
  } catch { /* resolver unavailable — keep the honest "name a place" answer */ }
}

// Raw OSIRIS responses, captured through the read's injectable invoker (the read's own evidence views
// are capped at 12 items GLOBALLY, which would make any distance filter meaningless).
const rawCache = new Map<string, { at: number; raw: OsirisRaw }>();
async function defaultReadOsiris(tenantId: string, operations: string[]): Promise<OsirisReadOutcome> {
  const osiris = await import('./osiris-live-intelligence.js');
  const { invokeCapabilitySkill } = await import('./capability-skill-executor.js');
  try { osiris.ensureOsirisLiveSkill(tenantId); } catch { /* the read reports OSIRIS_LIVE_SKILL_NOT_REGISTERED */ }
  const captured: OsirisRaw[] = [];
  const invoke = (async (input: Parameters<typeof invokeCapabilitySkill>[0], ...rest: unknown[]) => {
    const result = await (invokeCapabilitySkill as (...a: unknown[]) => Promise<Awaited<ReturnType<typeof invokeCapabilitySkill>>>)(input, ...rest);
    if ((result as { state?: string }).state === 'SUCCEEDED') {
      const response = (result as { response?: unknown }).response;
      const asOf = typeof (response as { timestamp?: unknown })?.timestamp === 'string' ? String((response as { timestamp: string }).timestamp) : null;
      const raw = { operation: input.operationId, response, fetchedAt: new Date().toISOString(), asOf };
      captured.push(raw);
      rawCache.set(`${tenantId}|${input.operationId}`, { at: Date.now(), raw });
    }
    return result;
  }) as typeof invokeCapabilitySkill;
  const result = await osiris.readOsirisLiveIntelligence(tenantId, { operations: operations as never }, invoke);
  const raws = operations.map((op) => captured.find((r) => r.operation === op) ?? (() => {
    const hit = rawCache.get(`${tenantId}|${op}`);
    return hit && Date.now() - hit.at < 2 * 60_000 ? hit.raw : undefined;
  })()).filter((r): r is OsirisRaw => !!r);
  return {
    raws,
    views: result.evidenceViews.map((v) => ({ operation: v.operation, label: v.label, lat: v.lat, lng: v.lng, observedAt: v.observedAt, itemTime: v.itemTime ?? null, sourceUrl: v.sourceUrl, liveUrl: v.liveUrl })),
    failures: result.failures,
  };
}

// News parsing is wired in here so eventsNear stays pure (the parser module is itself pure).
let newsParser: NewsParser | undefined;
async function loadNewsParser(): Promise<void> {
  try { const m = await import('./osiris-news-parser.js'); newsParser = m.parseOsirisNewsItems as never; } catch { /* news items without a parser are skipped */ }
}

// ── Map rendering (OSM raster tiles → one PNG; else OSM road outline → PNG) ───────────────────────

export function placeIntelCacheDir(): string {
  const dir = join(dataRoot(), 'cache', 'place-intel');
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  return dir;
}
let dataRootImpl: () => string = () => join(process.cwd(), 'data');
function dataRoot(): string { return dataRootImpl(); }
async function loadDataRoot(): Promise<void> {
  try { const m = await import('../utils/runtime-paths.js'); dataRootImpl = m.getDataRoot; } catch { /* default ./data */ }
}

export const MAP_FILE = /^map-[a-f0-9]{24}\.png$/;
const TILE_TTL_MS = 7 * 24 * 60 * 60_000;

async function fetchTile(z: number, x: number, y: number): Promise<Buffer | null> {
  const n = 2 ** z;
  if (y < 0 || y >= n) return null;
  const wx = ((x % n) + n) % n;
  const dir = join(placeIntelCacheDir(), 'tiles', String(z), String(wx));
  const file = join(dir, `${y}.png`);
  try { if (existsSync(file) && Date.now() - statSync(file).mtimeMs < TILE_TTL_MS) return readFileSync(file); } catch { /* refetch */ }
  const { fetchPublicBytes } = await import('./native-web-fetch.js');
  const out = await fetchPublicBytes(`https://tile.openstreetmap.org/${z}/${wx}/${y}.png`, { reason: 'place intel basemap tile (OSM)', signal: AbortSignal.timeout(PLACE_INTEL_STEP_MS - 500), maxBytes: 600_000 });
  if (!out.ok || !out.bytes || out.truncated || !/^image\/png/i.test(out.contentType)) return null;
  const bytes = Buffer.from(out.bytes);
  try { mkdirSync(dir, { recursive: true }); writeFileSync(file, bytes); } catch { /* cache is best effort */ }
  return bytes;
}

function evictMaps(dir: string, keep = 48): void {
  try {
    const maps = readdirSync(dir).filter((f) => MAP_FILE.test(f)).map((f) => ({ f, t: statSync(join(dir, f)).mtimeMs })).sort((a, b) => b.t - a.t);
    for (const { f } of maps.slice(keep)) { try { unlinkSync(join(dir, f)); } catch { /* best effort */ } }
  } catch { /* best effort */ }
}

export async function renderPlaceMap(lat: number, lon: number): Promise<PlaceIntelMap> {
  const ext = mapExtent(lat, lon);
  const dir = placeIntelCacheDir();
  const keyFor = (kind: string) => createHash('sha256').update(`${kind}|${ext.zoom}|${ext.originX}|${ext.originY}|${ext.width}`).digest('hex').slice(0, 24);
  for (const kind of ['osm-raster', 'osm-vector'] as const) {
    const file = `map-${keyFor(kind)}.png`;
    if (existsSync(join(dir, file))) return { ...ext, kind, imageUrl: `/api/place-intel/map/${file}`, attribution: '© OpenStreetMap contributors', cached: true };
  }
  const sharp = (await import('sharp')).default;
  // Raster: whole tiles covering the extent, stitched then cropped.
  const tx0 = Math.floor(ext.originX / 256); const ty0 = Math.floor(ext.originY / 256);
  const tx1 = Math.floor((ext.originX + ext.width - 1) / 256); const ty1 = Math.floor((ext.originY + ext.height - 1) / 256);
  const coords: Array<{ x: number; y: number }> = [];
  for (let y = ty0; y <= ty1; y += 1) for (let x = tx0; x <= tx1; x += 1) coords.push({ x, y });
  const tiles: Array<{ x: number; y: number; buf: Buffer | null }> = [];
  for (let i = 0; i < coords.length; i += 4) { // ≤ 4 concurrent tile reads (OSM tile policy; 8 GB host)
    const batch = await Promise.all(coords.slice(i, i + 4).map(async (c) => ({ ...c, buf: await fetchTile(ext.zoom, c.x, c.y).catch(() => null) })));
    tiles.push(...batch);
  }
  const got = tiles.filter((t) => t.buf);
  if (got.length >= Math.ceil(tiles.length * 0.75)) {
    const canvasW = (tx1 - tx0 + 1) * 256; const canvasH = (ty1 - ty0 + 1) * 256;
    const stitched = await sharp({ create: { width: canvasW, height: canvasH, channels: 3, background: '#dfe3e6' } })
      .composite(got.map((t) => ({ input: t.buf!, left: (t.x - tx0) * 256, top: (t.y - ty0) * 256 }))).png().toBuffer();
    const png = await sharp(stitched).extract({ left: ext.originX - tx0 * 256, top: ext.originY - ty0 * 256, width: ext.width, height: ext.height }).png({ palette: true, quality: 85, compressionLevel: 9 }).toBuffer(); // ~4× smaller than truecolour
    const file = `map-${keyFor('osm-raster')}.png`;
    writeFileSync(join(dir, file), png);
    evictMaps(dir);
    return { ...ext, kind: 'osm-raster', imageUrl: `/api/place-intel/map/${file}`, attribution: '© OpenStreetMap contributors', cached: false };
  }
  // Vector fallback: the major road network from Overpass, drawn as SVG → PNG.
  const { governedGeospatialJsonFetch } = await import('./gods-eye-geospatial-fetch.js');
  const { parseOverpassRoadsToGeoJson } = await import('./gods-eye-osm-roads.js');
  const b = ext.bbox; const r5 = (n: number) => round(n, 5);
  const query = `[out:json][timeout:20];way["highway"~"^(motorway|trunk|primary|secondary|tertiary)$"](${r5(b.south)},${r5(b.west)},${r5(b.north)},${r5(b.east)});out geom 4000;`;
  const res = await governedGeospatialJsonFetch({ url: process.env.SOLOMON_OVERPASS_URL || 'https://overpass-api.de/api/interpreter', method: 'POST', body: `data=${encodeURIComponent(query)}`, headers: { 'content-type': 'application/x-www-form-urlencoded' }, reason: 'place intel road outline (OSM)' });
  if (!res.ok) throw new Error(`MAP_UNAVAILABLE: tiles ${got.length}/${tiles.length}, overpass ${res.error ?? res.status}`);
  const roads = parseOverpassRoadsToGeoJson(res.json as never);
  const paths = roads.features.map((f) => {
    const d = f.geometry.coordinates.map(([x, y], i) => { const p = worldPixel(y, x, ext.zoom); return `${i ? 'L' : 'M'}${(p.x - ext.originX).toFixed(1)} ${(p.y - ext.originY).toFixed(1)}`; }).join('');
    const w = /motorway|trunk/.test(f.properties.highway) ? 3 : /primary/.test(f.properties.highway) ? 2.2 : 1.3;
    return `<path d="${d}" stroke-width="${w}"/>`;
  }).join('');
  if (!paths) throw new Error(`MAP_UNAVAILABLE: tiles ${got.length}/${tiles.length}, no roads`);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${ext.width}" height="${ext.height}"><rect width="100%" height="100%" fill="#0b1117"/><g fill="none" stroke="#8fa6b8" stroke-linecap="round" stroke-linejoin="round">${paths}</g></svg>`;
  const png = await sharp(Buffer.from(svg)).png().toBuffer();
  const file = `map-${keyFor('osm-vector')}.png`;
  writeFileSync(join(dir, file), png);
  evictMaps(dir);
  return { ...ext, kind: 'osm-vector', imageUrl: `/api/place-intel/map/${file}`, attribution: '© OpenStreetMap contributors (ODbL) · road outline', cached: false };
}

let lazyLoaded: Promise<void> | null = null;
export function preparePlaceIntelDefaults(): Promise<void> {
  if (!lazyLoaded) lazyLoaded = Promise.all([loadHome(), loadNewsParser(), loadDataRoot()]).then(() => undefined);
  return lazyLoaded;
}

function defaultDeps(): PlaceIntelDeps {
  return {
    geocode: defaultGeocode,
    ipGeo: defaultIpGeo,
    resolveHost: defaultResolveHost,
    home: () => homeImpl(),
    cameraSources: defaultCameraSources,
    camerasNear: defaultCamerasNear,
    probeFrame: (id) => fetchCameraFrame(id, { fresh: true }),
    renderMap: renderPlaceMap,
    readOsiris: defaultReadOsiris,
    aircraftDirect: defaultAircraftDirect,
    parseNews: newsParser,
    now: () => Date.now(),
  };
}

/** The route's entry point: loads the lazy real edges (home resolver, news parser, data root), then builds. */
export async function readPlaceIntel(input: PlaceIntelInput, opts: { deferFrames?: boolean } = {}): Promise<PlaceIntelDossier> {
  await preparePlaceIntelDefaults();
  // A visible pane owns a bounded capture subscription; discovery must not duplicate its image reads.
  return buildPlaceIntel(input, opts.deferFrames ? { probeFrame: async () => ({ ok: false, source: 'unknown', error: 'CAPTURE_PENDING' }) } : {});
}
