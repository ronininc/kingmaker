import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Proves the map/world fix: offline, the world-scene geocode must NOT substitute a hardcoded/operator
// location for the asked place. Previously it returned Phoenix coords (33.4484,-112.0740) with the
// asked name → "show me London" rendered Phoenix. Now it fails HONESTLY (null) so the world lane
// reports it can't build that specific place offline, rather than building the wrong city. The asked
// place decides what is built; where the operator is never does.
async function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  process.env.SOLOMON_OFFLINE = '1'; // force non-STANDARD network policy before importing the lane
  const mod: any = await import(join(root, 'server/src/runtime/world-scene-lane.ts'));
  const { defaultWorldSceneDeps } = mod;

  const deps = defaultWorldSceneDeps();
  for (const asked of ['show me London', 'render the Chicago skyline', 'show me Tokyo']) {
    const r = await deps.geocode(asked);
    assert.equal(r, null, `offline "${asked}" → honest null, NEVER a substituted location`);
  }
  // Explicitly prove the old Phoenix substitution is gone.
  const london = await deps.geocode('show me London');
  assert.notEqual((london as any)?.latitude, 33.4484, 'offline no longer returns hardcoded Phoenix latitude');

  delete process.env.SOLOMON_OFFLINE;
  console.log('PASS world-scene-offline-honesty — offline world geocode returns null for any asked place (no Phoenix/operator-location substitution); the asked place decides what is built');

  // ── THE SECOND HALF: a place that GEOCODES fine and then loses its live pull ──────────────
  // The geocode fix above only covers the offline case. Online, "show me London" geocodes
  // correctly and then a failed Overpass pull fell back to the committed fixture — whose
  // footprints are downtown Phoenix — and the scene rendered as "World · London". The words
  // said "committed offline sample"; the picture said Phoenix. Observed on the operator's
  // build 2026-09-22: "I just asked for London. It gave me Phoenix."
  const { produceWorldScene } = mod;
  const fx: any = await import(join(root, 'server/src/runtime/gods-eye-world-fixture.ts'));
  const geo: any = await import(join(root, 'server/src/runtime/gods-eye-osm-city.ts')).catch(() => ({}));

  const fixtureEvidence = (layer: any) => ({
    layer: layer.metadata.layer, provenance: 'BOUNDED_FIXTURE' as const, live: false,
    networkMode: 'STANDARD', gateConsulted: true, routedThroughGate: true,
    geojson: layer, attribution: layer.metadata.attribution, license: layer.metadata.license,
    commercialOutputOk: true, reason: 'overpass 504',
  });
  const bound: any = {};
  const depsFor = (place: any) => ({
    geocode: async () => place,
    acquireBuildings: async () => fixtureEvidence(fx.WORLD_BUILDINGS_FIXTURE),
    acquireRoads: async () => fixtureEvidence(fx.WORLD_ROADS_FIXTURE),
    buildScene: (b: any, r: any) => (geo.cityFromLayers ? geo.cityFromLayers({ buildings: b, roads: r }) : { buildings: b.features, roads: r.features, bounds: { minX: 0, minY: 0, maxX: 1, maxY: 1 }, measuredHeights: 2, estimatedHeights: 2 }),
    produce: async () => ({
      mediaKind: 'cinematic_still_png', productionStatus: 'PRODUCED',
      artifact: { artifactPath: '/gen/x.png', artifactUrl: '/evidence-screenshots/x.png', format: 'png', fileSizeBytes: 1, sha256: 'a', pixelWidth: 8, pixelHeight: 8, producedAt: '2026-01-01T00:00:00.000Z', renderEngine: 'blender', objectCount: 4 },
      producibleMediaKinds: [], unsupportedMediaKinds: [], truthBoundary: 'x',
      qualityReport: { tier: 'PROCEDURAL_PREVIEW', productionReady: false, verifiedNow: [], flagshipRequirements: [] },
    }),
    buildingsFixture: fx.WORLD_BUILDINGS_FIXTURE,
    roadsFixture: fx.WORLD_ROADS_FIXTURE,
    bind: (title: string, url: string | null, ok: boolean, text: string) => { bound.title = title; bound.url = url; bound.ok = ok; bound.text = text; },
  });

  const londonScene = await produceWorldScene({ transcript: 'show me London' }, depsFor({ name: 'London', latitude: 51.5074, longitude: -0.1278 }));
  assert.equal(londonScene.ok, false, 'London + fixture must NOT render');
  assert.equal(londonScene.reason, 'FIXTURE_WOULD_SUBSTITUTE_PLACE', `expected the substitution refusal, got ${londonScene.reason}`);
  assert.equal(londonScene.renderableUrl, null, 'no renderable may be produced from substituted geometry');
  assert.equal(bound.url, null, 'nothing may be bound onto the evidence square');
  assert.match(londonScene.spoken, /London/, 'the refusal names the place that was asked for');
  assert.match(londonScene.spoken, /Phoenix/i, 'the refusal names the place the fixture actually is');
  console.log('PASS world-scene-fixture-substitution — a failed live pull for London refuses rather than rendering the committed Phoenix sample as London');

  // CONTROL: the fixture is still honest for the place it actually depicts, so offline Phoenix
  // keeps working. The guard refuses substitution, it does not disable the offline lane.
  const phoenix = await produceWorldScene({ transcript: 'show me downtown Phoenix' }, depsFor({ name: 'Downtown Phoenix', latitude: 33.4484, longitude: -112.0740 }));
  assert.equal(phoenix.ok, true, 'the fixture still renders for the place it depicts');
  assert.equal(phoenix.provenance, 'BOUNDED_FIXTURE', 'and is still labelled as the committed sample');
  assert.match(phoenix.spoken, /committed offline sample/, 'and still says so plainly');
  console.log('PASS world-scene-fixture-control — offline downtown Phoenix still renders the committed sample, honestly labelled');

  console.log('\nALL PASS');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
