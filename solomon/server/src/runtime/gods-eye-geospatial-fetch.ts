// GOD'S EYE GEOSPATIAL FETCH — the governed egress seam for God's Eye data layers.
//
// The upstream God's Eye app reaches its data through a bespoke `/api/*` key-broker: a
// tiny server that holds the operator's Google / TomTom / AISStream keys and proxies the
// browser's tile and traffic requests so the keys never reach the client. Solomon does NOT
// rebuild that broker, and it does NOT add a second key store. Two rules replace it:
//
//   1. KEYLESS, COMMERCIAL-CLEAN sources (OSM Overpass, USGS, Open-Meteo, adsb.lol, …) go
//      straight through Solomon's ONE governed egress lane — fetchPublicJson (native-web-fetch.ts),
//      which resolves-then-PINS the address (no DNS rebinding), REJECTS redirects to a new
//      origin / private range, scans the outbound URL for customer data, and honours the
//      operator's Online Mode. Nothing new is invented here; this seam just declares which
//      God's Eye sources are allowed onto that lane and tags each result with its provenance.
//
//   2. KEYED sources (google-3d-tiles, tomtom-flow, aisstream) are REFUSED by this seam and
//      routed to Solomon's existing credential vault (server/src/storage/credentials-vault.ts) —
//      the one place a provider secret is held. A geospatial fetch that needs a key is a
//      capability-vault concern, not a reason to stand up a parallel God's Eye key store.
//
// Every source is checked against the provenance ledger in gods-eye-provider.ts, so a layer
// that is output-restricted (NonCommercial) carries `commercialOutputOk: false` on its result
// and the caller can enforce the output boundary before any byte reaches a sold deliverable.

import { fetchPublicJson } from './native-web-fetch.js';
import { GODS_EYE_DATA_PROVENANCE, type GodsEyeDataSource } from './gods-eye-provider.js';
import { buildingsOverpassQuery } from './gods-eye-osm-buildings.js';
import { roadsOverpassQuery } from './gods-eye-osm-roads.js';

/** A JSON response from the governed lane, normalised for callers. Mirrors the
 *  leadengine discovery fetcher so the same injectable-for-tests shape is reused. */
export interface GeospatialJsonResult {
  ok: boolean;
  status: number;
  json?: unknown;
  error?: string;
}

export type GeospatialJsonFetcher = (req: {
  url: string;
  method?: 'GET' | 'POST';
  body?: string;
  headers?: Record<string, string>;
  reason?: string;
}) => Promise<GeospatialJsonResult>;

/** Default fetcher: Solomon's governed, SSRF-pinned, redirect-rejecting JSON egress lane. */
export const governedGeospatialJsonFetch: GeospatialJsonFetcher = async (req) => {
  const out = await fetchPublicJson(req.url, {
    method: req.method ?? 'GET',
    body: req.body,
    headers: req.headers,
    reason: req.reason ?? 'gods-eye geospatial fetch',
  });
  if (!out.ok) return { ok: false, status: out.status ?? 0, error: out.reason };
  try {
    return { ok: true, status: out.status, json: JSON.parse(out.body) };
  } catch {
    return { ok: false, status: out.status, error: 'non-JSON response from a JSON endpoint' };
  }
};

export type GeospatialFetchRefusal =
  | 'UNKNOWN_SOURCE'
  | 'REQUIRES_VAULT_CREDENTIAL'
  | 'FETCH_FAILED';

export interface GeospatialFetchBlocked {
  ok: false;
  code: GeospatialFetchRefusal;
  reason: string;
  sourceId: string;
}

export interface GeospatialFetchResult {
  ok: true;
  sourceId: string;
  layer: string;
  status: number;
  json: unknown;
  /** Provenance carried straight from the ledger — the evidence cite-line reads this. */
  attribution: string;
  license: string;
  /** FALSE ⇒ personal in-console use only; bytes must not enter a sold deliverable. */
  commercialOutputOk: boolean;
}

export type GeospatialFetchOutcome = GeospatialFetchResult | GeospatialFetchBlocked;

export function resolveGeospatialSource(sourceId: string): GodsEyeDataSource | null {
  return GODS_EYE_DATA_PROVENANCE.find((source) => source.id === sourceId) ?? null;
}

/**
 * Fetch a declared God's Eye geospatial source through the governed lane, or refuse with a
 * stated reason. A refusal is RETURNED, never thrown, so a caller can tell "the source said X"
 * from "I would not fetch that source".
 *
 * The keyless gate is the whole point: only `keyless === true` sources reach the network here.
 * A keyed source is refused with `REQUIRES_VAULT_CREDENTIAL` and the caller is pointed at the
 * existing credential vault rather than a new God's Eye key broker.
 */
export async function fetchGovernedGeospatial(params: {
  sourceId: string;
  url: string;
  method?: 'GET' | 'POST';
  body?: string;
  reason?: string;
  fetchJson?: GeospatialJsonFetcher;
}): Promise<GeospatialFetchOutcome> {
  const source = resolveGeospatialSource(params.sourceId);
  if (!source) {
    return { ok: false, code: 'UNKNOWN_SOURCE', reason: `"${params.sourceId}" is not a declared Ronin Atlas data source. Fetching an undeclared source would bypass the provenance ledger.`, sourceId: params.sourceId };
  }
  if (!source.keyless) {
    return {
      ok: false,
      code: 'REQUIRES_VAULT_CREDENTIAL',
      reason: `"${source.id}" (${source.layer}) is a keyed provider. This seam holds no keys — its credential is resolved from Solomon's credential vault (server/src/storage/credentials-vault.ts), not a Ronin Atlas key broker. Route the keyed call through the vault-backed connector lane.`,
      sourceId: source.id,
    };
  }
  const fetchJson = params.fetchJson ?? governedGeospatialJsonFetch;
  const res = await fetchJson({ url: params.url, method: params.method, body: params.body, reason: params.reason ?? `gods-eye:${source.id}` });
  if (!res.ok) {
    return { ok: false, code: 'FETCH_FAILED', reason: res.error ?? `HTTP ${res.status}`, sourceId: source.id };
  }
  return {
    ok: true,
    sourceId: source.id,
    layer: source.layer,
    status: res.status,
    json: res.json,
    attribution: source.attribution,
    license: source.license,
    commercialOutputOk: source.commercialOutputOk,
  };
}

// ── Overpass query builders (commercial-clean OSM) ────────────────────────────

/** A bounding box in Overpass order: south, west, north, east. */
export type BoundingBox = [number, number, number, number];

/**
 * Build a BOUNDED Overpass query for submarine cables and their landing points inside a bbox.
 * OSM tags: `route=submarine_cable` / `man_made=submarine_cable` for the runs, and
 * `landing_point=yes` / `submarine_cable=landing_point` for the shore terminations. `out geom`
 * returns inline geometry so no second round-trip is needed; the limit caps the response size.
 */
export function submarineCableOverpassQuery(bbox: BoundingBox, limit = 40): string {
  const [south, west, north, east] = bbox;
  const box = `${south},${west},${north},${east}`;
  return [
    '[out:json][timeout:60];',
    '(',
    `  way["route"="submarine_cable"](${box});`,
    `  way["man_made"="submarine_cable"](${box});`,
    `  relation["route"="submarine_cable"](${box});`,
    `  node["landing_point"="yes"](${box});`,
    `  node["submarine_cable"="landing_point"](${box});`,
    ');',
    `out geom ${limit};`,
  ].join('\n');
}

/** The default keyless Overpass endpoint. Kept here so callers name the source id, not a host. */
export const OVERPASS_ENDPOINT = 'https://overpass-api.de/api/interpreter';

/**
 * The tile SOURCE is a swappable provider (tile-source ladder): the public Overpass by default, or an
 * endpoint the operator OWNS via SOLOMON_GEO_SOURCE_ENDPOINT — a self-hosted Overpass mirror. Combined
 * with the tile cache (a local store the operator owns), a sovereign endpoint closes the last external
 * dependency: nothing about which area is viewed leaves the operator's own machines.
 *
 * HONEST NUANCE: this returns an endpoint; the governed fetch still applies. A PUBLIC-IP sovereign
 * server (a VPS you run) works today (it passes the SSRF public-address check). A LAN/localhost server
 * is on a PRIVATE IP, which the public-egress SSRF guard rejects by design — routing to a truly-local
 * source needs a trusted-local fetch path (a follow-on), so this config is the swap point, not yet the
 * loopback lane. Robots + RF sensing remain a separate, hardware-gated horizon.
 */
export interface GeoSource {
  endpoint: string;
  /** TRUE when the operator configured their OWN endpoint (no third-party tile host in the loop). */
  sovereign: boolean;
}

export function resolveGeoSourceEndpoint(env: NodeJS.ProcessEnv = process.env): GeoSource {
  const configured = String(env.SOLOMON_GEO_SOURCE_ENDPOINT ?? '').trim();
  if (configured && /^https?:\/\/[^\s]+$/i.test(configured)) {
    return { endpoint: configured.replace(/\/+$/, ''), sovereign: true };
  }
  return { endpoint: OVERPASS_ENDPOINT, sovereign: false };
}

/** Compose a governed submarine-cable fetch for a bbox against the OSM Overpass source. */
export function fetchSubmarineCables(params: {
  bbox: BoundingBox;
  limit?: number;
  endpoint?: string;
  fetchJson?: GeospatialJsonFetcher;
}): Promise<GeospatialFetchOutcome> {
  const query = submarineCableOverpassQuery(params.bbox, params.limit);
  const endpoint = (params.endpoint ?? OVERPASS_ENDPOINT).replace(/\/+$/, '');
  return fetchGovernedGeospatial({
    sourceId: 'osm-overpass',
    url: endpoint,
    method: 'POST',
    body: `data=${encodeURIComponent(query)}`,
    reason: 'gods-eye sovereign submarine-cable layer (OSM)',
    fetchJson: params.fetchJson,
  });
}

/**
 * Compose a governed OSM buildings fetch for a bbox — the second concrete layer on this seam, and
 * the one that makes a real PLACE look like a place (footprints + heights to construct from). Same
 * keyless `osm-overpass` source, same SSRF-pinned lane, same provenance ledger as the cable layer;
 * only the Overpass query differs (building=* ways + multipolygon relations, inside the bbox).
 */
export function fetchOsmBuildings(params: {
  bbox: BoundingBox;
  limit?: number;
  endpoint?: string;
  fetchJson?: GeospatialJsonFetcher;
  /** Optional as-of date (OSM attic data) for the 4-D time layer. */
  date?: string;
}): Promise<GeospatialFetchOutcome> {
  const query = buildingsOverpassQuery(params.bbox, params.limit, params.date);
  const endpoint = (params.endpoint ?? OVERPASS_ENDPOINT).replace(/\/+$/, '');
  return fetchGovernedGeospatial({
    sourceId: 'osm-overpass',
    url: endpoint,
    method: 'POST',
    body: `data=${encodeURIComponent(query)}`,
    reason: 'gods-eye buildings layer (OSM)',
    fetchJson: params.fetchJson,
  });
}

/**
 * Compose a governed OSM ROADS fetch for a bbox — the street network that makes a place read as a
 * place. Same keyless `osm-overpass` source, SSRF-pinned lane, and provenance ledger as the buildings
 * layer; only the Overpass query differs (highway ways inside the bbox, full geometry).
 */
export function fetchOsmRoads(params: {
  bbox: BoundingBox;
  limit?: number;
  endpoint?: string;
  fetchJson?: GeospatialJsonFetcher;
  /** Optional as-of date (OSM attic data) for the 4-D time layer. */
  date?: string;
}): Promise<GeospatialFetchOutcome> {
  const query = roadsOverpassQuery(params.bbox, params.limit, params.date);
  const endpoint = (params.endpoint ?? OVERPASS_ENDPOINT).replace(/\/+$/, '');
  return fetchGovernedGeospatial({
    sourceId: 'osm-overpass',
    url: endpoint,
    method: 'POST',
    body: `data=${encodeURIComponent(query)}`,
    reason: 'gods-eye roads layer (OSM)',
    fetchJson: params.fetchJson,
  });
}
