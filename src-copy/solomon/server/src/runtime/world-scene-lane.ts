// THE CONSTRUCTED-WORLD LANE — "show me <place>" → a navigable 3-D scene of the REAL place.
//
// This is the execution body behind the `world` route: it takes the transcript, geocodes the place,
// draws a VIEW-BOUNDED bbox around it (the streaming primitive — you fetch what's in view, never the
// planet), pulls real OSM building footprints through Solomon's GOVERNED egress (fail-closed offline),
// EXTRUDES them into explicit 3-D massing, and renders that through the Blender construction lane onto
// the evidence square. Construction-first: every building is a real footprint + a real (or honestly
// estimated) height — nothing diffused, nothing fabricated.
//
// It is written as a PURE-ish orchestrator over injected deps so the whole chain (geocode → bbox →
// acquire → extrude → produce → bind) is provable deterministically with fakes — no network, no
// Blender. The defaults are the real implementations; the route supplies the evidence-square binder.

import { cityFromLayers, cameraPathFromCity, type CityScene } from './geospatial-scene-adapter.js';
import { assignBuildingAssets } from './render-asset-placement.js';
import { acquireBuildingsEvidence, acquireRoadsEvidence, type GeospatialEvidence } from './gods-eye-geospatial-evidence.js';
import type { GeospatialJsonFetcher } from './gods-eye-geospatial-fetch.js';
import { produceCityMedia, produceCityModel } from './scene-media-producer.js';
import { renderCityFlythrough, type CityFlythroughResult } from './godot-city-flythrough.js';
import { fetchLiveMap } from './live-map-engine.js';
import { getNetworkPolicyMode } from './network-policy.js';
import { createSqliteTileCache, tileForBbox, orthogonalNeighborTiles, type GeospatialTileCache } from './geospatial-tile-cache.js';
import { parseWorldDate } from './gods-eye-temporal.js';
import { WORLD_BUILDINGS_FIXTURE, WORLD_ROADS_FIXTURE, WORLD_FIXTURE_PLACE, isWorldFixturePlace } from './gods-eye-world-fixture.js';
import { getGeneratedMediaDir } from '../utils/runtime-paths.js';
import { join, relative, sep } from 'node:path';
import type { BuildingGeoJson } from './gods-eye-osm-buildings.js';
import type { RoadGeoJson } from './gods-eye-osm-roads.js';
import type { TitanMediaProductionResult } from './titan-media-production.js';

export type WorldBoundingBox = [number, number, number, number];

/** A view-bounded bbox around a point (Overpass order [south, west, north, east]). The half-span is a
 *  legible downtown window (~0.004° ≈ ~900 m across), longitude widened by 1/cos(lat) so the window
 *  stays roughly square in metres — the "what's in view" working set, never the whole city. */
export function bboxAround(latitude: number, longitude: number, halfLatDeg = 0.004): WorldBoundingBox {
  const cos = Math.cos((latitude * Math.PI) / 180);
  const halfLonDeg = halfLatDeg / (cos > 0.05 ? cos : 1);
  return [
    Math.max(-90, latitude - halfLatDeg),
    Math.max(-180, longitude - halfLonDeg),
    Math.min(90, latitude + halfLatDeg),
    Math.min(180, longitude + halfLonDeg),
  ];
}

export interface GeocodedPlace { name: string; latitude: number; longitude: number; }

export interface WorldSceneDeps {
  /** Place text → coordinates (or null when no place resolves). Posture-aware: no geocoder network off-STANDARD. */
  geocode: (text: string) => Promise<GeocodedPlace | null>;
  /** Governed BUILDINGS acquisition for a bbox (+ optional 4-D as-of date); fail-closed to the fixture. */
  acquireBuildings: (bbox: WorldBoundingBox, fixture: BuildingGeoJson, date?: string) => Promise<GeospatialEvidence>;
  /** Governed ROADS acquisition for a bbox (+ optional 4-D as-of date); fail-closed to the fixture. */
  acquireRoads: (bbox: WorldBoundingBox, fixture: RoadGeoJson, date?: string) => Promise<GeospatialEvidence>;
  /** Governed buildings + roads → a CityScene under one shared projection (for the geo_city preset). */
  buildScene: (buildings: BuildingGeoJson, roads: RoadGeoJson) => CityScene;
  /** Construct the scene through the Blender geo_city lane → a rendered media artifact. */
  produce: (subject: string, city: CityScene, provenance: string, tenantId?: string) => Promise<TitanMediaProductionResult>;
  /** The committed offline samples served when Online Mode is off or a live pull fails. */
  buildingsFixture: BuildingGeoJson;
  roadsFixture: RoadGeoJson;
  /** Bind the produced artifact onto the live evidence square (the route supplies this; default no-op). */
  bind?: (title: string, renderableUrl: string | null, ok: boolean, text: string) => void;
  /** Streaming spine: warm the neighbouring view tiles in the background (fire-and-forget). */
  prefetch?: (bbox: WorldBoundingBox) => void;
}

/**
 * Predictive prefetch — the "stream ahead of the camera" half of the streaming spine. Warms the 4
 * orthogonal neighbour tiles into the cache so panning to an adjacent block is instant. Fully governed
 * (each acquire enforces posture/channel/SSRF and only fetches a tile that is not already fresh),
 * best-effort and sequential to stay gentle on the tile source; errors are swallowed — a prefetch
 * must never affect the turn that triggered it.
 */
export async function prefetchWorldNeighbors(
  bbox: WorldBoundingBox,
  cache: GeospatialTileCache,
  buildingsFixture: BuildingGeoJson,
  roadsFixture: RoadGeoJson,
  fetchJson?: GeospatialJsonFetcher,
): Promise<void> {
  for (const tile of orthogonalNeighborTiles(tileForBbox(bbox))) {
    try { await acquireBuildingsEvidence({ bbox: tile.bbox, boundedFixture: buildingsFixture, cache, fetchJson }); } catch { /* best-effort */ }
    try { await acquireRoadsEvidence({ bbox: tile.bbox, boundedFixture: roadsFixture, cache, fetchJson }); } catch { /* best-effort */ }
  }
}

export interface WorldSceneRequest {
  transcript: string;
  tenantId?: string;
  /** Overpass bbox override; otherwise derived from geocoding the transcript. */
  bbox?: WorldBoundingBox;
  /** 4-D as-of date override; otherwise parsed from the transcript ("in 2012"). */
  date?: string;
}

export interface WorldSceneOutcome {
  ok: boolean;
  place: string;
  provenance: string; // 'LIVE_OSM' | 'BOUNDED_FIXTURE'
  live: boolean;
  buildingCount: number;
  roadCount: number;
  measuredHeights: number;
  estimatedHeights: number;
  renderableUrl: string | null;
  imagePath: string | null;
  attribution: string;
  spoken: string;
  reason: string;
}

/** The real-implementation deps. `bind` is left undefined — the route wires the evidence square. */
export function defaultWorldSceneDeps(): WorldSceneDeps {
  // One shared streaming-spine cache across acquire + prefetch, housed in Solomon's own local SQLite
  // DB (MemPalace architecture): a viewed tile is fetched once, then served from the database
  // (survives restarts + Overpass outages, works offline once warm).
  const cache = createSqliteTileCache();
  return {
    geocode: async (text: string): Promise<GeocodedPlace | null> => {
      // Off-STANDARD: NO geocoder network. We MUST NOT substitute a hardcoded/operator location for
      // the asked place — rendering Phoenix geometry when the operator asked for London is a wrong,
      // dishonest render (the exact bug this fixes). Without a geocoder we cannot resolve an arbitrary
      // place's real coordinates offline, so we FAIL HONESTLY (null → the world lane reports it can't
      // build that specific place offline) rather than build the wrong city. The asked place decides
      // what is built; where the operator is never does.
      if (getNetworkPolicyMode() !== 'STANDARD') {
        return null;
      }
      try {
        const map = await fetchLiveMap(text);
        return { name: map.report.location, latitude: map.report.latitude, longitude: map.report.longitude };
      } catch {
        return null;
      }
    },
    acquireBuildings: (bbox, fixture, date) => acquireBuildingsEvidence({ bbox, boundedFixture: fixture, cache, date }),
    acquireRoads: (bbox, fixture, date) => acquireRoadsEvidence({ bbox, boundedFixture: fixture, cache, date }),
    buildScene: (buildings, roads) => assignBuildingAssets(cityFromLayers({ buildings, roads })).city,
    produce: (_subject, city, provenance, tenantId) => produceCityMedia(city, { provenance, tenantId }),
    buildingsFixture: WORLD_BUILDINGS_FIXTURE,
    roadsFixture: WORLD_ROADS_FIXTURE,
    prefetch: (bbox) => { void prefetchWorldNeighbors(bbox, cache, WORLD_BUILDINGS_FIXTURE, WORLD_ROADS_FIXTURE); },
  };
}

/**
 * Construct a 3-D scene of a real place and (optionally) bind it to the evidence square. Honest at
 * every branch: no place → say so; no footprints → say so; render off → fail-closed; and when the
 * offline fixture was served, the narration says the committed sample was rendered, not live geometry.
 */
export async function produceWorldScene(req: WorldSceneRequest, deps: WorldSceneDeps): Promise<WorldSceneOutcome> {
  const empty: WorldSceneOutcome = {
    ok: false, place: '', provenance: 'NONE', live: false, buildingCount: 0, roadCount: 0,
    measuredHeights: 0, estimatedHeights: 0, renderableUrl: null, imagePath: null,
    attribution: '', spoken: '', reason: '',
  };

  const place = await deps.geocode(req.transcript);
  if (!place) {
    const spoken = "I couldn't locate a real place in that request. Name a place (a city, neighbourhood, or address) and I'll construct it.";
    return { ...empty, spoken, reason: 'GEOCODE_MISS' };
  }

  const bbox = req.bbox ?? bboxAround(place.latitude, place.longitude);
  // Two governed pulls, each posture-gated and fail-closed INDEPENDENTLY (one layer degrading to its
  // fixture never fabricates the other). Buildings provenance is the primary label — the massing is
  // the subject — and roads ride the same posture.
  // 4-D: an as-of date ("in 2012") queries OSM's attic data — the map AS OSM RECORDED IT then (its
  // own history, ~2007+), not how the place physically looked; the narration says so honestly.
  const worldDate = parseWorldDate(req.transcript);
  const date = req.date ?? worldDate.date ?? undefined;
  const timeNote = worldDate.date ? ` as OpenStreetMap mapped it in ${worldDate.year}${worldDate.beforeOsmHistory ? " (before OSM's ~2007 history, so it may be sparse)" : ''}` : '';
  const [bEvidence, rEvidence] = await Promise.all([
    deps.acquireBuildings(bbox, deps.buildingsFixture, date),
    deps.acquireRoads(bbox, deps.roadsFixture, date),
  ]);
  const buildingsLayer = bEvidence.geojson as unknown as BuildingGeoJson;
  const roadsLayer = rEvidence.geojson as unknown as RoadGeoJson;
  const attribution = bEvidence.attribution;

  // THE SECOND HALF OF "the offline render never substitutes the location". The GEOCODE half was
  // already closed (offline, a place can no longer resolve to the operator's own coordinates —
  // tests/world-scene-offline-honesty). But a place that geocodes FINE and then loses its live
  // pull still fell through to the committed fixture, whose footprints are real downtown Phoenix
  // coordinates — and the scene was built from them and bound as "World · London". The narration
  // said "committed offline sample"; the PICTURE said Phoenix. A viewer believes the picture.
  // Observed on the operator's build: "I just asked for London. It gave me Phoenix."
  //
  // The fixture is an honest stand-in for exactly one place: the one it depicts. So it may only be
  // rendered for THAT place. Anywhere else we fail honestly and render nothing — the doctrine is
  // build the asked place or say you cannot, never quietly build a different one.
  if (bEvidence.provenance !== 'LIVE_OSM' && !isWorldFixturePlace(place.latitude, place.longitude)) {
    const why = bEvidence.routedThroughGate
      ? `the live OSM pull failed (${bEvidence.reason})`
      : 'Online Mode is off';
    const spoken = `I couldn't pull real geometry for ${place.name} — ${why}. The only geometry I hold offline is a committed sample of ${WORLD_FIXTURE_PLACE.name}, and I will not render that and call it ${place.name}. Turn Online Mode on, or ask for ${WORLD_FIXTURE_PLACE.name}.`;
    deps.bind?.(`World · ${place.name}`, null, false, spoken);
    return {
      ...empty, place: place.name, provenance: bEvidence.provenance, live: bEvidence.live,
      attribution, spoken, reason: 'FIXTURE_WOULD_SUBSTITUTE_PLACE',
    };
  }

  // COHERENCE GUARD: never mix a LIVE layer with a FIXTURE layer under one projection — live
  // buildings beside fixture streets would misregister and misrepresent the place. Include roads
  // only when their provenance MATCHES the buildings'; otherwise drop them (empty) and say so.
  const streetsCoherent = rEvidence.provenance === bEvidence.provenance;
  const roadsForScene: RoadGeoJson = streetsCoherent ? roadsLayer : { ...roadsLayer, features: [] };
  const city = deps.buildScene(buildingsLayer, roadsForScene);
  void deps.prefetch?.(bbox); // stream ahead of the camera: warm the neighbouring tiles in the background
  const buildingCount = city.buildings.length;
  const roadCount = city.roads.length;
  const measuredHeights = city.measuredHeights;
  const estimatedHeights = city.estimatedHeights;
  if (buildingCount === 0) {
    const spoken = `I reached ${place.name} but found no building footprints in that view to construct. Try a denser area or a wider view.`;
    deps.bind?.(`World · ${place.name}`, null, false, spoken);
    return { ...empty, place: place.name, provenance: bEvidence.provenance, live: bEvidence.live, roadCount, attribution, spoken, reason: 'NO_BUILDINGS' };
  }

  const media = await deps.produce(place.name, city, bEvidence.provenance, req.tenantId);
  const heightNote = `${measuredHeights} measured, ${estimatedHeights} estimated height${estimatedHeights === 1 ? '' : 's'}`;
  const streetNote = streetsCoherent ? `${roadCount} street${roadCount === 1 ? '' : 's'}` : 'streets unavailable on this pull';

  if (media.productionStatus === 'PRODUCED' && media.artifact) {
    const renderableUrl = media.artifact.artifactUrl;
    // Distinguish the two honest fixture cases: posture OFF (no socket) vs a live pull that was
    // ATTEMPTED through the gate but FAILED (e.g. Overpass 5xx). Never conflate them.
    const fixtureReason = bEvidence.routedThroughGate
      ? `the live OSM pull failed (${bEvidence.reason}), so I rendered the committed offline sample`
      : 'Online Mode is off, so I rendered the committed offline sample';
    const spoken = bEvidence.provenance === 'LIVE_OSM'
      ? `Constructed a 3-D model of ${place.name}${timeNote} from ${buildingCount} real OSM building footprints and ${streetNote} (${heightNote}), and rendered it into the evidence square.`
      : `${fixtureReason} (${buildingCount} footprints, ${streetNote}, ${heightNote}) rather than a live pull of ${place.name}, and rendered it into the evidence square.`;
    deps.bind?.(`World · ${place.name}`, renderableUrl, true, spoken);
    return {
      ok: true, place: place.name, provenance: bEvidence.provenance, live: bEvidence.live,
      buildingCount, roadCount, measuredHeights, estimatedHeights,
      renderableUrl, imagePath: media.artifact.artifactPath, attribution, spoken,
      reason: bEvidence.reason,
    };
  }

  // Render off / failed → fail-closed + honest. The geometry was real; the RENDERER is not runnable.
  const reason = media.failureReason ?? media.productionStatus;
  const spoken = `I resolved ${place.name} with ${buildingCount} real building footprints and ${streetNote} (${heightNote}), but the construction render is not available on this machine (${reason}). No scene was faked.`;
  deps.bind?.(`World · ${place.name}`, null, false, spoken);
  return {
    ok: false, place: place.name, provenance: bEvidence.provenance, live: bEvidence.live,
    buildingCount, roadCount, measuredHeights, estimatedHeights,
    renderableUrl: null, imagePath: null, attribution, spoken, reason,
  };
}

// ── WALKTHROUGH (Blender geo_city .glb → Godot street-level flythrough video) ─────────────────
// "Fly through <place>" — the moving counterpart to the still world scene. Same governed acquire +
// construction, then the Blender⇄Godot tandem: export the city as a .glb and render a camera drive
// (street-level path along the real roads, or an aerial orbit when no roads resolve) to an mp4 bound
// on the evidence square. Injectable so the whole chain is provable without Blender/Godot.

/** Map an absolute path under the generated-media dir to its served URL (mirrors route-dispatch's
 *  servedMediaUrl without importing it — that would be a cycle). */
function servedUrl(absPath: string | null): string | null {
  if (!absPath) return null;
  const rel = relative(getGeneratedMediaDir(), absPath);
  if (!rel || rel.startsWith('..') || rel.includes('\0')) return null;
  return `/generated-media/${rel.split(sep).map(encodeURIComponent).join('/')}`;
}

function placeSlug(place: string): string {
  return (String(place || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40)) || 'place';
}

export interface WorldWalkthroughDeps {
  geocode: (text: string) => Promise<GeocodedPlace | null>;
  acquireBuildings: (bbox: WorldBoundingBox, fixture: BuildingGeoJson, date?: string) => Promise<GeospatialEvidence>;
  acquireRoads: (bbox: WorldBoundingBox, fixture: RoadGeoJson, date?: string) => Promise<GeospatialEvidence>;
  buildScene: (buildings: BuildingGeoJson, roads: RoadGeoJson) => CityScene;
  /** Blender geo_city scene → a real .glb (the flythrough input). */
  buildModel: (city: CityScene, provenance: string, tenantId?: string) => Promise<TitanMediaProductionResult>;
  /** CityScene → street-level camera drive route (empty ⇒ the flythrough falls back to an orbit). */
  cameraPath: (city: CityScene) => Array<[number, number]>;
  /** Render the .glb along the path to an mp4 at outputPath via Godot. */
  flythrough: (glbPath: string, cameraPath: Array<[number, number]>, outputPath: string) => Promise<CityFlythroughResult>;
  /** Where the mp4 is written (absolute). */
  outputPath: (place: string) => string;
  /** Absolute mp4 path → served URL for the evidence square. */
  videoUrl: (absPath: string) => string | null;
  buildingsFixture: BuildingGeoJson;
  roadsFixture: RoadGeoJson;
  bind?: (title: string, renderableUrl: string | null, ok: boolean, text: string) => void;
  /** Streaming spine: warm the neighbouring view tiles in the background (fire-and-forget). */
  prefetch?: (bbox: WorldBoundingBox) => void;
}

export interface WorldWalkthroughOutcome {
  ok: boolean;
  place: string;
  provenance: string;
  live: boolean;
  buildingCount: number;
  roadCount: number;
  /** The camera move Godot actually built ('path' street-level, 'orbit'/'flythrough' aerial). */
  cameraMove: string;
  videoUrl: string | null;
  videoPath: string | null;
  frameCount: number;
  attribution: string;
  spoken: string;
  reason: string;
}

export function defaultWorldWalkthroughDeps(): WorldWalkthroughDeps {
  const still = defaultWorldSceneDeps();
  return {
    geocode: still.geocode,
    acquireBuildings: still.acquireBuildings,
    acquireRoads: still.acquireRoads,
    buildScene: still.buildScene,
    buildModel: (city, provenance, tenantId) => produceCityModel(city, { provenance, tenantId }),
    cameraPath: (city) => cameraPathFromCity(city),
    flythrough: (glbPath, path, outputPath) => renderCityFlythrough({
      meshGlbPath: glbPath, outputPath, cameraPath: path,
      cameraMove: path.length >= 2 ? 'path' : 'orbit',
      frames: 150, fps: 30, width: 1600, height: 900, timeoutMs: 300_000,
    }),
    outputPath: (place) => join(getGeneratedMediaDir(), `world-walkthrough-${placeSlug(place)}.mp4`),
    videoUrl: servedUrl,
    buildingsFixture: still.buildingsFixture,
    roadsFixture: still.roadsFixture,
    prefetch: still.prefetch,
  };
}

/**
 * Render a moving WALKTHROUGH of a real place and (optionally) bind it to the evidence square. Honest
 * at every branch: no place → say so; no footprints → say so; GLB export or Godot render off →
 * fail-closed (never a faked clip); offline/failed-pull → the committed sample, clearly labelled.
 */
export async function produceWorldWalkthrough(req: WorldSceneRequest, deps: WorldWalkthroughDeps): Promise<WorldWalkthroughOutcome> {
  const empty: WorldWalkthroughOutcome = {
    ok: false, place: '', provenance: 'NONE', live: false, buildingCount: 0, roadCount: 0,
    cameraMove: 'none', videoUrl: null, videoPath: null, frameCount: 0, attribution: '', spoken: '', reason: '',
  };

  const place = await deps.geocode(req.transcript);
  if (!place) {
    return { ...empty, spoken: "I couldn't locate a real place in that request. Name a place and I'll fly you through it.", reason: 'GEOCODE_MISS' };
  }
  const title = `World · ${place.name}`;
  const bbox = req.bbox ?? bboxAround(place.latitude, place.longitude);
  // 4-D: an as-of date ("in 2012") queries OSM's attic data — the map AS OSM RECORDED IT then (its
  // own history, ~2007+), not how the place physically looked; the narration says so honestly.
  const worldDate = parseWorldDate(req.transcript);
  const date = req.date ?? worldDate.date ?? undefined;
  const timeNote = worldDate.date ? ` as OpenStreetMap mapped it in ${worldDate.year}${worldDate.beforeOsmHistory ? " (before OSM's ~2007 history, so it may be sparse)" : ''}` : '';
  const [bEvidence, rEvidence] = await Promise.all([
    deps.acquireBuildings(bbox, deps.buildingsFixture, date),
    deps.acquireRoads(bbox, deps.roadsFixture, date),
  ]);
  const buildingsLayer = bEvidence.geojson as unknown as BuildingGeoJson;
  const roadsLayer = rEvidence.geojson as unknown as RoadGeoJson;
  const attribution = bEvidence.attribution;

  // Same place-substitution guard as produceWorldScene: the committed fixture depicts exactly one
  // place, so flying the operator through it under a different place's name is the same lie in
  // motion. Fail honestly instead.
  if (bEvidence.provenance !== 'LIVE_OSM' && !isWorldFixturePlace(place.latitude, place.longitude)) {
    const why = bEvidence.routedThroughGate
      ? `the live OSM pull failed (${bEvidence.reason})`
      : 'Online Mode is off';
    const spoken = `I couldn't pull real geometry for ${place.name} — ${why}. The only geometry I hold offline is a committed sample of ${WORLD_FIXTURE_PLACE.name}, and I will not fly you through that and call it ${place.name}. Turn Online Mode on, or ask for ${WORLD_FIXTURE_PLACE.name}.`;
    deps.bind?.(title, null, false, spoken);
    return { ...empty, place: place.name, provenance: bEvidence.provenance, live: bEvidence.live, attribution, spoken, reason: 'FIXTURE_WOULD_SUBSTITUTE_PLACE' };
  }

  // Coherence guard (as in produceWorldScene): never mix a live layer with a fixture layer.
  const streetsCoherent = rEvidence.provenance === bEvidence.provenance;
  const roadsForScene: RoadGeoJson = streetsCoherent ? roadsLayer : { ...roadsLayer, features: [] };
  const city = deps.buildScene(buildingsLayer, roadsForScene);
  void deps.prefetch?.(bbox); // stream ahead of the camera: warm the neighbouring tiles in the background
  const buildingCount = city.buildings.length;
  const roadCount = city.roads.length;
  if (buildingCount === 0) {
    const spoken = `I reached ${place.name} but found no building footprints in that view to fly through. Try a denser area or a wider view.`;
    deps.bind?.(title, null, false, spoken);
    return { ...empty, place: place.name, provenance: bEvidence.provenance, live: bEvidence.live, roadCount, attribution, spoken, reason: 'NO_BUILDINGS' };
  }

  const model = await deps.buildModel(city, bEvidence.provenance, req.tenantId);
  if (model.productionStatus !== 'PRODUCED' || !model.artifact) {
    const reason = model.failureReason ?? model.productionStatus;
    const spoken = `I built ${place.name} (${buildingCount} buildings, ${roadCount} streets) but the .glb export for the walkthrough is not available on this machine (${reason}). No clip was faked.`;
    deps.bind?.(title, null, false, spoken);
    return { ...empty, place: place.name, provenance: bEvidence.provenance, live: bEvidence.live, buildingCount, roadCount, attribution, spoken, reason };
  }

  const path = deps.cameraPath(city);
  const outputPath = deps.outputPath(place.name);
  const fly = await deps.flythrough(model.artifact.artifactPath, path, outputPath);

  if (fly.rendered) {
    const videoUrl = deps.videoUrl(fly.outputPath);
    const moveWord = fly.cameraMove === 'path' ? 'street-level walkthrough' : 'aerial flythrough';
    const fixtureReason = bEvidence.routedThroughGate
      ? `the live OSM pull failed (${bEvidence.reason}), so I rendered the committed offline sample`
      : 'Online Mode is off, so I rendered the committed offline sample';
    const spoken = bEvidence.provenance === 'LIVE_OSM'
      ? `Rendered a ${moveWord} of ${place.name}${timeNote} — ${buildingCount} real OSM buildings and ${roadCount} street${roadCount === 1 ? '' : 's'}, ${fly.frameCount} frames — into the evidence square.`
      : `${fixtureReason} — a ${moveWord} of ${buildingCount} buildings, ${roadCount} street${roadCount === 1 ? '' : 's'} (${fly.frameCount} frames) — rather than a live pull of ${place.name}, into the evidence square.`;
    deps.bind?.(title, videoUrl, true, spoken);
    return {
      ok: true, place: place.name, provenance: bEvidence.provenance, live: bEvidence.live,
      buildingCount, roadCount, cameraMove: fly.cameraMove, videoUrl, videoPath: fly.outputPath,
      frameCount: fly.frameCount, attribution, spoken, reason: fly.note,
    };
  }

  const spoken = `I built ${place.name} (${buildingCount} buildings, ${roadCount} streets) but the Godot walkthrough render is not available here (${fly.code}: ${fly.reason}). No clip was faked.`;
  deps.bind?.(title, null, false, spoken);
  return {
    ...empty, place: place.name, provenance: bEvidence.provenance, live: bEvidence.live,
    buildingCount, roadCount, attribution, spoken, reason: fly.code,
  };
}
