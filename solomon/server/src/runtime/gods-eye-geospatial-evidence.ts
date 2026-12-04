// GOD'S EYE GEOSPATIAL EVIDENCE ACQUISITION — the runtime-turn seam that decides,
// HONESTLY and per network posture, where a geospatial evidence layer's bytes come from.
//
// WHY THIS EXISTS. Two governed building blocks already ship:
//   • the sovereign OSM submarine-cable PARSE (gods-eye-submarine-cables.ts), and
//   • the SSRF-pinned governed FETCH gate (gods-eye-geospatial-fetch.ts).
// But nothing tied them to a runtime turn: the app's GeospatialEvidenceRenderer simply
// bundle-imports the committed BOUNDED_FIXTURE and draws it, so a turn could never ask for
// a live pull, and there was no single place that read the operator's network posture before
// reaching for the network. This seam is that place.
//
// ── THE ONE RULE: FAIL CLOSED, NEVER FAKE LIVE ────────────────────────────────
// A geospatial evidence request is answered through Solomon's ONE network-posture authority
// (network-policy.ts). The seam consumes it directly — it does not invent a second switch:
//
//   • getNetworkPolicyMode() — anything other than STANDARD (the fail-closed default on a
//     private box with Online Mode off: SAFE_LOCAL, or OFFLINE) means NO socket is opened.
//     The seam returns the committed BOUNDED_FIXTURE and marks provenance 'BOUNDED_FIXTURE'
//     so the cite-line reads honestly as local/fixture data — it must NOT claim a live pull.
//   • assertOutboundChannelAllowed() — even under STANDARD, the governed egress gate is the
//     single arbiter of whether this outbound channel may leave. If the gate refuses (channel
//     not approved, non-TLS, …), the seam degrades to the fixture rather than routing around it.
//   • Only when the mode is STANDARD AND the gate approves the channel does the seam route a
//     governed fetch attempt through fetchSubmarineCables() → the SSRF-pinned lane. A live
//     result is parsed and marked provenance 'LIVE_OSM'; a failed pull degrades to the fixture
//     (honestly reported as a fallback), never a fabricated success.
//
// The seam is a PURE function of (posture, bbox, committed fixture, injected fetcher), so every
// branch is unit-provable with no network touched. The committed fixture is passed IN by the
// caller (the app owns that JSON and the renderer bundles it) — this seam never invents data.

import {
  getNetworkPolicyMode,
  assertOutboundChannelAllowed,
  describeNetworkPolicy,
  type NetworkPolicyMode,
  type OutboundChannel,
} from './network-policy.js';
import {
  fetchSubmarineCables,
  fetchOsmBuildings,
  fetchOsmRoads,
  OVERPASS_ENDPOINT,
  resolveGeoSourceEndpoint,
  type BoundingBox,
  type GeospatialJsonFetcher,
} from './gods-eye-geospatial-fetch.js';
import {
  parseOverpassCablesToGeoJson,
  type OverpassResponse,
} from './gods-eye-submarine-cables.js';
import { parseOverpassBuildingsToGeoJson } from './gods-eye-osm-buildings.js';
import { parseOverpassRoadsToGeoJson } from './gods-eye-osm-roads.js';
import { tileForBbox, tileCacheKey, type GeospatialTileCache } from './geospatial-tile-cache.js';
import { normalizeOverpassDate } from './gods-eye-temporal.js';

/** Where a geospatial evidence layer's bytes actually came from — carried to the cite-line.
 *  CACHED_OSM = real OSM data served from the tile cache (a prior live pull), not a fresh socket. */
export type GeospatialProvenance = 'LIVE_OSM' | 'CACHED_OSM' | 'BOUNDED_FIXTURE';

/**
 * A GeoJSON layer as either the committed bounded fixture OR a freshly-parsed live pull.
 * Structural, so both the app's committed `submarine-cables.osm.geojson.json` and the parser's
 * `CableGeoJson` satisfy it without coupling the server to the app's exact literal types.
 */
export interface GeospatialFeatureCollection {
  type: 'FeatureCollection';
  metadata: {
    layer: string;
    source?: string;
    license: string;
    attribution: string;
    commercialOutputOk?: boolean;
    provenance?: string;
    featureCount?: number;
    note?: string;
  };
  features: unknown[];
}

export interface GeospatialEvidenceRequest {
  /** Overpass-order bbox [south, west, north, east] for a live pull. */
  bbox: BoundingBox;
  /**
   * The committed BOUNDED_FIXTURE the renderer bundles. Passed in by the runtime turn so the
   * seam never fabricates data — a posture-blocked turn serves exactly these bytes.
   */
  boundedFixture: GeospatialFeatureCollection;
  /** Keyless OSM Overpass endpoint. Defaults to the declared source's host. */
  endpoint?: string;
  /**
   * The outbound channel this fetch rides. Defaults to 'rest' — an OSM Overpass POST is a plain
   * REST call that carries information IN (the egress firewall still scans everything leaving).
   */
  outboundChannel?: OutboundChannel;
  /** Injected in tests so no socket is opened; defaults to the governed SSRF-pinned lane. */
  fetchJson?: GeospatialJsonFetcher;
  /** Defaults to process.env; passed through to the network-policy authority. */
  env?: NodeJS.ProcessEnv;
  /** The streaming-spine tile cache. When present, a viewed tile is served from cache when fresh (no
   *  socket), stored after a live pull, and served STALE if the live pull fails — instead of the
   *  fixture. Absent ⇒ no caching (unchanged behaviour). */
  cache?: GeospatialTileCache;
  /** Optional as-of date (OSM attic data) for the 4-D time layer — part of the cache key. */
  date?: string;
}

export interface GeospatialEvidence {
  layer: string;
  provenance: GeospatialProvenance;
  /** TRUE only when bytes were actually pulled live through the gate this turn. */
  live: boolean;
  /** The network posture that decided this outcome. */
  networkMode: NetworkPolicyMode;
  /** TRUE once the seam consulted the governed egress gate (always, before any socket). */
  gateConsulted: boolean;
  /** TRUE only when the gate approved and a governed fetch attempt was actually routed through it. */
  routedThroughGate: boolean;
  /** The layer served — the committed fixture, or the freshly-parsed live layer. */
  geojson: GeospatialFeatureCollection;
  attribution: string;
  license: string;
  commercialOutputOk: boolean;
  /** A plain, honest statement of why this provenance was chosen — for the audit trail. */
  reason: string;
}

/**
 * Validate the deliberately narrow browser-to-runtime handoff. The browser may
 * supply only the committed, bounded OSM fixture plus a finite world bbox; it
 * cannot choose an endpoint, channel, credential, or fetch implementation.
 */
export function parseGeospatialEvidenceClientPayload(payload: unknown): GeospatialEvidenceRequest | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const body = payload as Record<string, unknown>;
  if (!Array.isArray(body.bbox) || body.bbox.length !== 4) return null;
  const bbox = body.bbox.map(Number);
  if (bbox.some((value) => !Number.isFinite(value))) return null;
  const [south, west, north, east] = bbox;
  if (south < -90 || north > 90 || west < -180 || east > 180 || south >= north || west >= east) return null;

  const candidate = body.boundedFixture;
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return null;
  const fixture = candidate as Partial<GeospatialFeatureCollection>;
  const metadata = fixture.metadata;
  if (
    fixture.type !== 'FeatureCollection'
    || !metadata
    || metadata.layer !== 'submarine-cables'
    || metadata.source !== 'osm-overpass'
    || metadata.provenance !== 'BOUNDED_FIXTURE'
    || metadata.license !== 'ODbL 1.0'
    || !/OpenStreetMap contributors/i.test(String(metadata.attribution ?? ''))
    || !Array.isArray(fixture.features)
    || fixture.features.length > 5_000
  ) return null;
  return { bbox: [south, west, north, east], boundedFixture: fixture as GeospatialFeatureCollection };
}

function serveFixture(
  fixture: GeospatialFeatureCollection,
  networkMode: NetworkPolicyMode,
  reason: string,
  routedThroughGate: boolean,
): GeospatialEvidence {
  return {
    layer: fixture.metadata.layer,
    provenance: 'BOUNDED_FIXTURE',
    live: false,
    networkMode,
    gateConsulted: true,
    routedThroughGate,
    geojson: fixture,
    attribution: fixture.metadata.attribution,
    license: fixture.metadata.license,
    commercialOutputOk: fixture.metadata.commercialOutputOk === true,
    reason,
  };
}

/** Serve a layer from the tile cache — real OSM data from a prior live pull, no socket opened. */
function serveCached(
  data: GeospatialFeatureCollection,
  networkMode: NetworkPolicyMode,
  reason: string,
): GeospatialEvidence {
  return {
    layer: data.metadata.layer,
    provenance: 'CACHED_OSM',
    live: false,
    networkMode,
    gateConsulted: true,
    routedThroughGate: false,
    geojson: data,
    attribution: data.metadata.attribution,
    license: data.metadata.license,
    commercialOutputOk: data.metadata.commercialOutputOk === true,
    reason,
  };
}

/** Human age for the honest cite-line. */
function ageLabel(ageMs: number | undefined): string {
  if (typeof ageMs !== 'number' || !Number.isFinite(ageMs)) return 'an unknown time ago';
  const min = Math.round(ageMs / 60000);
  if (min < 1) return 'moments ago';
  if (min < 60) return `${min} min ago`;
  const hr = Math.round(min / 60);
  if (hr < 48) return `${hr} h ago`;
  return `${Math.round(hr / 24)} d ago`;
}

/**
 * Acquire geospatial evidence for a runtime turn, honestly, through Solomon's governed egress.
 *
 * The whole point is the posture gate: under SAFE_LOCAL / OFFLINE (the fail-closed default with
 * Online Mode off) NOTHING leaves — the committed BOUNDED_FIXTURE is served with honest
 * provenance. Only under STANDARD, and only once assertOutboundChannelAllowed() approves the
 * channel, is a governed fetch routed through the SSRF-pinned lane. A refusal or a failed pull
 * degrades to the fixture rather than fabricating a live result.
 */
export async function acquireGeospatialEvidence(req: GeospatialEvidenceRequest): Promise<GeospatialEvidence> {
  const env = req.env ?? process.env;
  const channel: OutboundChannel = req.outboundChannel ?? 'rest';
  const geoSource = resolveGeoSourceEndpoint(env);
  const endpoint = req.endpoint ?? geoSource.endpoint;
  const networkMode = getNetworkPolicyMode(env);

  // 1. POSTURE GATE. Fail closed: anything but STANDARD serves the fixture with no socket opened.
  if (networkMode !== 'STANDARD') {
    return serveFixture(
      req.boundedFixture,
      networkMode,
      `FAIL_CLOSED: ${describeNetworkPolicy(networkMode)} — served the committed BOUNDED_FIXTURE geospatial layer; no live OSM pull was attempted.`,
      false,
    );
  }

  // 2. CHANNEL GATE. Even under STANDARD the governed egress gate is the single arbiter of whether
  //    this channel may leave — the seam does not route around a refusal.
  try {
    assertOutboundChannelAllowed(channel, endpoint, env);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return serveFixture(
      req.boundedFixture,
      networkMode,
      `The governed egress gate refused the "${channel}" channel (${message}). Served the committed BOUNDED_FIXTURE.`,
      false,
    );
  }

  // 3. STANDARD + gate-approved: route a governed fetch attempt THROUGH the SSRF-pinned lane.
  const outcome = await fetchSubmarineCables({ bbox: req.bbox, endpoint, fetchJson: req.fetchJson });
  if (!outcome.ok) {
    return serveFixture(
      req.boundedFixture,
      networkMode,
      `Live OSM pull through the gate did not return usable data (${outcome.code}: ${outcome.reason}); degraded to the committed BOUNDED_FIXTURE.`,
      true,
    );
  }

  const geojson = parseOverpassCablesToGeoJson(outcome.json as OverpassResponse, {
    note: `Live OSM Overpass submarine-cable pull routed through Solomon's governed egress gate (channel="${channel}").`,
  });
  return {
    layer: geojson.metadata.layer,
    provenance: 'LIVE_OSM',
    live: true,
    networkMode,
    gateConsulted: true,
    routedThroughGate: true,
    geojson,
    attribution: outcome.attribution,
    license: outcome.license,
    commercialOutputOk: outcome.commercialOutputOk,
    reason: `Fetched ${geojson.metadata.featureCount} live OSM submarine-cable feature(s) through the governed egress gate.`,
  };
}

/**
 * Acquire BUILDINGS evidence for a real place — the layer that makes a place look like a place —
 * through the SAME governed egress, with the SAME fail-closed posture gate as the cable layer.
 * Under SAFE_LOCAL / OFFLINE (the default with Online Mode off) NOTHING leaves: the committed
 * BOUNDED_FIXTURE buildings layer is served with honest provenance. Only under STANDARD, and only
 * once assertOutboundChannelAllowed() approves the channel, is a governed OSM buildings pull routed
 * through the SSRF-pinned lane. A refusal or a failed/empty pull degrades to the fixture rather than
 * fabricating a live result. The bounded fixture the caller passes in must itself be a buildings
 * layer (metadata.layer === 'buildings'); this seam never invents footprints.
 */
export async function acquireBuildingsEvidence(req: GeospatialEvidenceRequest): Promise<GeospatialEvidence> {
  const env = req.env ?? process.env;
  const channel: OutboundChannel = req.outboundChannel ?? 'rest';
  const geoSource = resolveGeoSourceEndpoint(env);
  const endpoint = req.endpoint ?? geoSource.endpoint;
  const networkMode = getNetworkPolicyMode(env);

  // STREAMING SPINE: snap to the view tile so cache keys are stable + prefetch neighbours align.
  // 4-D: a validated as-of date is part of the cache key AND the query (attic data).
  const date = normalizeOverpassDate(req.date) ?? undefined;
  const tile = req.cache ? tileForBbox(req.bbox) : null;
  const bbox = tile ? tile.bbox : req.bbox;
  const cacheKey = tile ? tileCacheKey('buildings', tile, date) : null;
  const cached = req.cache && cacheKey ? req.cache.get(cacheKey) : { hit: false as const };

  // 0. FRESH cache hit → serve without opening a socket.
  if (cached.hit && !cached.stale) {
    return serveCached(cached.data as GeospatialFeatureCollection, networkMode, `Served cached OSM buildings for this view (${ageLabel(cached.ageMs)}); no live pull needed.`);
  }

  // 1. POSTURE GATE. Fail closed. Offline, a cached tile (even stale) is real OSM and beats the fixture.
  if (networkMode !== 'STANDARD') {
    if (cached.hit) return serveCached(cached.data as GeospatialFeatureCollection, networkMode, `${describeNetworkPolicy(networkMode)} — served cached OSM buildings for this view (${ageLabel(cached.ageMs)}); no live pull.`);
    return serveFixture(
      req.boundedFixture,
      networkMode,
      `FAIL_CLOSED: ${describeNetworkPolicy(networkMode)} — served the committed BOUNDED_FIXTURE buildings layer; no live OSM pull was attempted.`,
      false,
    );
  }

  // 2. CHANNEL GATE. Even under STANDARD the governed egress gate is the single arbiter.
  try {
    assertOutboundChannelAllowed(channel, endpoint, env);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (cached.hit) return serveCached(cached.data as GeospatialFeatureCollection, networkMode, `The governed egress gate refused the "${channel}" channel (${message}); served cached OSM buildings (${ageLabel(cached.ageMs)}).`);
    return serveFixture(
      req.boundedFixture,
      networkMode,
      `The governed egress gate refused the "${channel}" channel (${message}). Served the committed BOUNDED_FIXTURE buildings layer.`,
      false,
    );
  }

  // 3. STANDARD + gate-approved: route a governed buildings fetch THROUGH the SSRF-pinned lane.
  const outcome = await fetchOsmBuildings({ bbox, endpoint, fetchJson: req.fetchJson, date });
  if (!outcome.ok) {
    if (cached.hit) return serveCached(cached.data as GeospatialFeatureCollection, networkMode, `Live OSM buildings pull failed (${outcome.code}: ${outcome.reason}); served cached OSM for this view (${ageLabel(cached.ageMs)}).`);
    return serveFixture(
      req.boundedFixture,
      networkMode,
      `Live OSM buildings pull through the gate did not return usable data (${outcome.code}: ${outcome.reason}); degraded to the committed BOUNDED_FIXTURE.`,
      true,
    );
  }

  const geojson = parseOverpassBuildingsToGeoJson(outcome.json as OverpassResponse, {
    note: `Live OSM Overpass buildings pull routed through Solomon's governed egress gate (channel="${channel}").`,
  });
  if (req.cache && cacheKey) req.cache.put(cacheKey, geojson); // warm the streaming-spine tile
  return {
    layer: geojson.metadata.layer,
    provenance: 'LIVE_OSM',
    live: true,
    networkMode,
    gateConsulted: true,
    routedThroughGate: true,
    geojson,
    attribution: outcome.attribution,
    license: outcome.license,
    commercialOutputOk: outcome.commercialOutputOk,
    reason: `Fetched ${geojson.metadata.featureCount} live OSM building footprint(s) through the governed egress gate${geoSource.sovereign ? ' (sovereign source)' : ''} (${geojson.metadata.measuredHeights} measured, ${geojson.metadata.estimatedHeights} estimated height${geojson.metadata.estimatedHeights === 1 ? '' : 's'}).`,
  };
}

/**
 * Acquire ROADS evidence for a real place — the street network layer — through the SAME governed
 * egress and the SAME fail-closed posture gate as the buildings layer. Under SAFE_LOCAL / OFFLINE
 * nothing leaves (the committed roads fixture is served); only under STANDARD + an approved channel
 * is a governed OSM roads pull routed through the SSRF-pinned lane. A refusal or a failed/empty pull
 * degrades to the fixture rather than fabricating a live result.
 */
export async function acquireRoadsEvidence(req: GeospatialEvidenceRequest): Promise<GeospatialEvidence> {
  const env = req.env ?? process.env;
  const channel: OutboundChannel = req.outboundChannel ?? 'rest';
  const geoSource = resolveGeoSourceEndpoint(env);
  const endpoint = req.endpoint ?? geoSource.endpoint;
  const networkMode = getNetworkPolicyMode(env);

  // STREAMING SPINE: snap to the view tile so cache keys are stable + prefetch neighbours align.
  const date = normalizeOverpassDate(req.date) ?? undefined;
  const tile = req.cache ? tileForBbox(req.bbox) : null;
  const bbox = tile ? tile.bbox : req.bbox;
  const cacheKey = tile ? tileCacheKey('roads', tile, date) : null;
  const cached = req.cache && cacheKey ? req.cache.get(cacheKey) : { hit: false as const };

  if (cached.hit && !cached.stale) {
    return serveCached(cached.data as GeospatialFeatureCollection, networkMode, `Served cached OSM roads for this view (${ageLabel(cached.ageMs)}); no live pull needed.`);
  }

  if (networkMode !== 'STANDARD') {
    if (cached.hit) return serveCached(cached.data as GeospatialFeatureCollection, networkMode, `${describeNetworkPolicy(networkMode)} — served cached OSM roads for this view (${ageLabel(cached.ageMs)}); no live pull.`);
    return serveFixture(
      req.boundedFixture,
      networkMode,
      `FAIL_CLOSED: ${describeNetworkPolicy(networkMode)} — served the committed BOUNDED_FIXTURE roads layer; no live OSM pull was attempted.`,
      false,
    );
  }

  try {
    assertOutboundChannelAllowed(channel, endpoint, env);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (cached.hit) return serveCached(cached.data as GeospatialFeatureCollection, networkMode, `The governed egress gate refused the "${channel}" channel (${message}); served cached OSM roads (${ageLabel(cached.ageMs)}).`);
    return serveFixture(
      req.boundedFixture,
      networkMode,
      `The governed egress gate refused the "${channel}" channel (${message}). Served the committed BOUNDED_FIXTURE roads layer.`,
      false,
    );
  }

  const outcome = await fetchOsmRoads({ bbox, endpoint, fetchJson: req.fetchJson, date });
  if (!outcome.ok) {
    if (cached.hit) return serveCached(cached.data as GeospatialFeatureCollection, networkMode, `Live OSM roads pull failed (${outcome.code}: ${outcome.reason}); served cached OSM for this view (${ageLabel(cached.ageMs)}).`);
    return serveFixture(
      req.boundedFixture,
      networkMode,
      `Live OSM roads pull through the gate did not return usable data (${outcome.code}: ${outcome.reason}); degraded to the committed BOUNDED_FIXTURE.`,
      true,
    );
  }

  const geojson = parseOverpassRoadsToGeoJson(outcome.json as OverpassResponse, {
    note: `Live OSM Overpass roads pull routed through Solomon's governed egress gate (channel="${channel}").`,
  });
  if (req.cache && cacheKey) req.cache.put(cacheKey, geojson); // warm the streaming-spine tile
  return {
    layer: geojson.metadata.layer,
    provenance: 'LIVE_OSM',
    live: true,
    networkMode,
    gateConsulted: true,
    routedThroughGate: true,
    geojson,
    attribution: outcome.attribution,
    license: outcome.license,
    commercialOutputOk: outcome.commercialOutputOk,
    reason: `Fetched ${geojson.metadata.featureCount} live OSM road(s) through the governed egress gate${geoSource.sovereign ? ' (sovereign source)' : ''}.`,
  };
}
