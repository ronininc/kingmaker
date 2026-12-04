#!/usr/bin/env tsx
// WORLD WALKTHROUGH WIRING PROOF — "fly through <place>" reaches the Godot walkthrough lane and
// behaves HONESTLY end-to-end: inferWorkflowRoute → planRoute → produceWorldWalkthrough. The whole
// chain (geocode → acquire → construct → GLB → flythrough → bind) is proven with injected deps — no
// Blender, no Godot — so every branch (success, GLB-off, Godot-off, no-buildings, geocode-miss,
// live/fixture coherence) is deterministic.

import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WorldWalkthroughDeps } from '../../server/src/runtime/world-scene-lane.js';
import type { GeospatialEvidence } from '../../server/src/runtime/gods-eye-geospatial-evidence.js';
import type { TitanMediaProductionResult } from '../../server/src/runtime/titan-media-production.js';
import type { CityFlythroughResult } from '../../server/src/runtime/godot-city-flythrough.js';
import type { BuildingGeoJson } from '../../server/src/runtime/gods-eye-osm-buildings.js';
import type { RoadGeoJson } from '../../server/src/runtime/gods-eye-osm-roads.js';

process.env.SOLOMON_DATA_DIR = mkdtempSync(join(tmpdir(), 'world-walkthrough-wiring-'));
// This suite proves its lane on the 8 GB DESKTOP target, so it pins that tier. The device-tier gate itself
// (a PHONE refuses or degrades the heavy lanes) is proved by tests/device-router-governed-turn; without the pin a
// smaller CI runner would turn this lane-wiring proof into a device-tier one and FAIL instead of testing the lane.
process.env.SOLOMON_DEVICE_TIER = 'DESKTOP';


async function main(): Promise<void> {
  const { inferWorkflowRoute } = await import('../../server/src/runtime/governed-voice-workflow.js');
  const { planRoute } = await import('../../server/src/runtime/route-dispatch.js');
  const { isWalkthroughRequest } = await import('../../server/src/runtime/world-command.js');
  const { produceWorldWalkthrough } = await import('../../server/src/runtime/world-scene-lane.js');
  const { cityFromLayers, cameraPathFromCity } = await import('../../server/src/runtime/geospatial-scene-adapter.js');
  const { WORLD_BUILDINGS_FIXTURE, WORLD_ROADS_FIXTURE } = await import('../../server/src/runtime/gods-eye-world-fixture.js');

  let n = 0;
  const check = (id: string, cond: boolean, detail: string): void => { if (!cond) throw new Error(`${id} failed: ${detail}`); n += 1; console.log(`PASS ${id} ${detail}`); };

  // ── 1. ROUTING: moving vs still ──────────────────────────────────────────────
  check('ROUTE-01', inferWorkflowRoute('fly through downtown Phoenix', '') === 'world', '"fly through downtown Phoenix" → world');
  check('ROUTE-02', isWalkthroughRequest('fly through downtown Phoenix') === true, '"fly through" is a WALKTHROUGH (video)');
  check('ROUTE-03', isWalkthroughRequest('walk me through the Chicago skyline') === true, '"walk me through" is a walkthrough');
  check('ROUTE-04', isWalkthroughRequest('drive through downtown Phoenix') === true, '"drive through" is a walkthrough');
  check('ROUTE-05', isWalkthroughRequest('show me downtown Phoenix') === false, '"show me <place>" stays the STILL, not a walkthrough');

  const ctx = (transcript: string) => ({ tenantId: 'ronin', userId: 'op', conversationId: 'wtw', transcript });
  const plan = await planRoute('world', ctx('fly through downtown Phoenix'));
  check('PLAN-01', plan.kind === 'READY' && /fly you through/i.test(plan.kind === 'READY' ? plan.spoken : ''), 'the world plan announces a fly-through');

  // ── 2. ORCHESTRATION (injected deps — no Blender, no Godot) ───────────────────
  const producedGlb = (): TitanMediaProductionResult => ({
    mediaKind: '3d_model', productionStatus: 'PRODUCED',
    artifact: { artifactPath: '/gen/city.glb', artifactUrl: '/x', format: 'glb', fileSizeBytes: 9000, sha256: 'abc', pixelWidth: 0, pixelHeight: 0, producedAt: '2026-01-01T00:00:00.000Z', renderEngine: 'blender' },
    producibleMediaKinds: [], unsupportedMediaKinds: [], truthBoundary: 'x',
    qualityReport: { tier: 'PROCEDURAL_PREVIEW', productionReady: false, verifiedNow: [], flagshipRequirements: [] },
  });
  const glbOff = (): TitanMediaProductionResult => ({ ...producedGlb(), productionStatus: 'RENDERER_UNAVAILABLE', artifact: null, failureReason: 'Blender not provisioned' });
  const flyOk = (): CityFlythroughResult => ({ rendered: true, outputPath: '/gen/world-walkthrough-downtown-phoenix.mp4', bytes: 2_000_000, frameCount: 150, width: 1600, height: 900, cameraMove: 'path', elapsedMs: 5000, note: 'ok' });
  const flyOff = (): CityFlythroughResult => ({ rendered: false, code: 'GODOT_UNAVAILABLE', reason: 'No Godot binary was found.' });
  const evidenceFor = (layer: BuildingGeoJson | RoadGeoJson, provenance: 'LIVE_OSM' | 'BOUNDED_FIXTURE'): GeospatialEvidence => ({
    layer: layer.metadata.layer, provenance, live: provenance === 'LIVE_OSM',
    networkMode: provenance === 'LIVE_OSM' ? 'STANDARD' : 'SAFE_LOCAL', gateConsulted: true, routedThroughGate: provenance === 'LIVE_OSM',
    geojson: layer, attribution: layer.metadata.attribution, license: layer.metadata.license, commercialOutputOk: true, reason: provenance === 'LIVE_OSM' ? 'live pull' : 'fixture',
  });

  const captured: { url?: string | null; ok?: boolean; text?: string } = {};
  const base: WorldWalkthroughDeps = {
    geocode: async () => ({ name: 'Downtown Phoenix', latitude: 33.4484, longitude: -112.0740 }),
    acquireBuildings: async () => evidenceFor(WORLD_BUILDINGS_FIXTURE, 'LIVE_OSM'),
    acquireRoads: async () => evidenceFor(WORLD_ROADS_FIXTURE, 'LIVE_OSM'),
    buildScene: (b, r) => cityFromLayers({ buildings: b, roads: r }),
    buildModel: async () => producedGlb(),
    cameraPath: (city) => cameraPathFromCity(city),
    flythrough: async () => flyOk(),
    outputPath: (p) => `/gen/${p}.mp4`,
    videoUrl: (abs) => `/generated-media/${abs.split('/').pop()}`,
    buildingsFixture: WORLD_BUILDINGS_FIXTURE,
    roadsFixture: WORLD_ROADS_FIXTURE,
    bind: (_t, url, ok, text) => { captured.url = url; captured.ok = ok; captured.text = text; },
  };

  // (A) SUCCESS: live buildings + roads → GLB → flythrough → bound video.
  const okOut = await produceWorldWalkthrough({ transcript: 'fly through downtown Phoenix' }, base);
  check('ORCH-01', okOut.ok === true && okOut.buildingCount === 4 && okOut.roadCount === 4 && okOut.cameraMove === 'path', `a full walkthrough: 4 buildings + 4 streets, path camera (got ${okOut.buildingCount}/${okOut.roadCount}/${okOut.cameraMove})`);
  check('ORCH-02', okOut.videoUrl === '/generated-media/world-walkthrough-downtown-phoenix.mp4' && captured.ok === true && captured.url === okOut.videoUrl, 'the rendered clip is bound onto the evidence square');
  check('ORCH-03', /street-level walkthrough of Downtown Phoenix/.test(okOut.spoken) && /150 frames/.test(okOut.spoken), 'the narration is honest about the place, the move, and the frame count');

  // (B) GLB export off → fail-closed, no clip faked.
  const glbGone = await produceWorldWalkthrough({ transcript: 'fly through downtown Phoenix' }, { ...base, buildModel: async () => glbOff() });
  check('ORCH-04', glbGone.ok === false && /No clip was faked/.test(glbGone.spoken) && /Blender not provisioned/.test(glbGone.reason), 'a missing .glb export fails CLOSED with the real reason');

  // (C) Godot off → fail-closed, no clip faked.
  const godotGone = await produceWorldWalkthrough({ transcript: 'fly through downtown Phoenix' }, { ...base, flythrough: async () => flyOff() });
  check('ORCH-05', godotGone.ok === false && godotGone.reason === 'GODOT_UNAVAILABLE' && captured.ok === false, 'a Godot renderer that is off fails CLOSED — never a faked clip');

  // (D) Live buildings + FIXTURE roads → coherence guard drops the roads (roadCount 0), never mixed.
  const mixed = await produceWorldWalkthrough({ transcript: 'fly through downtown Phoenix' }, { ...base, acquireRoads: async () => evidenceFor(WORLD_ROADS_FIXTURE, 'BOUNDED_FIXTURE') });
  check('ORCH-06', mixed.ok === true && mixed.roadCount === 0, 'live buildings + fixture roads → roads dropped (coherence guard), never a mismatched grid');

  // (E) No buildings → honest.
  const noBldg = await produceWorldWalkthrough({ transcript: 'fly through downtown Phoenix' }, { ...base, buildScene: () => ({ buildings: [], roads: [], bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 }, measuredHeights: 0, estimatedHeights: 0 }) });
  check('ORCH-07', noBldg.ok === false && noBldg.reason === 'NO_BUILDINGS', 'no footprints → honest, never a faked flythrough');

  // (F) Geocode miss → asks for a place.
  const miss = await produceWorldWalkthrough({ transcript: 'fly through it' }, { ...base, geocode: async () => null });
  check('ORCH-08', miss.ok === false && miss.reason === 'GEOCODE_MISS' && /Name a place/i.test(miss.spoken), 'an unresolved place asks for one rather than rendering a guess');

  console.log(`\nWORLD_WALKTHROUGH_WIRING_PROOF: ${n}/${n} — "fly through <place>" is wired to the Godot walkthrough lane and honest end-to-end.`);
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
