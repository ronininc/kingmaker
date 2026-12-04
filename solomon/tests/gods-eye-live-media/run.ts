#!/usr/bin/env tsx
// F18 PROOF: the live AGNOSTIC SCENE branch (governed-conversation-service.ts) RESOLVES the
// governed world source for an explicit God's-Eye request instead of silently falling back to the
// synthetic generateGameWorld the un-gated call used to reach unconditionally.
//
//   1. When real governed geospatial evidence IS available, resolveGodsEyeRenderObjects converts it
//      through geospatial-scene-adapter.ts into real, projected WorkerObject[] carrying explicit
//      provenance, and the dispatched Blender render event names worldSource:'GODS_EYE' + that
//      provenance — not the synthetic path.
//   2. When NO evidence is available (the honest default — no per-turn bbox/fixture channel is wired
//      to the live conversation path today), the SAME explicit request HOLDS: no Blender render is
//      dispatched at all, and a 'gods-eye'/failed turn event names why. Never a silent WORLD_GEN
//      substitution for a request that explicitly asked to be grounded in reality.
//
// Real coordinates (Virginia Beach / Bilbao submarine-cable landings) — the same ones
// geospatial-scene-adapter's own proof and gods-eye-geospatial-evidence use.
//
// Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/gods-eye-live-media/run.ts

import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.NODE_ENV = 'test';
process.env.SOLOMON_DATA_DIR = join(mkdtempSync(join(tmpdir(), 'solomon-gelm-')), 'data');

async function main(): Promise<void> {
  // ESM imports are evaluated before the environment assignments above, so every storage-dependent
  // module is loaded only after the isolated data root is set — this proof cannot read or mutate the
  // operator's development database.
  const [storage, evidenceRuntime, digitalTwin, workspaceStream, conversation, turnFeed, tenants] = await Promise.all([
    import('../../server/src/storage/db.js'),
    import('../../server/src/storage/evidence-runtime.js'),
    import('../../server/src/digital_twin/digital-twin-runtime.js'),
    import('../../server/src/live_workspace/workspace-stream.js'),
    import('../../server/src/runtime/governed-conversation-service.js'),
    import('../../server/src/runtime/turn-feed.js'),
    import('../../server/src/storage/tenants.js'),
  ]);
  const { initDb } = storage;
  const { initCommandRuntimeStorage } = evidenceRuntime;
  const { initDigitalTwinStorage } = digitalTwin;
  const { initWorkspaceStreamStorage } = workspaceStream;
  const {
    runGovernedConversationTurn,
    __resetGovernedConversationState,
    __setGodsEyeEvidenceResolverForTests,
    resolveGodsEyeRenderObjects,
  } = conversation as typeof conversation & {
    __setGodsEyeEvidenceResolverForTests: (resolver: unknown) => void;
    resolveGodsEyeRenderObjects: (transcript: string, tenantId: string, resolver?: unknown) => Promise<unknown>;
  };
  const { recentTurnEventsForTenant } = turnFeed;
  initDb(); initCommandRuntimeStorage(); initDigitalTwinStorage(); initWorkspaceStreamStorage();
  tenants.createTenant('primary', 'Gods eye live media tenant');
  __resetGovernedConversationState();

  let pass = 0;
  const ok = (name: string, condition: boolean, detail = ''): void => {
    assert.ok(condition, `${name} ${detail}`);
    pass += 1;
    console.log(`  PASS ${name} ${detail}`);
  };

  const tenantId = 'primary';

  // Real submarine-cable landing points — the same real-world coordinates the geospatial-scene-adapter
  // proof and gods-eye-geospatial-evidence use.
  const fixture = {
    type: 'FeatureCollection',
    metadata: {
      layer: 'submarine-cables', source: 'osm-overpass', license: 'ODbL 1.0',
      attribution: '© OpenStreetMap contributors', commercialOutputOk: true, provenance: 'LIVE_OSM', featureCount: 2,
    },
    features: [
      { type: 'Feature', geometry: { type: 'Point', coordinates: [-75.9, 36.8] }, properties: { name: 'Virginia Beach' } },
      { type: 'Feature', geometry: { type: 'Point', coordinates: [-3.0, 43.3] }, properties: { name: 'Bilbao' } },
    ],
  };
  const fakeResolver = async () => ({ geojson: fixture as never, provenance: 'LIVE_OSM', attribution: '© OpenStreetMap contributors' });

  // ── UNIT-LEVEL: resolveGodsEyeRenderObjects converts REAL evidence through the adapter, carrying
  // explicit provenance — independent of the full turn() pipeline or a Blender binary. ─────────────
  const resolved = await resolveGodsEyeRenderObjects(
    "build a god's eye scene of the transatlantic cable landings",
    tenantId,
    fakeResolver,
  ) as { kind: string; objects?: Array<{ position: number[] }>; provenance?: string };
  ok('GE-01', resolved.kind === 'GODS_EYE_OBJECTS', `evidence resolves to real WorkerObject[], got kind=${resolved.kind}`);
  // sceneObjectsFromGeospatial includes its default backdrop massing (7 cubes) alongside the 2 real
  // landing-point spheres, exactly like sceneObjectsFrom does for a synthetic scene — 9 total.
  ok('GE-02', Array.isArray(resolved.objects) && resolved.objects.length === 9, `2 real Point features + 7 backdrop cubes -> 9 WorkerObjects, got ${resolved.objects?.length}`);
  const resolvedSpheres = (resolved.objects ?? []).filter((o) => (o as { kind?: string }).kind === 'sphere');
  ok('GE-02b', resolvedSpheres.length === 2, `the 2 real Point features became 2 sphere markers, got ${resolvedSpheres.length}`);
  ok(
    'GE-03',
    resolvedSpheres.every((o) => o.position.every((v) => Number.isFinite(v)) && !(o.position[0] === 0 && o.position[1] === 0)),
    'every projected landing-point coordinate is a real, finite, non-stubbed position — never [0,0,*]',
  );
  ok('GE-04', resolved.provenance === 'LIVE_OSM', `provenance is carried through explicitly: ${resolved.provenance}`);

  // ── CONVERSATION-LEVEL, EVIDENCE AVAILABLE: an explicit God's-Eye live turn, with real evidence
  // injected, dispatches a Blender render event carrying worldSource:'GODS_EYE' + the real
  // provenance — proof that the resolved evidence actually reaches the render dispatch, not just an
  // isolated helper. ─────────────────────────────────────────────────────────────────────────────
  __setGodsEyeEvidenceResolverForTests(fakeResolver);
  const conversationIdWithEvidence = 'conv_gods_eye_evidence_test';
  await runGovernedConversationTurn({
    tenantId, userId: 'operator', mode: 'text', requestId: 'req-ge-1',
    conversationId: conversationIdWithEvidence,
    transcript: "build a god's eye scene of the transatlantic cable landings",
  });
  const eventsWithEvidence = recentTurnEventsForTenant(conversationIdWithEvidence, tenantId);
  const renderEvent = eventsWithEvidence.find((e) => e.engine === 'titan' && e.phase === 'executing');
  ok('GE-05', !!renderEvent, `a Blender render was dispatched (executing/titan event published); events=${eventsWithEvidence.map((e) => `${e.engine}:${e.phase}`).join(',')}`);
  ok('GE-06', (renderEvent?.meta as Record<string, unknown> | undefined)?.worldSource === 'GODS_EYE', `the dispatched render carries worldSource=GODS_EYE, got ${(renderEvent?.meta as Record<string, unknown> | undefined)?.worldSource}`);
  ok('GE-07', (renderEvent?.meta as Record<string, unknown> | undefined)?.provenance === 'LIVE_OSM', `the dispatched render carries the evidence's real provenance, got ${(renderEvent?.meta as Record<string, unknown> | undefined)?.provenance}`);
  ok('GE-08', !eventsWithEvidence.some((e) => e.engine === 'gods-eye' && e.phase === 'failed'), 'no HOLD was raised once real evidence was available');

  // ── CONVERSATION-LEVEL, EVIDENCE UNAVAILABLE: the SAME kind of explicit request, with the honest
  // default resolver restored (no evidence channel wired to this turn), must HOLD — no Blender render
  // dispatched at all, never a silent fallback to a synthetic WORLD_GEN scene. ──────────────────────
  __setGodsEyeEvidenceResolverForTests(null); // restore the honest default (always reports no evidence)
  const conversationIdHold = 'conv_gods_eye_hold_test';
  await runGovernedConversationTurn({
    tenantId, userId: 'operator', mode: 'text', requestId: 'req-ge-2',
    conversationId: conversationIdHold,
    transcript: "build a god's eye scene of downtown Phoenix",
  });
  const eventsHold = recentTurnEventsForTenant(conversationIdHold, tenantId);
  const heldEvent = eventsHold.find((e) => e.engine === 'gods-eye' && e.phase === 'failed');
  ok('GE-09', !!heldEvent, `an honest HOLD was published for the missing-evidence request; events=${eventsHold.map((e) => `${e.engine}:${e.phase}`).join(',')}`);
  ok('GE-10', heldEvent?.meta && (heldEvent.meta as Record<string, unknown>).reason === 'GODS_EYE_EVIDENCE_UNAVAILABLE', `the HOLD names its real reason, got ${JSON.stringify(heldEvent?.meta)}`);
  ok('GE-11', !eventsHold.some((e) => e.engine === 'titan' && e.phase === 'executing'), 'no Blender render was dispatched at all — never a silent WORLD_GEN substitution for an explicit real-evidence request');

  console.log(`\nGOD'S-EYE LIVE MEDIA (F18): ${pass}/${pass} passed`);
}

main().catch((error) => { console.error(error instanceof Error ? error.stack ?? error.message : error); process.exit(1); });
