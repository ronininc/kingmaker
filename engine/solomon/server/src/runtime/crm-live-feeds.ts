// CRM LIVE FEEDS ON SOLOMON'S MAP — the operator's CRM live layers without the CRM open in Chrome.
//
// The operator's CRM (ronininc.org) already serves its live map layers as PUBLIC, edge-cached GeoJSON:
// GET /feeds/catalog lists them (aircraft via the home ADS-B relay, NWS weather alerts, ADOT traffic
// cameras, NASA FIRMS fires) and GET /feeds/<id> returns one FeatureCollection. Until now the only
// thing that drew them was the CRM's own browser map, so seeing the live picture meant keeping Chrome
// open beside Solomon. This reads the same feeds server-side and hands them to Solomon's pre-wake map.
//
// GOVERNED, INBOUND-ONLY. Every read goes through fetchPublicPage (SSRF-pinned, Online-Mode gated,
// size-capped): no operator data leaves the machine, it is the same category as reading a public page.
// No token is needed or sent — the feeds are public by the CRM's own design.
//
// THE CATALOG IS THE ALLOWLIST. A feed id is fetched only when the CRM's catalog lists it, so this can
// never be steered at an arbitrary path on the origin.
//
// UNTRUSTED INPUT. The GeoJSON is validated and REBUILT: only known geometry types with finite, in-range
// coordinates survive; properties are reduced to short primitive values; features are capped. Nothing
// from a feed is interpreted as markup — the map draws it as data.
//
// HONEST WHEN A FEED IS DOWN. Each read has its own short deadline (the flights feed hangs when the
// home relay is off, because the CRM then tries ADS-B from Cloudflare IPs, which are rate-limited).
// A failed read serves the last good copy marked stale, or an explicit unavailable reason — never an
// empty layer presented as "nothing is happening".

import { fetchPublicPage, type FetchOutcome } from './native-web-fetch.js';

export const CRM_FEEDS_ORIGIN_ENV = 'SOLOMON_CRM_FEEDS_ORIGIN';
export const CRM_FEEDS_TOGGLE_ENV = 'SOLOMON_CRM_FEEDS';
export const DEFAULT_CRM_FEEDS_ORIGIN = 'https://www.ronininc.org';
export const CRM_FEED_TIMEOUT_MS = 8_000;
const CATALOG_TTL_MS = 5 * 60_000;
const MIN_FEED_TTL_MS = 10_000;
const MAX_FEATURES = 5_000;
const MAX_PROPERTIES = 24;
const MAX_STRING = 240;
const FEED_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const GEOMETRY_TYPES = new Set(['Point', 'MultiPoint', 'LineString', 'MultiLineString', 'Polygon', 'MultiPolygon']);

export interface CrmFeedMeta {
  id: string;
  label: string;
  kind: string;
  /** The CRM's own status for the feed: 'live', or e.g. 'needs_key' when a secret is missing. */
  status: string;
  refreshMs: number;
  color: string;
  defaultOn: boolean;
  hint?: string;
}

export interface GeoJsonFeature {
  type: 'Feature';
  geometry: { type: string; coordinates: unknown };
  properties: Record<string, string | number | boolean | null>;
}

export interface CrmFeedCatalog {
  ok: boolean;
  origin: string;
  feeds: CrmFeedMeta[];
  /** Present when the catalog could not be read (or the lane is switched off). */
  reason?: string;
}

export interface CrmFeedResult {
  ok: boolean;
  id: string;
  origin: string;
  features: GeoJsonFeature[];
  featureCount: number;
  fetchedAt: string | null;
  /** TRUE when this is the last good copy served because the fresh read failed. */
  stale: boolean;
  /** Present on any failure or degrade — shown to the operator as-is. */
  reason?: string;
}

export type CrmFeedFetcher = (url: string, options: { reason: string; signal?: AbortSignal }) => Promise<FetchOutcome>;

const defaultFetcher: CrmFeedFetcher = (url, options) =>
  fetchPublicPage(url, { reason: options.reason, signal: options.signal, policy: { timeoutMs: CRM_FEED_TIMEOUT_MS, maxBytes: 4_000_000 } });

export function crmFeedsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return !/^(?:0|off|false|disabled)$/i.test(String(env[CRM_FEEDS_TOGGLE_ENV] ?? '').trim());
}

/** The CRM origin to read from — https only, origin part only (a path or query is dropped). */
export function crmFeedsOrigin(env: NodeJS.ProcessEnv = process.env): string {
  const raw = String(env[CRM_FEEDS_ORIGIN_ENV] ?? '').trim() || DEFAULT_CRM_FEEDS_ORIGIN;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:') return DEFAULT_CRM_FEEDS_ORIGIN;
    return url.origin;
  } catch {
    return DEFAULT_CRM_FEEDS_ORIGIN;
  }
}

const clip = (value: unknown, max = MAX_STRING): string => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);

function parseCatalog(body: string): CrmFeedMeta[] {
  const parsed = JSON.parse(body) as { feeds?: unknown };
  if (!Array.isArray(parsed?.feeds)) throw new Error('catalog has no feeds array');
  const feeds: CrmFeedMeta[] = [];
  for (const raw of parsed.feeds.slice(0, 50) as Array<Record<string, unknown>>) {
    const id = clip(raw?.id, 40);
    if (!FEED_ID.test(id)) continue;
    const refresh = Number(raw.refresh_ms);
    const color = clip(raw.color, 16);
    feeds.push({
      id,
      label: clip(raw.label, 80) || id,
      kind: clip(raw.kind, 24) || 'point',
      status: clip(raw.status, 24) || 'unknown',
      refreshMs: Number.isFinite(refresh) && refresh > 0 ? Math.max(MIN_FEED_TTL_MS, Math.min(refresh, 3_600_000)) : 60_000,
      color: /^#[0-9a-f]{3,8}$/i.test(color) ? color : '#9fb3c8',
      defaultOn: raw.default_on === true,
      ...(raw.hint ? { hint: clip(raw.hint, 200) } : {}),
    });
  }
  return feeds;
}

const finiteLngLat = (pair: unknown): pair is [number, number] =>
  Array.isArray(pair) && pair.length >= 2
  && Number.isFinite(pair[0]) && Number.isFinite(pair[1])
  && Math.abs(pair[0] as number) <= 180 && Math.abs(pair[1] as number) <= 90;

/** Rebuild coordinates of known depth, keeping only valid [lng, lat] (+ optional altitude) tuples. */
function cleanCoordinates(type: string, coords: unknown): unknown | null {
  const point = (c: unknown) => (finiteLngLat(c) ? (c as number[]).slice(0, 3).map(Number) : null);
  const line = (c: unknown) => (Array.isArray(c) ? (c.map(point).filter(Boolean) as number[][]) : []);
  const polygon = (c: unknown) => (Array.isArray(c) ? c.map(line).filter((ring) => ring.length >= 4) : []);
  switch (type) {
    case 'Point': return point(coords);
    case 'MultiPoint': { const p = line(coords); return p.length ? p : null; }
    case 'LineString': { const l = line(coords); return l.length >= 2 ? l : null; }
    case 'MultiLineString': { const m = Array.isArray(coords) ? coords.map(line).filter((l) => l.length >= 2) : []; return m.length ? m : null; }
    case 'Polygon': { const p = polygon(coords); return p.length ? p : null; }
    case 'MultiPolygon': { const m = Array.isArray(coords) ? coords.map(polygon).filter((p) => p.length) : []; return m.length ? m : null; }
    default: return null;
  }
}

function cleanProperties(raw: unknown): GeoJsonFeature['properties'] {
  const out: GeoJsonFeature['properties'] = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>).slice(0, MAX_PROPERTIES)) {
    const k = clip(key, 40);
    if (!k) continue;
    if (value === null || typeof value === 'boolean') out[k] = value as boolean | null;
    else if (typeof value === 'number') out[k] = Number.isFinite(value) ? value : null;
    else if (typeof value === 'string') out[k] = clip(value);
    // Nested objects/arrays are dropped: the map styles on flat properties only.
  }
  return out;
}

/** Validate and rebuild an untrusted FeatureCollection. Throws when the body is not one. */
export function sanitizeFeatureCollection(body: string): GeoJsonFeature[] {
  const parsed = JSON.parse(body) as { type?: unknown; features?: unknown };
  if (parsed?.type !== 'FeatureCollection' || !Array.isArray(parsed.features)) throw new Error('not a GeoJSON FeatureCollection');
  const features: GeoJsonFeature[] = [];
  for (const raw of parsed.features as Array<Record<string, unknown>>) {
    if (features.length >= MAX_FEATURES) break;
    const geometry = raw?.geometry as { type?: unknown; coordinates?: unknown } | undefined;
    const type = String(geometry?.type ?? '');
    if (!GEOMETRY_TYPES.has(type)) continue;
    const coordinates = cleanCoordinates(type, geometry?.coordinates);
    if (coordinates === null) continue;
    features.push({ type: 'Feature', geometry: { type, coordinates }, properties: cleanProperties(raw.properties) });
  }
  return features;
}

const describeFailure = (outcome: FetchOutcome): string =>
  outcome.ok ? '' : outcome.code === 'TIMEOUT'
    ? `the CRM did not answer within ${Math.round(CRM_FEED_TIMEOUT_MS / 1000)}s`
    : outcome.reason;

// ── caches (process-local; the CRM edge already caches, this only spares repeat polls) ─────────
let catalogCache: { origin: string; at: number; feeds: CrmFeedMeta[] } | null = null;
const feedCache = new Map<string, { at: number; fetchedAt: string; features: GeoJsonFeature[] }>();

export function __resetCrmLiveFeedsForTest(): void {
  catalogCache = null;
  feedCache.clear();
}

export async function getCrmFeedCatalog(options: { env?: NodeJS.ProcessEnv; fetcher?: CrmFeedFetcher; now?: () => number } = {}): Promise<CrmFeedCatalog> {
  const env = options.env ?? process.env;
  const origin = crmFeedsOrigin(env);
  if (!crmFeedsEnabled(env)) return { ok: false, origin, feeds: [], reason: `CRM live feeds are switched off (${CRM_FEEDS_TOGGLE_ENV}).` };
  const now = (options.now ?? Date.now)();
  if (catalogCache && catalogCache.origin === origin && now - catalogCache.at < CATALOG_TTL_MS) {
    return { ok: true, origin, feeds: catalogCache.feeds };
  }
  const outcome = await (options.fetcher ?? defaultFetcher)(`${origin}/feeds/catalog`, { reason: 'CRM live-feed catalog for the Solomon map' });
  if (!outcome.ok) {
    if (catalogCache?.origin === origin) return { ok: true, origin, feeds: catalogCache.feeds, reason: `Using the last catalog: ${describeFailure(outcome)}.` };
    return { ok: false, origin, feeds: [], reason: `The CRM feed catalog could not be read: ${describeFailure(outcome)}.` };
  }
  try {
    const feeds = parseCatalog(outcome.body);
    catalogCache = { origin, at: now, feeds };
    return { ok: true, origin, feeds };
  } catch (error) {
    return { ok: false, origin, feeds: [], reason: `The CRM feed catalog was not valid: ${error instanceof Error ? error.message : String(error)}.` };
  }
}

export async function getCrmFeed(id: string, options: { env?: NodeJS.ProcessEnv; fetcher?: CrmFeedFetcher; now?: () => number; signal?: AbortSignal } = {}): Promise<CrmFeedResult> {
  const env = options.env ?? process.env;
  const origin = crmFeedsOrigin(env);
  const base = { id, origin, features: [] as GeoJsonFeature[], featureCount: 0, fetchedAt: null as string | null, stale: false };
  const catalog = await getCrmFeedCatalog(options);
  if (!catalog.ok) return { ...base, ok: false, reason: catalog.reason };
  const meta = catalog.feeds.find((feed) => feed.id === id);
  if (!meta) return { ...base, ok: false, reason: `"${clip(id, 40)}" is not a feed the CRM lists.` };
  if (meta.status !== 'live') return { ...base, ok: false, reason: meta.hint || `The CRM reports this feed as "${meta.status}".` };

  const now = (options.now ?? Date.now)();
  const key = `${origin}|${id}`;
  const cached = feedCache.get(key);
  if (cached && now - cached.at < meta.refreshMs) {
    return { ...base, ok: true, features: cached.features, featureCount: cached.features.length, fetchedAt: cached.fetchedAt };
  }
  const outcome = await (options.fetcher ?? defaultFetcher)(`${origin}/feeds/${id}`, { reason: `CRM live feed "${id}" for the Solomon map`, signal: options.signal });
  let failure: string | null = outcome.ok ? null : describeFailure(outcome);
  if (outcome.ok) {
    try {
      const features = sanitizeFeatureCollection(outcome.body);
      const fetchedAt = new Date(now).toISOString();
      feedCache.set(key, { at: now, fetchedAt, features });
      return { ...base, ok: true, features, featureCount: features.length, fetchedAt };
    } catch (error) {
      failure = `the feed was not valid GeoJSON (${error instanceof Error ? error.message : String(error)})`;
    }
  }
  if (cached) {
    return { ...base, ok: true, features: cached.features, featureCount: cached.features.length, fetchedAt: cached.fetchedAt, stale: true, reason: `Showing the copy from ${cached.fetchedAt}: ${failure}.` };
  }
  return { ...base, ok: false, reason: `${meta.label} is unavailable right now: ${failure}.` };
}
