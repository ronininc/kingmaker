#!/usr/bin/env tsx
// WORLD ROUTE WIRING PROOF — the 3-D constructed-world lane is reachable from a real transcript and
// behaves HONESTLY end-to-end: inferWorkflowRoute → planRoute → produceWorldScene.
//
// Operator decision (3-D-first for real places): "show me downtown Phoenix" / "render the Chicago
// skyline" CONSTRUCT a 3-D scene of the real place (God's Eye OSM buildings → Blender construction →
// evidence square), while an explicit "flat/street map" stays 2-D and "make a movie of X" / "an image
// of X" stay on the video / image lanes. The orchestration is proven with injected deps — no network,
// no Blender — so every branch (live, offline fixture, no-buildings, renderer-off, geocode-miss) is
// deterministic. The construction geometry itself is the REAL sceneObjectsFromBuildings.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// Type-only imports are erased at compile — they do not load the module at runtime, so the
// env-before-load pattern (dynamic value imports inside main) is preserved.
import type { WorldSceneDeps } from '../../server/src/runtime/world-scene-lane.js';
import type { GeospatialEvidence } from '../../server/src/runtime/gods-eye-geospatial-evidence.js';
import type { TitanMediaProductionResult } from '../../server/src/runtime/titan-media-production.js';
import type { BuildingGeoJson } from '../../server/src/runtime/gods-eye-osm-buildings.js';
import type { RoadGeoJson } from '../../server/src/runtime/gods-eye-osm-roads.js';

process.env.SOLOMON_DATA_DIR = mkdtempSync(join(tmpdir(), 'world-route-wiring-'));
// This suite proves its lane on the 8 GB DESKTOP target, so it pins that tier. The device-tier gate itself
// (a PHONE refuses or degrades the heavy lanes) is proved by tests/device-router-governed-turn; without the pin a
// smaller CI runner would turn this lane-wiring proof into a device-tier one and FAIL instead of testing the lane.
process.env.SOLOMON_DEVICE_TIER = 'DESKTOP';


async function main(): Promise<void> {
  const { inferWorkflowRoute } = await import('../../server/src/runtime/governed-voice-workflow.js');
  const { planRoute } = await import('../../server/src/runtime/route-dispatch.js');
  const { produceWorldScene } = await import('../../server/src/runtime/world-scene-lane.js');
  const { cityFromLayers } = await import('../../server/src/runtime/geospatial-scene-adapter.js');
  const { WORLD_BUILDINGS_FIXTURE, WORLD_ROADS_FIXTURE } = await import('../../server/src/runtime/gods-eye-world-fixture.js');

  let n = 0;
  const check = (id: string, cond: boolean, detail: string): void => { if (!cond) throw new Error(`${id} failed: ${detail}`); n += 1; console.log(`PASS ${id} ${detail}`); };

  // ── 1. ROUTING PRECEDENCE ────────────────────────────────────────────────────
  // Operator decision 2026-09-25: "show me <real place>" opens the REAL place on the God's Eye live
  // globe (answered on the question lane, tests/gods-eye-voice). Building/rendering a scene of a place
  // is still the world construction lane (ROUTE-01B/02/03).
  // 2026-09-30: ROUTE-01 holds while God's Eye is INSTALLED (the one install check, gods-eye-install.ts).
  // The precondition is now explicit — a fake installed checkout — instead of whatever this machine has.
  const { decideGodsEyeRoute } = await import('../../server/src/runtime/gods-eye-voice.js');
  const geScratch = mkdtempSync(join(tmpdir(), 'world-route-gods-eye-'));
  const geInstalled = join(geScratch, 'installed');
  for (const dir of [join('node_modules', '.bin'), join('src', 'solomon')]) mkdirSync(join(geInstalled, dir), { recursive: true });
  writeFileSync(join(geInstalled, 'package.json'), '{}');
  // Installed means the dev server binary exists (gods-eye-install.ts), not just a node_modules folder.
  writeFileSync(join(geInstalled, 'node_modules', '.bin', process.platform === 'win32' ? 'vite.cmd' : 'vite'), '');
  writeFileSync(join(geInstalled, 'src', 'solomon', 'bridge.js'), '');
  const savedGeRoot = process.env.SOLOMON_GODS_EYE_APP_ROOT;
  process.env.SOLOMON_GODS_EYE_APP_ROOT = geInstalled;
  check('ROUTE-01', inferWorkflowRoute('show me downtown Phoenix', '') === 'question' && decideGodsEyeRoute('show me downtown Phoenix').lane === 'gods-eye', '"show me downtown Phoenix" → God\'s Eye live globe (question lane) when God\'s Eye is installed');
  // NOT installed (a fresh install): the same ask is answered by the live-map lane — never a dead
  // "God's Eye isn't installed" pane, and never the heavy world-construction lane either.
  process.env.SOLOMON_GODS_EYE_APP_ROOT = join(geScratch, 'not-installed');
  const freshRoute = decideGodsEyeRoute('show me downtown Phoenix');
  check('ROUTE-01C', inferWorkflowRoute('show me downtown Phoenix', '') === 'question' && freshRoute.lane === 'live-map' && freshRoute.place === 'downtown Phoenix',
    '"show me downtown Phoenix" with God\'s Eye NOT installed → live-map lane (question), not God\'s Eye, not world');
  const namedRoute = decideGodsEyeRoute("use god's eye to show me downtown phoenix");
  check('ROUTE-01D', inferWorkflowRoute("use god's eye to show me downtown phoenix", '') === 'question' && namedRoute.lane === 'setup-offer',
    'God\'s Eye named while NOT installed → the set-up offer on the question lane (not the showcase render)');
  if (savedGeRoot === undefined) delete process.env.SOLOMON_GODS_EYE_APP_ROOT; else process.env.SOLOMON_GODS_EYE_APP_ROOT = savedGeRoot;
  check('ROUTE-01B', inferWorkflowRoute('build a 3d scene of downtown Phoenix', '') === 'world', '"build a 3d scene of downtown Phoenix" → world (construction)');
  check('ROUTE-02', inferWorkflowRoute('render the Chicago skyline', '') === 'world', '"render the Chicago skyline" → world');
  check('ROUTE-03', inferWorkflowRoute('build a 3d model of the harbour district', '') === 'world', '"build a 3d model of the harbour district" → world');
  check('ROUTE-04', inferWorkflowRoute('show me a street map of Paris', '') === 'question', 'an explicit STREET MAP stays 2-D (live-map → question), not world');
  check('ROUTE-05', inferWorkflowRoute('make a movie of Paris', '') === 'render', '"make a movie of Paris" stays the video lane (render), not world');
  check('ROUTE-06', inferWorkflowRoute('generate an image of the Golden Gate Bridge', '') === 'create', 'an IMAGE of a place stays the image/create lane, not world');
  check('ROUTE-07', inferWorkflowRoute('email the Paris office', '') !== 'world', 'a non-spatial place mention ("email the Paris office") is NOT world');
  check('ROUTE-08', inferWorkflowRoute('show me the weather in Paris', '') !== 'world', 'weather wins over world for "show me the weather in Paris"');

  // ── 2. PLAN CONTRACT ─────────────────────────────────────────────────────────
  const ctx = (transcript: string) => ({ tenantId: 'ronin', userId: 'op', conversationId: 'wrw', transcript });
  const plan = await planRoute('world', ctx('show me downtown Phoenix'));
  check('PLAN-01', plan.kind === 'READY', 'the world plan is READY');
  const spoken = plan.kind === 'READY' ? plan.spoken : '';
  check('PLAN-02', /3-D model/i.test(spoken) && /evidence square/i.test(spoken), 'the plan announces constructing a 3-D model into the evidence square');
  check('PLAN-03', /OpenStreetMap/i.test(spoken), 'the plan names the real OSM source (construction-first, not diffusion)');

  // ── 3. ORCHESTRATION (injected deps — no network, no Blender) ─────────────────
  const producedMedia = (): TitanMediaProductionResult => ({
    mediaKind: 'cinematic_still_png', productionStatus: 'PRODUCED',
    artifact: { artifactPath: '/gen/titan-world.png', artifactUrl: '/evidence-screenshots/titan-world.png', format: 'png', fileSizeBytes: 2048, sha256: 'abc123', pixelWidth: 1280, pixelHeight: 720, producedAt: '2026-01-01T00:00:00.000Z', renderEngine: 'blender', objectCount: 4 },
    producibleMediaKinds: [], unsupportedMediaKinds: [], truthBoundary: 'a still is not a shipped asset',
    qualityReport: { tier: 'PROCEDURAL_PREVIEW', productionReady: false, verifiedNow: [], flagshipRequirements: [] },
  });
  const unavailableMedia = (): TitanMediaProductionResult => ({
    mediaKind: 'cinematic_still_png', productionStatus: 'RENDERER_UNAVAILABLE', artifact: null, failureReason: 'Blender not provisioned',
    producibleMediaKinds: [], unsupportedMediaKinds: [], truthBoundary: 'x',
    qualityReport: { tier: 'UNAVAILABLE', productionReady: false, verifiedNow: [], flagshipRequirements: [] },
  });
  const evidenceFor = (layer: BuildingGeoJson | RoadGeoJson, provenance: 'LIVE_OSM' | 'BOUNDED_FIXTURE'): GeospatialEvidence => ({
    layer: layer.metadata.layer, provenance, live: provenance === 'LIVE_OSM',
    networkMode: provenance === 'LIVE_OSM' ? 'STANDARD' : 'SAFE_LOCAL',
    gateConsulted: true, routedThroughGate: provenance === 'LIVE_OSM',
    geojson: layer, attribution: layer.metadata.attribution, license: layer.metadata.license,
    commercialOutputOk: true, reason: provenance === 'LIVE_OSM' ? 'live pull' : 'fail-closed fixture',
  });

  // (A) LIVE success: real extrusion, produced render, bound to the evidence square.
  const captured: { title?: string; url?: string | null; ok?: boolean; text?: string } = {};
  const liveDeps: WorldSceneDeps = {
    geocode: async () => ({ name: 'Downtown Phoenix', latitude: 33.4484, longitude: -112.0740 }),
    acquireBuildings: async () => evidenceFor(WORLD_BUILDINGS_FIXTURE, 'LIVE_OSM'),
    acquireRoads: async () => evidenceFor(WORLD_ROADS_FIXTURE, 'LIVE_OSM'),
    buildScene: (b, r) => cityFromLayers({ buildings: b, roads: r }),
    produce: async () => producedMedia(),
    buildingsFixture: WORLD_BUILDINGS_FIXTURE,
    roadsFixture: WORLD_ROADS_FIXTURE,
    bind: (title, url, ok, text) => { captured.title = title; captured.url = url; captured.ok = ok; captured.text = text; },
  };
  const live = await produceWorldScene({ transcript: 'show me downtown Phoenix' }, liveDeps);
  check('ORCH-01', live.ok === true && live.buildingCount === 4 && live.roadCount === 4 && live.provenance === 'LIVE_OSM', `a live pull constructs all 4 footprints + 4 streets, got ${live.buildingCount}/${live.roadCount}`);
  check('ORCH-02', live.renderableUrl === '/evidence-screenshots/titan-world.png' && captured.ok === true && captured.url === live.renderableUrl, 'the produced render is bound onto the evidence square');
  check('ORCH-03', /Constructed a 3-D model of Downtown Phoenix/.test(live.spoken) && /4 streets/.test(live.spoken) && /2 measured, 2 estimated/.test(live.spoken), 'the narration is honest about the place, the streets, and the measured/estimated height split');

  // (B) OFFLINE fixture: the honest fail-closed sample, clearly labelled — never a faked live place.
  const offlineDeps: WorldSceneDeps = { ...liveDeps, acquireBuildings: async () => evidenceFor(WORLD_BUILDINGS_FIXTURE, 'BOUNDED_FIXTURE'), acquireRoads: async () => evidenceFor(WORLD_ROADS_FIXTURE, 'BOUNDED_FIXTURE') };
  const offline = await produceWorldScene({ transcript: 'show me Tokyo' }, offlineDeps);
  check('ORCH-04', offline.ok === true && offline.provenance === 'BOUNDED_FIXTURE' && offline.live === false, 'offline serves the committed fixture (fail-closed), still renders');
  check('ORCH-05', /Online Mode is off/.test(offline.spoken) && /committed offline/.test(offline.spoken), 'the narration says plainly it rendered the committed sample, NOT live geometry of the place');

  // (C) RENDERER OFF: honest fail-closed — real geometry, no faked scene.
  const offRenderDeps: WorldSceneDeps = { ...liveDeps, produce: async () => unavailableMedia() };
  const offRender = await produceWorldScene({ transcript: 'show me downtown Phoenix' }, offRenderDeps);
  check('ORCH-06', offRender.ok === false && /not available/i.test(offRender.spoken) && offRender.reason === 'Blender not provisioned', 'a renderer that is off fails CLOSED with the real reason, never a faked scene');
  check('ORCH-07', captured.ok === false, 'the evidence square settles to the honest FAILED state');

  // (D) NO BUILDINGS in view → honest, no fabricated massing.
  const emptyDeps: WorldSceneDeps = { ...liveDeps, buildScene: () => ({ buildings: [], roads: [], bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 }, measuredHeights: 0, estimatedHeights: 0 }) };
  const empty = await produceWorldScene({ transcript: 'show me the open desert' }, emptyDeps);
  check('ORCH-08', empty.ok === false && empty.reason === 'NO_BUILDINGS', 'no footprints in view → honest, never invented massing');

  // (E) GEOCODE MISS → asks for a place, does not guess one.
  const missDeps: WorldSceneDeps = { ...liveDeps, geocode: async () => null };
  const miss = await produceWorldScene({ transcript: 'show me it' }, missDeps);
  check('ORCH-09', miss.ok === false && miss.reason === 'GEOCODE_MISS' && /Name a place/i.test(miss.spoken), 'an unresolved place asks for one rather than rendering a guess');

  console.log(`\nWORLD_ROUTE_WIRING_PROOF: ${n}/${n} — the 3-D constructed-world lane is wired and honest end-to-end.`);
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
